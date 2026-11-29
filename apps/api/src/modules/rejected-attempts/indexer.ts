/**
 * Indexador das tentativas reprovadas (docs/SPEC-tentativas-reprovadas.md §6): cria uma linha em
 * `rh.tentativas_reprovadas` para cada `.json` novo e marca `foto_apagada_em` quando a imagem some.
 * Idempotente. Não decifra nada. O log leva só ids e a chave do arquivo (conta, dia, aparelho, sequência).
 */
import { fraudFrameMetadataSchema, type Clock, type FraudFrameMetadata, type Logger } from '@genus/shared';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { Database } from '../../db/client';
import { devices, rejectedAttempts, tenants } from '../../db/schema';
import { imageKeyOf, type FraudFrameSource } from './frames';

export const INDEX_INTERVAL_MS = 60_000;
const CHUNK = 500;

export interface IndexerDeps {
  db: Database;
  source: FraudFrameSource;
  clock: Clock;
  logger: Logger;
  /** Limiar que a engine usa quando o aparelho não tem o seu (ENGINE_DEFAULT_LIVENESS_THRESHOLD). */
  defaultLivenessThreshold: number;
}

export interface IndexResult {
  inserted: number;
  ignored: number;
  photosDeleted: number;
  failed: number;
}

type IgnoreReason = 'invalid_metadata' | 'tenant_mismatch' | 'key_mismatch' | 'unknown_device';

const chunks = <T>(list: T[]): T[][] => Array.from({ length: Math.ceil(list.length / CHUNK) }, (_, i) => list.slice(i * CHUNK, (i + 1) * CHUNK));

const errorOf = (err: unknown) => ({
  name: err instanceof Error ? err.name : 'unknown',
  code: (err as { code?: string } | null)?.code ?? null,
});

export class RejectedAttemptIndexer {
  /** Arquivos já recusados: não relê nem repete o log a cada rodada (some ao reiniciar). */
  private readonly ignored = new Set<string>();

  constructor(private readonly d: IndexerDeps) {}

  async run(): Promise<IndexResult> {
    const result: IndexResult = { inserted: 0, ignored: 0, photosDeleted: 0, failed: 0 };
    const listing = await this.d.source.list();
    // Pasta indisponível (volume não montado): não se conclui que as fotos foram apagadas.
    if (listing === null) return result;

    const listed = new Map(listing.map((l) => [l.tenantId, l.metadataKeys]));
    // Tarefa do sistema: percorre as contas e filtra cada consulta pela conta.
    const accounts = await this.d.db.select({ id: tenants.id }).from(tenants);
    for (const { id: tenantId } of accounts) {
      await this.indexTenant(tenantId, listed.get(tenantId) ?? [], result);
      await this.syncDeletedPhotos(tenantId, result);
    }
    return result;
  }

  private async indexTenant(tenantId: number, metadataKeys: string[], result: IndexResult): Promise<void> {
    for (const group of chunks(metadataKeys)) {
      const known = await this.d.db
        .select({ key: rejectedAttempts.photoKey, deletedAt: rejectedAttempts.photoDeletedAt })
        .from(rejectedAttempts)
        .where(and(eq(rejectedAttempts.tenantId, tenantId), inArray(rejectedAttempts.photoKey, group.map(imageKeyOf))));
      const byKey = new Map(known.map((k) => [k.key, k.deletedAt]));

      for (const metadataKey of group) {
        const imageKey = imageKeyOf(metadataKey);
        try {
          if (byKey.has(imageKey)) {
            // A imagem voltou (volume remontado, reenvio depois da retenção).
            if (byKey.get(imageKey) !== null && (await this.d.source.hasImage(imageKey))) {
              await this.d.db
                .update(rejectedAttempts)
                .set({ photoDeletedAt: null })
                .where(and(eq(rejectedAttempts.tenantId, tenantId), eq(rejectedAttempts.photoKey, imageKey)));
            }
          } else if (!this.ignored.has(metadataKey)) {
            await this.insert(tenantId, metadataKey, result);
          }
        } catch (err) {
          result.failed += 1;
          this.d.logger.error({ event: 'rejected_attempt_index_failed', tenantId, key: metadataKey, err: errorOf(err) }, 'tentativas: falha ao indexar um arquivo');
        }
      }
    }
  }

  private async insert(tenantId: number, metadataKey: string, result: IndexResult): Promise<void> {
    let raw: unknown;
    try {
      raw = await this.d.source.readMetadata(metadataKey);
    } catch (err) {
      if (err instanceof SyntaxError) return this.ignore(tenantId, metadataKey, 'invalid_metadata', result);
      throw err;
    }
    if (raw === null) return;
    const parsed = fraudFrameMetadataSchema.safeParse(raw);
    if (!parsed.success) return this.ignore(tenantId, metadataKey, 'invalid_metadata', result);
    const meta: FraudFrameMetadata = parsed.data;
    if (meta.tenantId !== tenantId) return this.ignore(tenantId, metadataKey, 'tenant_mismatch', result);
    if (!metadataKey.endsWith(`/${meta.deviceId}-${meta.deviceSequence}.json`)) return this.ignore(tenantId, metadataKey, 'key_mismatch', result);

    const [device] = await this.d.db
      .select({ establishmentId: devices.establishmentId })
      .from(devices)
      .where(and(eq(devices.tenantId, tenantId), eq(devices.id, meta.deviceId)))
      .limit(1);
    // Aparelho que não é da conta ou de outro estabelecimento (caso do aparelho fixo de dev).
    if (!device || device.establishmentId !== meta.establishmentId) return this.ignore(tenantId, metadataKey, 'unknown_device', result);

    const inserted = await this.d.db
      .insert(rejectedAttempts)
      .values({
        tenantId,
        establishmentId: meta.establishmentId,
        deviceId: meta.deviceId,
        deviceSequence: meta.deviceSequence,
        capturedAt: new Date(meta.capturedAt),
        receivedAt: new Date(meta.receivedAt),
        livenessScore: meta.livenessScore ?? null,
        // null = o aparelho usava o padrão; ausente = foto antiga, e o dado não se recupera.
        livenessThreshold: meta.livenessThreshold === null ? this.d.defaultLivenessThreshold : (meta.livenessThreshold ?? null),
        photoKey: imageKeyOf(metadataKey),
        photoSha256: Buffer.from(meta.sha256, 'hex'),
        photoMime: meta.mime,
        photoSizeBytes: meta.sizeBytes,
        createdAt: this.d.clock.now(),
        updatedAt: this.d.clock.now(),
      })
      .onConflictDoNothing({ target: [rejectedAttempts.tenantId, rejectedAttempts.photoKey] })
      .returning({ id: rejectedAttempts.id });
    result.inserted += inserted.length;
  }

  private ignore(tenantId: number, metadataKey: string, reason: IgnoreReason, result: IndexResult): void {
    this.ignored.add(metadataKey);
    result.ignored += 1;
    this.d.logger.warn({ event: 'rejected_attempt_ignored', tenantId, key: metadataKey, reason }, 'tentativas: arquivo ignorado');
  }

  private async syncDeletedPhotos(tenantId: number, result: IndexResult): Promise<void> {
    const present = await this.d.db
      .select({ id: rejectedAttempts.id, key: rejectedAttempts.photoKey, photoDeletedAt: rejectedAttempts.photoDeletedAt })
      .from(rejectedAttempts)
      .where(and(eq(rejectedAttempts.tenantId, tenantId), isNull(rejectedAttempts.photoDeletedAt)));
    const gone: number[] = [];
    for (const row of present) {
      try {
        if (!(await this.d.source.hasImage(row.key))) gone.push(row.id);
      } catch (err) {
        result.failed += 1;
        this.d.logger.error({ event: 'rejected_attempt_index_failed', tenantId, attemptId: row.id, err: errorOf(err) }, 'tentativas: falha ao conferir a imagem');
      }
    }
    for (const ids of chunks(gone)) {
      await this.d.db
        .update(rejectedAttempts)
        .set({ photoDeletedAt: this.d.clock.now() })
        .where(and(eq(rejectedAttempts.tenantId, tenantId), inArray(rejectedAttempts.id, ids)));
    }
    result.photosDeleted += gone.length;
  }
}

/** Roda na partida e a cada 60 s, sem sobrepor rodadas. `stop` espera a rodada em curso. */
export function startRejectedAttemptIndexer(deps: IndexerDeps): { stop(): Promise<void> } {
  const indexer = new RejectedAttemptIndexer(deps);
  let running: Promise<void> | null = null;
  const tick = (): void => {
    if (running) return;
    running = indexer
      .run()
      .then((r) => {
        if (r.inserted + r.photosDeleted + r.failed > 0) deps.logger.info({ event: 'rejected_attempts_indexed', ...r }, 'tentativas: índice atualizado');
      })
      .catch((err: unknown) => {
        deps.logger.error({ event: 'rejected_attempts_index_failed', err: errorOf(err) }, 'tentativas: o indexador não rodou');
      })
      .finally(() => {
        running = null;
      });
  };
  tick();
  const timer = setInterval(tick, INDEX_INTERVAL_MS);
  timer.unref();
  return {
    stop: async () => {
      clearInterval(timer);
      await running;
    },
  };
}

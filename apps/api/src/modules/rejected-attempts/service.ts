/**
 * Tentativas reprovadas na vivacidade (docs/SPEC-tentativas-reprovadas.md §6). Perfis: rh e admin;
 * estabelecimento fora do escopo = 404. Nada aqui cria, edita ou marca batida (Portaria 671).
 * A foto é biometria: decifrada só em memória, cada visualização auditada.
 */
import { createHash } from 'node:crypto';
import { decryptFraudFrame, type Clock } from '@genus/shared';
import { and, count, desc, eq, gte, inArray, lt, or, sql, type SQL } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import type { z } from 'zod';
import type { Database } from '../../db/client';
import type { Executor } from '../../db/executor';
import { devices, establishments, rejectedAttempts, users } from '../../db/schema';
import { establishmentInScope, notFound, tenantOf } from '../../http/access';
import { HttpError } from '../../plugins/error-handler';
import type { RequestContext } from '../../plugins/request-context';
import { recordAudit } from '../audit/audit';
import { addDays } from '../rules-common/rules/civil-time';
import { localToInstant, timezoneForUf } from '../rules-common/rules/timezone';
import type { FraudFrameSource } from './frames';
import type { listRejectedAttemptsQuery, RejectedAttemptDto } from './schemas';

export interface RejectedAttemptServiceDeps {
  db: Database;
  clock: Clock;
  fraudFrames: { source: FraudFrameSource; masterKeyHex: string | null };
}

type Verdict = 'fraude_confirmada' | 'alarme_falso';
const VERDICT_EVENT: Record<Verdict, string> = {
  fraude_confirmada: 'rejected_attempt.confirmed',
  alarme_falso: 'rejected_attempt.dismissed',
};

const photoDeleted = () => new HttpError(410, 'FOTO_APAGADA', 'A foto desta tentativa já foi apagada pelo prazo de guarda');

export class RejectedAttemptService {
  constructor(private readonly d: RejectedAttemptServiceDeps) {}

  private scope(ctx: RequestContext): SQL[] {
    const conds: SQL[] = [eq(rejectedAttempts.tenantId, tenantOf(ctx))];
    if (ctx.establishmentScope !== null) conds.push(inArray(rejectedAttempts.establishmentId, ctx.establishmentScope));
    return conds;
  }

  private select(ex: Executor) {
    return ex
      .select({
        row: rejectedAttempts,
        establishmentName: establishments.name,
        uf: establishments.uf,
        deviceName: devices.name,
        decidedByName: users.name,
      })
      .from(rejectedAttempts)
      .innerJoin(establishments, and(eq(establishments.tenantId, rejectedAttempts.tenantId), eq(establishments.id, rejectedAttempts.establishmentId)))
      .innerJoin(devices, and(eq(devices.tenantId, rejectedAttempts.tenantId), eq(devices.id, rejectedAttempts.deviceId)))
      .leftJoin(users, and(eq(users.tenantId, rejectedAttempts.tenantId), eq(users.id, rejectedAttempts.decidedById)));
  }

  private toDto(r: Awaited<ReturnType<RejectedAttemptService['select']>>[number]): RejectedAttemptDto {
    const a = r.row;
    return {
      id: a.id,
      establishmentId: a.establishmentId,
      establishmentName: r.establishmentName,
      deviceId: a.deviceId,
      deviceName: r.deviceName,
      capturedAt: a.capturedAt.toISOString(),
      receivedAt: a.receivedAt.toISOString(),
      timezone: timezoneForUf(r.uf),
      livenessScore: a.livenessScore,
      livenessThreshold: a.livenessThreshold,
      status: a.status as RejectedAttemptDto['status'],
      hasPhoto: a.photoDeletedAt === null,
      photoDeletedAt: a.photoDeletedAt?.toISOString() ?? null,
      decidedByName: r.decidedByName,
      decidedAt: a.decidedAt?.toISOString() ?? null,
      decisionNote: a.decisionNote,
    };
  }

  /** `from`/`to` valem no fuso de cada estabelecimento. */
  private async periodCondition(tenantId: number, from?: string, to?: string): Promise<SQL | undefined> {
    if (!from && !to) return undefined;
    const list = await this.d.db
      .select({ id: establishments.id, uf: establishments.uf })
      .from(establishments)
      .where(eq(establishments.tenantId, tenantId));
    const byZone = new Map<string, number[]>();
    for (const e of list) {
      const zone = timezoneForUf(e.uf);
      byZone.set(zone, [...(byZone.get(zone) ?? []), e.id]);
    }
    const zones = [...byZone].map(([zone, ids]) =>
      and(
        inArray(rejectedAttempts.establishmentId, ids),
        from ? gte(rejectedAttempts.capturedAt, localToInstant(`${from}T00:00`, zone)) : undefined,
        to ? lt(rejectedAttempts.capturedAt, localToInstant(`${addDays(to, 1)}T00:00`, zone)) : undefined,
      ),
    );
    return zones.length > 0 ? or(...zones) : sql`false`;
  }

  async list(ctx: RequestContext, q: z.infer<typeof listRejectedAttemptsQuery>) {
    const where = and(
      ...this.scope(ctx),
      q.establishmentId ? eq(rejectedAttempts.establishmentId, q.establishmentId) : undefined,
      q.deviceId ? eq(rejectedAttempts.deviceId, q.deviceId) : undefined,
      q.status ? inArray(rejectedAttempts.status, q.status) : undefined,
      await this.periodCondition(tenantOf(ctx), q.from, q.to),
    );
    const [rows, [total]] = await Promise.all([
      this.select(this.d.db)
        .where(where)
        .orderBy(desc(rejectedAttempts.capturedAt), desc(rejectedAttempts.id))
        .limit(q.pageSize)
        .offset((q.page - 1) * q.pageSize),
      this.d.db.select({ n: count() }).from(rejectedAttempts).where(where),
    ]);
    return { data: rows.map((r) => this.toDto(r)), meta: { page: q.page, pageSize: q.pageSize, total: total!.n } };
  }

  async get(ctx: RequestContext, id: number, ex: Executor = this.d.db): Promise<RejectedAttemptDto> {
    const [row] = await this.select(ex)
      .where(and(...this.scope(ctx), eq(rejectedAttempts.id, id)))
      .limit(1);
    if (!row) throw notFound('Tentativa');
    return this.toDto(row);
  }

  async photo(ctx: RequestContext, id: number, log: FastifyBaseLogger): Promise<{ data: Buffer; mime: string }> {
    const tenantId = tenantOf(ctx);
    const [row] = await this.d.db
      .select()
      .from(rejectedAttempts)
      .where(and(...this.scope(ctx), eq(rejectedAttempts.id, id)))
      .limit(1);
    if (!row || !establishmentInScope(ctx, row.establishmentId)) throw notFound('Tentativa');
    if (row.photoDeletedAt !== null) throw photoDeleted();
    const { source, masterKeyHex } = this.d.fraudFrames;
    if (masterKeyHex === null) throw new HttpError(503, 'MASTER_KEY_AUSENTE', 'Chave mestra não configurada: não é possível abrir a foto agora');

    const file = await source.readImage(row.photoKey);
    if (file === null) throw photoDeleted();

    // Chave errada ou arquivo adulterado nunca é silenciado.
    const integrityFailure = (reason: 'gcm' | 'sha256') => {
      log.fatal({ event: 'rejected_attempt_photo_integrity', severity: 'critical', tenantId, attemptId: id, reason }, 'tentativas: a foto falhou na verificação de integridade');
      return new HttpError(500, 'INTERNAL_ERROR', 'Não foi possível abrir a foto: ela falhou na verificação de integridade');
    };
    let image: Buffer;
    try {
      image = decryptFraudFrame(file, masterKeyHex);
    } catch {
      throw integrityFailure('gcm');
    }
    if (!createHash('sha256').update(image).digest().equals(row.photoSha256)) throw integrityFailure('sha256');

    // Antes de entregar: sem auditoria, sem foto.
    await recordAudit(this.d.db, this.d.clock, {
      tenantId,
      userId: ctx.userId,
      entity: 'tentativas_reprovadas',
      entityId: id,
      action: 'leitura_sensivel',
      after: { event: 'rejected_attempt.photo_viewed', deviceId: row.deviceId },
    });
    return { data: image, mime: row.photoMime };
  }

  async decide(ctx: RequestContext, id: number, verdict: Verdict, note: string | undefined): Promise<RejectedAttemptDto> {
    return this.d.db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(rejectedAttempts)
        .where(and(...this.scope(ctx), eq(rejectedAttempts.id, id)))
        .limit(1)
        .for('update');
      if (!row) throw notFound('Tentativa');
      if (row.status !== 'pendente') throw new HttpError(409, 'TENTATIVA_JA_ANALISADA', 'Esta tentativa já foi analisada');
      const now = this.d.clock.now();
      await tx
        .update(rejectedAttempts)
        .set({ status: verdict, decidedById: ctx.userId, decidedAt: now, decisionNote: note || null })
        .where(and(eq(rejectedAttempts.tenantId, row.tenantId), eq(rejectedAttempts.id, id)));
      await recordAudit(tx, this.d.clock, {
        tenantId: row.tenantId,
        userId: ctx.userId,
        entity: 'tentativas_reprovadas',
        entityId: id,
        action: 'alteracao',
        before: { status: row.status },
        after: { event: VERDICT_EVENT[verdict], status: verdict, deviceId: row.deviceId },
        reason: note || null,
      });
      return this.get(ctx, id, tx);
    });
  }
}

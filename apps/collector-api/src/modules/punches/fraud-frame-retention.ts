/**
 * Retenção das imagens de tentativa de fraude (docs/SPEC-tentativas-reprovadas.md §2 e §9):
 * apaga o par `.jpg.enc` + `.json` recebido há mais de `retentionDays`. Conta de `receivedAt`
 * (relógio do servidor), nunca do relógio do aparelho. A exclusão é definitiva.
 *
 * Arquivo sem par legível (queda no meio da gravação, `.json` corrompido) também é biometria:
 * sai pela data de modificação.
 */
import { readdir, readFile, stat, unlink } from 'node:fs/promises';
import path from 'node:path';
import {
  FRAUD_IMAGE_EXTENSION,
  FRAUD_METADATA_EXTENSION,
  fraudFrameMetadataSchema,
  type Clock,
  type Logger,
} from '@genus/shared';

const DAY_MS = 86_400_000;

export interface FraudFrameRetentionDeps {
  dir: string;
  retentionDays: number;
  clock: Clock;
  logger: Logger;
}

export interface PurgeResult {
  /** Arquivos apagados. */
  deleted: number;
  /** Arquivos ou pastas que não puderam ser tratados. */
  failed: number;
}

const isMissing = (err: unknown) => (err as NodeJS.ErrnoException).code === 'ENOENT';

/** Nomes dentro da pasta; pasta que não existe é vazia. */
async function entries(dir: string): Promise<{ folders: string[]; files: string[] }> {
  try {
    const list = await readdir(dir, { withFileTypes: true });
    return {
      folders: list.filter((e) => e.isDirectory()).map((e) => e.name),
      files: list.filter((e) => e.isFile()).map((e) => e.name),
    };
  } catch (err) {
    if (isMissing(err)) return { folders: [], files: [] };
    throw err;
  }
}

export async function purgeExpiredFraudFrames(deps: FraudFrameRetentionDeps): Promise<PurgeResult> {
  const limit = deps.clock.now().getTime() - deps.retentionDays * DAY_MS;
  const result: PurgeResult = { deleted: 0, failed: 0 };

  const remove = async (file: string): Promise<boolean> => {
    try {
      await unlink(file);
      result.deleted += 1;
      return true;
    } catch (err) {
      if (isMissing(err)) return true;
      result.failed += 1;
      return false;
    }
  };

  const modifiedBeforeLimit = async (file: string): Promise<boolean> => {
    try {
      return (await stat(file)).mtimeMs < limit;
    } catch (err) {
      if (isMissing(err)) return false;
      throw err;
    }
  };

  /** `receivedAt` do .json; null = ilegível (vale a data do arquivo). */
  const receivedAt = async (file: string): Promise<number | null> => {
    try {
      const raw = JSON.parse(await readFile(file, 'utf8')) as { receivedAt?: unknown };
      const parsed = fraudFrameMetadataSchema.shape.receivedAt.safeParse(raw.receivedAt);
      return parsed.success ? Date.parse(parsed.data) : null;
    } catch {
      return null;
    }
  };

  const purgeFolder = async (folder: string): Promise<void> => {
    const { files } = await entries(folder);
    const present = new Set(files);
    const handled = new Set<string>();

    for (const name of files.filter((f) => f.endsWith(FRAUD_METADATA_EXTENSION))) {
      const image = `${name.slice(0, -FRAUD_METADATA_EXTENSION.length)}${FRAUD_IMAGE_EXTENSION}`;
      handled.add(name).add(image);
      const metadata = path.join(folder, name);
      const received = await receivedAt(metadata);
      const expired = received === null ? await modifiedBeforeLimit(metadata) : received < limit;
      if (!expired) continue;
      // A imagem sai primeiro: se algo falhar, o .json fica e a próxima rodada tenta de novo.
      if (present.has(image) && !(await remove(path.join(folder, image)))) continue;
      await remove(metadata);
    }

    for (const name of files.filter((f) => !handled.has(f))) {
      if (!name.endsWith(FRAUD_IMAGE_EXTENSION) && !name.endsWith('.tmp')) continue;
      const file = path.join(folder, name);
      if (await modifiedBeforeLimit(file)) await remove(file);
    }
  };

  for (const tenant of (await entries(deps.dir)).folders) {
    for (const day of (await entries(path.join(deps.dir, tenant))).folders) {
      try {
        await purgeFolder(path.join(deps.dir, tenant, day));
      } catch (err) {
        // Uma pasta com problema não segura a retenção das outras.
        result.failed += 1;
        deps.logger.error(
          { event: 'fraud_retention_folder_failed', tenantId: tenant, day, err: { code: (err as NodeJS.ErrnoException).code ?? null } },
          'fraude: falha ao aplicar a retenção em uma pasta',
        );
      }
    }
  }
  return result;
}

/** Roda na partida e uma vez por dia. Devolve a função que desliga. */
export function startFraudFrameRetention(deps: FraudFrameRetentionDeps): () => void {
  const run = async (): Promise<void> => {
    try {
      const result = await purgeExpiredFraudFrames(deps);
      const entry = { event: 'fraud_retention', retentionDays: deps.retentionDays, ...result };
      if (result.failed > 0) deps.logger.error(entry, 'fraude: retenção aplicada com falhas');
      else deps.logger.info(entry, 'fraude: retenção aplicada');
    } catch (err) {
      deps.logger.error(
        { event: 'fraud_retention_failed', err: { code: (err as NodeJS.ErrnoException).code ?? null } },
        'fraude: a retenção não rodou',
      );
    }
  };
  void run();
  const timer = setInterval(() => void run(), DAY_MS);
  timer.unref();
  return () => clearInterval(timer);
}

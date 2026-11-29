/**
 * Imagens de tentativa de fraude (`liveness_failed`): gravação em disco. Dado biométrico: sempre
 * cifrado, nunca em log. O formato (cifra e metadados) fica em `@genus/shared`, porque a api do RH
 * também lê estes arquivos.
 *
 * Disposição: <dir>/<tenantId>/<AAAA-MM-DD de capturedAt, UTC>/<deviceId>-<deviceSequence>.jpg.enc
 * + .json de metadados. O dia vem de `capturedAt` para o reenvio cair no mesmo arquivo.
 *
 * Retenção: `fraud-frame-retention.ts` apaga o par depois de FRAUD_RETENTION_DAYS.
 */
import { createHash, randomBytes } from 'node:crypto';
import { access, mkdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { deriveFraudFrameKey, encryptFraudFrameWithKey, type FraudFrameMetadata } from '@genus/shared';

export { decryptFraudFrame, type FraudFrameMetadata } from '@genus/shared';

export interface FraudFrame {
  tenantId: number;
  establishmentId: number;
  deviceId: number;
  deviceSequence: number;
  capturedAt: Date;
  receivedAt: Date;
  traceId: string;
  livenessScore: number | null;
  /** Limiar enviado à engine nesta batida; null = padrão dela. */
  livenessThreshold: number | null;
  image: Buffer;
  imageMime: string;
}

export interface FraudFrameStore {
  /** Idempotente por (conta, dia, aparelho, sequência). */
  save(frame: FraudFrame): Promise<void>;
}

export class FsFraudFrameStore implements FraudFrameStore {
  private readonly key: Buffer;

  constructor(
    private readonly dir: string,
    masterKeyHex: string,
  ) {
    this.key = deriveFraudFrameKey(masterKeyHex);
  }

  async save(frame: FraudFrame): Promise<void> {
    const folder = path.join(this.dir, String(frame.tenantId), frame.capturedAt.toISOString().slice(0, 10));
    const base = path.join(folder, `${frame.deviceId}-${frame.deviceSequence}`);
    // O .json é gravado por último: se existe, o par está completo e o reenvio não regrava.
    if (await access(`${base}.json`).then(() => true, () => false)) return;

    await mkdir(folder, { recursive: true, mode: 0o700 });
    await writeAtomic(`${base}.jpg.enc`, encryptFraudFrameWithKey(frame.image, this.key));

    const metadata: FraudFrameMetadata = {
      tenantId: frame.tenantId,
      establishmentId: frame.establishmentId,
      deviceId: frame.deviceId,
      deviceSequence: frame.deviceSequence,
      capturedAt: frame.capturedAt.toISOString(),
      receivedAt: frame.receivedAt.toISOString(),
      traceId: frame.traceId,
      ...(frame.livenessScore === null ? {} : { livenessScore: frame.livenessScore }),
      livenessThreshold: frame.livenessThreshold,
      mime: frame.imageMime,
      sha256: createHash('sha256').update(frame.image).digest('hex'),
      sizeBytes: frame.image.length,
    };
    await writeAtomic(`${base}.json`, `${JSON.stringify(metadata, null, 2)}\n`);
  }
}

/** Escreve num temporário e renomeia: queda no meio não deixa arquivo pela metade. */
async function writeAtomic(file: string, data: Buffer | string): Promise<void> {
  const tmp = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  await writeFile(tmp, data, { mode: 0o600 });
  await rename(tmp, file);
}

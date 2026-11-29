/**
 * Imagens de tentativa de fraude (`liveness_failed`): formato do arquivo cifrado e dos metadados.
 * A api do coletor grava; a api do RH lê (docs/SPEC-tentativas-reprovadas.md §4). Dado biométrico:
 * AES-256-GCM com chave derivada da MASTER_KEY por HKDF, nunca em log.
 *
 * Disposição: <dir>/<tenantId>/<AAAA-MM-DD de capturedAt, UTC>/<deviceId>-<deviceSequence>.jpg.enc
 * (IV 12 bytes | tag 16 bytes | cifrado) + .json de metadados.
 */
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { parseMasterKey } from './crypto.js';

const HKDF_INFO = 'genus:fraud-frames:v1';
const IV_BYTES = 12;
const TAG_BYTES = 16;

export const FRAUD_IMAGE_EXTENSION = '.jpg.enc';
export const FRAUD_METADATA_EXTENSION = '.json';

const positiveId = z.number().int().positive();

export const fraudFrameMetadataSchema = z.object({
  tenantId: positiveId,
  establishmentId: positiveId,
  deviceId: positiveId,
  deviceSequence: z.number().int().nonnegative(),
  capturedAt: z.iso.datetime(),
  /** Relógio do servidor: é dele que conta o prazo de guarda. */
  receivedAt: z.iso.datetime(),
  traceId: z.string(),
  livenessScore: z.number().optional(),
  /** Limiar enviado à engine; null = padrão da engine. Ausente = foto gravada antes deste campo. */
  livenessThreshold: z.number().nullable().optional(),
  mime: z.string().min(1),
  /** SHA-256 (hex) da imagem em claro. */
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  sizeBytes: z.number().int().positive(),
});
export type FraudFrameMetadata = z.infer<typeof fraudFrameMetadataSchema>;

export const deriveFraudFrameKey = (masterKeyHex: string): Buffer =>
  Buffer.from(hkdfSync('sha256', parseMasterKey(masterKeyHex), Buffer.alloc(0), HKDF_INFO, 32));

export function encryptFraudFrameWithKey(image: Buffer, key: Buffer): Buffer {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_BYTES });
  const encrypted = Buffer.concat([cipher.update(image), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]);
}

/** Lança se a tag não bater (chave errada ou arquivo adulterado): nunca silenciar. */
export function decryptFraudFrame(file: Buffer, masterKeyHex: string): Buffer {
  const decipher = createDecipheriv('aes-256-gcm', deriveFraudFrameKey(masterKeyHex), file.subarray(0, IV_BYTES), {
    authTagLength: TAG_BYTES,
  });
  decipher.setAuthTag(file.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
  return Buffer.concat([decipher.update(file.subarray(IV_BYTES + TAG_BYTES)), decipher.final()]);
}

/**
 * Leitura da pasta de imagens de fraude que a api do coletor grava (docs/SPEC-tentativas-reprovadas.md §4).
 * A api do RH só LÊ: a pasta é montada somente leitura. Com VMs separadas, entra um adaptador S3.
 */
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { FRAUD_IMAGE_EXTENSION, FRAUD_METADATA_EXTENSION } from '@genus/shared';

/** `<conta>/<AAAA-MM-DD>/<aparelho>-<sequência>` + extensão. */
const KEY_RE = /^[1-9]\d*\/\d{4}-\d{2}-\d{2}\/[1-9]\d*-\d+(\.jpg\.enc|\.json)$/;

export const imageKeyOf = (metadataKey: string) => `${metadataKey.slice(0, -FRAUD_METADATA_EXTENSION.length)}${FRAUD_IMAGE_EXTENSION}`;

export interface FraudFrameListing {
  tenantId: number;
  /** Chaves das imagens que têm `.json` (o par está completo). */
  metadataKeys: string[];
}

export interface FraudFrameSource {
  /** Uma entrada por pasta de conta. null = a pasta não está disponível (nada se conclui sobre os arquivos). */
  list(): Promise<FraudFrameListing[] | null>;
  /** Conteúdo do `.json`; null se sumiu. Lança se não for JSON. */
  readMetadata(metadataKey: string): Promise<unknown>;
  /** Arquivo cifrado; null se não existe mais. Outro erro (permissão, disco) lança. */
  readImage(imageKey: string): Promise<Buffer | null>;
  /** false só quando o arquivo certamente não existe. Outro erro lança. */
  hasImage(imageKey: string): Promise<boolean>;
}

const isMissing = (err: unknown) => (err as NodeJS.ErrnoException).code === 'ENOENT';

export class FsFraudFrameSource implements FraudFrameSource {
  private readonly root: string;

  constructor(rootDir: string) {
    this.root = path.resolve(rootDir);
  }

  private resolve(key: string): string {
    if (!KEY_RE.test(key)) throw new Error('Chave de imagem inválida');
    return path.join(this.root, key);
  }

  private async dirs(dir: string, pattern: RegExp): Promise<string[]> {
    const entries = await readdir(dir, { withFileTypes: true });
    return entries.filter((e) => e.isDirectory() && pattern.test(e.name)).map((e) => e.name);
  }

  async list(): Promise<FraudFrameListing[] | null> {
    let tenants: string[];
    try {
      tenants = await this.dirs(this.root, /^[1-9]\d*$/);
    } catch (err) {
      if (isMissing(err)) return null;
      throw err;
    }
    const out: FraudFrameListing[] = [];
    for (const tenant of tenants) {
      const metadataKeys: string[] = [];
      for (const day of await this.dirs(path.join(this.root, tenant), /^\d{4}-\d{2}-\d{2}$/)) {
        // A retenção pode apagar enquanto lemos: arquivo que sumiu não é erro.
        const files = await readdir(path.join(this.root, tenant, day)).catch((err: unknown) => {
          if (isMissing(err)) return [] as string[];
          throw err;
        });
        for (const name of files) {
          const key = `${tenant}/${day}/${name}`;
          if (name.endsWith(FRAUD_METADATA_EXTENSION) && KEY_RE.test(key)) metadataKeys.push(key);
        }
      }
      out.push({ tenantId: Number(tenant), metadataKeys });
    }
    return out;
  }

  async readMetadata(metadataKey: string): Promise<unknown> {
    try {
      return JSON.parse(await readFile(this.resolve(metadataKey), 'utf8')) as unknown;
    } catch (err) {
      if (isMissing(err)) return null;
      throw err;
    }
  }

  async readImage(imageKey: string): Promise<Buffer | null> {
    try {
      return await readFile(this.resolve(imageKey));
    } catch (err) {
      if (isMissing(err)) return null;
      throw err;
    }
  }

  async hasImage(imageKey: string): Promise<boolean> {
    try {
      await stat(this.resolve(imageKey));
      return true;
    } catch (err) {
      if (isMissing(err)) return false;
      throw err;
    }
  }
}

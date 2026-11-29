/** Retenção das imagens de fraude: relógio falso, arquivos de verdade em pasta temporária. */
import { randomBytes } from 'node:crypto';
import { mkdir, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createLogger, FixedClock } from '@genus/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { purgeExpiredFraudFrames } from '../src/modules/punches/fraud-frame-retention';

const NOW = new Date('2026-11-30T12:00:00.000Z');
const daysAgo = (days: number, extraMs = 0) => new Date(NOW.getTime() - days * 86_400_000 - extraMs);

let dir: string;
beforeEach(() => {
  dir = path.join(tmpdir(), `genus-retencao-${randomBytes(8).toString('hex')}`);
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const folder = () => path.join(dir, '1', '2026-10-01');

async function pair(name: string, receivedAt: Date) {
  await mkdir(folder(), { recursive: true });
  await writeFile(path.join(folder(), `${name}.jpg.enc`), 'x');
  await writeFile(path.join(folder(), `${name}.json`), JSON.stringify({ receivedAt: receivedAt.toISOString() }));
}

async function file(name: string, content: string, modifiedAt: Date) {
  await mkdir(folder(), { recursive: true });
  await writeFile(path.join(folder(), name), content);
  await utimes(path.join(folder(), name), modifiedAt, modifiedAt);
}

const purge = (retentionDays = 30) =>
  purgeExpiredFraudFrames({ dir, retentionDays, clock: new FixedClock(NOW), logger: createLogger({ level: 'silent', service: 'test' }) });

describe('retenção das imagens de fraude', () => {
  it('apaga o par recebido há mais de 30 dias e mantém o resto', async () => {
    await pair('velha', daysAgo(30, 1));
    await pair('no-limite', daysAgo(30));
    await pair('nova', daysAgo(1));
    expect(await purge()).toEqual({ deleted: 2, failed: 0 });
    expect((await readdir(folder())).sort()).toEqual(['no-limite.jpg.enc', 'no-limite.json', 'nova.jpg.enc', 'nova.json']);
  });

  it('respeita o prazo configurado', async () => {
    await pair('a', daysAgo(8));
    await purge(7);
    expect(await readdir(folder())).toEqual([]);
  });

  it('imagem sem .json, temporário e .json corrompido saem pela data do arquivo', async () => {
    await file('orfa.jpg.enc', 'x', daysAgo(31));
    await file('resto.json.abc.tmp', 'x', daysAgo(31));
    await file('ruim.json', '{', daysAgo(31));
    await file('ruim.jpg.enc', 'x', daysAgo(31));
    await file('orfa-nova.jpg.enc', 'x', daysAgo(1));
    await file('leia-me.txt', 'x', daysAgo(400));
    await purge();
    expect((await readdir(folder())).sort()).toEqual(['leia-me.txt', 'orfa-nova.jpg.enc']);
  });

  it('pasta que não existe não é erro', async () => {
    expect(await purge()).toEqual({ deleted: 0, failed: 0 });
  });
});

/**
 * Tentativas reprovadas na vivacidade (docs/SPEC-tentativas-reprovadas.md): indexador, rotas, escopo,
 * auditoria, alerta, sugestão e ajuste manual do limiar. Arquivos cifrados de verdade; imagens fictícias.
 */
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, rm, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createLogger, deriveFraudFrameKey, encryptFraudFrameWithKey, SystemClock } from '@genus/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FsFraudFrameSource } from '../src/modules/rejected-attempts/frames';
import { RejectedAttemptIndexer } from '../src/modules/rejected-attempts/indexer';
import { BASE_URL, PortalHarness, TEST_MASTER_KEY, type Org } from './support/portal';

const h = new PortalHarness();
let org: Org;
let other: Org;
let rh: string;
let indexer: RejectedAttemptIndexer;
let sequence = 0;

const IMAGE = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(64)]);
const DAY = '2026-11-20';

const api = (cookie: string, method: 'GET' | 'POST' | 'DELETE' | 'PUT', url: string, payload?: unknown, app = h.app) =>
  app.inject({ method, url: `/portal${url}`, headers: { cookie, origin: BASE_URL }, ...(payload !== undefined ? { payload: payload as object } : {}) });

async function createDevice(establishmentId: number, name: string): Promise<number> {
  const res = await api(rh, 'POST', '/devices', { establishmentId, name });
  expect(res.statusCode).toBe(201);
  return res.json().data.device.id as number;
}

interface FrameOptions {
  tenantId?: number;
  folderTenantId?: number;
  establishmentId?: number;
  deviceId: number;
  score?: number;
  /** `'absent'` = foto gravada antes de o coletor anotar o limiar. */
  threshold?: number | null | 'absent';
  capturedAt?: string;
}

/** Grava o par como a api do coletor grava. */
async function writeFrame(o: FrameOptions) {
  const deviceSequence = (sequence += 1);
  const tenantId = o.tenantId ?? org.tenantId;
  const folderTenant = o.folderTenantId ?? tenantId;
  const dir = path.join(h.fraudDir, String(folderTenant), DAY);
  await mkdir(dir, { recursive: true });
  const base = path.join(dir, `${o.deviceId}-${deviceSequence}`);
  await writeFile(`${base}.jpg.enc`, encryptFraudFrameWithKey(IMAGE, deriveFraudFrameKey(TEST_MASTER_KEY)));
  const capturedAt = o.capturedAt ?? `${DAY}T12:00:00.000Z`;
  await writeFile(
    `${base}.json`,
    JSON.stringify({
      tenantId,
      establishmentId: o.establishmentId ?? org.establishmentId,
      deviceId: o.deviceId,
      deviceSequence,
      capturedAt,
      receivedAt: capturedAt,
      traceId: 'trace',
      livenessScore: o.score ?? 0.4,
      ...(o.threshold === 'absent' ? {} : { livenessThreshold: o.threshold ?? null }),
      mime: 'image/jpeg',
      sha256: createHash('sha256').update(IMAGE).digest('hex'),
      sizeBytes: IMAGE.length,
    }),
  );
  return { key: `${folderTenant}/${DAY}/${o.deviceId}-${deviceSequence}.jpg.enc`, base };
}

const idOf = async (key: string) => h.id('SELECT id FROM rh.tentativas_reprovadas WHERE foto_chave = $1', [key]);

async function indexed(o: FrameOptions) {
  const frame = await writeFrame(o);
  await indexer.run();
  return { ...frame, id: await idOf(frame.key) };
}

beforeAll(async () => {
  await h.start();
  org = await h.createOrg();
  other = await h.createOrg();
  rh = (await h.loginAs(org, 'rh')).cookie;
  indexer = new RejectedAttemptIndexer({
    db: h.handle.db,
    source: new FsFraudFrameSource(h.fraudDir),
    clock: new SystemClock(),
    logger: createLogger({ level: 'silent', service: 'test' }),
    defaultLivenessThreshold: 0.85,
  });
});

afterAll(async () => {
  await rm(h.fraudDir, { recursive: true, force: true });
  await h.stop();
});

describe('indexador', () => {
  it('pasta ausente não marca nada', async () => {
    expect(await indexer.run()).toEqual({ inserted: 0, ignored: 0, photosDeleted: 0, failed: 0 });
  });

  it('cria uma linha por arquivo, troca o limiar nulo pelo padrão e não duplica ao reindexar', async () => {
    const device = await createDevice(org.establishmentId, 'Indexa');
    const padrao = await writeFrame({ deviceId: device, threshold: null });
    const proprio = await writeFrame({ deviceId: device, threshold: 0.7 });
    const antiga = await writeFrame({ deviceId: device, threshold: 'absent' });
    expect((await indexer.run()).inserted).toBe(3);
    expect((await indexer.run()).inserted).toBe(0);
    // um indexador novo (reinício da api) também não duplica
    const rows = await h.client.query('SELECT foto_chave, limiar_vivacidade, status FROM rh.tentativas_reprovadas WHERE aparelho_id = $1 ORDER BY sequencia_aparelho', [device]);
    expect(rows.rows).toEqual([
      { foto_chave: padrao.key, limiar_vivacidade: 0.85, status: 'pendente' },
      { foto_chave: proprio.key, limiar_vivacidade: 0.7, status: 'pendente' },
      { foto_chave: antiga.key, limiar_vivacidade: null, status: 'pendente' },
    ]);
  });

  it('ignora pasta de outra conta, aparelho alheio e estabelecimento que não bate', async () => {
    const device = await createDevice(org.establishmentId, 'Ignora');
    await writeFrame({ deviceId: device, folderTenantId: other.tenantId });
    await writeFrame({ deviceId: device, tenantId: other.tenantId, establishmentId: other.establishmentId });
    await writeFrame({ deviceId: device, establishmentId: org.otherEstablishmentId });
    await writeFrame({ deviceId: 999_999 });
    expect(await indexer.run()).toMatchObject({ inserted: 0, ignored: 4, failed: 0 });
    // não repete o aviso na rodada seguinte
    expect((await indexer.run()).ignored).toBe(0);
  });

  it('marca a foto apagada quando o arquivo some, e a rota responde 410', async () => {
    const device = await createDevice(org.establishmentId, 'Apaga');
    const frame = await indexed({ deviceId: device });
    await unlink(`${frame.base}.jpg.enc`);
    await unlink(`${frame.base}.json`);
    expect((await indexer.run()).photosDeleted).toBe(1);
    const get = await api(rh, 'GET', `/rejected-attempts/${frame.id}`);
    expect(get.json().data).toMatchObject({ hasPhoto: false, photoDeletedAt: expect.any(String) });
    const photo = await api(rh, 'GET', `/rejected-attempts/${frame.id}/photo`);
    expect(photo.statusCode).toBe(410);
    expect(photo.json().code).toBe('FOTO_APAGADA');
  });
});

describe('rotas', () => {
  let device: number;
  let id: number;

  beforeAll(async () => {
    device = await createDevice(org.establishmentId, 'Rotas');
    ({ id } = await indexed({ deviceId: device, score: 0.31, capturedAt: '2026-11-21T02:30:00.000Z' }));
  });

  it('lista com filtros, no fuso do estabelecimento, sem chave nem hash', async () => {
    const res = await api(rh, 'GET', `/rejected-attempts?deviceId=${device}&status=pendente&from=2026-11-20&to=2026-11-20`);
    expect(res.statusCode).toBe(200);
    expect(res.json().meta).toEqual({ page: 1, pageSize: 25, total: 1 });
    expect(res.json().data[0]).toMatchObject({ id, deviceName: 'Rotas', timezone: 'America/Sao_Paulo', livenessScore: expect.closeTo(0.31, 5), hasPhoto: true, status: 'pendente' });
    expect(res.body).not.toMatch(/photoKey|sha256|foto_|\.jpg/);
    // 02:30 UTC de 21/11 é 23:30 de 20/11 em São Paulo
    expect((await api(rh, 'GET', `/rejected-attempts?deviceId=${device}&from=2026-11-21`)).json().meta.total).toBe(0);
    expect((await api(rh, 'GET', `/rejected-attempts?deviceId=${device}&status=fraude_confirmada,alarme_falso`)).json().meta.total).toBe(0);
    expect((await api(rh, 'GET', '/rejected-attempts?status=outra')).statusCode).toBe(400);
  });

  it('entrega a foto decifrada, sem cache, e audita a visualização', async () => {
    const res = await api(rh, 'GET', `/rejected-attempts/${id}/photo`);
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['content-type']).toBe('image/jpeg');
    expect(res.rawPayload.equals(IMAGE)).toBe(true);
    const audit = await h.one<{ acao: string; dados_depois: { event: string } }>(
      "SELECT acao, dados_depois FROM rh.auditorias WHERE entidade = 'tentativas_reprovadas' AND entidade_id = $1",
      [id],
    );
    expect(audit).toMatchObject({ acao: 'leitura_sensivel', dados_depois: { event: 'rejected_attempt.photo_viewed' } });
    h.expectLogsWithout(IMAGE.toString('base64'));
  });

  it('sem MASTER_KEY a foto responde 503', async () => {
    const app = await h.newApp({ fraudMasterKey: null });
    const res = await api(rh, 'GET', `/rejected-attempts/${id}/photo`, undefined, app);
    expect(res.statusCode).toBe(503);
    expect(res.json().code).toBe('MASTER_KEY_AUSENTE');
    await app.close();
  });

  it('arquivo adulterado é erro e log crítico, sem auditar visualização', async () => {
    const broken = await indexed({ deviceId: device });
    await writeFile(`${broken.base}.jpg.enc`, randomBytes(96));
    const res = await api(rh, 'GET', `/rejected-attempts/${broken.id}/photo`);
    expect(res.statusCode).toBe(500);
    expect(h.logLines.some((l) => l.includes('rejected_attempt_photo_integrity') && l.includes('critical'))).toBe(true);
    expect(await h.one('SELECT count(*)::int AS n FROM rh.auditorias WHERE entidade = $1 AND entidade_id = $2', ['tentativas_reprovadas', broken.id])).toEqual({ n: 0 });
  });

  it('outra conta e outro estabelecimento dão 404', async () => {
    const foreign = (await h.loginAs(other, 'rh')).cookie;
    const restricted = (await h.loginAs(org, 'rh', { establishments: [org.otherEstablishmentId] })).cookie;
    for (const cookie of [foreign, restricted]) {
      for (const url of [`/rejected-attempts/${id}`, `/rejected-attempts/${id}/photo`]) {
        expect((await api(cookie, 'GET', url)).statusCode).toBe(404);
      }
      expect((await api(cookie, 'POST', `/rejected-attempts/${id}/confirm`)).statusCode).toBe(404);
      expect((await api(cookie, 'GET', '/rejected-attempts')).json().meta.total).toBe(0);
    }
    expect((await api(foreign, 'GET', `/devices/${device}/calibration/suggestion`)).statusCode).toBe(404);
  });

  it('gestor, colaborador, contador e super_admin recebem 403', async () => {
    const { id: employeeId } = await h.createEmployee(org);
    const cookies = [
      (await h.loginAs(org, 'gestor')).cookie,
      (await h.loginAs(org, 'colaborador', { employeeId })).cookie,
      (await h.loginAs(org, 'contador')).cookie,
      (await h.loginAsSuperAdmin()).cookie,
    ];
    for (const cookie of cookies) {
      expect((await api(cookie, 'GET', '/rejected-attempts')).statusCode).toBe(403);
      expect((await api(cookie, 'GET', `/rejected-attempts/${id}/photo`)).statusCode).toBe(403);
    }
  });

  it('o alerta da visão geral conta as pendentes, só para rh e admin', async () => {
    const pending = (await h.one<{ n: number }>(
      "SELECT count(*)::int AS n FROM rh.tentativas_reprovadas WHERE estabelecimento_id = $1 AND status = 'pendente'",
      [org.establishmentId],
    )).n;
    const res = await api(rh, 'GET', `/overview?establishmentId=${org.establishmentId}`);
    const alert = res.json().data.alerts.find((a: { target: string }) => a.target === 'tentativas');
    expect(alert.title).toContain(String(pending));
    const none = await api(rh, 'GET', `/overview?establishmentId=${org.otherEstablishmentId}`);
    expect(none.json().data.alerts.some((a: { target: string }) => a.target === 'tentativas')).toBe(false);
  });

  it('o parecer é registrado uma vez, com auditoria; a foto continua', async () => {
    const admin = (await h.loginAs(org, 'admin')).cookie;
    const res = await api(admin, 'POST', `/rejected-attempts/${id}/confirm`, { note: 'Foto de uma tela' });
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toMatchObject({ status: 'fraude_confirmada', decisionNote: 'Foto de uma tela', decidedByName: expect.any(String), hasPhoto: true });
    const again = await api(rh, 'POST', `/rejected-attempts/${id}/dismiss`);
    expect(again.statusCode).toBe(409);
    expect(again.json().code).toBe('TENTATIVA_JA_ANALISADA');
    const audit = await h.one<{ motivo: string; dados_depois: { event: string } }>(
      "SELECT motivo, dados_depois FROM rh.auditorias WHERE entidade = 'tentativas_reprovadas' AND entidade_id = $1 AND acao = 'alteracao'",
      [id],
    );
    expect(audit).toMatchObject({ motivo: 'Foto de uma tela', dados_depois: { event: 'rejected_attempt.confirmed' } });
    // sem corpo também vale
    const { id: second } = await indexed({ deviceId: device });
    expect((await api(rh, 'POST', `/rejected-attempts/${second}/dismiss`)).json().data).toMatchObject({ status: 'alarme_falso', decisionNote: null });
  });

  it('aparelho com tentativas não pode ser excluído', async () => {
    const res = await api(rh, 'DELETE', `/devices/${device}`);
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('APARELHO_COM_TENTATIVAS');
  });
});

describe('limiar de vivacidade', () => {
  async function analyzedDevice(name: string) {
    const device = await createDevice(org.establishmentId, name);
    for (const score of [0.8, 0.81, 0.82, 0.83, 0.84]) {
      const { id } = await indexed({ deviceId: device, score });
      expect((await api(rh, 'POST', `/rejected-attempts/${id}/dismiss`)).statusCode).toBe(200);
    }
    return device;
  }

  it('sugere, aplica uma vez e não reaproveita a mesma evidência', async () => {
    const device = await analyzedDevice('Sugestão');
    const before = await api(rh, 'GET', `/devices/${device}/calibration/suggestion`);
    expect(before.json().data).toMatchObject({ currentThreshold: 0.85, suggestedThreshold: 0.8, reason: null, falseAlarms: { total: 5, released: 5 } });

    const stale = await api(rh, 'POST', `/devices/${device}/calibration/suggestion/apply`, { livenessThreshold: 0.75 });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().code).toBe('SUGESTAO_DESATUALIZADA');

    const applied = await api(rh, 'POST', `/devices/${device}/calibration/suggestion/apply`, { livenessThreshold: 0.8 });
    expect(applied.statusCode).toBe(200);
    expect(applied.json().data).toMatchObject({ livenessThreshold: expect.closeTo(0.8, 5), recognitionThreshold: null, calibratedAt: expect.any(String) });
    const audit = await h.one<{ dados_depois: { event: string } }>(
      "SELECT dados_depois FROM rh.auditorias WHERE entidade = 'aparelhos' AND entidade_id = $1 ORDER BY id DESC LIMIT 1",
      [device],
    );
    expect(audit.dados_depois.event).toBe('device.liveness_suggestion_applied');

    const after = await api(rh, 'GET', `/devices/${device}/calibration/suggestion`);
    expect(after.json().data).toMatchObject({ suggestedThreshold: null, reason: 'insufficient_cases', falseAlarms: { total: 0, released: 0 } });
  });

  it('com calibração em andamento, nem a sugestão nem o ajuste manual gravam', async () => {
    const device = await analyzedDevice('Em andamento');
    expect((await api(rh, 'POST', `/devices/${device}/calibration/start`)).statusCode).toBe(201);
    for (const res of [
      await api(rh, 'POST', `/devices/${device}/calibration/suggestion/apply`, { livenessThreshold: 0.8 }),
      await api(rh, 'PUT', `/devices/${device}/calibration/liveness-threshold`, { livenessThreshold: 0.8 }),
    ]) {
      expect(res.statusCode).toBe(409);
      expect(res.json().code).toBe('CALIBRACAO_EM_ANDAMENTO');
    }
  });

  it('ajuste manual muda só a vivacidade, dentro da faixa, com evento e auditoria', async () => {
    const device = await createDevice(org.establishmentId, 'Manual');
    for (const value of [0.49, 0.96]) {
      expect((await api(rh, 'PUT', `/devices/${device}/calibration/liveness-threshold`, { livenessThreshold: value })).statusCode).toBe(400);
    }
    const res = await api(rh, 'PUT', `/devices/${device}/calibration/liveness-threshold`, { livenessThreshold: 0.9 });
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toMatchObject({ livenessThreshold: expect.closeTo(0.9, 5), recognitionThreshold: null, isCalibrated: true });
    const activity = await api(rh, 'GET', `/devices/${device}/activity`);
    expect(activity.json().data[0].description).toBe('Limiar de vivacidade ajustado manualmente');
    const gestor = (await h.loginAs(org, 'gestor')).cookie;
    expect((await api(gestor, 'PUT', `/devices/${device}/calibration/liveness-threshold`, { livenessThreshold: 0.8 })).statusCode).toBe(403);
  });
});

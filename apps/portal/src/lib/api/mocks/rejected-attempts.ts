/**
 * Mock das tentativas reprovadas. Mesmo contrato de endpoints/rejected-attempts.ts. Dados fictícios:
 * a "foto" é um desenho, nunca um rosto.
 */
import { systemClock } from '../../clock';
import type { EntityId, RejectedAttempt, RejectedAttemptStatus } from '../contracts';
import type { RejectedAttemptsApi } from '../endpoints/rejected-attempts';
import { clone, delay, mockFail, mockNotFound, paginate } from './runtime';

const attempt = (id: string, over: Partial<RejectedAttempt> = {}): RejectedAttempt => ({
  id, establishmentId: '1', establishmentName: 'Fazenda Santa Helena', deviceId: '1', deviceName: 'Portaria principal',
  capturedAt: '2026-11-21T09:58:00.000Z', receivedAt: '2026-11-21T09:58:02.000Z', timezone: 'America/Sao_Paulo',
  livenessScore: 0.82, livenessThreshold: 0.85, status: 'pendente', hasPhoto: true, photoDeletedAt: null,
  decidedByName: null, decidedAt: null, decisionNote: null, ...over,
});

const seed = (): RejectedAttempt[] => [
  attempt('1'),
  attempt('2', { capturedAt: '2026-11-20T16:12:00.000Z', livenessScore: 0.34 }),
  attempt('3', {
    capturedAt: '2026-10-05T11:03:00.000Z', livenessScore: 0.21, status: 'fraude_confirmada', hasPhoto: false, photoDeletedAt: '2026-11-04T03:00:00.000Z',
    decidedByName: 'Lúcia Martins', decidedAt: '2026-10-06T12:00:00.000Z', decisionNote: 'Foto exibida em um celular',
  }),
];

let rows = seed();

/** Volta o mock ao estado inicial (usado pelos testes). */
export function resetMockRejectedAttempts() {
  rows = seed();
}

const find = (id: EntityId) => {
  const row = rows.find((r) => r.id === id);
  if (!row) throw mockNotFound();
  return row;
};

const decide = async (id: EntityId, status: RejectedAttemptStatus, note?: string) => {
  await delay();
  const row = find(id);
  if (row.status !== 'pendente') throw mockFail(409, 'TENTATIVA_JA_ANALISADA', 'Esta tentativa já foi analisada');
  Object.assign(row, { status, decisionNote: note ?? null, decidedByName: 'Lúcia Martins', decidedAt: systemClock.now().toISOString() });
  return clone(row);
};

const DRAWING = '<svg xmlns="http://www.w3.org/2000/svg" width="360" height="480"><rect width="360" height="480" fill="#e7e5e4"/><ellipse cx="180" cy="210" rx="90" ry="120" fill="#a8a29e"/><text x="180" y="420" text-anchor="middle" font-family="sans-serif" font-size="18" fill="#44403c">Imagem de demonstração</text></svg>';

export const mockRejectedAttemptsApi: RejectedAttemptsApi = {
  list: async (q) => {
    await delay();
    const day = (r: RejectedAttempt) => r.capturedAt.slice(0, 10);
    const list = rows.filter(
      (r) =>
        (!q.establishmentId || r.establishmentId === q.establishmentId) &&
        (!q.deviceId || r.deviceId === q.deviceId) &&
        (!q.status || q.status.includes(r.status)) &&
        (!q.from || day(r) >= q.from) &&
        (!q.to || day(r) <= q.to),
    );
    return clone(paginate(list, q));
  },
  get: async (id) => {
    await delay();
    return clone(find(id));
  },
  photo: async (id) => {
    await delay();
    if (!find(id).hasPhoto) throw mockFail(410, 'FOTO_APAGADA', 'A foto desta tentativa já foi apagada pelo prazo de guarda');
    return new Blob([DRAWING], { type: 'image/svg+xml' });
  },
  confirm: (id, note) => decide(id, 'fraude_confirmada', note),
  dismiss: (id, note) => decide(id, 'alarme_falso', note),
};

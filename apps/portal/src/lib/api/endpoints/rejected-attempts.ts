/**
 * Tentativas reprovadas na verificação antifraude (apps/api/src/modules/rejected-attempts). Só rh e admin.
 * A foto é biometria: pedida só ao abrir o detalhe (cada pedido é auditado), nunca guardada.
 */
import { qs, type ApiClient } from '../client';
import type { EntityId, Envelope, Paged, RejectedAttempt, RejectedAttemptListQuery } from '../contracts';
import { apiPath } from '../ids';

export const rejectedAttemptsApi = (c: ApiClient) => ({
  list: (q: RejectedAttemptListQuery, signal?: AbortSignal) =>
    c.get<Paged<RejectedAttempt>>(
      `/portal/rejected-attempts${qs({
        establishmentId: q.establishmentId, deviceId: q.deviceId, status: q.status?.join(','), from: q.from, to: q.to, page: q.page, pageSize: q.pageSize,
      })}`,
      signal,
    ),
  get: async (id: EntityId, signal?: AbortSignal) => (await c.get<Envelope<RejectedAttempt>>(apiPath`/portal/rejected-attempts/${id}`, signal)).data,
  /** 410 FOTO_APAGADA · 503 MASTER_KEY_AUSENTE. Abrir com createObjectURL e REVOGAR ao fechar. */
  photo: (id: EntityId, signal?: AbortSignal) => c.blob(apiPath`/portal/rejected-attempts/${id}/photo`, signal),
  /** 409 TENTATIVA_JA_ANALISADA. */
  confirm: async (id: EntityId, note?: string) =>
    (await c.post<Envelope<RejectedAttempt>>(apiPath`/portal/rejected-attempts/${id}/confirm`, note ? { note } : {})).data,
  dismiss: async (id: EntityId, note?: string) =>
    (await c.post<Envelope<RejectedAttempt>>(apiPath`/portal/rejected-attempts/${id}/dismiss`, note ? { note } : {})).data,
});
export type RejectedAttemptsApi = ReturnType<typeof rejectedAttemptsApi>;

/** Contrato HTTP das tentativas reprovadas. Chave e hash da foto nunca saem daqui. */
import { z } from 'zod';
import { civilDate, listMeta, pagination, positiveId } from '../../http/schemas';
import { REJECTED_ATTEMPT_STATUSES } from '../../db/schema';

const status = z.enum(REJECTED_ATTEMPT_STATUSES);

export const listRejectedAttemptsQuery = pagination
  .extend({
    establishmentId: positiveId.optional(),
    deviceId: positiveId.optional(),
    /** Um status ou vários separados por vírgula (a aba "Analisadas" pede os dois pareceres). */
    status: z
      .string()
      .transform((v) => v.split(',').filter((s) => s.length > 0))
      .pipe(z.array(status).min(1))
      .optional(),
    /** Dia da captura no fuso do estabelecimento, inclusivo. */
    from: civilDate.optional(),
    to: civilDate.optional(),
  })
  .refine((q) => !q.from || !q.to || q.from <= q.to, { path: ['to'], message: 'o fim vem depois do início' });

export const decideRejectedAttemptBody = z.strictObject({ note: z.string().trim().max(500).optional() }).nullish();

export const rejectedAttemptDto = z.strictObject({
  id: z.number(),
  establishmentId: z.number(),
  establishmentName: z.string(),
  deviceId: z.number(),
  deviceName: z.string(),
  capturedAt: z.string(),
  receivedAt: z.string(),
  /** Fuso do estabelecimento, para mostrar o horário local. */
  timezone: z.string(),
  livenessScore: z.number().nullable(),
  livenessThreshold: z.number().nullable(),
  status,
  hasPhoto: z.boolean(),
  photoDeletedAt: z.string().nullable(),
  decidedByName: z.string().nullable(),
  decidedAt: z.string().nullable(),
  decisionNote: z.string().nullable(),
});
export type RejectedAttemptDto = z.infer<typeof rejectedAttemptDto>;

export const rejectedAttemptResponse = z.object({ data: rejectedAttemptDto });
export const rejectedAttemptListResponse = z.object({ data: z.array(rejectedAttemptDto), meta: listMeta });

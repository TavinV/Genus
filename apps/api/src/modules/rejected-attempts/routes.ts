/**
 * Tentativas reprovadas, sob /portal. Perfis: rh e admin (gestor, colaborador, contador e
 * super_admin não veem a foto). docs/SPEC-tentativas-reprovadas.md §6.
 */
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { idParams } from '../../http/schemas';
import type { PortalDeps } from '../portal/deps';
import { decideRejectedAttemptBody, listRejectedAttemptsQuery, rejectedAttemptListResponse, rejectedAttemptResponse } from './schemas';
import { RejectedAttemptService } from './service';

const tags = ['Tentativas reprovadas'];

export const rejectedAttemptRoutes: FastifyPluginAsyncZod<PortalDeps> = async (app, deps) => {
  const service = new RejectedAttemptService(deps);
  const staff = app.authorize('rh', 'admin');

  app.get(
    '/rejected-attempts',
    { preHandler: [staff], schema: { tags, summary: 'Lista as tentativas reprovadas na vivacidade (sem a foto)', querystring: listRejectedAttemptsQuery, response: { 200: rejectedAttemptListResponse } } },
    async (req) => service.list(req.ctx!, req.query),
  );
  app.get(
    '/rejected-attempts/:id',
    { preHandler: [staff], schema: { tags, params: idParams, response: { 200: rejectedAttemptResponse } } },
    async (req) => ({ data: await service.get(req.ctx!, req.params.id) }),
  );
  app.get(
    '/rejected-attempts/:id/photo',
    { preHandler: [staff], schema: { tags, summary: 'Foto da tentativa, decifrada em memória (visualização auditada)', params: idParams } },
    async (req, reply) => {
      const photo = await service.photo(req.ctx!, req.params.id, req.log);
      return reply.header('content-type', photo.mime).header('cache-control', 'no-store').header('content-disposition', 'inline').send(photo.data);
    },
  );
  app.post(
    '/rejected-attempts/:id/confirm',
    { preHandler: [staff], schema: { tags, summary: 'Registra o parecer "fraude confirmada"', params: idParams, body: decideRejectedAttemptBody, response: { 200: rejectedAttemptResponse } } },
    async (req) => ({ data: await service.decide(req.ctx!, req.params.id, 'fraude_confirmada', req.body?.note) }),
  );
  app.post(
    '/rejected-attempts/:id/dismiss',
    { preHandler: [staff], schema: { tags, summary: 'Registra o parecer "alarme falso"', params: idParams, body: decideRejectedAttemptBody, response: { 200: rejectedAttemptResponse } } },
    async (req) => ({ data: await service.decide(req.ctx!, req.params.id, 'alarme_falso', req.body?.note) }),
  );
};

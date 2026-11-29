/**
 * Totem web (docs/totem-contrato.md §2): sessões de calibração e eventos do aparelho.
 * Trigger (eventos só aceitam INSERT), índice parcial e GRANT do coletor: migration 0012.
 */
import { sql } from 'drizzle-orm';
import { bigint, check, foreignKey, index, jsonb, real, text, timestamp, unique, uniqueIndex } from 'drizzle-orm/pg-core';
import { devices, establishments, users } from './organization';
import { bytea, id, ref, rh, tenantId } from './rh';

export const CALIBRATION_STATUSES = ['aguardando', 'calculada', 'aplicada', 'descartada', 'falhou'] as const;
export const DEVICE_EVENT_TYPES = ['conexao', 'chave_regenerada', 'ativado', 'desativado', 'calibracao', 'cadastro_facial', 'sincronizacao'] as const;
export const REJECTED_ATTEMPT_STATUSES = ['pendente', 'fraude_confirmada', 'alarme_falso'] as const;

// Uma sessão de calibração do totem. `resultado` guarda só números agregados: nunca imagem nem embedding.
export const calibrationSessions = rh.table(
  'sessoes_calibracao',
  {
    id: id(),
    tenantId: tenantId().notNull(),
    deviceId: ref('aparelho_id').notNull(),
    status: text('status').notNull().default('aguardando'),
    startedById: ref('iniciada_por_id').notNull(),
    startedAt: timestamp('iniciada_em', { withTimezone: true }).notNull().defaultNow(),
    computedAt: timestamp('calculada_em', { withTimezone: true }),
    result: jsonb('resultado'),
    decidedById: ref('decidida_por_id'),
    decidedAt: timestamp('decidida_em', { withTimezone: true }),
    createdAt: timestamp('criado_em', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('atualizado_em', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: 'sessao_calibracao_aparelho_id_fkey', columns: [t.tenantId, t.deviceId], foreignColumns: [devices.tenantId, devices.id] }).onDelete('cascade'),
    foreignKey({ name: 'sessao_calibracao_iniciada_por_id_fkey', columns: [t.tenantId, t.startedById], foreignColumns: [users.tenantId, users.id] }),
    foreignKey({ name: 'sessao_calibracao_decidida_por_id_fkey', columns: [t.tenantId, t.decidedById], foreignColumns: [users.tenantId, users.id] }),
    unique('sessao_calibracao_conta_id_id_key').on(t.tenantId, t.id),
    // no máximo uma sessão em aberto (aguardando ou calculada) por aparelho
    uniqueIndex('uq_sessao_calibracao_aberta').on(t.deviceId).where(sql`status IN ('aguardando','calculada')`),
    index('idx_sessao_calibracao_aparelho').on(t.tenantId, t.deviceId, t.startedAt.desc()),
    check('sessao_calibracao_status', sql`status IN ('aguardando','calculada','aplicada','descartada','falhou')`),
    check('sessao_calibracao_resultado', sql`resultado IS NULL OR jsonb_typeof(resultado) = 'object'`),
  ],
);

// Eventos do aparelho (só INSERT). `descricao` nunca leva dado pessoal.
export const deviceEvents = rh.table(
  'eventos_aparelho',
  {
    id: id(),
    tenantId: tenantId().notNull(),
    deviceId: ref('aparelho_id').notNull(),
    type: text('tipo').notNull(),
    description: text('descricao').notNull(),
    createdAt: timestamp('criado_em', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: 'evento_aparelho_aparelho_id_fkey', columns: [t.tenantId, t.deviceId], foreignColumns: [devices.tenantId, devices.id] }).onDelete('cascade'),
    index('idx_evento_aparelho').on(t.tenantId, t.deviceId, t.createdAt.desc()),
    check('evento_aparelho_tipo', sql`tipo IN ('conexao','chave_regenerada','ativado','desativado','calibracao','cadastro_facial','sincronizacao')`),
  ],
);

// Tentativa reprovada na vivacidade (docs/SPEC-tentativas-reprovadas.md §5). Criada pelo indexador a partir
// dos arquivos que a api do coletor grava. A linha fica mesmo depois de a foto ser apagada pela retenção.
export const rejectedAttempts = rh.table(
  'tentativas_reprovadas',
  {
    id: id(),
    tenantId: tenantId().notNull(),
    establishmentId: ref('estabelecimento_id').notNull(),
    deviceId: ref('aparelho_id').notNull(),
    deviceSequence: bigint('sequencia_aparelho', { mode: 'number' }).notNull(),
    capturedAt: timestamp('capturada_em', { withTimezone: true }).notNull(),
    receivedAt: timestamp('recebida_em', { withTimezone: true }).notNull(),
    livenessScore: real('nota_vivacidade'),
    /** Limiar em vigor na reprovação; NULL só nas fotos gravadas antes de o coletor anotar o valor. */
    livenessThreshold: real('limiar_vivacidade'),
    /** Caminho do arquivo cifrado dentro da pasta de fraudes. Nunca sai na API. */
    photoKey: text('foto_chave').notNull(),
    photoSha256: bytea('foto_sha256').notNull(),
    photoMime: text('foto_mime').notNull(),
    photoSizeBytes: bigint('foto_tamanho_bytes', { mode: 'number' }).notNull(),
    photoDeletedAt: timestamp('foto_apagada_em', { withTimezone: true }),
    status: text('status').notNull().default('pendente'),
    decidedById: ref('decidida_por_id'),
    decidedAt: timestamp('decidida_em', { withTimezone: true }),
    decisionNote: text('nota_decisao'),
    createdAt: timestamp('criado_em', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('atualizado_em', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: 'fk_tentativas_reprovadas_estabelecimento', columns: [t.tenantId, t.establishmentId], foreignColumns: [establishments.tenantId, establishments.id] }),
    // sem cascata: aparelho com tentativas não é excluído
    foreignKey({ name: 'fk_tentativas_reprovadas_aparelho', columns: [t.tenantId, t.deviceId], foreignColumns: [devices.tenantId, devices.id] }),
    foreignKey({ name: 'fk_tentativas_reprovadas_decidida_por', columns: [t.tenantId, t.decidedById], foreignColumns: [users.tenantId, users.id] }),
    unique('uq_tentativas_reprovadas_foto').on(t.tenantId, t.photoKey),
    index('idx_tentativas_reprovadas_lista').on(t.tenantId, t.establishmentId, t.status, t.capturedAt.desc()),
    index('idx_tentativas_reprovadas_aparelho').on(t.tenantId, t.deviceId, t.receivedAt),
    check('ck_tentativas_reprovadas_status', sql`status IN ('pendente','fraude_confirmada','alarme_falso')`),
    check(
      'ck_tentativas_reprovadas_decisao',
      sql`(status = 'pendente') = (decidida_em IS NULL) AND (decidida_em IS NULL) = (decidida_por_id IS NULL) AND (status <> 'pendente' OR nota_decisao IS NULL)`,
    ),
    check('ck_tentativas_reprovadas_foto', sql`octet_length(foto_sha256) = 32 AND foto_tamanho_bytes > 0`),
  ],
);

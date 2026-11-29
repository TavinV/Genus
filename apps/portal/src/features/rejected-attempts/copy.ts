/** Textos das tentativas reprovadas. A tela fala em "tentativa reprovada": reprovação não prova fraude. */
import type { RejectedAttemptStatus } from '@/lib/api/contracts';

export const COPY = {
  title: 'Tentativas reprovadas',
  subtitle: 'Batidas recusadas pela verificação antifraude',
  note: 'Reprovação não prova fraude: pouca luz ou câmera fraca também reprovam. O sistema não sabe quem tentou. O parecer não cria, não edita e não marca nenhuma batida.',
  tabs: { label: 'Situação das tentativas', pendentes: 'Pendentes', analisadas: 'Analisadas', todas: 'Todas' },
  filters: { device: 'Totem', allDevices: 'Todos os totens', from: 'De', to: 'Até', clear: 'Limpar filtros', badPeriod: 'A data final vem antes da inicial.' },
  what: 'as tentativas',
  whatOne: 'a tentativa',
  empty: {
    pendentes: { title: 'Nenhuma tentativa pendente', text: 'Quando a verificação antifraude recusar uma batida, ela aparece aqui.' },
    analisadas: { title: 'Nenhuma tentativa analisada', text: 'As tentativas aparecem aqui depois que o RH registrar o parecer.' },
    todas: { title: 'Nenhuma tentativa reprovada', text: 'Nada foi recusado pela verificação antifraude com estes filtros.' },
  },
  listLabel: 'Lista de tentativas',
  open: 'Ver a foto',
  details: 'Detalhe da tentativa',
  panelHint: 'Cada abertura da foto fica registrada na auditoria.',
  photoAlt: 'Foto capturada pelo totem nesta tentativa',
  photoLoading: 'Abrindo a foto',
  photoDeleted: (when: string) => `A foto foi apagada pelo prazo de guarda (${when}). Os dados da tentativa continuam aqui.`,
  photoRetry: 'Tentar abrir de novo',
  device: 'Totem',
  establishment: 'Estabelecimento',
  capturedAt: 'Horário (local)',
  score: 'Nota de vivacidade',
  threshold: 'Limiar na hora',
  unknown: 'Não registrado',
  scoreHint: 'Quanto maior a nota, mais a imagem pareceu um rosto presente. A recusa também pode vir da cor da imagem (tela), mesmo com nota acima do limiar.',
  decision: 'Parecer',
  noteLabel: 'Observação (opcional)',
  noteHint: 'Não escreva dado de saúde nem CPF.',
  confirm: 'Confirmar fraude',
  dismiss: 'Alarme falso',
  confirmTitle: 'Confirmar fraude?',
  confirmText: 'O parecer não pode ser desfeito. Ele passa a limitar a sugestão de limiar deste totem. Nenhuma batida é alterada.',
  dismissTitle: 'Marcar como alarme falso?',
  dismissText: 'O parecer não pode ser desfeito. Ele conta para sugerir um limiar de vivacidade menor neste totem. Nenhuma batida é alterada.',
  decided: 'Parecer registrado.',
  decidedBy: (name: string, when: string) => `Por ${name} em ${when}`,
} as const;

export const ATTEMPT_STATUS: Record<RejectedAttemptStatus, { label: string; tone: 'warn' | 'danger' | 'neutral' }> = {
  pendente: { label: 'Pendente', tone: 'warn' },
  fraude_confirmada: { label: 'Fraude confirmada', tone: 'danger' },
  alarme_falso: { label: 'Alarme falso', tone: 'neutral' },
};

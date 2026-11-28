/** Formulário de escala (zod v4). Formato HH:mm ↔ minutos é só conversão de formato, sem regra de jornada. */
import { z } from 'zod';
import { CYCLE_TYPES, SCHEDULE_TYPES } from '@/lib/api/contracts';

export const parseHours = (v: string): number | null => {
  const m = /^(\d{1,3}):([0-5]\d)$/.exec(v.trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

export const scheduleSchema = z
  .object({
    establishmentId: z.string().min(1, 'Escolha o estabelecimento.'),
    name: z.string().trim().min(2, 'Informe o nome (pelo menos 2 letras).').max(100, 'O nome pode ter até 100 letras.'),
    type: z.enum(SCHEDULE_TYPES),
    cycleType: z.enum(CYCLE_TYPES),
    cycleDays: z.string(),
    referenceDate: z.string(),
    weeklyHours: z.string().refine((v) => { const m = parseHours(v); return m !== null && m > 0 && m <= 7 * 24 * 60; }, 'Use HH:mm, por exemplo 44:00.'),
  })
  .superRefine((v, ctx) => {
    if (v.cycleType !== 'ciclico') return;
    const n = Number(v.cycleDays);
    if (!Number.isInteger(n) || n < 2 || n > 60) ctx.addIssue({ code: 'custom', path: ['cycleDays'], message: 'Informe de 2 a 60 dias.' });
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v.referenceDate)) ctx.addIssue({ code: 'custom', path: ['referenceDate'], message: 'Informe a data de referência.' });
  });
export type ScheduleForm = z.input<typeof scheduleSchema>;

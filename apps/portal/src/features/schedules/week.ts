/**
 * Montagem dos dias da escala no formulário: um horário padrão vale para todos os dias de trabalho e só o
 * dia diferente guarda horário próprio. Funções puras. A api continua recebendo (e validando) dia a dia.
 */
import type { CycleType, Schedule, ScheduleDay, ScheduleDayInput, ScheduleType } from '@/lib/api/contracts';

export interface Times {
  startTime: string;
  breakStartTime: string;
  breakEndTime: string;
  endTime: string;
}

export interface WeekDraft {
  standard: Times;
  /** Posições marcadas à mão como folga (true) ou trabalho (false). Sem entrada, vale o padrão do tipo. */
  off: Record<number, boolean>;
  /** Posições com horário diferente do padrão. */
  custom: Record<number, Times>;
}

export interface Pattern {
  type: ScheduleType;
  cycleType: CycleType;
}

export const blankTimes = (): Times => ({ startTime: '', breakStartTime: '', breakEndTime: '', endTime: '' });
export const emptyWeek = (): WeekDraft => ({ standard: blankTimes(), off: {}, custom: {} });

/** Folgas sugeridas pelo tipo. É só o preenchimento inicial: o RH muda qualquer dia. */
export function defaultDayOff({ type, cycleType }: Pattern, position: number): boolean {
  // 12x36 cíclica: um dia trabalha, o outro folga.
  if (cycleType === 'ciclico') return type === '12x36' ? position % 2 === 1 : type === '5x2' ? position % 7 >= 5 : type === '6x1' ? position % 7 === 6 : false;
  // Semanal: 0 = domingo ... 6 = sábado.
  return type === '6x1' ? position === 0 : position === 0 || position === 6;
}

export const isDayOff = (week: WeekDraft, pattern: Pattern, position: number): boolean => week.off[position] ?? defaultDayOff(pattern, position);

export const timesOf = (week: WeekDraft, position: number): Times => week.custom[position] ?? week.standard;

const WEEKDAYS = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];

export const dayName = (cycleType: string, position: number): string =>
  cycleType === 'semanal' ? (WEEKDAYS[position] ?? `Dia ${position + 1}`) : `Dia ${position + 1}`;

/** Ordem de exibição: a semana começa na segunda; o ciclo segue as posições. */
export const positionsOf = (cycleType: CycleType, count: number): number[] =>
  cycleType === 'semanal' ? [1, 2, 3, 4, 5, 6, 0] : Array.from({ length: count }, (_, p) => p);

const toMinutes = (t: string): number => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const span = (from: string, to: string): number => (toMinutes(to) - toMinutes(from) + 1440) % 1440;

/** Saída igual ou anterior à entrada é no dia seguinte (mesma leitura da api). */
export const crossesMidnight = (t: Times): boolean => !!t.startTime && !!t.endTime && t.endTime <= t.startTime;

/** Minutos trabalhados no horário, ou null enquanto faltar preencher. */
export function workedMinutes(t: Times): number | null {
  if (!t.startTime || !t.endTime || !!t.breakStartTime !== !!t.breakEndTime) return null;
  const total = span(t.startTime, t.endTime) || 1440;
  return total - (t.breakStartTime ? span(t.breakStartTime, t.breakEndTime) : 0);
}

/**
 * Carga semanal que os horários somam. No ciclo é a média (soma do ciclo × 7 ÷ dias do ciclo).
 * null enquanto algum dia de trabalho estiver incompleto ou não houver o que somar.
 */
export function weeklyMinutesOf(week: WeekDraft, pattern: Pattern, count: number): number | null {
  if (count === 0) return null;
  let sum = 0;
  for (let p = 0; p < count; p++) {
    if (isDayOff(week, pattern, p)) continue;
    const minutes = workedMinutes(timesOf(week, p));
    if (minutes === null) return null;
    sum += minutes;
  }
  const weekly = pattern.cycleType === 'semanal' ? sum : Math.round((sum * 7) / count);
  return weekly > 0 ? weekly : null;
}

const sameTimes = (a: Times, b: Times): boolean =>
  a.startTime === b.startTime && a.endTime === b.endTime && a.breakStartTime === b.breakStartTime && a.breakEndTime === b.breakEndTime;

const timesOfDay = (d: ScheduleDay): Times => ({
  startTime: d.startTime ?? '', breakStartTime: d.breakStartTime ?? '', breakEndTime: d.breakEndTime ?? '', endTime: d.endTime ?? '',
});

/** Escala salva → rascunho: o horário mais repetido vira o padrão. Dia sem linha é folga (como na api). */
export function weekOf(schedule: Schedule): WeekDraft {
  const count = schedule.cycleType === 'ciclico' ? (schedule.cycleDays ?? 0) : 7;
  const order = positionsOf(schedule.cycleType === 'ciclico' ? 'ciclico' : 'semanal', count);
  const working = order.flatMap((p) => {
    const day = schedule.days.find((d) => d.position === p);
    return day && !day.isDayOff ? [{ position: p, times: timesOfDay(day) }] : [];
  });
  let standard = blankTimes();
  let best = 0;
  for (const { times } of working) {
    const repeats = working.filter((w) => sameTimes(w.times, times)).length;
    if (repeats > best) [standard, best] = [times, repeats];
  }
  return {
    standard,
    off: Object.fromEntries(order.map((p) => [p, !working.some((w) => w.position === p)])),
    custom: Object.fromEntries(working.filter((w) => !sameTimes(w.times, standard)).map((w) => [w.position, w.times])),
  };
}

/** Dias de entrada para a api; devolve a mensagem do primeiro problema (a api valida de novo). */
export function buildDays(week: WeekDraft, pattern: Pattern, count: number): { days: ScheduleDayInput[] } | { error: string } {
  const days: ScheduleDayInput[] = [];
  for (let p = 0; p < count; p++) {
    if (isDayOff(week, pattern, p)) {
      days.push({ position: p, isDayOff: true });
      continue;
    }
    const t = timesOf(week, p);
    const where = week.custom[p] ? dayName(pattern.cycleType, p) : 'Horário padrão';
    if (!t.startTime || !t.endTime) return { error: `${where}: informe entrada e saída, ou marque o dia como folga.` };
    if (!!t.breakStartTime !== !!t.breakEndTime) return { error: `${where}: o intervalo precisa de início e fim.` };
    days.push({
      position: p, isDayOff: false, startTime: t.startTime, endTime: t.endTime,
      breakStartTime: t.breakStartTime || null, breakEndTime: t.breakEndTime || null, crossesMidnight: crossesMidnight(t),
    });
  }
  return { days };
}

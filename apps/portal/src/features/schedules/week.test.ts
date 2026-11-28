import { describe, expect, it } from 'vitest';
import type { Schedule, ScheduleDay } from '@/lib/api/contracts';
import { buildDays, defaultDayOff, emptyWeek, weeklyMinutesOf, weekOf, workedMinutes, type Times, type WeekDraft } from './week';

const times = (startTime: string, endTime: string, breakStartTime = '', breakEndTime = ''): Times => ({ startTime, endTime, breakStartTime, breakEndTime });
const standard = (t: Times): WeekDraft => ({ ...emptyWeek(), standard: t });
const off = (position: number): ScheduleDay => ({ position, isDayOff: true, startTime: null, endTime: null, breakStartTime: null, breakEndTime: null, crossesMidnight: false });
const work = (position: number, startTime: string, endTime: string): ScheduleDay => ({ ...off(position), isDayOff: false, startTime, endTime });

describe('folgas sugeridas pelo tipo', () => {
  it.each([
    ['5x2', 'semanal', 7, [0, 6]],
    ['6x1', 'semanal', 7, [0]],
    ['livre', 'semanal', 7, [0, 6]],
    ['12x36', 'ciclico', 2, [1]],
    ['5x2', 'ciclico', 7, [5, 6]],
    ['6x1', 'ciclico', 7, [6]],
    ['livre', 'ciclico', 4, []],
  ] as const)('%s %s', (type, cycleType, count, expected) => {
    expect(Array.from({ length: count }, (_, p) => p).filter((p) => defaultDayOff({ type, cycleType }, p))).toEqual(expected);
  });
});

describe('minutos e carga semanal', () => {
  it.each([
    [times('08:00', '17:48', '12:00', '13:00'), 528],
    [times('19:00', '07:00', '00:00', '01:00'), 660],
    [times('07:00', '07:00'), 1440],
    [times('08:00', ''), null],
    [times('08:00', '17:00', '12:00'), null],
  ])('%o', (t, minutes) => expect(workedMinutes(t)).toBe(minutes));

  it('semanal soma a semana; ciclo faz a média por semana', () => {
    expect(weeklyMinutesOf(standard(times('08:00', '17:48', '12:00', '13:00')), { type: '5x2', cycleType: 'semanal' }, 7)).toBe(2640);
    expect(weeklyMinutesOf(standard(times('07:00', '19:00')), { type: '12x36', cycleType: 'ciclico' }, 2)).toBe(2520);
    expect(weeklyMinutesOf(emptyWeek(), { type: '5x2', cycleType: 'semanal' }, 7)).toBeNull();
  });
});

describe('escala salva vira rascunho', () => {
  const schedule: Schedule = {
    id: '9', establishmentId: '1', name: 'X', type: '5x2', cycleType: 'semanal', cycleDays: null, referenceDate: null, weeklyMinutes: 2400, isActive: true, warnings: [],
    // domingo sem linha = folga; sexta sai mais cedo
    days: [work(1, '08:00', '17:00'), work(2, '08:00', '17:00'), work(3, '08:00', '17:00'), work(4, '08:00', '17:00'), work(5, '08:00', '16:00'), off(6)],
  };

  it('o horário mais repetido é o padrão e só o diferente fica à parte', () => {
    const week = weekOf(schedule);
    expect(week.standard).toEqual(times('08:00', '17:00'));
    expect(Object.keys(week.custom)).toEqual(['5']);
    expect(week.off).toMatchObject({ 0: true, 1: false, 6: true });
  });

  it('volta para os mesmos dias', () => {
    const built = buildDays(weekOf(schedule), { type: '5x2', cycleType: 'semanal' }, 7);
    expect(built).toMatchObject({ days: [{ position: 0, isDayOff: true }, { startTime: '08:00' }, {}, {}, {}, { position: 5, endTime: '16:00' }, { isDayOff: true }] });
  });
});

describe('dias para a api', () => {
  const weekly = { type: '5x2', cycleType: 'semanal' } as const;

  it('aponta o horário padrão ou o dia que está incompleto', () => {
    expect(buildDays(emptyWeek(), weekly, 7)).toEqual({ error: 'Horário padrão: informe entrada e saída, ou marque o dia como folga.' });
    const week = { ...standard(times('08:00', '17:00')), custom: { 5: times('08:00', '16:00', '12:00') } };
    expect(buildDays(week, weekly, 7)).toEqual({ error: 'Sexta: o intervalo precisa de início e fim.' });
  });

  it('saída antes da entrada vira a meia-noite', () => {
    const built = buildDays(standard(times('22:00', '06:00')), weekly, 7);
    expect('days' in built && built.days[1]).toMatchObject({ crossesMidnight: true });
  });
});

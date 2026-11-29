/**
 * Dias com escala que ainda não têm apuração feita depois do encerramento: o
 * `close-days` os calcula, e o fechamento da competência não aceita nenhum. Os
 * colaboradores precisam ser todos da conta `tenantId`.
 */
import { and, between, eq, inArray } from 'drizzle-orm';
import type { Executor } from '../../db/executor';
import { dailyTimesheets } from '../../db/schema';
import type { EmployeeRecord } from '../employees/lookup';
import type { CivilDate } from '../rules-common/rules/civil-time';
import { timezoneForUf } from '../rules-common/rules/timezone';
import { isEmployedOn } from './employee-records';
import { dayEndsAt, loadScheduleResolver } from './schedule-window';

export interface UncalculatedDay {
  emp: EmployeeRecord;
  date: CivilDate;
  /** `false` = a janela do dia ainda não terminou em `now`. */
  hasEnded: boolean;
}

export interface UncalculatedDaysQuery {
  employees: EmployeeRecord[];
  /** Intervalo que contém todas as datas de `datesFor`. */
  from: CivilDate;
  to: CivilDate;
  /** Datas a conferir de cada colaborador, em ordem crescente. */
  datesFor: (timezone: string) => readonly CivilDate[];
  now: Date;
}

export async function findUncalculatedDays(ex: Executor, tenantId: number, q: UncalculatedDaysQuery): Promise<UncalculatedDay[]> {
  if (q.employees.length === 0) return [];
  const ids = q.employees.map((e) => e.id);
  const resolve = await loadScheduleResolver(ex, tenantId, ids, q.from, q.to);
  const calculated = await ex
    .select({ employeeId: dailyTimesheets.employeeId, date: dailyTimesheets.date, calculatedAt: dailyTimesheets.calculatedAt })
    .from(dailyTimesheets)
    .where(and(eq(dailyTimesheets.tenantId, tenantId), inArray(dailyTimesheets.employeeId, ids), between(dailyTimesheets.date, q.from, q.to)));
  const calculatedAt = new Map(calculated.map((r) => [`${r.employeeId}:${r.date}`, r.calculatedAt.getTime()]));

  const out: UncalculatedDay[] = [];
  for (const emp of q.employees) {
    const tz = timezoneForUf(emp.uf);
    for (const date of q.datesFor(tz)) {
      const schedule = resolve(emp.id, date);
      if (!schedule || !isEmployedOn(emp, date)) continue;
      const endsAt = dayEndsAt(date, schedule, tz).getTime();
      const done = calculatedAt.get(`${emp.id}:${date}`);
      if (done !== undefined && done >= endsAt) continue;
      out.push({ emp, date, hasEnded: q.now.getTime() >= endsAt });
    }
  }
  return out;
}

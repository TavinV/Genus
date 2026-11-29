/**
 * Apuração automática (G4): o que a fila `day-recalculation` manda fazer.
 *
 * - `recalculate-day` (uma batida ganhou NSR): lê o registro no arp pela chave,
 *   acha o colaborador pelo CPF e recalcula o dia anterior, o dia e o seguinte
 *   (até hoje), porque a batida pode pertencer a uma jornada que virou o dia.
 * - `close-days` (de hora em hora): falta e fim de dia não geram batida. Nos
 *   últimos 3 dias, recalcula quem tem escala e cujo dia, já encerrado, não
 *   existe ou foi calculado antes de encerrar.
 *
 * Roda sem sessão: o `tenantId` vem do job (gravado pelo rep-core) ou da lista de
 * contas, e toda consulta filtra por ele. Período fechado, CPF sem cadastro e
 * falta de escala concluem o job; erro de banco ou de parâmetro sobe, para a fila
 * tentar de novo. Log só com ids: nunca CPF nem nome.
 */
import type { Clock, Logger } from '@genus/shared';
import { and, asc, eq, gte, inArray, isNull, lte, or, type SQL } from 'drizzle-orm';
import type { ArpPunchKey, ArpPunchLookup, ArpPunchReader } from '../../arp/punch-reader';
import type { Database } from '../../db/client';
import { employees, employeeSchedules, tenants } from '../../db/schema';
import { findEmployeeByCpf } from '../employees/lookup';
import { addDays, type CivilDate } from '../rules-common/rules/civil-time';
import { timezoneForUf, toCivilDate } from '../rules-common/rules/timezone';
import type { DayPostingHook } from '../time-bank/posting-hook';
import { describeError } from './describe-error';
import { isEmployedOn, listEmployeeRecords } from './employee-records';
import { TimesheetService } from './service';
import { findUncalculatedDays } from './uncalculated-days';

/** Quantos dias para trás o `close-days` confere. */
export const CLOSE_DAYS_LOOKBACK = 3;
const EMPLOYEE_BATCH = 500;

export interface AutoRecalculationDeps {
  db: Database;
  clock: Clock;
  arp: ArpPunchReader & ArpPunchLookup;
  logger: Logger;
  posting?: DayPostingHook | undefined;
}

export interface CloseDaysResult {
  recalculated: number;
  skipped: number;
}

export class CloseDaysError extends Error {
  override readonly name = 'CloseDaysError';
  constructor(readonly failed: number) {
    super(`close-days: ${failed} dia(s) não puderam ser calculados`);
  }
}

/** Os dias antes de hoje (no fuso do estabelecimento) que o `close-days` confere, do mais antigo ao mais novo. */
const lastDays = (now: Date) => (tz: string): CivilDate[] => {
  const today = toCivilDate(now, tz);
  return Array.from({ length: CLOSE_DAYS_LOOKBACK }, (_, i) => addDays(today, i - CLOSE_DAYS_LOOKBACK));
};

export class AutoRecalculationService {
  private readonly timesheets: TimesheetService;

  constructor(private readonly d: AutoRecalculationDeps) {
    this.timesheets = new TimesheetService(d);
  }

  async recalculateForPunch(key: ArpPunchKey): Promise<void> {
    const ids = { tenantId: key.tenantId, establishmentId: key.establishmentId, nsr: key.nsr };
    const punch = await this.d.arp.findPunch(key);
    if (!punch) {
      this.d.logger.warn({ event: 'day_recalculation_record_not_found', ...ids }, 'apuração: registro não encontrado no arp');
      return;
    }
    const emp = await findEmployeeByCpf(this.d.db, key.tenantId, punch.cpf);
    if (!emp) {
      this.d.logger.warn({ event: 'day_recalculation_employee_not_found', ...ids }, 'apuração: batida sem colaborador cadastrado');
      return;
    }
    const tz = timezoneForUf(emp.uf);
    const date = toCivilDate(punch.markedAt, tz);
    const today = toCivilDate(this.d.clock.now(), tz);
    // Os vizinhos fora do contrato não são calculados (não viram falta antes da admissão).
    const dates = [addDays(date, -1), date, addDays(date, 1)].filter((day) => day <= today && (day === date || isEmployedOn(emp, day)));
    for (const day of dates) {
      const outcome = await this.timesheets.recalculateDay(emp, day);
      if (outcome !== 'recalculado') {
        this.d.logger.info({ event: 'day_recalculation_skipped', ...ids, employeeId: emp.id, date: day, reason: outcome }, 'apuração: dia não recalculado');
      }
    }
  }

  async closeDays(): Promise<CloseDaysResult> {
    const result: CloseDaysResult = { recalculated: 0, skipped: 0 };
    let failed = 0;
    // Processo de infraestrutura: percorre as contas e, em cada uma, filtra por `conta_id`.
    const accounts = await this.d.db.select({ id: tenants.id }).from(tenants).orderBy(asc(tenants.id));
    for (const account of accounts) failed += await this.closeTenantDays(account.id, result);
    this.d.logger.info({ event: 'close_days_round', ...result, failed }, 'apuração: encerramento de dias concluído');
    if (failed > 0) throw new CloseDaysError(failed);
    return result;
  }

  /** Devolve quantos dias falharam; um colaborador com erro não segura os outros. */
  private async closeTenantDays(tenantId: number, result: CloseDaysResult): Promise<number> {
    const now = this.d.clock.now();
    // Folga para o fuso: o "hoje" local nunca passa do UTC e fica no máximo um dia atrás.
    const utcToday = toCivilDate(now, 'UTC');
    const from = addDays(utcToday, -(CLOSE_DAYS_LOOKBACK + 1));
    const withSchedule = this.d.db
      .select({ id: employeeSchedules.employeeId })
      .from(employeeSchedules)
      .where(
        and(
          eq(employeeSchedules.tenantId, tenantId),
          lte(employeeSchedules.validFrom, utcToday),
          or(isNull(employeeSchedules.validTo), gte(employeeSchedules.validTo, from)),
        ),
      );
    const candidates = await listEmployeeRecords(this.d.db, [
      eq(employees.tenantId, tenantId),
      inArray(employees.id, withSchedule),
      lte(employees.admissionDate, utcToday),
      or(isNull(employees.terminationDate), gte(employees.terminationDate, from)) as SQL,
    ]);

    let failed = 0;
    for (let i = 0; i < candidates.length; i += EMPLOYEE_BATCH) {
      const batch = candidates.slice(i, i + EMPLOYEE_BATCH);
      const pending = await findUncalculatedDays(this.d.db, tenantId, { employees: batch, from, to: utcToday, datesFor: lastDays(now), now });
      for (const { emp, date } of pending.filter((day) => day.hasEnded)) {
        try {
          const outcome = await this.timesheets.recalculateDay(emp, date);
          if (outcome === 'recalculado') result.recalculated += 1;
          else result.skipped += 1;
        } catch (err) {
          failed += 1;
          this.d.logger.warn(
            { event: 'close_days_employee_failed', tenantId, employeeId: emp.id, date, err: describeError(err) },
            'apuração: falha ao encerrar o dia',
          );
        }
      }
    }
    return failed;
  }
}

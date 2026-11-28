'use client';
/**
 * Criar, duplicar e editar escala (rh). Tipo e ciclo só na criação. Os avisos de jornada NUNCA bloqueiam o
 * salvamento (RN06, art. 74): quem decide é a api, que devolve os avisos junto com a escala salva.
 * A carga semanal vem somada dos horários, só como sugestão: o RH pode escrever outra.
 */
import { useEffect, useState } from 'react';
import { Controller } from 'react-hook-form';
import { Button } from '@/components/ui/Button';
import { DateInput, SelectField, TextInput } from '@/components/ui/Fields';
import { notify } from '@/components/ui/notify';
import { SidePanel } from '@/components/ui/SidePanel';
import { applyApiErrors, useZodForm } from '@/components/ui/useZodForm';
import { CYCLE_TYPES, SCHEDULE_TYPES, type Schedule } from '@/lib/api/contracts';
import { asApiError } from '@/lib/api/errors';
import { formatMinutes } from '@/lib/format';
import { CYCLE_TYPE, SCHEDULE_TYPE } from '@/lib/labels';
import { useSession } from '@/lib/session';
import { COPY } from './copy';
import { useCreateSchedule, useUpdateSchedule } from './hooks';
import { ScheduleDaysEditor } from './ScheduleDaysEditor';
import { parseHours, scheduleSchema } from './schemas';
import { buildDays, emptyWeek, weeklyMinutesOf, weekOf, type Pattern, type WeekDraft } from './week';

const FORM_ID = 'schedule-form';

export function ScheduleFormPanel({ open, onOpenChange, schedule, source = null }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Escala em edição. */
  schedule: Schedule | null;
  /** Escala usada como ponto de partida de uma nova (duplicar). */
  source?: Schedule | null;
}) {
  const [pending, setPending] = useState(false);
  const editing = schedule !== null;
  return (
    <SidePanel
      open={open}
      onOpenChange={(o) => { if (!pending) onOpenChange(o); }}
      title={editing ? 'Editar escala' : source ? COPY.duplicateSchedule : COPY.newSchedule}
      description={COPY.warningsNote}
      width="lg"
      footer={(
        <>
          <Button variant="secondary" disabled={pending} onClick={() => onOpenChange(false)}>Cancelar</Button>
          <Button type="submit" form={FORM_ID} loading={pending}>Salvar</Button>
        </>
      )}
    >
      {open && <ScheduleForm key={schedule?.id ?? (source ? `copy-${source.id}` : 'new')} schedule={schedule} source={source} onPending={setPending} onDone={() => onOpenChange(false)} />}
    </SidePanel>
  );
}

const patternOf = (s: Schedule): Pattern => ({ type: s.type as Pattern['type'], cycleType: s.cycleType as Pattern['cycleType'] });

function ScheduleForm({ schedule, source, onPending, onDone }: { schedule: Schedule | null; source: Schedule | null; onPending: (v: boolean) => void; onDone: () => void }) {
  const { establishment, establishments } = useSession();
  const concrete = establishments.filter((e) => e.id !== '');
  const editing = schedule !== null;
  const initial = schedule ?? source;
  const form = useZodForm(scheduleSchema, {
    establishmentId: initial?.establishmentId ?? (establishment.id || concrete[0]?.id || ''),
    name: schedule?.name ?? (source ? `${source.name} (cópia)`.slice(0, 100) : ''),
    type: (initial?.type as (typeof SCHEDULE_TYPES)[number] | undefined) ?? '5x2',
    cycleType: (initial?.cycleType as (typeof CYCLE_TYPES)[number] | undefined) ?? 'semanal',
    cycleDays: initial?.cycleDays ? String(initial.cycleDays) : '',
    referenceDate: initial?.referenceDate ?? '',
    weeklyHours: initial ? formatMinutes(initial.weeklyMinutes) : '',
  });
  const [week, setWeek] = useState<WeekDraft>(() => (initial ? weekOf(initial) : emptyWeek()));
  /** A carga acompanha os horários até o RH escrever outra (ou já ter salvo uma diferente da soma). */
  const [autoWeekly, setAutoWeekly] = useState(
    () => !initial || weeklyMinutesOf(weekOf(initial), patternOf(initial), initial.cycleDays ?? 7) === initial.weeklyMinutes,
  );
  const [daysError, setDaysError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const create = useCreateSchedule();
  const update = useUpdateSchedule();
  const { errors } = form.formState;

  const type = form.watch('type');
  const cycleType = form.watch('cycleType');
  const cycleDaysRaw = form.watch('cycleDays');
  const weeklyHours = form.watch('weeklyHours');
  const count = cycleType === 'semanal' ? 7 : Math.min(60, Math.max(0, Number.parseInt(cycleDaysRaw, 10) || 0));
  const pattern: Pattern = { type, cycleType };
  const computed = weeklyMinutesOf(week, pattern, count);

  const { setValue } = form;
  const { isSubmitted } = form.formState;
  useEffect(() => {
    if (autoWeekly && computed !== null) setValue('weeklyHours', formatMinutes(computed), { shouldValidate: isSubmitted });
  }, [autoWeekly, computed, isSubmitted, setValue]);

  const changeWeek = (next: (current: WeekDraft) => WeekDraft) => {
    setDaysError(null);
    setWeek(next);
  };
  /** Troca de ciclo muda o sentido das posições: recomeça folgas e horários diferentes, mantém o padrão. */
  const restartDays = () => changeWeek((w) => ({ ...w, off: {}, custom: {} }));
  /** O tipo sugere o ciclo e as folgas; o horário padrão digitado continua. */
  const onTypeChange = (next: Pattern['type']) => {
    const nextCycle = next === '12x36' ? 'ciclico' : next === 'livre' ? cycleType : 'semanal';
    if (next === '12x36' && !cycleDaysRaw) setValue('cycleDays', '2');
    if (nextCycle === cycleType) {
      changeWeek((w) => ({ ...w, off: {} }));
      return;
    }
    setValue('cycleType', nextCycle);
    restartDays();
  };

  const showDaysError = () => {
    const built = buildDays(week, pattern, count);
    setDaysError('error' in built ? built.error : null);
  };

  const submit = form.handleSubmit(async (v) => {
    setFormError(null);
    const built = buildDays(week, pattern, count);
    if ('error' in built) {
      setDaysError(built.error);
      return;
    }
    setDaysError(null);
    const weeklyMinutes = parseHours(v.weeklyHours) ?? 0;
    onPending(true);
    try {
      const saved = schedule
        ? await update.mutateAsync({ id: schedule.id, body: { name: v.name, weeklyMinutes, days: built.days } })
        : await create.mutateAsync({
          establishmentId: v.establishmentId, name: v.name, type: v.type, cycleType: v.cycleType,
          ...(v.cycleType === 'ciclico' ? { cycleDays: Number(v.cycleDays), referenceDate: v.referenceDate } : {}),
          weeklyMinutes, days: built.days,
        });
      // Avisos não impedem nada: a escala já foi salva; só informamos.
      notify.success('Escala salva', saved.warnings.length > 0 ? `Há ${saved.warnings.length} aviso(s) de jornada. Eles só sinalizam.` : undefined);
      onDone();
    } catch (e) {
      const err = asApiError(e);
      setFormError(applyApiErrors(form, err));
      if (err.fields.some((f) => f.path.startsWith('days'))) setDaysError(err.fields.find((f) => f.path.startsWith('days'))?.message ?? null);
    } finally {
      onPending(false);
    }
  }, showDaysError);

  return (
    <form id={FORM_ID} noValidate onSubmit={(e) => void submit(e)} className="flex flex-col gap-4">
      {!editing && (
        <Controller control={form.control} name="establishmentId" render={({ field }) => (
          <SelectField label="Estabelecimento" required value={field.value} onValueChange={field.onChange} options={concrete.map((e) => ({ value: e.id, label: e.name }))} error={errors.establishmentId?.message} />
        )} />
      )}
      <TextInput label="Nome da escala" required autoComplete="off" error={errors.name?.message} {...form.register('name')} />
      {editing ? (
        <>
          <TextInput label="Tipo" readOnly value={SCHEDULE_TYPE[schedule.type as keyof typeof SCHEDULE_TYPE]?.label ?? schedule.type} hint={COPY.readOnlyTypeHint} />
          <TextInput label="Ciclo" readOnly value={`${CYCLE_TYPE[schedule.cycleType as keyof typeof CYCLE_TYPE]?.label ?? schedule.cycleType}${schedule.cycleDays ? ` · ${schedule.cycleDays} dias` : ''}`} />
        </>
      ) : (
        <>
          <Controller control={form.control} name="type" render={({ field }) => (
            <SelectField label="Tipo" required value={field.value} onValueChange={(next) => { field.onChange(next); onTypeChange(next as Pattern['type']); }} options={SCHEDULE_TYPES.map((t) => ({ value: t, label: SCHEDULE_TYPE[t].label }))} error={errors.type?.message} />
          )} />
          <Controller control={form.control} name="cycleType" render={({ field }) => (
            <SelectField label="Ciclo" required value={field.value} onValueChange={(next) => { field.onChange(next); restartDays(); }} options={CYCLE_TYPES.map((t) => ({ value: t, label: CYCLE_TYPE[t].label }))} error={errors.cycleType?.message} />
          )} />
          {cycleType === 'ciclico' && (
            <>
              <TextInput label="Dias do ciclo" required inputMode="numeric" hint="De 2 a 60." error={errors.cycleDays?.message} {...form.register('cycleDays')} />
              <DateInput label="Data de referência" required hint="Dia em que o ciclo começa na posição 1." error={errors.referenceDate?.message} {...form.register('referenceDate')} />
            </>
          )}
        </>
      )}

      <ScheduleDaysEditor week={week} pattern={pattern} count={count} onChange={changeWeek} error={daysError} />

      <div className="flex flex-col items-start gap-2">
        <div className="w-full">
          <TextInput
            label="Carga semanal (HH:mm)"
            required
            placeholder="44:00"
            autoComplete="off"
            hint={cycleType === 'ciclico' ? COPY.weeklyCycleHint : COPY.weeklyHint}
            error={errors.weeklyHours?.message}
            {...form.register('weeklyHours', { onChange: () => setAutoWeekly(false) })}
          />
        </div>
        {!autoWeekly && computed !== null && parseHours(weeklyHours) !== computed && (
          <Button variant="secondary" size="sm" onClick={() => { setAutoWeekly(true); setValue('weeklyHours', formatMinutes(computed), { shouldValidate: isSubmitted }); }}>
            Usar a soma dos horários: {formatMinutes(computed)}
          </Button>
        )}
      </div>
      {formError && <p role="alert" className="m-0 rounded-md border border-danger-line bg-danger-bg px-3 py-2 text-sm text-danger">{formError}</p>}
    </form>
  );
}

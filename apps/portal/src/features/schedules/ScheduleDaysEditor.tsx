'use client';
/**
 * Dias da escala: (1) um horário padrão, (2) quais dias se trabalha, (3) só o dia diferente ganha horário
 * próprio. Mudar o padrão muda na hora todos os dias que o seguem.
 */
import { Button } from '@/components/ui/Button';
import { TimeInput } from '@/components/ui/Fields';
import type { CycleType } from '@/lib/api/contracts';
import { cn } from '@/lib/utils';
import { crossesMidnight, dayName, isDayOff, positionsOf, timesOf, type Pattern, type Times, type WeekDraft } from './week';

const FIELDS: { key: keyof Times; label: string }[] = [
  { key: 'startTime', label: 'Entrada' },
  { key: 'breakStartTime', label: 'Início do intervalo' },
  { key: 'breakEndTime', label: 'Fim do intervalo' },
  { key: 'endTime', label: 'Saída' },
];

function TimeRow({ times, suffix, onChange }: { times: Times; suffix: string; onChange: (change: Partial<Times>) => void }) {
  return (
    <div className="flex flex-col gap-2">
      <div className="grid grid-cols-2 items-end gap-3 sm:grid-cols-4">
        {FIELDS.map((f) => (
          <TimeInput key={f.key} label={f.label} aria-label={`${f.label} ${suffix}`} value={times[f.key]} onChange={(e) => onChange({ [f.key]: e.target.value })} />
        ))}
      </div>
      {crossesMidnight(times) && <p className="m-0 text-xs text-muted">A saída é no dia seguinte (vira a meia-noite).</p>}
    </div>
  );
}

const summary = (t: Times): string => {
  if (!t.startTime || !t.endTime) return 'Sem horário ainda';
  const pause = t.breakStartTime && t.breakEndTime ? ` · intervalo ${t.breakStartTime} às ${t.breakEndTime}` : '';
  return `${t.startTime} às ${t.endTime}${pause}${crossesMidnight(t) ? ' · vira a meia-noite' : ''}`;
};

export function ScheduleDaysEditor({ week, pattern, count, onChange, error }: {
  week: WeekDraft;
  pattern: Pattern;
  count: number;
  onChange: (next: (current: WeekDraft) => WeekDraft) => void;
  error: string | null;
}) {
  const cycleType: CycleType = pattern.cycleType;
  const positions = positionsOf(cycleType, count);

  const setStandard = (change: Partial<Times>) => onChange((w) => ({ ...w, standard: { ...w.standard, ...change } }));
  const setCustom = (p: number, change: Partial<Times>) => onChange((w) => ({ ...w, custom: { ...w.custom, [p]: { ...timesOf(w, p), ...change } } }));
  const toggle = (p: number) => onChange((w) => ({ ...w, off: { ...w.off, [p]: !isDayOff(w, pattern, p) } }));
  const reset = (p: number) => onChange((w) => {
    const custom = { ...w.custom };
    delete custom[p];
    return { ...w, custom };
  });
  const useEverywhere = (p: number) => onChange((w) => ({ ...w, standard: { ...timesOf(w, p) }, custom: {} }));

  if (count === 0) return <p className="m-0 text-sm text-muted">Informe os dias do ciclo para montar a escala.</p>;

  return (
    <div className="flex flex-col gap-4">
      <fieldset className="m-0 flex flex-col gap-3 rounded-card border border-line p-3">
        <legend className="px-1 text-sm font-semibold">Horário padrão</legend>
        <p className="m-0 text-xs text-muted">Preencha uma vez: vale para todos os dias de trabalho. Deixe o intervalo vazio se não houver.</p>
        <TimeRow times={week.standard} suffix="padrão" onChange={setStandard} />
      </fieldset>

      <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
        <legend className="mb-1 text-sm font-semibold">Dias de trabalho</legend>
        <div className="flex flex-wrap gap-2">
          {positions.map((p) => {
            const works = !isDayOff(week, pattern, p);
            const name = dayName(cycleType, p);
            return (
              <button
                key={p}
                type="button"
                aria-pressed={works}
                aria-label={name}
                onClick={() => toggle(p)}
                className={cn(
                  'h-10 min-w-12 cursor-pointer rounded-full border px-3 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand',
                  works ? 'border-brand bg-brand text-white' : 'border-line-strong bg-white text-muted hover:bg-surface',
                )}
              >
                {cycleType === 'semanal' ? name.slice(0, 3) : p + 1}
              </button>
            );
          })}
        </div>
        <p className="m-0 text-xs text-muted">Dia marcado é de trabalho; desmarcado é folga.</p>
      </fieldset>

      <ul aria-label="Horário de cada dia" className="m-0 flex list-none flex-col gap-0 rounded-card border border-line p-0">
        {positions.map((p) => {
          const name = dayName(cycleType, p);
          const off = isDayOff(week, pattern, p);
          const custom = week.custom[p];
          return (
            <li key={p} aria-label={name} className="flex flex-col gap-3 border-b border-line-soft px-3 py-2 last:border-b-0">
              <div className="flex min-h-8 flex-wrap items-center justify-between gap-x-3 gap-y-1">
                <span className="w-20 text-sm font-semibold">{name}</span>
                <span className="flex-1 text-sm tabular-nums">
                  {off ? <span className="text-muted">Folga</span> : custom ? <span className="font-medium">Horário diferente</span> : summary(week.standard)}
                </span>
                {!off && !custom && (
                  <Button variant="ghost" size="sm" aria-label={`Mudar horário de ${name}`} onClick={() => setCustom(p, {})}>Mudar horário</Button>
                )}
              </div>
              {!off && custom && (
                <div className="flex flex-col gap-2 pb-1">
                  <TimeRow times={custom} suffix={`de ${name}`} onChange={(c) => setCustom(p, c)} />
                  <div className="flex flex-wrap justify-end gap-2">
                    <Button variant="ghost" size="sm" aria-label={`Voltar ao padrão em ${name}`} onClick={() => reset(p)}>Voltar ao padrão</Button>
                    <Button variant="secondary" size="sm" aria-label={`Usar em todos os dias o horário de ${name}`} onClick={() => useEverywhere(p)}>Usar em todos os dias</Button>
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {error && <p role="alert" className="m-0 text-sm font-medium text-danger">{error}</p>}
    </div>
  );
}

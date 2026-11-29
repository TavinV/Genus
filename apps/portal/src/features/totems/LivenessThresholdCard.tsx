'use client';
/**
 * Limiar de vivacidade do totem (docs/SPEC-tentativas-reprovadas.md §7): a sugestão calculada a partir dos
 * pareceres sobre as tentativas reprovadas e o ajuste manual. Nada se aplica sozinho: os dois passam por
 * uma confirmação. O recomendado é calibrar com pessoas; o ajuste manual é permitido, com aviso.
 */
import Link from 'next/link';
import { useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { TextInput } from '@/components/ui/Fields';
import { QueryView } from '@/components/ui/QueryView';
import { Skeleton } from '@/components/ui/States';
import { notify } from '@/components/ui/notify';
import type { EntityId, LivenessSuggestion } from '@/lib/api/contracts';
import { useApiQuery, useInvalidate } from '@/lib/query/hooks';
import { COPY } from './copy';
import { useApplyLivenessSuggestion, useSetLivenessThreshold } from './hooks';

const C = COPY.threshold;
const fmt = (n: number) => n.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const LIVENESS_MIN = 0.5;
export const LIVENESS_MAX = 0.95;

/** "0,82" → 0.82; null se não for um número de até duas casas dentro da faixa. */
export function parseThreshold(text: string): number | null {
  const normalized = text.trim().replace(',', '.');
  if (!/^\d(\.\d{1,2})?$/.test(normalized)) return null;
  const value = Number(normalized);
  return value >= LIVENESS_MIN && value <= LIVENESS_MAX ? value : null;
}

export function LivenessThresholdCard({ deviceId, current, sessionOpen }: {
  deviceId: EntityId;
  /** Limiar em vigor (o do totem ou o padrão). */
  current: number;
  /** Há calibração aguardando ou calculada: nada muda até ela terminar. */
  sessionOpen: boolean;
}) {
  const suggestion = useApiQuery('calibration', { suggestion: deviceId }, (api, signal) => api.devices.livenessSuggestion(deviceId, signal));
  const apply = useApplyLivenessSuggestion();
  const manual = useSetLivenessThreshold();
  const invalidate = useInvalidate();
  const [text, setText] = useState('');
  const [confirm, setConfirm] = useState<'suggestion' | 'manual' | null>(null);

  const value = parseThreshold(text);
  const invalid = text.trim() !== '' && value === null;
  const suggested = suggestion.data?.suggestedThreshold ?? null;

  return (
    <Card as="section" className="flex flex-col gap-4 p-5">
      <h2 className="m-0 text-base font-bold">{C.title}</h2>
      <p className="m-0 max-w-[720px] text-sm text-muted">{C.text}</p>
      {sessionOpen && <p role="status" className="m-0 text-sm text-warn">{C.sessionOpen}</p>}

      <QueryView query={suggestion} what={C.what} loading={<Skeleton className="h-24 w-full" />}>
        {(s) => <Suggestion suggestion={s} disabled={sessionOpen} onApply={() => setConfirm('suggestion')} />}
      </QueryView>

      <div className="flex flex-col gap-2 border-t border-line pt-4">
        <h3 className="m-0 text-sm font-semibold">{C.manualTitle}</h3>
        <p className="m-0 max-w-[720px] text-sm text-muted">{C.manualText}</p>
        <div className="flex flex-wrap items-start gap-3">
          <div className="w-full max-w-[220px]">
            <TextInput
              label={C.manualLabel}
              inputMode="decimal"
              autoComplete="off"
              placeholder={fmt(current)}
              hint={C.manualHint}
              error={invalid ? C.manualInvalid : undefined}
              disabled={sessionOpen}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
          </div>
          <Button variant="secondary" className="mt-6" disabled={sessionOpen || value === null || value === current} onClick={() => setConfirm('manual')}>
            {C.manualButton}
          </Button>
        </div>
      </div>

      <ConfirmDialog
        open={confirm === 'suggestion'}
        onOpenChange={(o) => setConfirm(o ? 'suggestion' : null)}
        title={C.applyTitle}
        description={suggested === null ? '' : C.applyText(fmt(current), fmt(suggested))}
        confirmLabel={C.apply}
        onConfirm={async () => {
          if (suggested === null) return;
          try {
            await apply.mutateAsync({ id: deviceId, livenessThreshold: suggested });
          } catch (e) {
            // A sugestão mudou ou surgiu uma calibração: mostra o motivo e busca os valores de novo.
            await invalidate('calibration');
            throw e;
          }
          notify.success(C.applied);
        }}
      />
      <ConfirmDialog
        open={confirm === 'manual'}
        onOpenChange={(o) => setConfirm(o ? 'manual' : null)}
        tone="danger"
        title={C.manualConfirmTitle}
        description={value === null ? '' : C.manualConfirmText(fmt(current), fmt(value), value < current)}
        confirmLabel={C.manualConfirm}
        onConfirm={async () => {
          if (value === null) return;
          await manual.mutateAsync({ id: deviceId, livenessThreshold: value });
          setText('');
          notify.success(C.manualDone);
        }}
      />
    </Card>
  );
}

function Suggestion({ suggestion: s, disabled, onApply }: { suggestion: LivenessSuggestion; disabled: boolean; onApply: () => void }) {
  return (
    <div className="flex flex-col items-start gap-2">
      <h3 className="m-0 text-sm font-semibold">{C.suggestionTitle}</h3>
      {s.suggestedThreshold === null ? (
        <p className="m-0 max-w-[720px] text-sm text-ink-2">{C.reason[s.reason ?? 'insufficient_cases']}</p>
      ) : (
        <>
          <p className="m-0 text-sm tabular-nums">
            {C.current}: <b>{fmt(s.currentThreshold)}</b> · {C.suggested}: <b>{fmt(s.suggestedThreshold)}</b>
          </p>
          <p className="m-0 max-w-[720px] text-sm text-ink-2">{C.effect(s.falseAlarms.released, s.falseAlarms.total, s.confirmedFrauds.stillBlocked, s.confirmedFrauds.total)}</p>
        </>
      )}
      <p className="m-0 text-xs text-muted">
        {C.considered(s.falseAlarms.total, s.confirmedFrauds.total)}
        {s.ignoredWithoutThreshold > 0 ? ` ${C.ignored(s.ignoredWithoutThreshold)}` : ''}
      </p>
      <div className="flex flex-wrap items-center gap-3">
        {s.suggestedThreshold !== null && <Button disabled={disabled} onClick={onApply}>{C.apply}</Button>}
        <Link href="/rh/tentativas" className="text-sm font-semibold text-brand underline">{C.review}</Link>
      </div>
    </div>
  );
}

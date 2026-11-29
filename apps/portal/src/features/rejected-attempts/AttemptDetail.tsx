'use client';
/**
 * Detalhe de uma tentativa reprovada: a foto (pedida só aqui, cada abertura é auditada), os dados e o
 * parecer. A foto vive num object URL revogado ao fechar; nunca vai para cache, storage ou URL da página.
 */
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { TextArea } from '@/components/ui/Fields';
import { KeyValueList } from '@/components/ui/KeyValueList';
import { QueryView } from '@/components/ui/QueryView';
import { Skeleton } from '@/components/ui/States';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { notify } from '@/components/ui/notify';
import type { EntityId, RejectedAttempt } from '@/lib/api/contracts';
import { asApiError } from '@/lib/api/errors';
import { formatInstant } from '@/lib/format';
import { useApiMutation, useApiQuery } from '@/lib/query/hooks';
import { useSession } from '@/lib/session';
import { ATTEMPT_STATUS, COPY } from './copy';

export const formatScore = (n: number | null) =>
  n === null ? COPY.unknown : n.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function AttemptDetail({ id }: { id: EntityId }) {
  const query = useApiQuery('rejectedAttempts', { detail: id }, (api, signal) => api.rejectedAttempts.get(id, signal));
  return (
    <QueryView query={query} what={COPY.whatOne} loading={<Skeleton className="h-96 w-full" />}>
      {(a) => <Content attempt={a} />}
    </QueryView>
  );
}

function Photo({ id }: { id: EntityId }) {
  const { api } = useSession();
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [round, setRound] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    let created: string | null = null;
    setUrl(null);
    setError(null);
    // Um tick de espera: a montagem dupla do modo estrito não vira duas visualizações na auditoria.
    const timer = setTimeout(() => {
      api.rejectedAttempts.photo(id, controller.signal).then(
        (blob) => {
          if (controller.signal.aborted) return;
          created = URL.createObjectURL(blob);
          setUrl(created);
        },
        (e: unknown) => {
          if (!controller.signal.aborted) setError(asApiError(e).message);
        },
      );
    }, 0);
    return () => {
      clearTimeout(timer);
      controller.abort();
      if (created) URL.revokeObjectURL(created);
    };
  }, [api, id, round]);

  if (error) {
    return (
      <div role="alert" className="flex flex-col items-start gap-2 rounded-md border border-warn bg-warn-bg p-4 text-sm text-ink-2">
        <p className="m-0">{error}</p>
        <Button variant="secondary" size="sm" onClick={() => setRound((r) => r + 1)}>{COPY.photoRetry}</Button>
      </div>
    );
  }
  if (!url) return <div aria-busy="true" aria-label={COPY.photoLoading}><Skeleton className="h-80 w-full" /></div>;
  // `img` comum: é um object URL de arquivo protegido, o next/image não se aplica.
  return <img src={url} alt={COPY.photoAlt} className="max-h-[55vh] w-full rounded-md border border-line bg-surface object-contain" />;
}

function Content({ attempt: a }: { attempt: RejectedAttempt }) {
  const status = ATTEMPT_STATUS[a.status];
  const when = (iso: string) => formatInstant(iso, a.timezone);
  return (
    <div className="flex flex-col gap-4">
      {a.hasPhoto ? (
        <Photo id={a.id} />
      ) : (
        <p className="m-0 rounded-md border border-line bg-surface p-4 text-sm text-ink-2">{COPY.photoDeleted(a.photoDeletedAt ? when(a.photoDeletedAt) : COPY.unknown)}</p>
      )}
      <KeyValueList
        items={[
          { label: COPY.capturedAt, value: <span className="tabular-nums">{when(a.capturedAt)}</span> },
          { label: COPY.device, value: a.deviceName },
          { label: COPY.establishment, value: a.establishmentName },
          { label: COPY.score, value: <span className="tabular-nums">{formatScore(a.livenessScore)}</span> },
          { label: COPY.threshold, value: <span className="tabular-nums">{formatScore(a.livenessThreshold)}</span> },
          { label: COPY.decision, value: <StatusBadge label={status.label} tone={status.tone} /> },
        ]}
      />
      <p className="m-0 text-xs text-muted">{COPY.scoreHint}</p>
      {a.status === 'pendente' ? (
        <DecisionForm id={a.id} />
      ) : (
        <div className="flex flex-col gap-1 text-sm text-ink-2">
          {a.decidedByName && a.decidedAt && <p className="m-0">{COPY.decidedBy(a.decidedByName, when(a.decidedAt))}</p>}
          {a.decisionNote && <p className="m-0 whitespace-pre-wrap">{a.decisionNote}</p>}
        </div>
      )}
    </div>
  );
}

type Verdict = 'confirm' | 'dismiss';

function DecisionForm({ id }: { id: EntityId }) {
  const [note, setNote] = useState('');
  const [asking, setAsking] = useState<Verdict | null>(null);
  const decide = useApiMutation(
    (api, v: Verdict) => api.rejectedAttempts[v](id, note.trim() || undefined),
    { invalidates: ['rejectedAttempts', 'calibration', 'overview'] },
  );
  const submit = async (v: Verdict) => {
    await decide.mutateAsync(v);
    notify.success(COPY.decided);
  };
  return (
    <div className="flex flex-col gap-3 border-t border-line pt-4">
      <TextArea label={COPY.noteLabel} hint={COPY.noteHint} value={note} maxLength={500} rows={3} onChange={(e) => setNote(e.target.value)} />
      <div className="flex flex-wrap gap-2">
        <Button variant="danger" onClick={() => setAsking('confirm')}>{COPY.confirm}</Button>
        <Button variant="secondary" onClick={() => setAsking('dismiss')}>{COPY.dismiss}</Button>
      </div>
      <ConfirmDialog
        open={asking === 'confirm'}
        onOpenChange={(o) => setAsking(o ? 'confirm' : null)}
        tone="danger"
        title={COPY.confirmTitle}
        description={COPY.confirmText}
        confirmLabel={COPY.confirm}
        onConfirm={() => submit('confirm')}
      />
      <ConfirmDialog
        open={asking === 'dismiss'}
        onOpenChange={(o) => setAsking(o ? 'dismiss' : null)}
        title={COPY.dismissTitle}
        description={COPY.dismissText}
        confirmLabel={COPY.dismiss}
        onConfirm={() => submit('dismiss')}
      />
    </div>
  );
}

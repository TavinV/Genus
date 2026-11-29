'use client';
/**
 * Tentativas reprovadas na verificação antifraude (rh e admin). Aba, filtros, página e item aberto ficam
 * na URL (IDs opacos, datas). Sem miniaturas: a foto só é pedida ao abrir o detalhe, para cada
 * visualização auditada ser intencional. O estabelecimento vem do seletor do menu.
 */
import { ShieldWarning } from '@phosphor-icons/react';
import { keepPreviousData } from '@tanstack/react-query';
import { PageHeader } from '@/components/shell/PageHeader';
import { Button } from '@/components/ui/Button';
import { CountTabs } from '@/components/ui/CountTabs';
import { DataTable } from '@/components/ui/DataTable';
import { DateInput, SelectField } from '@/components/ui/Fields';
import { Pagination } from '@/components/ui/Pagination';
import { QueryView } from '@/components/ui/QueryView';
import { SidePanel } from '@/components/ui/SidePanel';
import { EmptyState, ForbiddenState, NotFoundState, Skeleton } from '@/components/ui/States';
import { StatusBadge } from '@/components/ui/StatusBadge';
import type { RejectedAttempt, RejectedAttemptStatus } from '@/lib/api/contracts';
import { parseRouteId } from '@/lib/api/ids';
import { can } from '@/lib/auth/permissions';
import { formatInstant } from '@/lib/format';
import { useApiQuery } from '@/lib/query/hooks';
import { establishmentParam, useSession } from '@/lib/session';
import { oneOf, useUrlState } from '@/lib/url-state';
import { useDeviceList } from '@/features/totems/hooks';
import { AttemptDetail, formatScore } from './AttemptDetail';
import { ATTEMPT_STATUS, COPY } from './copy';

const TABS = ['pendentes', 'analisadas', 'todas'] as const;
type Tab = (typeof TABS)[number];
const TAB_STATUS: Record<Tab, RejectedAttemptStatus[] | undefined> = {
  pendentes: ['pendente'],
  analisadas: ['fraude_confirmada', 'alarme_falso'],
  todas: undefined,
};
const PAGE_SIZE = 25;
const ALL = 'todos';
const CIVIL = /^\d{4}-\d{2}-\d{2}$/;
const civil = (v: string | null) => (v && CIVIL.test(v) ? v : undefined);

export function RejectedAttemptsScreen() {
  const { me, establishment } = useSession();
  const allowed = can(me.role, 'nav.rejectedAttempts');
  const [url, setUrl] = useUrlState(['aba', 'totem', 'de', 'ate', 'pagina', 'id'] as const);
  const tab = oneOf<Tab>(url.aba, TABS, 'pendentes');
  const establishmentId = establishmentParam(establishment);
  const devices = useDeviceList(establishmentId ? { establishmentId } : {}, allowed);
  // Totem de outro estabelecimento na URL (o seletor mudou): ignora.
  const deviceId = devices.data?.find((d) => d.id === url.totem)?.id;
  const from = civil(url.de);
  const to = civil(url.ate);
  const badPeriod = Boolean(from && to && from > to);
  const page = Math.max(1, Number.parseInt(url.pagina ?? '', 10) || 1);

  const filters = {
    ...(establishmentId ? { establishmentId } : {}),
    ...(deviceId ? { deviceId } : {}),
    ...(from && !badPeriod ? { from } : {}),
    ...(to && !badPeriod ? { to } : {}),
  };
  const query = useApiQuery(
    'rejectedAttempts',
    { list: true, tab, page, ...filters },
    (api, signal) => api.rejectedAttempts.list({ ...filters, status: TAB_STATUS[tab], page, pageSize: PAGE_SIZE }, signal),
    { enabled: allowed, placeholderData: keepPreviousData },
  );
  const pending = useApiQuery(
    'rejectedAttempts',
    { count: 'pendente', ...filters },
    (api, signal) => api.rejectedAttempts.list({ ...filters, status: ['pendente'], pageSize: 1 }, signal),
    { enabled: allowed },
  );

  if (!allowed) {
    return (
      <PageHeader title={COPY.title} subtitle={COPY.subtitle}>
        <ForbiddenState screen={COPY.title} />
      </PageHeader>
    );
  }

  const selectedRaw = url.id;
  const selectedId = selectedRaw ? parseRouteId(selectedRaw) : null;
  const filtered = Boolean(deviceId || from || to);
  const pendingCount = pending.data?.meta.total;

  return (
    <PageHeader title={COPY.title} subtitle={COPY.subtitle}>
      <p className="m-0 max-w-[720px] rounded-md border border-line bg-surface px-4 py-3 text-sm text-ink-2">{COPY.note}</p>
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-[220px] flex-1 sm:max-w-[280px]">
          <SelectField
            label={COPY.filters.device}
            value={deviceId ?? ALL}
            onValueChange={(v) => setUrl({ totem: v === ALL ? null : v, pagina: null })}
            options={[{ value: ALL, label: COPY.filters.allDevices }, ...(devices.data ?? []).map((d) => ({ value: d.id, label: d.name }))]}
          />
        </div>
        <DateInput label={COPY.filters.from} value={from ?? ''} onChange={(e) => setUrl({ de: e.target.value, pagina: null })} />
        <DateInput label={COPY.filters.to} value={to ?? ''} onChange={(e) => setUrl({ ate: e.target.value, pagina: null })} error={badPeriod ? COPY.filters.badPeriod : undefined} />
        {filtered && (
          <Button variant="ghost" className="mt-6" onClick={() => setUrl({ totem: null, de: null, ate: null, pagina: null })}>{COPY.filters.clear}</Button>
        )}
      </div>
      <CountTabs<Tab>
        label={COPY.tabs.label}
        value={tab}
        onChange={(t) => setUrl({ aba: t, pagina: null, id: null })}
        items={TABS.map((t) => ({
          value: t,
          label: COPY.tabs[t],
          ...(t === 'pendentes' ? { count: pendingCount, attention: (pendingCount ?? 0) > 0 } : {}),
        }))}
      />
      <QueryView
        query={query}
        what={COPY.what}
        loading={<div aria-busy="true" aria-label="Carregando" className="flex flex-col gap-2">{Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-12 w-full" />)}</div>}
      >
        {(result) =>
          result.data.length === 0 ? (
            <EmptyState icon={ShieldWarning} {...COPY.empty[tab]} />
          ) : (
            <>
              <DataTable<RejectedAttempt>
                caption={COPY.listLabel}
                getRowId={(a) => a.id}
                data={result.data}
                columns={[
                  { id: 'at', header: COPY.capturedAt, cell: ({ row }) => <span className="tabular-nums">{formatInstant(row.original.capturedAt, row.original.timezone)}</span> },
                  { id: 'device', header: COPY.device, cell: ({ row }) => row.original.deviceName },
                  { id: 'establishment', header: COPY.establishment, cell: ({ row }) => row.original.establishmentName },
                  { id: 'score', header: COPY.score, cell: ({ row }) => <span className="tabular-nums">{formatScore(row.original.livenessScore)}</span> },
                  { id: 'status', header: COPY.decision, cell: ({ row }) => <StatusBadge {...ATTEMPT_STATUS[row.original.status]} /> },
                  {
                    id: 'open',
                    header: () => <span className="sr-only">{COPY.details}</span>,
                    cell: ({ row }) => (
                      <Button
                        variant="secondary"
                        size="sm"
                        aria-label={`${COPY.open}: ${row.original.deviceName}, ${formatInstant(row.original.capturedAt, row.original.timezone)}`}
                        onClick={() => setUrl({ id: row.original.id })}
                      >
                        {COPY.open}
                      </Button>
                    ),
                  },
                ]}
              />
              <Pagination meta={result.meta} onPageChange={(p) => setUrl({ pagina: p === 1 ? null : p })} />
            </>
          )
        }
      </QueryView>
      <SidePanel open={Boolean(selectedRaw)} onOpenChange={(o) => { if (!o) setUrl({ id: null }); }} title={COPY.details} description={COPY.panelHint} width="lg">
        {selectedId ? <AttemptDetail key={selectedId} id={selectedId} /> : <NotFoundState onBack={() => setUrl({ id: null })} />}
      </SidePanel>
    </PageHeader>
  );
}

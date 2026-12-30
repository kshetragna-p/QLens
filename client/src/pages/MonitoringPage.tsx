import { Activity, CircleSlash, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { fetchMonitoring, type MonitoringWindow } from '../api/monitoring';
import { SeriesChart } from '../components/monitoring/SeriesChart';
import { Segmented } from '../components/ui/Segmented';
import { EmptyState, InlineError, Loading, Metric } from '../components/ui/States';
import { useWorkspace } from '../state/workspace';
import type { DatabaseEngine } from '../types/engine';
import type { MongoSnapshot, MonitoringReport, Optional, PostgresSnapshot, PostgresStatement, UnavailableReason } from '../types/monitoring';
import { ENGINE_NAMES, formatBytes, formatCount, formatLatency, formatPercent, formatRate } from '../utils/format';

// The chart colours. Index scans and table scans use the same hues as plan steps.
const COLOR = { one: 'var(--color-series-1)', scan: 'var(--color-series-2)', index: 'var(--color-series-3)' };

/** A longer window changes slowly, so it is fetched less often. */
const POLL_MS: Record<MonitoringWindow, number> = { '15m': 10_000, '1h': 10_000, '6h': 30_000, '24h': 60_000 };

type State = { phase: 'loading' } | { phase: 'ready'; report: MonitoringReport; fetchedAt: number } | { phase: 'failed'; message: string };

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
const dash = '\u2014';

export default function MonitoringPage() {
  const { engine } = useWorkspace();
  const [timeWindow, setTimeWindow] = useState<MonitoringWindow>('15m');
  const [state, setState] = useState<Record<DatabaseEngine, State>>({ postgres: { phase: 'loading' }, mongodb: { phase: 'loading' } });
  const [request, setRequest] = useState(0);

  const refresh = useCallback(() => setRequest((current) => current + 1), []);

  useEffect(() => {
    let controller = new AbortController();
    const load = () => {
      controller.abort();
      controller = new AbortController();
      const { signal } = controller;
      fetchMonitoring(engine, timeWindow, signal).then(
        (report) => setState((current) => ({ ...current, [engine]: { phase: 'ready', report, fetchedAt: Date.now() } })),
        (error: unknown) => !signal.aborted && setState((current) => ({ ...current, [engine]: { phase: 'failed', message: messageOf(error) } })),
      );
    };
    load();
    // Polls only while this page is open and the browser tab is visible.
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') load();
    }, POLL_MS[timeWindow]);
    return () => {
      clearInterval(timer);
      controller.abort();
    };
  }, [engine, timeWindow, request]);

  const current = state[engine];

  return (
    <div className="h-full overflow-auto">
      <div className="mx-auto max-w-7xl space-y-4 p-4">
        <div className="flex flex-wrap items-center gap-3">
          <Segmented<MonitoringWindow>
            label="Time window"
            options={[
              { value: '15m', label: '15 min' },
              { value: '1h', label: '1 hour' },
              { value: '6h', label: '6 hours' },
              { value: '24h', label: '24 hours' },
            ]}
            value={timeWindow}
            onChange={setTimeWindow}
          />
          {current.phase === 'ready' && <SamplingNote report={current.report} />}
          <button type="button" className="button ml-auto" onClick={refresh}>
            <RefreshCw size={14} aria-hidden="true" />
            Refresh
          </button>
        </div>

        {current.phase === 'loading' && <Loading>Reading {ENGINE_NAMES[engine]} statistics</Loading>}
        {current.phase === 'failed' && <InlineError>{current.message}</InlineError>}
        {current.phase === 'ready' && <ReportView report={current.report} />}
      </div>
    </div>
  );
}

function SamplingNote({ report }: { report: MonitoringReport }) {
  const { sampling } = report;
  return (
    <p className="text-xs text-faint">
      {sampling.state === 'paused' ? (
        <span className="text-warn">Sampling is paused while a benchmark runs, so it does not disturb the measurement. </span>
      ) : (
        <>A sample every {sampling.intervalMs / 1000} s while this page is open. </>
      )}
      {sampling.samples} in this window,{' '}
      {sampling.storage === 'postgres'
        ? `kept in PostgreSQL for ${sampling.retentionMs / 3_600_000} h.`
        : 'kept in server memory only, for about the last hour.'}
    </p>
  );
}

function ReportView({ report }: { report: MonitoringReport }) {
  const latest = report.latest;
  return (
    <div className="space-y-4">
      {report.status === 'unavailable' && (
        <InlineError>
          The last attempt to read statistics failed: {report.error?.message ?? 'unknown reason'}
          {latest ? ` The figures below are from ${new Date(latest.at).toLocaleTimeString()}.` : ''}
        </InlineError>
      )}
      {!latest ? (
        <EmptyState icon={<Activity size={22} />} title={`No ${ENGINE_NAMES[report.engine]} statistics yet`}>
          QLens reads them from the database itself once it is connected. Start it with npm run db:up.
        </EmptyState>
      ) : latest.engine === 'postgres' ? (
        <PostgresView snapshot={latest} report={report} />
      ) : (
        <MongoView snapshot={latest} report={report} />
      )}
    </div>
  );
}

function Section({ title, note, children }: { title: string; note?: ReactNode; children: ReactNode }) {
  return (
    <section aria-label={title} className="space-y-2">
      <div className="flex flex-wrap items-baseline gap-x-3">
        <h2 className="font-medium">{title}</h2>
        {note && <p className="text-xs text-faint">{note}</p>}
      </div>
      {children}
    </section>
  );
}

function PostgresView({ snapshot, report }: { snapshot: PostgresSnapshot; report: MonitoringReport }) {
  const { connections, counters, database } = snapshot;
  const requests = counters.blksHit + counters.blksRead;
  const rate = (name: string) => (point: MonitoringReport['series'][number]) => point.rates[name] ?? null;

  return (
    <>
      <Section title="Right now" note={`Gauges, measured at ${new Date(snapshot.at).toLocaleTimeString()}.`}>
        <dl className="grid grid-cols-2 gap-4 rounded border border-line bg-panel p-3 sm:grid-cols-3 lg:grid-cols-6">
          <Metric label="Connections" value={formatCount(connections.total)} detail={`of ${formatCount(database.maxConnections)} allowed`} />
          <Metric label="Active" value={formatCount(connections.active)} detail="running a statement" />
          <Metric
            label="Idle"
            value={formatCount(connections.idle)}
            detail={connections.idleInTransaction > 0 ? `${connections.idleInTransaction} idle in transaction` : 'waiting'}
          />
          <Metric label="Other roles" value={formatCount(connections.hidden)} detail="state hidden from QLens" />
          <Metric label="Database size" value={formatBytes(database.sizeBytes)} detail={database.name} />
          <Metric label="Server" value={database.version.split(' ')[0]} detail="PostgreSQL" />
        </dl>
      </Section>

      <Section title="Per second" note="Rates from the change between successive samples. They include QLens's own work: about two transactions per sample, a health check every 5 s, and the queries its pages run.">
        <div className="grid gap-3 lg:grid-cols-2">
          <SeriesChart
            title="Transactions"
            unit="per second"
            points={report.series}
            format={formatRate}
            series={[
              { label: 'Commits', color: COLOR.one, value: rate('commitsPerSecond') },
              { label: 'Rollbacks', color: COLOR.scan, value: rate('rollbacksPerSecond') },
            ]}
          />
          <SeriesChart
            title="Buffer cache hit ratio"
            unit="% of block requests served from memory, per interval"
            points={report.series}
            format={(value) => `${Number(value.toFixed(1))}%`}
            domain={[(lowest) => Math.max(0, Math.floor(lowest) - 1), 100]}
            series={[
              {
                label: 'Hit ratio',
                color: COLOR.one,
                value: (point) => (point.rates.hitRatio === null || point.rates.hitRatio === undefined ? null : point.rates.hitRatio * 100),
              },
            ]}
          />
          <SeriesChart
            title="Scans on user tables"
            unit="per second"
            points={report.series}
            format={formatRate}
            series={[
              { label: 'Sequential scans', color: COLOR.scan, value: rate('seqScansPerSecond') },
              { label: 'Index scans', color: COLOR.index, value: rate('indexScansPerSecond') },
            ]}
          />
          <SeriesChart
            title="Connections"
            unit="gauge, at each sample"
            points={report.series}
            format={formatCount}
            series={[
              { label: 'Open', color: COLOR.one, value: (point) => point.gauges.connections ?? null },
              { label: 'Active', color: COLOR.index, value: (point) => point.gauges.activeConnections ?? null },
            ]}
          />
        </div>
      </Section>

      <Section
        title="Since the statistics were reset"
        note={`Cumulative counters from pg_stat_database${database.statsReset ? `, reset ${new Date(database.statsReset).toLocaleString()}` : ', never reset'}.`}
      >
        <dl className="grid grid-cols-2 gap-4 rounded border border-line bg-panel p-3 sm:grid-cols-4 lg:grid-cols-8">
          <Metric label="Commits" value={formatCount(counters.xactCommit)} />
          <Metric label="Rollbacks" value={formatCount(counters.xactRollback)} />
          <Metric label="Cache hit ratio" value={requests === 0 ? dash : formatPercent(counters.blksHit / requests, 2)} detail="all time" />
          <Metric label="Blocks read" value={formatCount(counters.blksRead)} detail="from disk or OS cache" />
          <Metric label="Sequential scans" value={formatCount(counters.seqScan)} detail="user tables" />
          <Metric label="Index scans" value={formatCount(counters.idxScan)} detail="user tables" />
          <Metric label="Temp files" value={formatCount(counters.tempFiles)} detail={formatBytes(counters.tempBytes)} />
          <Metric label="Deadlocks" value={formatCount(counters.deadlocks)} />
        </dl>
      </Section>

      <Section title="Tables" note="Sizes are gauges. Scan counts are cumulative, since the reset above.">
        <TableFrame caption="Table sizes and scans, largest first">
          <thead>
            <tr>
              <Th>Table</Th>
              <Th right>Live rows</Th>
              <Th right>Dead rows</Th>
              <Th right>Table</Th>
              <Th right>Indexes</Th>
              <Th right>Total</Th>
              <Th right>Seq scans</Th>
              <Th right>Rows read by seq scans</Th>
              <Th right>Index scans</Th>
              <Th right>Heap hit</Th>
            </tr>
          </thead>
          <tbody>
            {snapshot.tables.map((table) => {
              const heap = table.heapBlksHit + table.heapBlksRead;
              return (
                <tr key={`${table.schema}.${table.name}`} className="border-t border-line">
                  <Td mono>
                    <span className="text-faint">{table.schema}.</span>
                    {table.name}
                  </Td>
                  <Td right>{formatCount(table.liveRows)}</Td>
                  <Td right>{formatCount(table.deadRows)}</Td>
                  <Td right>{formatBytes(table.tableBytes)}</Td>
                  <Td right>{formatBytes(table.indexBytes)}</Td>
                  <Td right>{formatBytes(table.totalBytes)}</Td>
                  <Td right>{formatCount(table.seqScan)}</Td>
                  <Td right>{formatCount(table.seqTupRead)}</Td>
                  <Td right>{table.idxScan === null ? dash : formatCount(table.idxScan)}</Td>
                  <Td right>{heap === 0 ? dash : formatPercent(table.heapBlksHit / heap)}</Td>
                </tr>
              );
            })}
          </tbody>
        </TableFrame>
      </Section>

      <Section title="Indexes" note="An index with no scans since the reset may be unused, or the statistics may simply be young.">
        <TableFrame caption="Index sizes and scans">
          <thead>
            <tr>
              <Th>Index</Th>
              <Th>Table</Th>
              <Th right>Size</Th>
              <Th right>Scans</Th>
              <Th right>Entries read</Th>
              <Th right>Rows fetched</Th>
            </tr>
          </thead>
          <tbody>
            {snapshot.indexes.map((index) => (
              <tr key={`${index.schema}.${index.name}`} className="border-t border-line">
                <Td mono>
                  {index.name}
                  {index.unique && <span className="ml-1.5 text-faint">unique</span>}
                  {index.name.startsWith('qlens_') && <span className="ml-1.5 text-brand">QLens</span>}
                </Td>
                <Td mono>{index.table}</Td>
                <Td right>{formatBytes(index.sizeBytes)}</Td>
                <Td right>{index.idxScan === 0 ? <span className="text-warn">0</span> : formatCount(index.idxScan)}</Td>
                <Td right>{formatCount(index.idxTupRead)}</Td>
                <Td right>{formatCount(index.idxTupFetch)}</Td>
              </tr>
            ))}
          </tbody>
        </TableFrame>
      </Section>

      <Statements statements={snapshot.statements} />
    </>
  );
}

const UNAVAILABLE_TITLE: Record<UnavailableReason, string> = {
  permission: 'Not permitted',
  unsupported: 'Not supported by this server',
  'not-installed': 'Extension not created',
  'not-loaded': 'Extension not loaded at server start',
  error: 'Could not be read',
};

function Unavailable({ what, part }: { what: string; part: Extract<Optional<unknown>, { status: 'unavailable' }> }) {
  return (
    <div className="flex items-start gap-2 rounded border border-line bg-panel p-3">
      <CircleSlash size={15} className="mt-0.5 shrink-0 text-warn" aria-hidden="true" />
      <div>
        <p>
          {what}: <span className="text-warn">{UNAVAILABLE_TITLE[part.reason]}</span>
        </p>
        <p className="text-sm text-muted">{part.detail}</p>
      </div>
    </div>
  );
}

function Statements({ statements }: { statements: Optional<PostgresStatement[]> }) {
  return (
    <Section
      title="Statements (pg_stat_statements)"
      note="Cumulative since pg_stat_statements was reset. Only statements of the QLens application user are visible to it; QLens's own monitoring queries are left out."
    >
      {statements.status === 'unavailable' ? (
        <Unavailable what="Statement statistics" part={statements} />
      ) : statements.value.length === 0 ? (
        <p className="rounded border border-line bg-panel p-3 text-muted">No statements recorded yet. Run a query in the workspace.</p>
      ) : (
        <TableFrame caption="Statements with the most total execution time">
          <thead>
            <tr>
              <Th>Statement</Th>
              <Th right>Calls</Th>
              <Th right>Total</Th>
              <Th right>Mean</Th>
              <Th right>Rows</Th>
              <Th right>Buffer hit</Th>
            </tr>
          </thead>
          <tbody>
            {statements.value.map((statement) => {
              const blocks = statement.sharedBlksHit + statement.sharedBlksRead;
              return (
                <tr key={statement.queryId} className="border-t border-line">
                  <td className="max-w-0 px-3 py-1.5">
                    <span className="block truncate font-mono text-xs" title={statement.query}>
                      {statement.query.replace(/\s+/g, ' ')}
                    </span>
                  </td>
                  <Td right>{formatCount(statement.calls)}</Td>
                  <Td right>{formatLatency(statement.totalExecMs)}</Td>
                  <Td right>{formatLatency(statement.meanExecMs)}</Td>
                  <Td right>{formatCount(statement.rows)}</Td>
                  <Td right>{blocks === 0 ? dash : formatPercent(statement.sharedBlksHit / blocks)}</Td>
                </tr>
              );
            })}
          </tbody>
        </TableFrame>
      )}
    </Section>
  );
}

function MongoView({ snapshot, report }: { snapshot: MongoSnapshot; report: MonitoringReport }) {
  const { database, collections, indexUsage, server } = snapshot;
  const rate = (name: string) => (point: MonitoringReport['series'][number]) => point.rates[name] ?? null;
  const writes = (point: MonitoringReport['series'][number]) => {
    const parts = [point.rates.insertsPerSecond, point.rates.updatesPerSecond, point.rates.deletesPerSecond];
    return parts.some((part) => part === null || part === undefined) ? null : parts.reduce<number>((sum, part) => sum + (part as number), 0);
  };

  return (
    <>
      <Section title="Right now" note={`Gauges, measured at ${new Date(snapshot.at).toLocaleTimeString()}.`}>
        {database.status === 'available' ? (
          <dl className="grid grid-cols-2 gap-4 rounded border border-line bg-panel p-3 sm:grid-cols-3 lg:grid-cols-6">
            <Metric label="Documents" value={formatCount(database.value.objects)} detail={`${database.value.collections} collections`} />
            <Metric label="Data size" value={formatBytes(database.value.dataSizeBytes)} detail="uncompressed" />
            <Metric label="Storage size" value={formatBytes(database.value.storageSizeBytes)} detail="on disk" />
            <Metric label="Index size" value={formatBytes(database.value.indexSizeBytes)} detail={`${database.value.indexes} indexes`} />
            <Metric
              label="Connections"
              value={server.status === 'available' ? formatCount(server.value.connections.current) : dash}
              detail={server.status === 'available' ? `${formatCount(server.value.connections.available)} more allowed` : 'needs serverStatus'}
            />
            <Metric label="Server" value={server.status === 'available' ? server.value.version : dash} detail="MongoDB" />
          </dl>
        ) : (
          <Unavailable what="Database statistics (dbStats)" part={database} />
        )}
      </Section>

      <Section
        title="Per second"
        note="Operation rates from the change in serverStatus opcounters between successive samples. QLens's own sampling adds a few commands per sample."
      >
        {server.status === 'available' ? (
          <div className="grid gap-3 lg:grid-cols-2">
            <SeriesChart
              title="Operations"
              unit="per second"
              points={report.series}
              format={formatRate}
              series={[
                { label: 'Queries', color: COLOR.one, value: rate('queriesPerSecond') },
                { label: 'Commands', color: COLOR.scan, value: rate('commandsPerSecond') },
                { label: 'Writes', color: COLOR.index, value: writes },
              ]}
            />
            <SeriesChart
              title="Connections"
              unit="gauge, at each sample"
              points={report.series}
              format={formatCount}
              series={[{ label: 'Open', color: COLOR.one, value: (point) => point.gauges.connections ?? null }]}
            />
          </div>
        ) : (
          <Unavailable what="Server statistics (serverStatus)" part={server} />
        )}
      </Section>

      {server.status === 'available' && (
        <Section title="Since the server started" note={`Cumulative opcounters. The server has been up ${Math.round(server.value.uptimeSeconds / 60)} min.`}>
          <dl className="grid grid-cols-3 gap-4 rounded border border-line bg-panel p-3 sm:grid-cols-6">
            {(['query', 'getmore', 'command', 'insert', 'update', 'delete'] as const).map((name) => (
              <Metric key={name} label={name} value={formatCount(server.value.opcounters[name])} />
            ))}
          </dl>
        </Section>
      )}

      <Section title="Collections" note="Gauges from $collStats storage statistics.">
        {collections.status === 'available' ? (
          <TableFrame caption="Collection sizes">
            <thead>
              <tr>
                <Th>Collection</Th>
                <Th right>Documents</Th>
                <Th right>Data</Th>
                <Th right>On disk</Th>
                <Th right>Indexes</Th>
                <Th right>Average document</Th>
              </tr>
            </thead>
            <tbody>
              {collections.value.map((collection) => (
                <tr key={collection.name} className="border-t border-line">
                  <Td mono>{collection.name}</Td>
                  <Td right>{formatCount(collection.count)}</Td>
                  <Td right>{formatBytes(collection.sizeBytes)}</Td>
                  <Td right>{formatBytes(collection.storageSizeBytes)}</Td>
                  <Td right>{formatBytes(collection.totalIndexSizeBytes)}</Td>
                  <Td right>{collection.avgObjSizeBytes === null ? dash : `${formatCount(collection.avgObjSizeBytes)} B`}</Td>
                </tr>
              ))}
            </tbody>
          </TableFrame>
        ) : (
          <Unavailable what="Collection statistics ($collStats)" part={collections} />
        )}
      </Section>

      <Section title="Index usage" note="Operations that used each index since the time shown: a counter that restarts when the server does.">
        {indexUsage.status === 'available' ? (
          <TableFrame caption="Index usage from $indexStats">
            <thead>
              <tr>
                <Th>Index</Th>
                <Th>Collection</Th>
                <Th right>Size</Th>
                <Th right>Operations</Th>
                <Th right>Since</Th>
              </tr>
            </thead>
            <tbody>
              {indexUsage.value.map((usage) => {
                const size =
                  collections.status === 'available' ? collections.value.find(({ name }) => name === usage.collection)?.indexSizes[usage.name] : undefined;
                return (
                  <tr key={`${usage.collection}.${usage.name}`} className="border-t border-line">
                    <Td mono>
                      {usage.name}
                      {usage.name.startsWith('qlens_') && <span className="ml-1.5 text-brand">QLens</span>}
                    </Td>
                    <Td mono>{usage.collection}</Td>
                    <Td right>{size === undefined ? dash : formatBytes(size)}</Td>
                    <Td right>{usage.ops === 0 ? <span className="text-warn">0</span> : formatCount(usage.ops)}</Td>
                    <Td right>{usage.since ? new Date(usage.since).toLocaleString() : dash}</Td>
                  </tr>
                );
              })}
            </tbody>
          </TableFrame>
        ) : (
          <Unavailable what="Index usage ($indexStats)" part={indexUsage} />
        )}
      </Section>
    </>
  );
}

function TableFrame({ caption, children }: { caption: string; children: ReactNode }) {
  return (
    <div className="overflow-x-auto rounded border border-line bg-panel">
      <table className="w-full min-w-[40rem]">
        <caption className="sr-only">{caption}</caption>
        {children}
      </table>
    </div>
  );
}

function Th({ children, right = false }: { children: ReactNode; right?: boolean }) {
  return (
    <th scope="col" className={`px-3 py-1.5 text-xs font-normal whitespace-nowrap text-muted ${right ? 'text-right' : 'text-left'}`}>
      {children}
    </th>
  );
}

function Td({ children, right = false, mono = false }: { children: ReactNode; right?: boolean; mono?: boolean }) {
  return (
    <td className={`px-3 py-1.5 whitespace-nowrap ${right ? 'text-right font-mono text-xs tabular-nums' : ''} ${mono ? 'font-mono text-xs' : ''}`}>
      {children}
    </td>
  );
}

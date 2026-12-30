import type { ReactNode } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  LabelList,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
  type TooltipContentProps,
} from 'recharts';
import type { Benchmark, Statistics } from '../../types/benchmark';
import { formatDuration } from '../../utils/benchmark-format';

// Colours are CSS variables, so the charts follow light and dark mode with the page.
const SERIES = { before: 'var(--color-series-1)', after: 'var(--color-series-2)' } as const;
const AXIS_TICK = { fill: 'var(--color-muted)', fontSize: 12 };
const AXIS_LINE = { stroke: 'var(--color-line)' };

/** A legend entry: the key mirrors the mark, a rectangle for bars and a stroke for lines. */
export function LegendKey({ color, shape, children }: { color: string; shape: 'bar' | 'line'; children: ReactNode }) {
  return (
    <span className="flex items-center gap-1.5">
      <span
        aria-hidden="true"
        className={shape === 'bar' ? 'size-2.5 rounded-sm' : 'h-0.5 w-3.5 rounded-full'}
        style={{ background: color }}
      />
      {children}
    </span>
  );
}

function Legend({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">{children}</div>;
}

/** The value leads, the name follows, keyed by a short stroke of its colour. */
function ChartTooltip({ title, rows }: { title: string; rows: { name: string; value: string; color: string }[] }) {
  return (
    <div className="rounded border border-line bg-field px-2.5 py-1.5 text-xs shadow-sm">
      <p className="mb-1 text-muted">{title}</p>
      {rows.map(({ name, value, color }) => (
        <p key={name} className="flex items-center gap-2">
          <span aria-hidden="true" className="h-0.5 w-3 rounded-full" style={{ background: color }} />
          <strong className="font-semibold tabular-nums">{value}</strong>
          <span className="text-muted">{name}</span>
        </p>
      ))}
    </div>
  );
}

/** Axis values in milliseconds, the unit named in the chart title: 0.15, 0.3, 12, 1,500. */
const tick = (value: number) => (value === 0 ? '0' : Number(value.toPrecision(3)).toLocaleString('en-US'));

function TableView({ caption, children }: { caption: string; children: ReactNode }) {
  return (
    <details className="mt-2 text-sm">
      <summary className="link inline-block text-xs">Show as a table</summary>
      <div className="mt-2 max-h-64 overflow-auto rounded border border-line">
        <table className="w-full text-left text-xs tabular-nums">
          <caption className="sr-only">{caption}</caption>
          {children}
        </table>
      </div>
    </details>
  );
}

const th = 'sticky top-0 border-b border-line bg-field px-2 py-1 font-semibold';
const td = 'border-b border-line px-2 py-1';

interface RunPoint {
  key: string;
  label: string;
  durationMs: number;
  warmup: boolean;
}

/** Every run in the order it ran. Warm-ups are grey: recorded, shown, never counted. */
export function RunsChart({ benchmark }: { benchmark: Benchmark }) {
  const points: RunPoint[] = benchmark.runs.map(({ phase, number, durationMs }) => ({
    key: phase === 'warmup' ? `W${number}` : String(number),
    label: phase === 'warmup' ? `Warm-up run ${number}` : `Measured run ${number}`,
    durationMs,
    warmup: phase === 'warmup',
  }));
  const hasWarmups = points.some(({ warmup }) => warmup);
  const median = benchmark.statistics?.medianMs;
  const resolution = benchmark.resolutionMs;

  return (
    <figure>
      <figcaption className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <span className="text-sm font-semibold">Every run, in order, in ms</span>
        {hasWarmups && (
          <Legend>
            <LegendKey color={SERIES.before} shape="bar">
              Measured
            </LegendKey>
            <LegendKey color="var(--color-context)" shape="bar">
              Warm-up, not counted
            </LegendKey>
          </Legend>
        )}
      </figcaption>
      <div className="h-56" role="img" aria-label={`Column chart of ${points.length} run durations. The table below lists them.`}>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={points} margin={{ top: 12, right: median === undefined ? 8 : 116, bottom: 0, left: 0 }} barCategoryGap={2}>
            <CartesianGrid vertical={false} stroke="var(--color-grid)" />
            <XAxis dataKey="key" tick={AXIS_TICK} axisLine={AXIS_LINE} tickLine={false} interval="preserveStartEnd" minTickGap={8} />
            <YAxis tick={AXIS_TICK} axisLine={false} tickLine={false} width={44} tickFormatter={tick} />
            <Tooltip
              cursor={{ fill: 'var(--color-grid)', opacity: 0.6 }}
              content={({ active, payload }: TooltipContentProps) => {
                const point = payload[0]?.payload as RunPoint | undefined;
                if (!active || !point) return null;
                const color = point.warmup ? 'var(--color-context)' : SERIES.before;
                return <ChartTooltip title={point.label} rows={[{ name: point.warmup ? 'not counted' : 'counted', value: formatDuration(point.durationMs, resolution), color }]} />;
              }}
            />
            <Bar dataKey="durationMs" maxBarSize={24} radius={[4, 4, 0, 0]} isAnimationActive={false}>
              {points.map(({ key, warmup }) => (
                <Cell key={key} fill={warmup ? 'var(--color-context)' : SERIES.before} />
              ))}
            </Bar>
            {median !== undefined && (
              <ReferenceLine
                y={median}
                stroke="var(--color-muted)"
                strokeWidth={1.5}
                strokeDasharray="6 4"
                // Named beside the plot, where no bar can cover it.
                label={{ value: `Median ${formatDuration(median, resolution)}`, position: 'right', fill: 'var(--color-ink)', fontSize: 12 }}
              />
            )}
          </BarChart>
        </ResponsiveContainer>
      </div>
      <TableView caption="Every run of this benchmark">
        <thead>
          <tr>
            <th className={th}>Run</th>
            <th className={`${th} text-right`}>Duration</th>
            <th className={`${th} text-right`}>Planning</th>
            <th className={`${th} text-right`}>Buffer hits</th>
            <th className={`${th} text-right`}>Buffer reads</th>
          </tr>
        </thead>
        <tbody>
          {benchmark.runs.map((run) => (
            <tr key={`${run.phase}-${run.number}`} className={run.phase === 'warmup' ? 'text-muted' : ''}>
              <td className={td}>{run.phase === 'warmup' ? `Warm-up ${run.number}` : run.number}</td>
              <td className={`${td} text-right`}>{formatDuration(run.durationMs, resolution)}</td>
              <td className={`${td} text-right`}>{run.planningTimeMs === null ? '' : formatDuration(run.planningTimeMs)}</td>
              <td className={`${td} text-right`}>{run.sharedHit ?? ''}</td>
              <td className={`${td} text-right`}>{run.sharedRead ?? ''}</td>
            </tr>
          ))}
        </tbody>
      </TableView>
    </figure>
  );
}

const STATISTICS: { key: keyof Statistics; name: string }[] = [
  { key: 'minMs', name: 'Minimum' },
  { key: 'medianMs', name: 'Median' },
  { key: 'meanMs', name: 'Mean' },
  { key: 'p95Ms', name: '95th percentile' },
  { key: 'maxMs', name: 'Maximum' },
];

interface StatisticRow {
  name: string;
  before: number;
  after: number;
}

/** The five summary statistics side by side. Only the median, which the verdict uses, is labelled. */
export function SummaryComparisonChart({ before, after }: { before: Benchmark; after: Benchmark }) {
  if (!before.statistics || !after.statistics) return null;
  const rows: StatisticRow[] = STATISTICS.map(({ key, name }) => ({
    name,
    before: before.statistics?.[key] as number,
    after: after.statistics?.[key] as number,
  }));
  const resolution = Math.max(before.resolutionMs, after.resolutionMs);
  const medianLabel = (props: { x?: unknown; y?: unknown; width?: unknown; height?: unknown; value?: unknown; index?: number }) => {
    if (rows[props.index ?? -1]?.name !== 'Median') return null;
    const [x, y, width, height] = [props.x, props.y, props.width, props.height].map(Number) as [number, number, number, number];
    return (
      <text x={x + width + 6} y={y + height / 2} dominantBaseline="central" fill="var(--color-ink)" fontSize={12}>
        {formatDuration(Number(props.value), resolution)}
      </text>
    );
  };

  return (
    <figure>
      <figcaption className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <span className="text-sm font-semibold">Summary statistics, in ms</span>
        <Legend>
          <LegendKey color={SERIES.before} shape="bar">
            Before
          </LegendKey>
          <LegendKey color={SERIES.after} shape="bar">
            After
          </LegendKey>
        </Legend>
      </figcaption>
      <div className="h-72" role="img" aria-label="Bar chart of minimum, median, mean, 95th percentile and maximum, before and after. The table below lists them.">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={rows} layout="vertical" margin={{ top: 0, right: 72, bottom: 0, left: 0 }} barGap={2} barCategoryGap="22%">
            <CartesianGrid horizontal={false} stroke="var(--color-grid)" />
            <XAxis type="number" tick={AXIS_TICK} axisLine={AXIS_LINE} tickLine={false} tickFormatter={tick} />
            <YAxis type="category" dataKey="name" tick={AXIS_TICK} axisLine={false} tickLine={false} width={104} />
            <Tooltip
              cursor={{ fill: 'var(--color-grid)', opacity: 0.6 }}
              content={({ active, payload }: TooltipContentProps) => {
                const row = payload[0]?.payload as StatisticRow | undefined;
                if (!active || !row) return null;
                return (
                  <ChartTooltip
                    title={row.name}
                    rows={[
                      { name: 'before', value: formatDuration(row.before, resolution), color: SERIES.before },
                      { name: 'after', value: formatDuration(row.after, resolution), color: SERIES.after },
                    ]}
                  />
                );
              }}
            />
            <Bar dataKey="before" fill={SERIES.before} maxBarSize={20} radius={[0, 4, 4, 0]} isAnimationActive={false}>
              <LabelList dataKey="before" content={medianLabel} />
            </Bar>
            <Bar dataKey="after" fill={SERIES.after} maxBarSize={20} radius={[0, 4, 4, 0]} isAnimationActive={false}>
              <LabelList dataKey="after" content={medianLabel} />
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
      <TableView caption="Summary statistics before and after">
        <thead>
          <tr>
            <th className={th}>Statistic</th>
            <th className={`${th} text-right`}>Before</th>
            <th className={`${th} text-right`}>After</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ name, before: value, after: next }) => (
            <tr key={name}>
              <td className={td}>{name}</td>
              <td className={`${td} text-right`}>{formatDuration(value, resolution)}</td>
              <td className={`${td} text-right`}>{formatDuration(next, resolution)}</td>
            </tr>
          ))}
        </tbody>
      </TableView>
    </figure>
  );
}

interface PairedRun {
  run: number;
  before?: number;
  after?: number;
}

/** Measured runs of both benchmarks by run number, to show spread and drift, not pairing. */
export function RunsComparisonChart({ before, after }: { before: Benchmark; after: Benchmark }) {
  const measured = (benchmark: Benchmark) => benchmark.runs.filter(({ phase }) => phase === 'measured');
  const count = Math.max(measured(before).length, measured(after).length);
  const points: PairedRun[] = Array.from({ length: count }, (_, index) => ({
    run: index + 1,
    before: measured(before)[index]?.durationMs,
    after: measured(after)[index]?.durationMs,
  }));
  const resolution = Math.max(before.resolutionMs, after.resolutionMs);
  // Dots help to count runs only while they are few enough to stay apart.
  const dot = count <= 30 ? { r: 4, strokeWidth: 2, stroke: 'var(--color-field)' } : false;

  return (
    <figure>
      <figcaption className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <span className="text-sm font-semibold">Measured runs, before and after, in ms</span>
        <Legend>
          <LegendKey color={SERIES.before} shape="line">
            Before
          </LegendKey>
          <LegendKey color={SERIES.after} shape="line">
            After
          </LegendKey>
        </Legend>
      </figcaption>
      <div className="h-56" role="img" aria-label="Line chart of every measured run, before and after. The table below lists them.">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={points} margin={{ top: 12, right: 12, bottom: 0, left: 0 }}>
            <CartesianGrid vertical={false} stroke="var(--color-grid)" />
            <XAxis dataKey="run" tick={AXIS_TICK} axisLine={AXIS_LINE} tickLine={false} interval="preserveStartEnd" minTickGap={12} />
            <YAxis tick={AXIS_TICK} axisLine={false} tickLine={false} width={44} tickFormatter={tick} />
            <Tooltip
              cursor={{ stroke: 'var(--color-muted)', strokeWidth: 1 }}
              content={({ active, payload, label }: TooltipContentProps) => {
                const point = payload[0]?.payload as PairedRun | undefined;
                if (!active || !point) return null;
                const rows = [
                  point.before === undefined ? null : { name: 'before', value: formatDuration(point.before, resolution), color: SERIES.before },
                  point.after === undefined ? null : { name: 'after', value: formatDuration(point.after, resolution), color: SERIES.after },
                ].filter((row) => row !== null);
                return <ChartTooltip title={`Measured run ${String(label)}`} rows={rows} />;
              }}
            />
            <Line dataKey="before" stroke={SERIES.before} strokeWidth={2} dot={dot ? { ...dot, fill: SERIES.before } : false} activeDot={{ r: 5, strokeWidth: 2, stroke: 'var(--color-field)' }} isAnimationActive={false} />
            <Line dataKey="after" stroke={SERIES.after} strokeWidth={2} dot={dot ? { ...dot, fill: SERIES.after } : false} activeDot={{ r: 5, strokeWidth: 2, stroke: 'var(--color-field)' }} isAnimationActive={false} />
          </LineChart>
        </ResponsiveContainer>
      </div>
      <TableView caption="Measured runs before and after">
        <thead>
          <tr>
            <th className={th}>Run</th>
            <th className={`${th} text-right`}>Before</th>
            <th className={`${th} text-right`}>After</th>
          </tr>
        </thead>
        <tbody>
          {points.map(({ run, before: value, after: next }) => (
            <tr key={run}>
              <td className={td}>{run}</td>
              <td className={`${td} text-right`}>{value === undefined ? '' : formatDuration(value, resolution)}</td>
              <td className={`${td} text-right`}>{next === undefined ? '' : formatDuration(next, resolution)}</td>
            </tr>
          ))}
        </tbody>
      </TableView>
    </figure>
  );
}

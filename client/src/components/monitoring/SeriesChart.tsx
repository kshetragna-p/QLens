import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis, type TooltipContentProps } from 'recharts';
import type { RatePoint } from '../../types/monitoring';

export interface ChartSeries {
  label: string;
  color: string;
  /** Reads the value of a point. Null leaves a gap: no rate could be computed there. */
  value: (point: RatePoint) => number | null;
}

interface SeriesChartProps {
  title: string;
  /** What the numbers are: their unit, and whether they are rates or gauges. */
  unit: string;
  points: RatePoint[];
  series: ChartSeries[];
  format: (value: number) => string;
  /** Bounds: a number, 'auto', or a function of the data's extreme, as Recharts accepts. */
  domain?: [Bound, Bound];
}

type Bound = number | 'auto' | ((extreme: number) => number);

const clock = (seconds: boolean) => (iso: string) =>
  new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', ...(seconds && { second: '2-digit' }), hour12: false });

/**
 * One line chart of monitoring samples. Gaps are left where no value exists, such as across a
 * statistics reset, rather than drawn through.
 */
export function SeriesChart({ title, unit, points, series, format, domain = [0, 'auto'] }: SeriesChartProps) {
  const data = points.map((point) => ({
    at: point.at,
    interval: point.intervalSeconds,
    ...Object.fromEntries(series.map((line) => [line.label, line.value(point)])),
  }));
  const latest = points.at(-1);
  // Over less than half an hour, minutes alone would repeat on the axis.
  const first = points[0];
  const short = first && latest ? Date.parse(latest.at) - Date.parse(first.at) < 30 * 60_000 : true;
  const hasValues = data.some((row) => series.some((line) => typeof row[line.label as keyof typeof row] === 'number'));

  return (
    <figure className="min-w-0 rounded border border-line bg-panel p-3">
      <figcaption className="mb-2 flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="font-medium">{title}</span>
        <span className="text-xs text-faint">{unit}</span>
        {series.length > 1 && (
          <span className="ml-auto flex flex-wrap gap-x-3 text-xs text-muted">
            {series.map((line) => (
              <span key={line.label} className="flex items-center gap-1.5">
                <span aria-hidden="true" className="h-0.5 w-3 rounded" style={{ background: line.color }} />
                {line.label}
                {latest && line.value(latest) !== null && <span className="font-mono text-ink tabular-nums">{format(line.value(latest) as number)}</span>}
              </span>
            ))}
          </span>
        )}
        {series.length === 1 && latest && series[0] && series[0].value(latest) !== null && (
          <span className="ml-auto font-mono text-sm tabular-nums">{format(series[0].value(latest) as number)}</span>
        )}
      </figcaption>
      <div className="h-36" role="img" aria-label={`${title}, ${unit}. ${points.length} points.`}>
        {hasValues ? (
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={data} margin={{ top: 4, right: 8, bottom: 0, left: 0 }}>
              <CartesianGrid vertical={false} stroke="var(--color-grid)" />
              <XAxis
                dataKey="at"
                tickFormatter={clock(short)}
                minTickGap={48}
                tick={{ fill: 'var(--color-muted)', fontSize: 11 }}
                axisLine={{ stroke: 'var(--color-line-strong)' }}
                tickLine={false}
              />
              <YAxis
                domain={domain}
                tickCount={4}
                tick={{ fill: 'var(--color-muted)', fontSize: 11 }}
                axisLine={false}
                tickLine={false}
                width={52}
                tickFormatter={format}
                allowDecimals
              />
              <Tooltip
                cursor={{ stroke: 'var(--color-line-strong)' }}
                isAnimationActive={false}
                content={({ active, payload, label }: TooltipContentProps) => {
                  if (!active || payload.length === 0) return null;
                  const row = payload[0]?.payload as { interval: number } | undefined;
                  return (
                    <div className="rounded border border-line-strong bg-raised px-2.5 py-1.5 text-xs shadow-lg">
                      <p className="mb-1 text-muted">
                        {new Date(String(label)).toLocaleTimeString()}
                        {row && `, over ${Math.round(row.interval)} s`}
                      </p>
                      {series.map((line) => {
                        const value = payload.find((item) => item.dataKey === line.label)?.value;
                        return (
                          <p key={line.label} className="flex items-center gap-1.5">
                            <span aria-hidden="true" className="h-0.5 w-3 rounded" style={{ background: line.color }} />
                            <span className="text-muted">{line.label}</span>
                            <span className="ml-auto pl-3 font-mono text-ink tabular-nums">{typeof value === 'number' ? format(value) : 'no value'}</span>
                          </p>
                        );
                      })}
                    </div>
                  );
                }}
              />
              {series.map((line) => (
                <Line
                  key={line.label}
                  dataKey={line.label}
                  stroke={line.color}
                  strokeWidth={2}
                  dot={false}
                  activeDot={{ r: 4, strokeWidth: 2, stroke: 'var(--color-panel)' }}
                  connectNulls={false}
                  isAnimationActive={false}
                />
              ))}
            </LineChart>
          </ResponsiveContainer>
        ) : (
          <p className="flex h-full items-center justify-center px-4 text-center text-sm text-muted">
            {points.length === 0 ? 'A rate needs two samples. The first one arrives within one sampling interval.' : 'No value in this window.'}
          </p>
        )}
      </div>
    </figure>
  );
}

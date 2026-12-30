import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis, type TooltipContentProps } from 'recharts';
import type { Benchmark, DatasetSize } from '../../types/benchmark';
import { formatCount, formatLatency } from '../../utils/format';
import { isAfter, labTag, latest, type LabExperiment } from '../../utils/lab';

const SIZES: DatasetSize[] = ['small', 'medium', 'large'];
const COLOR = { without: 'var(--color-series-2)', with: 'var(--color-series-3)' };

interface Row {
  size: DatasetSize;
  orders: number | null;
  without: number | null;
  with: number | null;
}

/** One row per dataset size that has a finished baseline, from the stored benchmarks. */
export function sizeRows(experimentId: string, benchmarks: Benchmark[]): Row[] {
  return SIZES.map((size) => {
    const before = latest(benchmarks, labTag(experimentId, size, 'before'));
    const candidate = latest(benchmarks, labTag(experimentId, size, 'after'));
    const after = isAfter(before, candidate) ? candidate : null;
    const done = (benchmark: Benchmark | null) => (benchmark?.status === 'done' ? benchmark : null);
    return {
      size,
      orders: done(before)?.environment.dataset?.orders ?? done(after)?.environment.dataset?.orders ?? null,
      without: done(before)?.statistics?.medianMs ?? null,
      with: done(after)?.statistics?.medianMs ?? null,
    };
  }).filter((row) => row.without !== null || row.with !== null);
}

export function SizeResults({
  experiment,
  benchmarks,
  current,
}: {
  experiment: LabExperiment;
  benchmarks: Benchmark[];
  current: DatasetSize | 'custom' | null;
}) {
  const rows = sizeRows(experiment.id, benchmarks);
  const missing = SIZES.filter((size) => !rows.some((row) => row.size === size));
  return (
    <section aria-labelledby="lab-sizes-title" className="space-y-3 rounded border border-line bg-panel p-4">
      <h3 id="lab-sizes-title" className="flex items-center gap-2 font-medium">
        <span className="text-faint tabular-nums">6.</span>
        Results across dataset sizes
      </h3>
      {rows.length === 0 ? (
        <p className="text-muted">No size measured yet. Run the steps above for the loaded dataset{current && current !== 'custom' ? ` (${current})` : ''}.</p>
      ) : (
        <>
          <div className="overflow-x-auto">
            <table className="w-full">
              <caption className="sr-only">Median time by dataset size, without and with the index</caption>
              <thead className="text-xs text-muted">
                <tr>
                  <th scope="col" className="px-2 py-1 text-left font-normal">
                    Size
                  </th>
                  <th scope="col" className="px-2 py-1 text-right font-normal">
                    Orders
                  </th>
                  <th scope="col" className="px-2 py-1 text-right font-normal">
                    Without index
                  </th>
                  <th scope="col" className="px-2 py-1 text-right font-normal">
                    With index
                  </th>
                  <th scope="col" className="px-2 py-1 text-right font-normal">
                    Speed-up
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.size} className="border-t border-line">
                    <td className="px-2 py-1">
                      {row.size}
                      {row.size === current && <span className="ml-1.5 text-xs text-faint">loaded now</span>}
                    </td>
                    <td className="px-2 py-1 text-right font-mono text-xs tabular-nums">{row.orders === null ? '\u2014' : formatCount(row.orders)}</td>
                    <td className="px-2 py-1 text-right font-mono text-xs tabular-nums">{row.without === null ? '\u2014' : formatLatency(row.without)}</td>
                    <td className="px-2 py-1 text-right font-mono text-xs tabular-nums">{row.with === null ? '\u2014' : formatLatency(row.with)}</td>
                    <td className="px-2 py-1 text-right font-mono text-xs tabular-nums">
                      {row.without !== null && row.with !== null && row.with > 0 ? `${(row.without / row.with).toFixed(1)}\u00d7` : '\u2014'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {rows.length >= 2 ? (
            <figure>
              <figcaption className="mb-1 flex flex-wrap items-baseline gap-x-4 text-xs">
                <span className="font-medium text-ink">
                  Median {experiment.measurement === 'database' ? 'database time' : 'round trip'}, ms, by number of orders
                </span>
                <span className="flex items-center gap-1.5 text-muted">
                  <span aria-hidden="true" className="h-0.5 w-3 rounded" style={{ background: COLOR.without }} />
                  Without index
                </span>
                <span className="flex items-center gap-1.5 text-muted">
                  <span aria-hidden="true" className="h-0.5 w-3 rounded" style={{ background: COLOR.with }} />
                  With index
                </span>
              </figcaption>
              <div className="h-48" role="img" aria-label="Line chart of median time by dataset size. The table above lists every value.">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart
                    data={rows.filter((row) => row.orders !== null).map((row) => ({ ...row, label: formatCount(row.orders as number) }))}
                    margin={{ top: 6, right: 12, bottom: 0, left: 0 }}
                  >
                    <CartesianGrid vertical={false} stroke="var(--color-grid)" />
                    <XAxis
                      dataKey="orders"
                      type="number"
                      scale="linear"
                      domain={[0, 'dataMax']}
                      ticks={rows.flatMap(({ orders }) => (orders === null ? [] : [orders]))}
                      tickFormatter={formatCount}
                      tick={{ fill: 'var(--color-muted)', fontSize: 11 }}
                      axisLine={{ stroke: 'var(--color-line-strong)' }}
                      tickLine={false}
                    />
                    <YAxis tick={{ fill: 'var(--color-muted)', fontSize: 11 }} axisLine={false} tickLine={false} width={48} />
                    <Tooltip
                      cursor={{ stroke: 'var(--color-line-strong)' }}
                      content={({ active, payload }: TooltipContentProps) => {
                        const row = payload[0]?.payload as (Row & { label: string }) | undefined;
                        if (!active || !row) return null;
                        return (
                          <div className="rounded border border-line-strong bg-raised px-2.5 py-1.5 text-xs shadow-lg">
                            <p className="mb-1 text-muted">
                              {row.size}, {row.label} orders
                            </p>
                            <p>Without index: {row.without === null ? 'not measured' : formatLatency(row.without)}</p>
                            <p>With index: {row.with === null ? 'not measured' : formatLatency(row.with)}</p>
                          </div>
                        );
                      }}
                    />
                    <Line
                      dataKey="without"
                      stroke={COLOR.without}
                      strokeWidth={2}
                      dot={{ r: 4, strokeWidth: 2, stroke: 'var(--color-panel)', fill: COLOR.without }}
                      isAnimationActive={false}
                    />
                    <Line
                      dataKey="with"
                      stroke={COLOR.with}
                      strokeWidth={2}
                      dot={{ r: 4, strokeWidth: 2, stroke: 'var(--color-panel)', fill: COLOR.with }}
                      isAnimationActive={false}
                    />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </figure>
          ) : null}
          {missing.length > 0 && (
            <p className="text-xs text-faint">
              Not measured: {missing.join(', ')}. Load a size with <code className="font-mono">npm run db:seed {missing[0]}</code>, then run steps 2
              to 5 here. Results are kept across reloads.
            </p>
          )}
        </>
      )}
    </section>
  );
}

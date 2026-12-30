import { useState, type ReactNode } from 'react';
import { navigate } from '../app/sections';
import { Segmented } from '../components/ui/Segmented';
import { StatusDot } from '../components/ui/States';
import { OperationsGuide } from '../components/workbench/OperationsGuide';
import { useOperations } from '../hooks/useOperations';
import { DEFAULT_SETTINGS, useSettings, type Settings } from '../state/settings';
import { useHealth } from '../state/health';
import { useWorkspace } from '../state/workspace';
import type { DatabaseEngine } from '../types/engine';
import { ENGINE_NAMES, formatBytes, formatCount } from '../utils/format';

const LAYOUT_KEYS = ['qlens-workspace-columns', 'qlens-workspace-rows'];

function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-4 border-b border-line py-2.5 last:border-b-0">
      <div>
        <p>{label}</p>
        {hint && <p className="text-xs text-faint">{hint}</p>}
      </div>
      <div className="justify-self-end">{children}</div>
    </div>
  );
}

function Group({ title, children, id }: { title: string; children: ReactNode; id: string }) {
  return (
    <section aria-labelledby={id} className="rounded border border-line bg-panel">
      <h2 id={id} className="border-b border-line px-4 py-2 font-medium">
        {title}
      </h2>
      <div className="px-4">{children}</div>
    </section>
  );
}

function NumberField({ label, value, min, max, step = 1, onChange }: { label: string; value: number; min: number; max: number; step?: number; onChange: (value: number) => void }) {
  return (
    <input
      type="number"
      aria-label={label}
      className="field w-28 text-right tabular-nums"
      value={value}
      min={min}
      max={max}
      step={step}
      onChange={(event) => {
        const next = Number(event.target.value);
        if (Number.isFinite(next)) onChange(Math.min(max, Math.max(min, Math.round(next))));
      }}
    />
  );
}

export default function SettingsPage() {
  const { settings, update, reset } = useSettings();
  const workspace = useWorkspace();
  const { health } = useHealth();
  const [guideEngine, setGuideEngine] = useState<DatabaseEngine>('postgres');
  const operations = useOperations(guideEngine);
  const [layoutReset, setLayoutReset] = useState(false);
  const bench = (change: Partial<Settings['benchmark']>) => update({ benchmark: { ...settings.benchmark, ...change } });

  return (
    <div className="h-full overflow-auto">
      <div className="mx-auto grid max-w-5xl gap-4 p-4 lg:grid-cols-2">
        <Group title="Query workspace" id="settings-workspace">
          <Row label="Rows to return" hint="The server reads one more, to tell whether there are more.">
            <select className="field" aria-label="Rows to return" value={settings.maxRows} onChange={(event) => update({ maxRows: Number(event.target.value) as Settings['maxRows'] })}>
              {[100, 500, 1000].map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
          </Row>
          <Row label="Time limit per query, ms" hint="Enforced by the database. The server allows 1,000 to 30,000 here.">
            <NumberField label="Time limit per query" value={settings.queryTimeoutMs} min={1000} max={30_000} step={1000} onChange={(queryTimeoutMs) => update({ queryTimeoutMs })} />
          </Row>
          <Row label="Explain button" hint="Analyze always runs the query and measures it.">
            <Segmented
              label="Explain button"
              value={settings.explainMode}
              onChange={(explainMode) => update({ explainMode })}
              options={[
                { value: 'estimated', label: 'Estimated' },
                { value: 'actual', label: 'Measured' },
              ]}
            />
          </Row>
          <Row label="Editor font size, px">
            <NumberField label="Editor font size" value={settings.editorFontSize} min={11} max={18} onChange={(editorFontSize) => update({ editorFontSize })} />
          </Row>
          <Row label="Wrap long lines in the editor">
            <input type="checkbox" aria-label="Wrap long lines in the editor" className="size-4 accent-[var(--color-brand-fill)]" checked={settings.editorWordWrap} onChange={(event) => update({ editorWordWrap: event.target.checked })} />
          </Row>
          <Row label="Panel sizes" hint="The workspace remembers how its panels were resized.">
            <button
              type="button"
              className="button"
              onClick={() => {
                for (const key of LAYOUT_KEYS) {
                  for (const stored of Object.keys(localStorage)) if (stored.includes(key)) localStorage.removeItem(stored);
                }
                setLayoutReset(true);
              }}
            >
              {layoutReset ? 'Reset. Applies after a reload' : 'Reset panel sizes'}
            </button>
          </Row>
        </Group>

        <Group title="Benchmark defaults" id="settings-benchmarks">
          <Row label="Measure" hint="Applies until a baseline fixes the settings of a comparison.">
            <Segmented
              label="Measure"
              value={settings.benchmark.measurement}
              onChange={(measurement) => bench({ measurement })}
              options={[
                { value: 'database', label: 'Database time' },
                { value: 'application', label: 'Application time' },
              ]}
            />
          </Row>
          <Row label="Warm-up runs" hint="0 to 20, recorded but not counted.">
            <NumberField label="Warm-up runs" value={settings.benchmark.warmupRuns} min={0} max={20} onChange={(warmupRuns) => bench({ warmupRuns })} />
          </Row>
          <Row label="Measured runs" hint="5 to 100.">
            <NumberField label="Measured runs" value={settings.benchmark.measuredRuns} min={5} max={100} onChange={(measuredRuns) => bench({ measuredRuns })} />
          </Row>
          <Row label="Limit per run, ms" hint="100 to 30,000.">
            <NumberField label="Limit per run" value={settings.benchmark.timeoutMs} min={100} max={30_000} step={100} onChange={(timeoutMs) => bench({ timeoutMs })} />
          </Row>
          <Row label="All preferences" hint="Kept in this browser only.">
            <button type="button" className="button" disabled={JSON.stringify(settings) === JSON.stringify(DEFAULT_SETTINGS)} onClick={reset}>
              Restore defaults
            </button>
          </Row>
        </Group>

        <Group title="Connections" id="settings-connections">
          {(['postgres', 'mongodb'] as DatabaseEngine[]).map((engine) => {
            const report = health.phase === 'reachable' ? health.report.databases[engine] : null;
            return (
              <Row key={engine} label={ENGINE_NAMES[engine]} hint={report?.status === 'up' ? `Database ${report.database}, version ${report.version}` : report ? report.error.message : 'The server is not responding.'}>
                <span className="flex items-center gap-1.5 text-muted">
                  <StatusDot status={report?.status ?? 'unknown'} />
                  {report?.status === 'up' ? `pool ${report.pool.inUse} in use of ${report.pool.max}` : 'not connected'}
                </span>
              </Row>
            );
          })}
          <p className="py-2.5 text-xs text-faint">Hosts, ports and users come from .env on the server. QLens never sends passwords to the page.</p>
        </Group>

        <Group title="Server limits" id="settings-limits">
          {operations ? (
            <>
              <Row label="Rows per query" hint="Default and maximum.">
                <span className="font-mono text-xs">
                  {formatCount(operations.limits.maxRows.default)} / {formatCount(operations.limits.maxRows.max)}
                </span>
              </Row>
              <Row label="Time limit, ms" hint="Default and maximum.">
                <span className="font-mono text-xs">
                  {formatCount(operations.limits.timeoutMs.default)} / {formatCount(operations.limits.timeoutMs.max)}
                </span>
              </Row>
              <Row label="Longest query">
                <span className="font-mono text-xs">{formatCount(operations.limits.maxQueryLength)} characters</span>
              </Row>
              <Row label="Largest result">
                <span className="font-mono text-xs">{formatBytes(operations.limits.maxResultBytes)}</span>
              </Row>
              <Row label="Longest value shown">
                <span className="font-mono text-xs">{formatCount(operations.limits.maxValueLength)} characters</span>
              </Row>
            </>
          ) : (
            <p className="py-2.5 text-muted">Reading the limits from the server</p>
          )}
        </Group>

        <section aria-labelledby="settings-operations" className="rounded border border-line bg-panel p-4 lg:col-span-2">
          <div className="flex items-center gap-3">
            <h2 id="settings-operations" className="flex-1 font-medium">
              What each database accepts
            </h2>
            <Segmented
              label="Database"
              value={guideEngine}
              onChange={setGuideEngine}
              options={[
                { value: 'postgres', label: 'PostgreSQL' },
                { value: 'mongodb', label: 'MongoDB' },
              ]}
            />
          </div>
          {operations && (
            <OperationsGuide
              key={guideEngine}
              operations={operations}
              onUseExample={(query) => {
                workspace.openQuery(guideEngine, query);
                navigate('workspace');
              }}
            />
          )}
        </section>
      </div>
    </div>
  );
}

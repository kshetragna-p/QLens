import { StatusDot } from '../components/ui/States';
import { isRunning } from '../hooks/useBenchmarks';
import { useHealth } from '../state/health';
import { useWorkspace } from '../state/workspace';
import type { DatabaseEngine } from '../types/engine';
import { ENGINE_NAMES, formatLatency, formatTime, formatUptime } from '../utils/format';

/** One line of facts from the last health check, every five seconds. */
export function StatusBar() {
  const { benchmarks } = useWorkspace();
  const { health } = useHealth();
  const benchmarking = (['postgres', 'mongodb'] as const).some(
    (engine) => isRunning(benchmarks.state[engine].before) || isRunning(benchmarks.state[engine].after),
  );

  return (
    <footer
      aria-label="Status"
      className="col-span-2 flex h-6 items-center gap-5 overflow-hidden border-t border-line bg-panel px-3 text-xs whitespace-nowrap text-muted"
    >
      {health.phase === 'checking' && (
        <span className="flex items-center gap-1.5">
          <StatusDot status="unknown" /> Checking the server
        </span>
      )}
      {health.phase === 'unreachable' && (
        <span className="flex items-center gap-1.5 text-down">
          <StatusDot status="down" /> The QLens server is not responding. Start it with npm run dev.
        </span>
      )}
      {health.phase === 'reachable' && (
        <>
          <span className="flex items-center gap-1.5">
            <StatusDot status="up" /> Server up {formatUptime(health.report.uptimeSeconds)}
          </span>
          {(['postgres', 'mongodb'] as DatabaseEngine[]).map((engine) => {
            const database = health.report.databases[engine];
            return (
              <span key={engine} className="flex items-center gap-1.5">
                <StatusDot status={database.status} />
                {database.status === 'up'
                  ? `${ENGINE_NAMES[engine]} ${database.version}, ${formatLatency(database.latencyMs)}`
                  : `${ENGINE_NAMES[engine]} not connected`}
              </span>
            );
          })}
          {benchmarking && <span className="text-warn">Benchmark running: index changes wait</span>}
          <span className="ml-auto max-md:hidden">Checked {formatTime(health.report.checkedAt)}</span>
        </>
      )}
    </footer>
  );
}

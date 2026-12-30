import { navigate } from '../app/sections';
import { BenchmarkPanel } from '../components/benchmark/BenchmarkPanel';
import { finished } from '../hooks/useBenchmarks';
import { useWorkspace } from '../state/workspace';

export default function BenchmarksPage() {
  const { engine, work, benchmarks, touched } = useWorkspace();
  const state = benchmarks.state[engine];

  return (
    <BenchmarkPanel
      key={engine}
      engine={engine}
      query={work.draft}
      state={state}
      onSettingsChange={(settings) => benchmarks.setSettings(engine, settings)}
      onRun={(slot, settings) => {
        void benchmarks.run(engine, slot, work.draft, settings, finished(state.before)).then(touched);
      }}
      onCancel={(slot) => void benchmarks.cancel(slot)}
      onReset={() => benchmarks.reset(engine)}
      onShowIndexes={() => navigate('advisor')}
    />
  );
}

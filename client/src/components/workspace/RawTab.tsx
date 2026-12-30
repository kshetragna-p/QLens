import { Braces } from 'lucide-react';
import { useState } from 'react';
import type { RawResponses } from '../../state/workspace';
import { formatTime } from '../../utils/format';
import { CopyButton } from '../ui/CopyButton';
import { Segmented } from '../ui/Segmented';
import { EmptyState } from '../ui/States';

const NAMES = { run: 'Run', explain: 'Explain', advise: 'Analyze' } as const;
type Kind = keyof typeof NAMES;

/** The last successful reply of each kind, exactly as the API sent it. */
export function RawTab({ raw }: { raw: RawResponses }) {
  const available = (Object.keys(NAMES) as Kind[]).filter((kind) => raw[kind]);
  const newest = [...available].sort((a, b) => (raw[b]?.at ?? '').localeCompare(raw[a]?.at ?? ''))[0];
  const [chosen, setChosen] = useState<Kind | null>(null);
  const kind = chosen && raw[chosen] ? chosen : newest;
  const entry = kind ? raw[kind] : undefined;

  if (!kind || !entry) {
    return (
      <EmptyState icon={<Braces size={22} />} title="No response yet">
        Run, explain or analyze a query. Its JSON reply from the QLens API appears here.
      </EmptyState>
    );
  }

  const text = JSON.stringify(entry.body, null, 2);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-9 shrink-0 items-center gap-3 border-b border-line px-2">
        <Segmented
          label="Response"
          options={available.map((value) => ({ value, label: NAMES[value] }))}
          value={kind}
          onChange={setChosen}
        />
        <span className="text-xs text-faint">
          Received {formatTime(entry.at)}, {(text.length / 1024).toFixed(1)} kB
        </span>
        <span className="ml-auto">
          <CopyButton text={text} label="Copy the JSON" />
        </span>
      </div>
      <pre className="min-h-0 flex-1 overflow-auto p-3 font-mono text-xs leading-relaxed text-ink/90">{text}</pre>
    </div>
  );
}

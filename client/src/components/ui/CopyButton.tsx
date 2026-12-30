import { Check, Copy } from 'lucide-react';
import { useState } from 'react';
import { Tooltip } from './Tooltip';

/** Copies text to the clipboard and says so. Clipboards can refuse, and then it says that. */
export function CopyButton({ text, label, disabled = false }: { text: string; label: string; disabled?: boolean }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setState('copied');
    } catch {
      setState('failed');
    }
    window.setTimeout(() => setState('idle'), 1500);
  }

  const tip = state === 'copied' ? 'Copied' : state === 'failed' ? 'The browser blocked the clipboard' : label;
  return (
    <Tooltip label={tip}>
      <button type="button" className="icon-button" aria-label={label} disabled={disabled} onClick={() => void copy()}>
        {state === 'copied' ? <Check size={15} className="text-up" /> : <Copy size={15} />}
      </button>
    </Tooltip>
  );
}

import type { ReactNode } from 'react';

interface SegmentedProps<T extends string> {
  label: string;
  options: { value: T; label: ReactNode; title?: string }[];
  value: T;
  onChange: (value: T) => void;
  disabled?: boolean;
}

/** A small group of mutually exclusive buttons, such as Estimated and Actual. */
export function Segmented<T extends string>({ label, options, value, onChange, disabled = false }: SegmentedProps<T>) {
  return (
    <div role="group" aria-label={label} className="inline-flex h-7.5 shrink-0 rounded border border-line-strong bg-field p-0.5">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === value}
          title={option.title}
          disabled={disabled}
          onClick={() => onChange(option.value)}
          className="flex cursor-pointer items-center gap-1.5 rounded-[3px] px-2.5 text-muted hover:text-ink disabled:cursor-not-allowed disabled:opacity-60 aria-pressed:bg-raised aria-pressed:text-ink"
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

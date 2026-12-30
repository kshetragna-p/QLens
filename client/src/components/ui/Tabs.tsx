import { useRef, type KeyboardEvent, type ReactNode } from 'react';

export interface TabItem<T extends string> {
  id: T;
  label: string;
  /** A count or short status after the label. */
  badge?: ReactNode;
}

interface TabsProps<T extends string> {
  label: string;
  items: TabItem<T>[];
  value: T;
  onChange: (value: T) => void;
  /** Ids are `${idPrefix}-tab-${id}`; the panel uses `${idPrefix}-panel`. */
  idPrefix: string;
  className?: string;
}

/** A tab list with the keyboard behaviour screen-reader users expect: arrows, Home and End. */
export function Tabs<T extends string>({ label, items, value, onChange, idPrefix, className = '' }: TabsProps<T>) {
  const list = useRef<HTMLDivElement>(null);

  function onKeyDown(event: KeyboardEvent) {
    // Moves from the focused tab, which may not be the selected one.
    const focused = (event.target as HTMLElement).id;
    const index = items.findIndex(({ id }) => `${idPrefix}-tab-${id}` === focused);
    const next = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: items.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const target = items[(next + items.length) % items.length];
    if (!target) return;
    onChange(target.id);
    list.current?.querySelector<HTMLButtonElement>(`#${idPrefix}-tab-${target.id}`)?.focus();
  }

  return (
    <div ref={list} role="tablist" aria-label={label} onKeyDown={onKeyDown} className={`flex min-w-0 gap-1 overflow-x-auto ${className}`}>
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          role="tab"
          id={`${idPrefix}-tab-${item.id}`}
          aria-selected={item.id === value}
          aria-controls={`${idPrefix}-panel`}
          tabIndex={item.id === value ? 0 : -1}
          onClick={() => onChange(item.id)}
          className="-mb-px flex h-8 shrink-0 cursor-pointer items-center gap-1.5 border-b-2 border-transparent px-2 text-muted hover:text-ink aria-selected:border-brand aria-selected:text-ink"
        >
          {item.label}
          {item.badge !== undefined && <span className="text-xs text-faint tabular-nums">{item.badge}</span>}
        </button>
      ))}
    </div>
  );
}

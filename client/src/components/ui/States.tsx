import { CircleExclamationPoint, LoaderCircle } from 'lucide-react';
import type { ReactNode } from 'react';

/** What a panel shows before there is anything in it: what it is for, and how to fill it. */
export function EmptyState({ icon, title, children }: { icon?: ReactNode; title: string; children?: ReactNode }) {
  return (
    <div className="flex h-full min-h-32 flex-col items-center justify-center gap-2 px-6 py-8 text-center">
      {icon && <span className="text-faint">{icon}</span>}
      <p className="font-medium">{title}</p>
      {children && <div className="max-w-md text-muted">{children}</div>}
    </div>
  );
}

export function Loading({ children }: { children: ReactNode }) {
  return (
    <p role="status" className="flex items-center gap-2 p-4 text-muted">
      <LoaderCircle size={15} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
      {children}
    </p>
  );
}

export function InlineError({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="flex items-start gap-2 text-down">
      <CircleExclamationPoint size={15} className="mt-0.5 shrink-0" aria-hidden="true" />
      <span>{children}</span>
    </p>
  );
}

/** A label and one number, with where it came from underneath. */
export function Metric({ label, value, detail }: { label: string; value: ReactNode; detail?: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="eyebrow">{label}</dt>
      <dd className="mt-0.5 truncate font-mono text-[1.05rem] text-ink tabular-nums">{value}</dd>
      {detail && <dd className="mt-0.5 text-xs text-faint">{detail}</dd>}
    </div>
  );
}

/** The header line of a panel: a title, then actions on the right. */
export function PanelHeader({ title, children, id }: { title: ReactNode; children?: ReactNode; id?: string }) {
  return (
    <div className="flex h-9 shrink-0 items-center gap-2 border-b border-line px-3">
      <h2 id={id} className="min-w-0 flex-1 truncate font-medium">
        {title}
      </h2>
      {children}
    </div>
  );
}

export function StatusDot({ status }: { status: 'up' | 'down' | 'unknown' | 'warn' }) {
  const colour = { up: 'bg-up', down: 'bg-down', warn: 'bg-warn', unknown: 'bg-faint' }[status];
  return <span aria-hidden="true" className={`inline-block size-2 shrink-0 rounded-full ${colour}`} />;
}

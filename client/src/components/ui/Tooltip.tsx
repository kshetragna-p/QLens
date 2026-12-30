import { cloneElement, useId, useRef, useState, type ReactElement } from 'react';

interface TooltipProps {
  label: string;
  /** Shown after the label, as keys, for example "Ctrl+Enter". */
  shortcut?: string;
  side?: 'top' | 'bottom' | 'right';
  /** One focusable element, which gets aria-describedby. */
  children: ReactElement<{ 'aria-describedby'?: string }>;
}

/**
 * A short description that appears on hover and on keyboard focus. It describes the control,
 * so screen readers read it too; the control still needs its own name.
 */
export function Tooltip({ label, shortcut, side = 'bottom', children }: TooltipProps) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const timer = useRef<number | undefined>(undefined);

  const show = (delay: number) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setOpen(true), delay);
  };
  const hide = () => {
    window.clearTimeout(timer.current);
    setOpen(false);
  };

  const position = {
    top: 'bottom-full left-1/2 mb-1.5 -translate-x-1/2',
    bottom: 'top-full left-1/2 mt-1.5 -translate-x-1/2',
    right: 'left-full top-1/2 ml-2 -translate-y-1/2',
  }[side];

  return (
    <span
      className="relative inline-flex"
      onPointerEnter={() => show(350)}
      onPointerLeave={hide}
      onFocus={() => show(0)}
      onBlur={hide}
      onKeyDown={(event) => event.key === 'Escape' && hide()}
    >
      {cloneElement(children, { 'aria-describedby': id })}
      <span
        id={id}
        role="tooltip"
        className={`pointer-events-none absolute z-50 rounded border border-line-strong bg-raised px-2 py-1 text-xs whitespace-nowrap text-ink shadow-lg ${position} ${open ? '' : 'hidden'}`}
      >
        {label}
        {shortcut && <kbd className="ml-2">{shortcut}</kbd>}
      </span>
    </span>
  );
}

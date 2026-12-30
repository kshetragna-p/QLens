import { useEffect, useRef, useState } from 'react';
import { ApiError, applyIndexChange, prepareIndexChange, type IndexChangeRequest } from '../../api/databases';
import type { IndexChange, PreparedChange } from '../../types/advisor';
import type { DatabaseEngine } from '../../types/engine';

interface ConfirmChangeDialogProps {
  engine: DatabaseEngine;
  /** The change to confirm. Null keeps the dialog closed. */
  request: IndexChangeRequest | null;
  onClose: () => void;
  onDone: (change: IndexChange) => void;
}

type Step =
  | { phase: 'preparing' }
  | { phase: 'ready'; prepared: PreparedChange }
  | { phase: 'applying'; prepared: PreparedChange }
  | { phase: 'failed'; message: string; prepared?: PreparedChange };

/**
 * The server checks the request and returns the exact command before anything runs. Only
 * the button in this dialog sends the confirmation token back.
 */
export function ConfirmChangeDialog({ engine, request, onClose, onDone }: ConfirmChangeDialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [step, setStep] = useState<Step>({ phase: 'preparing' });

  useEffect(() => {
    if (!request) return;
    // The parent gives each request a new key, so the step starts at 'preparing'.
    dialog.current?.showModal();
    let current = true;
    prepareIndexChange(engine, request).then(
      (prepared) => current && setStep({ phase: 'ready', prepared }),
      (error: unknown) => current && setStep({ phase: 'failed', message: messageOf(error) }),
    );
    return () => {
      current = false;
    };
  }, [engine, request]);

  const close = () => {
    dialog.current?.close();
    onClose();
  };

  async function confirm(prepared: PreparedChange) {
    setStep({ phase: 'applying', prepared });
    try {
      const { change } = await applyIndexChange(engine, prepared.confirmationToken);
      dialog.current?.close();
      onDone(change);
    } catch (error) {
      setStep({ phase: 'failed', message: messageOf(error), prepared });
    }
  }

  const creating = request?.action === 'create';
  const prepared = 'prepared' in step ? step.prepared : undefined;

  return (
    <dialog
      ref={dialog}
      onCancel={onClose}
      aria-labelledby="confirm-change-title"
      className="m-auto w-[min(40rem,calc(100vw-2rem))] rounded border border-line bg-page p-0 text-ink backdrop:bg-ink/40"
    >
      <div className="space-y-3 p-5">
        <h2 id="confirm-change-title" className="text-lg font-semibold">
          {creating ? 'Create this index?' : 'Drop this index?'}
        </h2>
        {step.phase === 'preparing' && <p className="text-muted">Checking the request with the server</p>}
        {prepared && (
          <>
            <p className="text-sm text-muted">QLens will run exactly this, with the maintenance user:</p>
            <pre className="overflow-x-auto rounded border border-line bg-field p-3 font-mono text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">
              {prepared.command}
            </pre>
            {prepared.warnings.length > 0 && (
              <ul className="list-disc space-y-1 pl-5 text-sm">
                {prepared.warnings.map((warning) => (
                  <li key={warning}>{warning}</li>
                ))}
              </ul>
            )}
          </>
        )}
        {step.phase === 'failed' && (
          <p role="alert" className="text-sm text-down">
            {step.message}
          </p>
        )}
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" className="button" onClick={close}>
            {step.phase === 'failed' ? 'Close' : 'Cancel'}
          </button>
          {prepared && step.phase !== 'failed' && (
            <button
              type="button"
              className="button-primary"
              disabled={step.phase === 'applying'}
              onClick={() => void confirm(prepared)}
            >
              {step.phase === 'applying'
                ? creating
                  ? 'Creating'
                  : 'Dropping'
                : creating
                  ? 'Create index'
                  : 'Drop index'}
            </button>
          )}
        </div>
      </div>
    </dialog>
  );
}

const messageOf = (error: unknown) => (error instanceof ApiError ? error.message : String(error));

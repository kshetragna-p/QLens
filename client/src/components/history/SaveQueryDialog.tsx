import { useEffect, useRef, useState } from 'react';
import { saveQuery } from '../../api/history';
import type { DatabaseEngine } from '../../types/engine';
import type { SavedQuery } from '../../types/history';
import { ENGINE_NAMES } from '../../utils/format';

interface SaveQueryDialogProps {
  /** The query to save. Null keeps the dialog closed. */
  query: { engine: DatabaseEngine; text: string } | null;
  onClose: () => void;
  onSaved: (saved: SavedQuery) => void;
}

/** Names a query and saves it on the server. A name is used once per database. */
export function SaveQueryDialog({ query, onClose, onSaved }: SaveQueryDialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (query) dialog.current?.showModal();
  }, [query]);

  const reset = () => {
    setName('');
    setError(null);
  };

  const close = () => {
    dialog.current?.close();
    reset();
    onClose();
  };

  async function save() {
    if (!query) return;
    setSaving(true);
    try {
      const saved = await saveQuery({
        name: name.trim(),
        engine: query.engine,
        query: query.text,
      });
      dialog.current?.close();
      reset();
      onSaved(saved);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setSaving(false);
    }
  }

  return (
    <dialog
      ref={dialog}
      onCancel={() => {
        reset();
        onClose();
      }}
      aria-labelledby="save-query-title"
      className="m-auto w-[min(34rem,calc(100vw-2rem))] rounded border border-line bg-page p-0 text-ink backdrop:bg-ink/40"
    >
      <form
        className="space-y-3 p-5"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <h2 id="save-query-title" className="text-lg font-semibold">
          Save this {query ? ENGINE_NAMES[query.engine] : ''} query
        </h2>
        <pre className="max-h-40 overflow-auto rounded border border-line bg-field p-2.5 font-mono text-xs whitespace-pre-wrap">{query?.text}</pre>
        <label className="block">
          <span className="mb-1 block text-sm text-muted">Name</span>
          <input
            className="field w-full"
            value={name}
            maxLength={120}
            required
            autoFocus
            onChange={(event) => setName(event.target.value)}
            placeholder="For example: orders of one customer"
          />
        </label>
        {error && (
          <p role="alert" className="text-sm text-down">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" className="button" onClick={close}>
            Cancel
          </button>
          <button type="submit" className="button-primary" disabled={saving || name.trim() === ''}>
            {saving ? 'Saving' : 'Save query'}
          </button>
        </div>
      </form>
    </dialog>
  );
}

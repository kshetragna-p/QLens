import { useEffect, useState } from 'react';
import { fetchOperations } from '../api/databases';
import type { DatabaseEngine } from '../types/engine';
import type { SupportedOperations } from '../types/operations';

/** Undefined until loaded. A failure needs no message: the rest of the page reports it. */
export function useOperations(engine: DatabaseEngine): SupportedOperations | undefined {
  const [operations, setOperations] = useState<SupportedOperations>();

  useEffect(() => {
    const controller = new AbortController();
    fetchOperations(engine, controller.signal).then(setOperations, () => undefined);
    return () => controller.abort();
  }, [engine]);

  return operations?.engine === engine ? operations : undefined;
}

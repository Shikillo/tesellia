import { useCallback, useEffect, useRef, useState } from 'react';

export type SaveStatus = 'saved' | 'dirty' | 'saving' | 'error';

/**
 * Debounced saving. `schedule(value)` queues the latest value; it is written
 * after `delay` ms of quiet, on `flush()`, or when the component unmounts.
 * Mount the owning component with a `key` per document so unmount-flush
 * always writes to the right document.
 */
export function useAutosave<T>(save: (value: T) => Promise<void>, delay = 400) {
  const [status, setStatus] = useState<SaveStatus>('saved');
  const [error, setError] = useState<string | null>(null);
  const pending = useRef<{ value: T } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveRef = useRef(save);
  saveRef.current = save;

  const flush = useCallback(async () => {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    const next = pending.current;
    if (!next) return;
    pending.current = null;
    setStatus('saving');
    try {
      await saveRef.current(next.value);
      setStatus(pending.current ? 'dirty' : 'saved');
      setError(null);
    } catch (e) {
      setStatus('error');
      setError((e as Error).message);
    }
  }, []);

  const schedule = useCallback(
    (value: T) => {
      pending.current = { value };
      setStatus('dirty');
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(flush, delay);
    },
    [flush, delay],
  );

  /** Drop unsaved changes (e.g. the document is being deleted). */
  const cancel = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    pending.current = null;
  }, []);

  useEffect(() => {
    const onHide = () => void flush();
    window.addEventListener('beforeunload', onHide);
    return () => {
      window.removeEventListener('beforeunload', onHide);
      void flush();
    };
  }, [flush]);

  return { schedule, flush, cancel, status, error };
}

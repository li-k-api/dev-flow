export const MEMO_SAVE_DEBOUNCE_MS = 500;

/**
 * Coordinates debounced and immediate memo saves with single-flight latest-wins
 * serialization so an older debounced timer or slow in-flight PUT can never
 * overwrite a newer note edit, rename, deletion, or activeId switch.
 */
export function createMemoPersistCoordinator({
  persist,
  onStatusChange,
  debounceMs = MEMO_SAVE_DEBOUNCE_MS,
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (id) => clearTimeout(id),
}) {
  let timerId = null;
  let pendingTimerSnapshot = null;
  let queuedSnapshot = null;
  let inFlightPromise = null;
  let disposed = false;

  const emitStatus = (status) => {
    if (!disposed) {
      onStatusChange?.(status);
    }
  };

  const clearDebounceTimer = () => {
    if (timerId !== null) {
      clearTimer(timerId);
      timerId = null;
    }
    pendingTimerSnapshot = null;
  };

  const enqueueSave = (snapshot) => {
    queuedSnapshot = snapshot;
    emitStatus('saving');
    if (inFlightPromise !== null) {
      return inFlightPromise;
    }

    inFlightPromise = (async () => {
      while (queuedSnapshot !== null) {
        const current = queuedSnapshot;
        queuedSnapshot = null;
        try {
          await persist(current.notes, current.activeId);
          if (queuedSnapshot === null && timerId === null) {
            emitStatus('saved');
          }
        } catch {
          if (queuedSnapshot === null && timerId === null) {
            emitStatus('error');
          }
        }
      }
      inFlightPromise = null;
    })();

    return inFlightPromise;
  };

  const schedule = (notes, activeId) => {
    if (disposed) return;
    clearDebounceTimer();
    const snapshot = { notes, activeId };
    pendingTimerSnapshot = snapshot;
    emitStatus('saving');
    timerId = setTimer(() => {
      timerId = null;
      const snap = pendingTimerSnapshot;
      pendingTimerSnapshot = null;
      if (snap !== null) {
        void enqueueSave(snap);
      }
    }, debounceMs);
  };

  const flushNow = (notes, activeId) => {
    if (disposed) return Promise.resolve();
    clearDebounceTimer();
    return enqueueSave({ notes, activeId });
  };

  const cancelPending = () => {
    clearDebounceTimer();
    queuedSnapshot = null;
  };

  const dispose = ({ flush = true } = {}) => {
    const unsent = pendingTimerSnapshot;
    clearDebounceTimer();
    disposed = true;
    if (flush && unsent !== null) {
      return enqueueSave(unsent);
    }
    return inFlightPromise ?? Promise.resolve();
  };

  return {
    schedule,
    flushNow,
    cancelPending,
    dispose,
  };
}

import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';

/** How long to keep re-applying a position while the list is still filling in. */
const RESTORE_WINDOW_MS = 1500;
const USER_SCROLL_EVENTS = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;

/**
 * Remember a scroll container's position per `key` and put it back whenever the
 * container is shown again: after closing a detail view, switching back to the tab,
 * or returning to the same list (e.g. clearing a filter). A key with no saved
 * position starts at the top.
 *
 * With `onlyCurrentKey`, moving to another key forgets every saved position, so a
 * view opened afresh (an issue's detail) starts at the top, while hiding and showing
 * the same view (switching tabs) still keeps its place.
 *
 * Spread the result on the scrolling element: `<div ref={s.ref} onScroll={s.onScroll}>`.
 */
export function useScrollMemory<T extends HTMLElement = HTMLDivElement>(
  key: string,
  visible: boolean,
  { onlyCurrentKey = false }: { onlyCurrentKey?: boolean } = {},
) {
  const ref = useRef<T | null>(null);
  const positions = useRef(new Map<string, number>());
  const keyRef = useRef(key);
  const restoringRef = useRef(false);
  const cancelRestoreRef = useRef<(() => void) | null>(null);

  const onScroll = useCallback(() => {
    const el = ref.current;
    // Hidden containers (display: none) report 0; never let that overwrite a position.
    if (!el || el.clientHeight === 0 || restoringRef.current) return;
    positions.current.set(keyRef.current, el.scrollTop);
  }, []);

  useLayoutEffect(() => {
    if (onlyCurrentKey && keyRef.current !== key) positions.current.clear();
    keyRef.current = key;
    if (!visible) {
      cancelRestoreRef.current?.();
      return;
    }
    const el = ref.current;
    if (!el) return;
    cancelRestoreRef.current?.();

    const target = positions.current.get(key) ?? 0;
    el.scrollTop = target;
    if (target <= 0 || Math.abs(el.scrollTop - target) <= 1) return;

    // The list is shorter than it was (still loading or re-rendering):
    // keep applying the position for a moment, until the user scrolls themselves.
    restoringRef.current = true;
    let frame = 0;
    const startedAt = performance.now();
    const stop = () => {
      if (!restoringRef.current) return;
      restoringRef.current = false;
      cancelAnimationFrame(frame);
      for (const ev of USER_SCROLL_EVENTS) el.removeEventListener(ev, stop);
      cancelRestoreRef.current = null;
    };
    const tick = () => {
      el.scrollTop = target;
      if (
        Math.abs(el.scrollTop - target) <= 1 ||
        performance.now() - startedAt > RESTORE_WINDOW_MS
      ) {
        stop();
        return;
      }
      frame = requestAnimationFrame(tick);
    };
    for (const ev of USER_SCROLL_EVENTS) el.addEventListener(ev, stop, { passive: true });
    cancelRestoreRef.current = stop;
    frame = requestAnimationFrame(tick);
  }, [key, visible, onlyCurrentKey]);

  useEffect(() => () => cancelRestoreRef.current?.(), []);

  return { ref, onScroll };
}

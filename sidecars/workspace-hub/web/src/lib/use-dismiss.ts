import { type RefObject, useEffect, useRef } from 'react';

interface DismissOptions {
  /** Also close when the window is resized (for menus placed at fixed coordinates). */
  closeOnResize?: boolean;
  /** Also close when this element scrolls (the menu would drift away from its target). */
  scrollContainer?: HTMLElement | null;
}

/**
 * Close a popup on a click outside `ref`, on Escape, and optionally on resize or scroll.
 * Shared by every dropdown and context menu so they behave the same.
 */
export function useDismiss(
  open: boolean,
  ref: RefObject<HTMLElement | null>,
  onDismiss: () => void,
  { closeOnResize = false, scrollContainer = null }: DismissOptions = {},
): void {
  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;

  useEffect(() => {
    if (!open) return;
    const dismiss = () => onDismissRef.current();
    const onMouseDown = (ev: MouseEvent) => {
      if (ref.current && !ref.current.contains(ev.target as Node)) dismiss();
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') dismiss();
    };
    document.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    if (closeOnResize) window.addEventListener('resize', dismiss);
    scrollContainer?.addEventListener('scroll', dismiss);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
      if (closeOnResize) window.removeEventListener('resize', dismiss);
      scrollContainer?.removeEventListener('scroll', dismiss);
    };
  }, [open, ref, closeOnResize, scrollContainer]);
}

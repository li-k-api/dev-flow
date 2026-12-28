import { type ReactNode, useLayoutEffect, useRef, useState } from 'react';
import { useDismiss } from '@/lib/use-dismiss';

const VIEWPORT_MARGIN = 8;

interface ContextMenuProps {
  /** Pointer position the menu opens at (clientX / clientY). */
  x: number;
  y: number;
  label: string;
  onClose: () => void;
  /** Close when this element scrolls, e.g. the editor the menu belongs to. */
  scrollContainer?: HTMLElement | null;
  minWidthClassName?: string;
  children: ReactNode;
}

/**
 * Right-click menu at the pointer. It measures itself before painting and shifts
 * to stay inside the window, so callers never have to estimate its size.
 */
export function ContextMenu({
  x,
  y,
  label,
  onClose,
  scrollContainer = null,
  minWidthClassName = 'min-w-[196px]',
  children,
}: ContextMenuProps) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState({ left: x, top: y });

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const { width, height } = el.getBoundingClientRect();
    const left = Math.max(
      VIEWPORT_MARGIN,
      Math.min(x, window.innerWidth - width - VIEWPORT_MARGIN),
    );
    const top = Math.max(
      VIEWPORT_MARGIN,
      Math.min(y, window.innerHeight - height - VIEWPORT_MARGIN),
    );
    setPos((prev) => (prev.left === left && prev.top === top ? prev : { left, top }));
  }, [x, y]);

  useDismiss(true, ref, onClose, { closeOnResize: true, scrollContainer });

  return (
    <div
      ref={ref}
      role="menu"
      aria-label={label}
      style={{ left: `${pos.left}px`, top: `${pos.top}px` }}
      className={`fixed z-50 max-h-[calc(100vh-16px)] max-w-[calc(100vw-16px)] overflow-y-auto ${minWidthClassName} rounded-md border border-[var(--ui-border-strong)] bg-[var(--ui-card)] p-1 text-xs text-[var(--ui-fg)] shadow-lg`}
    >
      {children}
    </div>
  );
}

interface MenuItemProps {
  icon?: ReactNode;
  shortcut?: string;
  onSelect: () => void;
  children: ReactNode;
}

export function MenuItem({ icon, shortcut, onSelect, children }: MenuItemProps) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onSelect}
      className="flex w-full items-center gap-2 rounded px-2.5 py-2 sm:py-1.5 text-left hover:bg-[var(--ui-hover)] cursor-pointer"
    >
      {icon}
      <span className="flex-1">{children}</span>
      {shortcut ? (
        <span className="font-mono-code text-[10.5px] text-[var(--ui-muted)]">{shortcut}</span>
      ) : null}
    </button>
  );
}

export function MenuSeparator() {
  return <div role="separator" className="my-1 h-px bg-[var(--ui-border)]" />;
}

import { type RefObject, useEffect } from 'react';
import { copyAndNotify } from '@/lib/notify';
import { copyTextToClipboard } from '@/lib/sidecar';

const copyResetTimers = new WeakMap<HTMLButtonElement, number>();

/** Select only `container` contents on Cmd/Ctrl+A when focus is outside editable inputs. */
export function handleScopedSelectAll(
  e: {
    metaKey: boolean;
    ctrlKey: boolean;
    altKey: boolean;
    shiftKey: boolean;
    key: string;
    code: string;
    target: EventTarget | null;
    preventDefault: () => void;
  },
  container: HTMLElement | null,
): void {
  if (
    !(e.metaKey || e.ctrlKey) ||
    e.altKey ||
    e.shiftKey ||
    (e.key.toLowerCase() !== 'a' && e.code !== 'KeyA')
  ) {
    return;
  }

  const target = e.target;
  if (
    target instanceof HTMLElement &&
    (target.tagName === 'INPUT' ||
      target.tagName === 'TEXTAREA' ||
      target.tagName === 'SELECT' ||
      target.isContentEditable)
  ) {
    return;
  }

  if (!container) return;

  e.preventDefault();
  const selection = window.getSelection();
  if (!selection) return;
  const range = document.createRange();
  range.selectNodeContents(container);
  selection.removeAllRanges();
  selection.addRange(range);
}

/** Attach a scoped Cmd/Ctrl+A listener to `focusRef` that selects `contentRef` contents. */
export function useScopedSelectAll(
  focusRef: RefObject<HTMLElement | null>,
  contentRef: RefObject<HTMLElement | null> = focusRef,
  enabled = true,
): void {
  useEffect(() => {
    const focusEl = focusRef.current;
    if (!enabled || !focusEl) return;
    const onKeyDown = (e: KeyboardEvent) => handleScopedSelectAll(e, contentRef.current);
    focusEl.addEventListener('keydown', onKeyDown);
    return () => focusEl.removeEventListener('keydown', onKeyDown);
  }, [focusRef, contentRef, enabled]);
}

/** Delegate clicks on rendered Markdown code-block copy buttons and show temporary feedback. */
export function handleMarkdownCodeCopyClick(
  e: { target: EventTarget | null },
  onNotify?: (msg: string, isError?: boolean) => void,
): void {
  const targetEl = e.target instanceof Element ? e.target : null;
  const btn = targetEl?.closest<HTMLButtonElement>('button[data-md-copy="true"]');
  if (!btn) return;

  const codeEl = btn.closest('.md-code-block')?.querySelector('pre > code');
  const text = codeEl?.textContent ?? '';

  const copyPromise = onNotify
    ? copyAndNotify(text, '코드를 복사했습니다.', onNotify)
    : copyTextToClipboard(text);

  void copyPromise.then((ok) => {
    if (!ok) return;
    const prevTimer = copyResetTimers.get(btn);
    if (prevTimer !== undefined) {
      window.clearTimeout(prevTimer);
    }
    btn.dataset.copied = 'true';
    btn.title = '복사됨';
    btn.setAttribute('aria-label', '복사됨');

    const timer = window.setTimeout(() => {
      delete btn.dataset.copied;
      btn.title = '코드 복사';
      btn.setAttribute('aria-label', '코드 복사');
      copyResetTimers.delete(btn);
    }, 1500);
    copyResetTimers.set(btn, timer);
  });
}

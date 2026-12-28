export const MEMO_SAVE_DEBOUNCE_MS: number;

export type MemoSaveStatus = 'saved' | 'saving' | 'error';

export interface MemoPersistCoordinatorOptions<TNote = unknown> {
  persist: (notes: TNote[], activeId: string) => Promise<unknown>;
  onStatusChange?: (status: MemoSaveStatus) => void;
  debounceMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
}

export interface MemoPersistCoordinator<TNote = unknown> {
  schedule: (notes: TNote[], activeId: string) => void;
  flushNow: (notes: TNote[], activeId: string) => Promise<void>;
  cancelPending: () => void;
  dispose: (options?: { flush?: boolean }) => Promise<void>;
}

export function createMemoPersistCoordinator<TNote = unknown>(
  options: MemoPersistCoordinatorOptions<TNote>,
): MemoPersistCoordinator<TNote>;

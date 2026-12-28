export interface SyncBackoffStep {
  afterIdleMs: number;
  intervalMs: number;
}

export interface SyncPollScheduleInput {
  isVisible: boolean;
  isFocused: boolean;
  idleMs: number;
}

export const SYNC_BASE_INTERVAL_MS: number;
export const SYNC_BACKOFF_STEPS: SyncBackoffStep[];
export function computeSyncPollDelayMs(state: SyncPollScheduleInput): number | null;

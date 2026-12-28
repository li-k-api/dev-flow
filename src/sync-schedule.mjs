export const SYNC_BASE_INTERVAL_MS = 3_000;

export const SYNC_BACKOFF_STEPS = [
  { afterIdleMs: 30_000, intervalMs: 10_000 },
  { afterIdleMs: 120_000, intervalMs: 20_000 },
  { afterIdleMs: 300_000, intervalMs: 30_000 },
];

/**
 * Compute the next `/api/sync` polling delay in milliseconds based on visibility,
 * focus, and idle duration. Returns `null` when polling should pause (hidden).
 *
 * @param {{ isVisible: boolean, isFocused: boolean, idleMs: number }} state
 * @returns {number | null}
 */
export function computeSyncPollDelayMs({ isVisible, isFocused, idleMs }) {
  if (!isVisible) return null;
  if (isFocused) return SYNC_BASE_INTERVAL_MS;

  const elapsed = Math.max(0, Number(idleMs) || 0);
  let delay = SYNC_BASE_INTERVAL_MS;
  for (const step of SYNC_BACKOFF_STEPS) {
    if (elapsed >= step.afterIdleMs) {
      delay = step.intervalMs;
    }
  }
  return delay;
}

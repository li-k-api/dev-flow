import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { computeSyncPollDelayMs, SYNC_BASE_INTERVAL_MS } from '../src/sync-schedule.mjs';

describe('computeSyncPollDelayMs', () => {
  it('pauses polling while hidden regardless of focus or idle time', () => {
    assert.equal(computeSyncPollDelayMs({ isVisible: false, isFocused: true, idleMs: 0 }), null);
    assert.equal(
      computeSyncPollDelayMs({ isVisible: false, isFocused: false, idleMs: 600_000 }),
      null,
    );
  });

  it('keeps the base interval while focused', () => {
    assert.equal(
      computeSyncPollDelayMs({ isVisible: true, isFocused: true, idleMs: 0 }),
      SYNC_BASE_INTERVAL_MS,
    );
    assert.equal(
      computeSyncPollDelayMs({ isVisible: true, isFocused: true, idleMs: 900_000 }),
      SYNC_BASE_INTERVAL_MS,
    );
  });

  it('backs off gradually when unfocused and idle', () => {
    assert.equal(
      computeSyncPollDelayMs({ isVisible: true, isFocused: false, idleMs: 0 }),
      SYNC_BASE_INTERVAL_MS,
    );
    assert.equal(
      computeSyncPollDelayMs({ isVisible: true, isFocused: false, idleMs: 29_999 }),
      SYNC_BASE_INTERVAL_MS,
    );
    assert.equal(
      computeSyncPollDelayMs({ isVisible: true, isFocused: false, idleMs: 30_000 }),
      10_000,
    );
    assert.equal(
      computeSyncPollDelayMs({ isVisible: true, isFocused: false, idleMs: 119_999 }),
      10_000,
    );
    assert.equal(
      computeSyncPollDelayMs({ isVisible: true, isFocused: false, idleMs: 120_000 }),
      20_000,
    );
    assert.equal(
      computeSyncPollDelayMs({ isVisible: true, isFocused: false, idleMs: 299_999 }),
      20_000,
    );
    assert.equal(
      computeSyncPollDelayMs({ isVisible: true, isFocused: false, idleMs: 300_000 }),
      30_000,
    );
    assert.equal(
      computeSyncPollDelayMs({ isVisible: true, isFocused: false, idleMs: 900_000 }),
      30_000,
    );
  });

  it('handles negative and NaN idleMs safely', () => {
    assert.equal(
      computeSyncPollDelayMs({ isVisible: true, isFocused: false, idleMs: -5_000 }),
      SYNC_BASE_INTERVAL_MS,
    );
    assert.equal(
      computeSyncPollDelayMs({ isVisible: true, isFocused: false, idleMs: Number.NaN }),
      SYNC_BASE_INTERVAL_MS,
    );
  });
});

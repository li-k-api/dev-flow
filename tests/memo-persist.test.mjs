import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createMemoPersistCoordinator } from '../src/memo-persist.mjs';

function createFakeTimers() {
  let nextId = 1;
  const tasks = new Map();
  return {
    setTimer(fn, ms) {
      const id = nextId++;
      tasks.set(id, { fn, ms });
      return id;
    },
    clearTimer(id) {
      tasks.delete(id);
    },
    pendingCount() {
      return tasks.size;
    },
    runAll() {
      const entries = [...tasks.entries()];
      tasks.clear();
      for (const [, task] of entries) {
        task.fn();
      }
    },
  };
}

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('memo-persist coordinator', () => {
  it('coalesces rapid typing within 500ms into a single save and transitions saving -> saved', async () => {
    const timers = createFakeTimers();
    const calls = [];
    const statuses = [];
    const coord = createMemoPersistCoordinator({
      persist: async (notes, activeId) => {
        calls.push({ notes, activeId });
      },
      onStatusChange: (s) => statuses.push(s),
      debounceMs: 500,
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
    });

    coord.schedule([{ id: 'm1', title: '1', content: 'a' }], 'm1');
    coord.schedule([{ id: 'm1', title: '1', content: 'ab' }], 'm1');
    coord.schedule([{ id: 'm1', title: '1', content: 'abc' }], 'm1');
    assert.equal(timers.pendingCount(), 1);
    assert.equal(calls.length, 0);

    timers.runAll();
    await Promise.resolve();
    await Promise.resolve();

    assert.equal(calls.length, 1);
    assert.equal(calls[0].activeId, 'm1');
    assert.equal(calls[0].notes[0].content, 'abc');
    assert.equal(statuses.at(-1), 'saved');
  });

  it('cancels the pending debounce timer on immediate memo switch', async () => {
    const timers = createFakeTimers();
    const calls = [];
    const coord = createMemoPersistCoordinator({
      persist: async (notes, activeId) => {
        calls.push({ notes, activeId });
      },
      debounceMs: 500,
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
    });

    const edited = [
      { id: 'm1', title: 'Memo 1', content: 'updated' },
      { id: 'm2', title: 'Memo 2', content: 'other' },
    ];
    coord.schedule(edited, 'm1');
    assert.equal(timers.pendingCount(), 1);

    await coord.flushNow(edited, 'm2');
    assert.equal(timers.pendingCount(), 0);
    timers.runAll();
    await Promise.resolve();

    assert.equal(calls.length, 1);
    assert.equal(calls[0].activeId, 'm2');
    assert.equal(calls[0].notes[0].content, 'updated');
  });

  it('cancels the pending debounce timer on immediate rename and delete', async () => {
    const timers = createFakeTimers();
    const calls = [];
    const coord = createMemoPersistCoordinator({
      persist: async (notes, activeId) => {
        calls.push({ notes, activeId });
      },
      debounceMs: 500,
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
    });

    coord.schedule(
      [
        { id: 'm1', title: 'Old Title', content: 'draft' },
        { id: 'm2', title: 'Memo 2', content: '' },
      ],
      'm1',
    );
    await coord.flushNow(
      [
        { id: 'm1', title: 'New Title', content: 'draft' },
        { id: 'm2', title: 'Memo 2', content: '' },
      ],
      'm1',
    );
    assert.equal(timers.pendingCount(), 0);
    assert.equal(calls[0].notes[0].title, 'New Title');

    coord.schedule(
      [
        { id: 'm1', title: 'New Title', content: 'draft 2' },
        { id: 'm2', title: 'Memo 2', content: '' },
      ],
      'm1',
    );
    await coord.flushNow([{ id: 'm2', title: 'Memo 2', content: '' }], 'm2');
    timers.runAll();

    assert.equal(calls.length, 2);
    assert.equal(calls[1].activeId, 'm2');
    assert.deepEqual(
      calls[1].notes.map((n) => n.id),
      ['m2'],
    );
  });

  it('serializes in-flight saves so slow earlier requests never overwrite newer snapshots', async () => {
    const timers = createFakeTimers();
    const deferreds = [];
    const calls = [];
    const statuses = [];
    let inFlight = 0;
    let maxInFlight = 0;

    const coord = createMemoPersistCoordinator({
      persist: async (notes, activeId) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        calls.push({ notes, activeId });
        const d = createDeferred();
        deferreds.push(d);
        try {
          await d.promise;
        } finally {
          inFlight -= 1;
        }
      },
      onStatusChange: (s) => statuses.push(s),
      debounceMs: 500,
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
    });

    const p1 = coord.flushNow([{ id: 'm1', content: 'v1' }], 'm1');
    assert.equal(calls.length, 1);

    // Trigger two newer saves while save #1 is still in flight
    const p2 = coord.flushNow([{ id: 'm1', content: 'v2' }], 'm1');
    const p3 = coord.flushNow([{ id: 'm2', content: 'v3' }], 'm2');
    assert.equal(calls.length, 1);
    assert.equal(maxInFlight, 1);

    deferreds[0].resolve();
    await new Promise((r) => setImmediate(r));
    assert.equal(calls.length, 2);
    assert.equal(calls[1].activeId, 'm2');
    assert.equal(calls[1].notes[0].content, 'v3');
    assert.equal(maxInFlight, 1);
    assert.equal(statuses.at(-1), 'saving');

    deferreds[1].resolve();
    await Promise.all([p1, p2, p3]);
    assert.equal(statuses.at(-1), 'saved');
  });

  it('recovers when an earlier queued save fails and reports error when the latest fails', async () => {
    const deferreds = [];
    const statuses = [];
    let callIdx = 0;

    const coord = createMemoPersistCoordinator({
      persist: async () => {
        callIdx += 1;
        const d = createDeferred();
        deferreds.push(d);
        await d.promise;
      },
      onStatusChange: (s) => statuses.push(s),
    });

    const p1 = coord.flushNow([{ id: 'm1', content: 'fail-me' }], 'm1');
    const p2 = coord.flushNow([{ id: 'm1', content: 'recover' }], 'm1');
    deferreds[0].reject(new Error('network blip'));
    await new Promise((r) => setImmediate(r));
    assert.equal(callIdx, 2);
    deferreds[1].resolve();
    await Promise.all([p1, p2]);
    assert.equal(statuses.at(-1), 'saved');

    const p3 = coord.flushNow([{ id: 'm1', content: 'latest-fail' }], 'm1');
    deferreds[2].reject(new Error('offline'));
    await p3;
    assert.equal(statuses.at(-1), 'error');
  });

  it('flushes unsent debounced edits on dispose without emitting post-dispose statuses', async () => {
    const timers = createFakeTimers();
    const calls = [];
    const statuses = [];

    const coord = createMemoPersistCoordinator({
      persist: async (notes, activeId) => {
        calls.push({ notes, activeId });
      },
      onStatusChange: (s) => statuses.push(s),
      debounceMs: 500,
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
    });

    coord.schedule([{ id: 'm1', title: '1', content: 'last edit' }], 'm1');
    statuses.length = 0;

    await coord.dispose({ flush: true });
    assert.equal(timers.pendingCount(), 0);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].notes[0].content, 'last edit');
    assert.deepEqual(statuses, []);
  });
});

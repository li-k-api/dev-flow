import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { canonicalPath } from '../../../src/paths.mjs';
import {
  createBoundedOutputBuffer,
  DEFAULT_CHECK_TIMEOUT_MS,
  DEFAULT_MAX_OUTPUT_BYTES,
  discoverWorkspaceChecks,
  summarizeCheckRun,
  toPublicCheckItem,
} from '../../../src/workspace-checks.mjs';

function createHttpError(status, message) {
  return Object.assign(new Error(message), { status });
}

function killProcessTree(child, signal) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform !== 'win32' && typeof child.pid === 'number' && child.pid > 0) {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch {
      // Fall back to direct child kill when process group is already gone.
    }
  }
  try {
    child.kill(signal);
  } catch {
    // Process already exited.
  }
}

/**
 * Manages whitelisted, timeout- and buffer-bounded quality check executions per workspace.
 * Only one check runs per workspace at a time; batch runs execute sequentially.
 */
export function createChecksRunner({
  spawnFn = spawn,
  timeoutMs = DEFAULT_CHECK_TIMEOUT_MS,
  maxOutputBytes = DEFAULT_MAX_OUTPUT_BYTES,
  killGraceMs = 3000,
  now = Date.now,
} = {}) {
  const states = new Map();

  function getOrCreateState(canonDir) {
    let state = states.get(canonDir);
    if (!state) {
      state = {
        runsByCheckId: new Map(),
        active: null,
        batchQueue: [],
        batchRunning: false,
      };
      states.set(canonDir, state);
    }
    return state;
  }

  function snapshotRun(run, { live = false } = {}) {
    const out = run.buffer.snapshot();
    const endedAtMs = run.endedAtMs ?? (live ? now() : null);
    const durationMs =
      endedAtMs !== null ? Math.max(0, endedAtMs - run.startedAtMs) : run.durationMs;
    return {
      runId: run.runId,
      checkId: run.checkId,
      category: run.category,
      label: run.label,
      commandPreview: run.commandPreview,
      status: run.status,
      startedAt: run.startedAt,
      endedAt: run.endedAt,
      durationMs,
      exitCode: run.exitCode,
      signal: run.signal,
      output: out.text,
      outputTruncated: out.truncated,
      summary: summarizeCheckRun(out.text, run.status, run.exitCode),
    };
  }

  function computeOverallStatus(state) {
    if (state.active || state.batchRunning) return 'running';
    const runs = Array.from(state.runsByCheckId.values());
    if (runs.length === 0) return 'idle';
    if (runs.some((r) => r.status === 'failed' || r.status === 'timed_out')) return 'failed';
    if (runs.some((r) => r.status === 'passed')) return 'passed';
    return 'idle';
  }

  function serializeStatus(canonDir, state) {
    const runsByCheckId = {};
    for (const [id, run] of state.runsByCheckId.entries()) {
      runsByCheckId[id] = snapshotRun(run, { live: run.status === 'running' });
    }
    return {
      repoPath: canonDir,
      activeRunId: state.active?.run.runId ?? null,
      activeCheckId: state.active?.run.checkId ?? null,
      batchRunning: state.batchRunning,
      overallStatus: computeOverallStatus(state),
      runsByCheckId,
    };
  }

  function getWorkspaceState(workspaceDir) {
    const canon = canonicalPath(workspaceDir);
    const checks = discoverWorkspaceChecks(canon).map(toPublicCheckItem);
    const state = states.get(canon);
    if (!state) {
      return {
        repoPath: canon,
        checks,
        activeRunId: null,
        activeCheckId: null,
        batchRunning: false,
        overallStatus: 'idle',
        runsByCheckId: {},
      };
    }
    return {
      ...serializeStatus(canon, state),
      checks,
    };
  }

  function getStatus(workspaceDir) {
    const canon = canonicalPath(workspaceDir);
    const state = states.get(canon);
    if (!state) {
      return {
        repoPath: canon,
        activeRunId: null,
        activeCheckId: null,
        batchRunning: false,
        overallStatus: 'idle',
        runsByCheckId: {},
      };
    }
    return serializeStatus(canon, state);
  }

  function launchCheckSpec(canon, state, spec) {
    const runId = randomUUID();
    const startedAtMs = now();
    const run = {
      runId,
      checkId: spec.id,
      category: spec.category,
      label: spec.label,
      commandPreview: spec.commandPreview,
      status: 'running',
      startedAt: new Date(startedAtMs).toISOString(),
      startedAtMs,
      endedAt: null,
      endedAtMs: null,
      durationMs: 0,
      exitCode: null,
      signal: null,
      buffer: createBoundedOutputBuffer(maxOutputBytes),
    };
    state.runsByCheckId.set(spec.id, run);

    let child;
    const handle = {
      run,
      child: null,
      cancelling: false,
      timedOut: false,
      timeoutTimer: null,
      killTimer: null,
      finished: false,
    };
    state.active = handle;

    const finalize = (code, signal, err) => {
      if (handle.finished) return;
      handle.finished = true;
      if (handle.timeoutTimer) {
        clearTimeout(handle.timeoutTimer);
        handle.timeoutTimer = null;
      }
      if (handle.killTimer) {
        clearTimeout(handle.killTimer);
        handle.killTimer = null;
      }
      if (err) {
        run.buffer.append(`\n[실행 오류] ${err instanceof Error ? err.message : String(err)}\n`);
      }
      const endMs = now();
      run.endedAtMs = endMs;
      run.endedAt = new Date(endMs).toISOString();
      run.durationMs = Math.max(0, endMs - run.startedAtMs);
      run.exitCode = typeof code === 'number' ? code : null;
      run.signal = signal || null;
      if (handle.cancelling) {
        run.status = 'cancelled';
      } else if (handle.timedOut) {
        run.status = 'timed_out';
      } else if (err || code !== 0) {
        run.status = 'failed';
      } else {
        run.status = 'passed';
      }

      if (state.active === handle) {
        state.active = null;
      }

      // Advance sequential batch queue if still running and not cancelled
      if (state.batchRunning && !handle.cancelling && state.batchQueue.length > 0) {
        const nextId = state.batchQueue.shift();
        const freshCatalog = discoverWorkspaceChecks(canon);
        const nextSpec = freshCatalog.find((c) => c.id === nextId);
        if (nextSpec) {
          launchCheckSpec(canon, state, nextSpec);
          return;
        }
      }
      if (!state.active) {
        state.batchQueue = [];
        state.batchRunning = false;
      }
    };

    try {
      child = spawnFn(spec.cmd, spec.args, {
        cwd: canon,
        shell: false,
        detached: process.platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          ...process.env,
          CI: '1',
          FORCE_COLOR: '0',
          NO_COLOR: '1',
        },
      });
      handle.child = child;
    } catch (err) {
      finalize(null, null, err);
      return run;
    }

    child.stdout?.on('data', (chunk) => run.buffer.append(chunk));
    child.stderr?.on('data', (chunk) => run.buffer.append(chunk));
    child.once('error', (err) => finalize(null, null, err));
    child.once('close', (code, signal) => finalize(code, signal, null));

    handle.timeoutTimer = setTimeout(() => {
      if (handle.finished) return;
      handle.timedOut = true;
      run.buffer.append(
        `\n[시간 초과] ${Math.round(timeoutMs / 1000)}초 제한을 초과해 중지했습니다.\n`,
      );
      killProcessTree(child, 'SIGTERM');
      handle.killTimer = setTimeout(() => {
        killProcessTree(child, 'SIGKILL');
      }, killGraceMs);
      handle.killTimer.unref?.();
    }, timeoutMs);
    handle.timeoutTimer.unref?.();

    return run;
  }

  function startCheck(workspaceDir, checkId) {
    const canon = canonicalPath(workspaceDir);
    if (typeof checkId !== 'string' || !checkId.trim()) {
      throw createHttpError(400, 'checkId is required');
    }
    const catalog = discoverWorkspaceChecks(canon);
    const spec = catalog.find((c) => c.id === checkId.trim());
    if (!spec) {
      throw createHttpError(400, `Check script is not allowed or not found: ${checkId}`);
    }
    const state = getOrCreateState(canon);
    if (state.active) {
      throw createHttpError(
        409,
        '이미 실행 중인 점검 작업이 있습니다. 중지 후 다시 시도해 주세요.',
      );
    }
    state.batchQueue = [];
    state.batchRunning = false;
    launchCheckSpec(canon, state, spec);
    return {
      ...serializeStatus(canon, state),
      checks: catalog.map(toPublicCheckItem),
    };
  }

  function startAllPrimary(workspaceDir) {
    const canon = canonicalPath(workspaceDir);
    const catalog = discoverWorkspaceChecks(canon);
    const primaries = catalog.filter((c) => c.primary);
    if (primaries.length === 0) {
      throw createHttpError(400, '실행 가능한 점검 스크립트가 감지되지 않았습니다.');
    }
    const state = getOrCreateState(canon);
    if (state.active) {
      throw createHttpError(
        409,
        '이미 실행 중인 점검 작업이 있습니다. 중지 후 다시 시도해 주세요.',
      );
    }
    state.batchRunning = true;
    state.batchQueue = primaries.slice(1).map((c) => c.id);
    launchCheckSpec(canon, state, primaries[0]);
    return {
      ...serializeStatus(canon, state),
      checks: catalog.map(toPublicCheckItem),
    };
  }

  function cancel(workspaceDir, runId = null) {
    const canon = canonicalPath(workspaceDir);
    const state = states.get(canon);
    if (!state) {
      return getWorkspaceState(canon);
    }
    state.batchQueue = [];
    state.batchRunning = false;
    const handle = state.active;
    if (handle && (!runId || handle.run.runId === runId)) {
      handle.cancelling = true;
      if (handle.timeoutTimer) {
        clearTimeout(handle.timeoutTimer);
        handle.timeoutTimer = null;
      }
      if (handle.child) {
        killProcessTree(handle.child, 'SIGTERM');
        if (!handle.killTimer) {
          handle.killTimer = setTimeout(() => {
            killProcessTree(handle.child, 'SIGKILL');
          }, killGraceMs);
          handle.killTimer.unref?.();
        }
      }
    }
    return {
      ...serializeStatus(canon, state),
      checks: discoverWorkspaceChecks(canon).map(toPublicCheckItem),
    };
  }

  function disposeAll() {
    for (const state of states.values()) {
      state.batchQueue = [];
      state.batchRunning = false;
      const handle = state.active;
      if (!handle) continue;
      handle.cancelling = true;
      if (handle.timeoutTimer) {
        clearTimeout(handle.timeoutTimer);
        handle.timeoutTimer = null;
      }
      if (handle.killTimer) {
        clearTimeout(handle.killTimer);
        handle.killTimer = null;
      }
      if (handle.child) {
        killProcessTree(handle.child, 'SIGKILL');
      }
    }
  }

  return {
    getWorkspaceState,
    getStatus,
    startCheck,
    startAllPrimary,
    cancel,
    disposeAll,
  };
}

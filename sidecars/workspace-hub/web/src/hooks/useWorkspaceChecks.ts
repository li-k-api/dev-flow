import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch } from '@/lib/sidecar';
import type {
  CheckOverallStatus,
  CheckRunRecord,
  WorkspaceCheckItem,
  WorkspaceChecksResponse,
  WorkspaceChecksStatusResponse,
} from '@/types';
import { formatDurationMs } from '../../../../../src/workspace-checks-format.mjs';

const CHECKS_POLL_INTERVAL_MS = 750;

type Notify = (msg: string, isError?: boolean) => void;

/**
 * Manages workspace quality check discovery, execution, cancellation, and status polling.
 * Polls `/api/checks/status` only while a check or batch run is actively running.
 */
export function useWorkspaceChecks(targetRepoPath: string | null, onNotify: Notify) {
  const [checks, setChecks] = useState<WorkspaceCheckItem[]>([]);
  const [runsByCheckId, setRunsByCheckId] = useState<Record<string, CheckRunRecord>>({});
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [activeCheckId, setActiveCheckId] = useState<string | null>(null);
  const [batchRunning, setBatchRunning] = useState(false);
  const [overallStatus, setOverallStatus] = useState<CheckOverallStatus>('idle');
  const [loading, setLoading] = useState(false);

  const reqSeqRef = useRef(0);
  const targetRef = useRef<string | null>(targetRepoPath);
  targetRef.current = targetRepoPath;
  const prevRunsRef = useRef<Record<string, CheckRunRecord>>({});

  const applyStatus = useCallback(
    (
      data: WorkspaceChecksStatusResponse,
      { emitToasts = false }: { emitToasts?: boolean } = {},
    ) => {
      if (emitToasts) {
        const prev = prevRunsRef.current;
        for (const [id, run] of Object.entries(data.runsByCheckId || {})) {
          const old = prev[id];
          if (old?.status === 'running' && run.status !== 'running') {
            const dur = formatDurationMs(run.durationMs);
            const durText = dur ? ` (${dur})` : '';
            if (run.status === 'passed') {
              onNotify(`점검 통과: ${run.label}${durText}`);
            } else if (run.status === 'failed') {
              onNotify(`점검 실패: ${run.label}${durText}`, true);
            } else if (run.status === 'timed_out') {
              onNotify(`점검 시간 초과: ${run.label}${durText}`, true);
            } else if (run.status === 'cancelled') {
              onNotify(`점검 중지됨: ${run.label}`);
            }
          }
        }
      }
      prevRunsRef.current = data.runsByCheckId || {};
      setRunsByCheckId(data.runsByCheckId || {});
      setActiveRunId(data.activeRunId ?? null);
      setActiveCheckId(data.activeCheckId ?? null);
      setBatchRunning(Boolean(data.batchRunning));
      setOverallStatus(data.overallStatus || 'idle');
    },
    [onNotify],
  );

  const refresh = useCallback(
    async (explicitRepo?: string | null) => {
      const target = explicitRepo !== undefined ? explicitRepo : targetRef.current;
      const seq = ++reqSeqRef.current;
      if (!target) {
        prevRunsRef.current = {};
        setChecks([]);
        setRunsByCheckId({});
        setActiveRunId(null);
        setActiveCheckId(null);
        setBatchRunning(false);
        setOverallStatus('idle');
        setLoading(false);
        return;
      }
      setLoading(true);
      try {
        const qs = new URLSearchParams({ repoPath: target });
        const data = await apiFetch<WorkspaceChecksResponse>(`/api/checks?${qs.toString()}`);
        if (seq !== reqSeqRef.current || target !== targetRef.current) return;
        setChecks(Array.isArray(data.checks) ? data.checks : []);
        applyStatus(data, { emitToasts: false });
      } catch {
        if (seq !== reqSeqRef.current) return;
        setChecks([]);
      } finally {
        if (seq === reqSeqRef.current) setLoading(false);
      }
    },
    [applyStatus],
  );

  useEffect(() => {
    void refresh(targetRepoPath);
  }, [targetRepoPath, refresh]);

  // Poll only while a check or sequential batch is running.
  const isRunning = Boolean(activeRunId || batchRunning);
  useEffect(() => {
    if (!isRunning || !targetRepoPath) return;
    let cancelled = false;
    const poll = async () => {
      try {
        const qs = new URLSearchParams({ repoPath: targetRepoPath });
        const data = await apiFetch<WorkspaceChecksStatusResponse>(
          `/api/checks/status?${qs.toString()}`,
        );
        if (cancelled || targetRepoPath !== targetRef.current) return;
        applyStatus(data, { emitToasts: true });
      } catch {
        // Ignore transient poll errors
      }
    };
    const timer = window.setInterval(() => {
      void poll();
    }, CHECKS_POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [isRunning, targetRepoPath, applyStatus]);

  const runCheck = useCallback(
    async (checkId: string) => {
      const target = targetRef.current;
      if (!target) return false;
      try {
        const data = await apiFetch<WorkspaceChecksResponse>('/api/checks/run', {
          method: 'POST',
          body: JSON.stringify({ repoPath: target, checkId }),
        });
        if (target === targetRef.current) {
          setChecks(Array.isArray(data.checks) ? data.checks : []);
          applyStatus(data, { emitToasts: false });
        }
        return true;
      } catch (err) {
        onNotify(`점검 실행 실패: ${err instanceof Error ? err.message : String(err)}`, true);
        return false;
      }
    },
    [applyStatus, onNotify],
  );

  const runAll = useCallback(async () => {
    const target = targetRef.current;
    if (!target) return false;
    try {
      const data = await apiFetch<WorkspaceChecksResponse>('/api/checks/run', {
        method: 'POST',
        body: JSON.stringify({ repoPath: target, runAll: true }),
      });
      if (target === targetRef.current) {
        setChecks(Array.isArray(data.checks) ? data.checks : []);
        applyStatus(data, { emitToasts: false });
      }
      return true;
    } catch (err) {
      onNotify(`전체 점검 실행 실패: ${err instanceof Error ? err.message : String(err)}`, true);
      return false;
    }
  }, [applyStatus, onNotify]);

  const cancel = useCallback(
    async (runId?: string | null) => {
      const target = targetRef.current;
      if (!target) return;
      try {
        const data = await apiFetch<WorkspaceChecksResponse>('/api/checks/cancel', {
          method: 'POST',
          body: JSON.stringify({ repoPath: target, ...(runId ? { runId } : {}) }),
        });
        if (target === targetRef.current) {
          setChecks(Array.isArray(data.checks) ? data.checks : []);
          applyStatus(data, { emitToasts: true });
        }
      } catch (err) {
        onNotify(`점검 중지 실패: ${err instanceof Error ? err.message : String(err)}`, true);
      }
    },
    [applyStatus, onNotify],
  );

  return {
    checks,
    runsByCheckId,
    activeRunId,
    activeCheckId,
    batchRunning,
    isRunning,
    overallStatus,
    loading,
    runCheck,
    runAll,
    cancel,
    refresh,
  };
}

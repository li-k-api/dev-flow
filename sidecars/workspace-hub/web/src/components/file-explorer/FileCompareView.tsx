import { ArrowLeft, ArrowLeftRight, Copy, Loader2, RefreshCw } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { copyAndNotify } from '@/lib/notify';
import { apiFetch } from '@/lib/sidecar';
import type { FileCompareResponse } from '@/types';
import { UnifiedDiffView } from './UnifiedDiffView';

interface FileCompareViewProps {
  repoPath: string;
  left: string;
  right: string;
  onBack: () => void;
  onNotify: (msg: string, isError?: boolean) => void;
}

/** Counts of added and removed lines in a unified diff, file headers excluded. */
function countChanges(lines: string[]): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  for (const line of lines) {
    if (line.startsWith('+') && !line.startsWith('+++')) additions += 1;
    else if (line.startsWith('-') && !line.startsWith('---')) deletions += 1;
  }
  return { additions, deletions };
}

function Notice({ children }: { children: string }) {
  return (
    <div className="p-4">
      <div className="rounded-md border border-dashed border-[var(--ui-border-strong)] p-5 text-center text-xs text-[var(--ui-muted)]">
        {children}
      </div>
    </div>
  );
}

/** Two files picked in the tree, diffed against each other (left → right). */
export function FileCompareView({ repoPath, left, right, onBack, onNotify }: FileCompareViewProps) {
  const [swapped, setSwapped] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [result, setResult] = useState<FileCompareResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const from = swapped ? right : left;
  const to = swapped ? left : right;

  // reloadNonce is only the trigger for the refresh button.
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    const qs = new URLSearchParams({ repoPath, left: from, right: to });
    apiFetch<FileCompareResponse>(`/api/files/compare?${qs.toString()}`)
      .then((data) => {
        if (!cancelled) setResult(data);
      })
      .catch((err) => {
        if (cancelled) return;
        setResult(null);
        setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [repoPath, from, to, reloadNonce]);

  const lines = useMemo(() => (result?.diff ? result.diff.split(/\r?\n/) : []), [result?.diff]);
  const { additions, deletions } = useMemo(() => countChanges(lines), [lines]);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 space-y-2 border-b border-[var(--ui-border)] px-3.5 py-2.5">
        <div className="flex items-center justify-between gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={onBack} className="px-1.5">
            <ArrowLeft className="h-3.5 w-3.5" />
            목록으로
          </Button>
          <div className="flex items-center gap-1.5">
            {lines.length > 0 ? (
              <span className="font-mono-code tabular flex items-center gap-1.5 text-[11px]">
                <span className="text-[var(--ui-ok)]">+{additions}</span>
                <span className="text-[var(--ui-bad)]">−{deletions}</span>
              </span>
            ) : null}
            <Button
              type="button"
              variant="ghost"
              size="icon"
              title="비교 방향 바꾸기"
              aria-label="비교 방향 바꾸기"
              onClick={() => setSwapped((prev) => !prev)}
            >
              <ArrowLeftRight className="h-3.5 w-3.5" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              title="Diff 복사"
              aria-label="Diff 복사"
              disabled={!result?.diff}
              onClick={() =>
                void copyAndNotify(result?.diff ?? '', 'Diff를 복사했습니다.', onNotify)
              }
            >
              <Copy className="h-3.5 w-3.5" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              title="다시 비교"
              aria-label="다시 비교"
              disabled={loading}
              onClick={() => setReloadNonce((n) => n + 1)}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            </Button>
          </div>
        </div>
        <div className="font-mono-code space-y-0.5 text-[11.5px]">
          <div className="flex min-w-0 items-center gap-1.5" title={from}>
            <span className="shrink-0 font-semibold text-[var(--ui-bad)]">−</span>
            <span className="truncate text-[var(--ui-soft)]">{from}</span>
          </div>
          <div className="flex min-w-0 items-center gap-1.5" title={to}>
            <span className="shrink-0 font-semibold text-[var(--ui-ok)]">+</span>
            <span className="truncate text-[var(--ui-soft)]">{to}</span>
          </div>
        </div>
      </div>

      {loading && !result ? (
        <div className="flex items-center justify-center gap-2 p-6 text-xs text-[var(--ui-muted)]">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          <span>두 파일을 비교하는 중…</span>
        </div>
      ) : error ? (
        <div className="p-4">
          <div className="rounded-md border border-dashed border-[var(--ui-bad)] p-5 text-center text-xs text-[var(--ui-bad)]">
            비교 실패: {error}
          </div>
        </div>
      ) : !result ? null : result.tooLarge ? (
        <Notice>1MB를 넘는 파일이 있어 비교하지 않습니다.</Notice>
      ) : result.isBinary ? (
        <Notice>바이너리 파일은 비교할 수 없습니다.</Notice>
      ) : result.identical ? (
        <Notice>두 파일의 내용이 같습니다.</Notice>
      ) : (
        <UnifiedDiffView lines={lines} />
      )}
    </div>
  );
}

import {
  CheckCircle2,
  ChevronDown,
  Clock,
  Copy,
  Loader2,
  Play,
  RefreshCw,
  Sparkles,
  Square,
  Terminal,
  XCircle,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { SubRepoSelector } from '@/components/SubRepoSelector';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { copyAndNotify, dispatchPromptOrAttach, type PromptDeliveryMode } from '@/lib/notify';
import { useDismiss } from '@/lib/use-dismiss';
import type { CheckOverallStatus, CheckRunRecord, SubRepoInfo, WorkspaceCheckItem } from '@/types';
import { buildCheckFailureAttachment } from '../../../../../src/chat-context.mjs';
import {
  buildCheckFailurePrompt,
  CHECK_CATEGORY_LABELS,
  formatDurationMs,
} from '../../../../../src/workspace-checks-format.mjs';

interface ChecksDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  repoPath: string | null;
  branch?: string | null;
  subRepos?: SubRepoInfo[];
  selectedSubRepoPath?: string | null;
  onSelectSubRepo?: (repoPath: string) => void;
  checks: WorkspaceCheckItem[];
  runsByCheckId: Record<string, CheckRunRecord>;
  activeCheckId: string | null;
  isRunning: boolean;
  overallStatus: CheckOverallStatus;
  loading: boolean;
  defaultDeliveryMode: PromptDeliveryMode;
  onRunCheck: (checkId: string) => Promise<boolean>;
  onRunAll: () => Promise<boolean>;
  onCancel: (runId?: string | null) => Promise<void>;
  onRefresh: () => void;
  onNotify: (msg: string, isError?: boolean) => void;
}

const DELIVERY_OPTIONS: Array<{ value: PromptDeliveryMode; shortLabel: string; label: string }> = [
  { value: 'chat', shortLabel: '채팅 요청', label: '현재 채팅에 바로 요청' },
  { value: 'attach', shortLabel: '알약 첨부', label: '컨텍스트 알약으로 첨부' },
  { value: 'new-chat', shortLabel: '새 대화', label: '새 대화로 요청' },
];

function StatusBadge({ run }: { run?: CheckRunRecord }) {
  if (!run) {
    return (
      <span className="shrink-0 rounded border border-[var(--ui-border)] bg-[var(--ui-subtle)] px-1.5 py-[1px] text-[10.5px] text-[var(--ui-muted)]">
        대기
      </span>
    );
  }
  const dur = formatDurationMs(run.durationMs);
  if (run.status === 'running') {
    return (
      <span className="inline-flex shrink-0 items-center gap-1 rounded border border-[color-mix(in_srgb,var(--ui-primary)_35%,transparent)] bg-[var(--ui-accent-soft)] px-1.5 py-[1px] text-[10.5px] font-medium text-[var(--ui-primary)]">
        <Loader2 className="h-2.5 w-2.5 animate-spin" />
        <span className="font-mono-code tabular">{dur || '실행 중'}</span>
      </span>
    );
  }
  if (run.status === 'passed') {
    return (
      <span className="inline-flex shrink-0 items-center gap-1 rounded border border-[color-mix(in_srgb,var(--ui-ok)_35%,transparent)] bg-[color-mix(in_srgb,var(--ui-ok)_10%,transparent)] px-1.5 py-[1px] text-[10.5px] font-medium text-[var(--ui-ok)]">
        <CheckCircle2 className="h-2.5 w-2.5" />
        <span className="font-mono-code tabular">통과{dur ? ` · ${dur}` : ''}</span>
      </span>
    );
  }
  if (run.status === 'timed_out') {
    return (
      <span className="inline-flex shrink-0 items-center gap-1 rounded border border-[color-mix(in_srgb,var(--ui-warn)_40%,transparent)] bg-[color-mix(in_srgb,var(--ui-warn)_12%,transparent)] px-1.5 py-[1px] text-[10.5px] font-medium text-[var(--ui-warn)]">
        <Clock className="h-2.5 w-2.5" />
        <span className="font-mono-code tabular">시간 초과{dur ? ` · ${dur}` : ''}</span>
      </span>
    );
  }
  if (run.status === 'cancelled') {
    return (
      <span className="inline-flex shrink-0 items-center gap-1 rounded border border-[var(--ui-border-strong)] bg-[var(--ui-subtle)] px-1.5 py-[1px] text-[10.5px] text-[var(--ui-muted)]">
        중지됨
      </span>
    );
  }
  return (
    <span className="inline-flex shrink-0 items-center gap-1 rounded border border-[color-mix(in_srgb,var(--ui-bad)_40%,transparent)] bg-[color-mix(in_srgb,var(--ui-bad)_12%,transparent)] px-1.5 py-[1px] text-[10.5px] font-medium text-[var(--ui-bad)]">
      <XCircle className="h-2.5 w-2.5" />
      <span className="font-mono-code tabular">
        실패{typeof run.exitCode === 'number' ? ` (${run.exitCode})` : ''}
        {dur ? ` · ${dur}` : ''}
      </span>
    </span>
  );
}

export function ChecksDialog({
  open,
  onOpenChange,
  repoPath,
  branch = null,
  subRepos = [],
  selectedSubRepoPath = null,
  onSelectSubRepo,
  checks,
  runsByCheckId,
  activeCheckId,
  isRunning,
  overallStatus,
  loading,
  defaultDeliveryMode,
  onRunCheck,
  onRunAll,
  onCancel,
  onRefresh,
  onNotify,
}: ChecksDialogProps) {
  const [selectedCheckId, setSelectedCheckId] = useState<string | null>(null);
  const [deliveryMode, setDeliveryMode] = useState<PromptDeliveryMode>(defaultDeliveryMode);
  const [deliveryMenuOpen, setDeliveryMenuOpen] = useState(false);
  const deliveryMenuRef = useRef<HTMLDivElement | null>(null);
  useDismiss(deliveryMenuOpen, deliveryMenuRef, () => setDeliveryMenuOpen(false));

  useEffect(() => {
    setDeliveryMode(defaultDeliveryMode);
  }, [defaultDeliveryMode]);

  useEffect(() => {
    if (!open) return;
    if (activeCheckId) {
      setSelectedCheckId(activeCheckId);
      return;
    }
    const failedRun = Object.values(runsByCheckId).find(
      (r) => r.status === 'failed' || r.status === 'timed_out',
    );
    if (failedRun) {
      setSelectedCheckId(failedRun.checkId);
      return;
    }
    if (!selectedCheckId || !checks.some((c) => c.id === selectedCheckId)) {
      setSelectedCheckId(checks[0]?.id ?? null);
    }
  }, [open, activeCheckId, checks, runsByCheckId, selectedCheckId]);

  const effectiveSelectedId =
    selectedCheckId && checks.some((c) => c.id === selectedCheckId)
      ? selectedCheckId
      : (checks[0]?.id ?? null);
  const selectedRun = effectiveSelectedId ? runsByCheckId[effectiveSelectedId] : undefined;
  const hasPrimary = checks.some((c) => c.primary);

  const counts = useMemo(() => {
    let passed = 0;
    let failed = 0;
    for (const run of Object.values(runsByCheckId)) {
      if (run.status === 'passed') passed += 1;
      else if (run.status === 'failed' || run.status === 'timed_out') failed += 1;
    }
    return { passed, failed, total: checks.length };
  }, [runsByCheckId, checks.length]);

  const handleSendFailureToChat = async () => {
    if (!selectedRun) return;
    const prompt = buildCheckFailurePrompt(selectedRun, { repoPath, branch });
    const attachment = buildCheckFailureAttachment({ run: selectedRun, prompt });
    await dispatchPromptOrAttach({
      delivery: deliveryMode,
      prompt,
      attachment,
      label: attachment.label || `점검 실패 · ${selectedRun.label}`,
      onNotify,
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[min(560px,calc(100vw-24px))] max-h-[min(640px,calc(100vh-36px))] flex flex-col overflow-hidden">
        <DialogHeader className="shrink-0">
          <DialogTitle className="flex items-center gap-1.5">
            <Terminal className="h-4 w-4 text-[var(--ui-primary)]" />
            워크스페이스 품질 점검
          </DialogTitle>
          <p role="status" aria-live="polite" className="text-[11px] text-[var(--ui-muted)]">
            {overallStatus === 'running'
              ? '점검 스크립트 실행 중…'
              : overallStatus === 'failed'
                ? `실패 ${counts.failed}건 · 통과 ${counts.passed}건`
                : overallStatus === 'passed'
                  ? `통과 ${counts.passed}건 (전체 감지 ${counts.total}개)`
                  : checks.length > 0
                    ? `허용된 점검 스크립트 ${checks.length}개 감지됨`
                    : '감지된 안전 점검 스크립트가 없습니다.'}
          </p>
        </DialogHeader>

        {subRepos.length > 0 ? (
          <div className="-mx-4 mb-2 shrink-0 border-y border-[var(--ui-border)]">
            <SubRepoSelector
              subRepos={subRepos}
              selectedRepoPath={selectedSubRepoPath}
              onSelect={onSelectSubRepo}
            />
          </div>
        ) : null}

        {/* Top Action Bar */}
        <div className="mb-2.5 flex shrink-0 items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            {isRunning ? (
              <Button
                type="button"
                variant="destructive"
                size="sm"
                onClick={() => void onCancel(null)}
              >
                <Square className="h-3 w-3 fill-current" />
                실행 중지
              </Button>
            ) : (
              <Button
                type="button"
                variant="default"
                size="sm"
                disabled={!hasPrimary || !repoPath}
                onClick={() => void onRunAll()}
              >
                <Play className="h-3 w-3 fill-current" />
                전체 점검
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="icon"
              disabled={loading}
              onClick={onRefresh}
              title="점검 목록 새로고침"
              aria-label="점검 목록 새로고침"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            </Button>
          </div>
          <span className="text-[10.5px] text-[var(--ui-muted)]">
            설정 파일 화이트리스트만 실행 · 최대 120초
          </span>
        </div>

        {/* Checks List */}
        <div className="max-h-52 shrink-0 overflow-y-auto rounded-md border border-[var(--ui-border)] bg-[var(--ui-card)] divide-y divide-[var(--ui-border)]">
          {checks.length === 0 ? (
            <div className="p-5 text-center text-xs text-[var(--ui-muted)]">
              <code>package.json</code>, <code>Cargo.toml</code>, <code>go.mod</code>,{' '}
              <code>pyproject.toml</code>에서 실행 가능한 안전 점검 스크립트를 찾지 못했습니다.
            </div>
          ) : (
            checks.map((check) => {
              const run = runsByCheckId[check.id];
              const isSelected = effectiveSelectedId === check.id;
              const isThisRunning = run?.status === 'running';
              return (
                <div
                  key={check.id}
                  className={`flex items-center gap-2 px-2.5 py-2 text-xs transition-colors ${
                    isSelected ? 'bg-[var(--ui-accent-soft)]' : 'hover:bg-[var(--ui-hover)]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => setSelectedCheckId(check.id)}
                    className="flex min-w-0 flex-1 items-center gap-2 text-left cursor-pointer"
                  >
                    <span className="shrink-0 rounded border border-[var(--ui-border-strong)] bg-[var(--ui-subtle)] px-1.5 py-[0.5px] text-[10px] font-medium text-[var(--ui-soft)]">
                      {CHECK_CATEGORY_LABELS[check.category]}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono-code truncate font-medium text-[var(--ui-fg)]">
                          {check.label}
                        </span>
                        {check.primary ? (
                          <span className="shrink-0 text-[9.5px] text-[var(--ui-primary)]">
                            기본
                          </span>
                        ) : null}
                      </div>
                      <div className="font-mono-code truncate text-[10.5px] text-[var(--ui-muted)]">
                        {check.commandPreview}
                      </div>
                    </div>
                  </button>

                  <StatusBadge run={run} />

                  {isThisRunning ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => void onCancel(run.runId)}
                      className="h-6 shrink-0 px-2 text-[11px] text-[var(--ui-bad)]"
                    >
                      <Square className="h-2.5 w-2.5 fill-current" />
                      중지
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={isRunning}
                      onClick={() => {
                        setSelectedCheckId(check.id);
                        void onRunCheck(check.id);
                      }}
                      className="h-6 shrink-0 px-2 text-[11px]"
                    >
                      <Play className="h-2.5 w-2.5" />
                      실행
                    </Button>
                  )}
                </div>
              );
            })
          )}
        </div>

        {/* Selected Check Output Log */}
        {selectedRun ? (
          <div className="mt-3 flex min-h-0 flex-1 flex-col overflow-hidden rounded-md border border-[var(--ui-border)] bg-[var(--ui-subtle)]">
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-1.5 border-b border-[var(--ui-border)] px-2.5 py-1.5 text-[11px]">
              <div className="flex min-w-0 items-center gap-1.5">
                <span className="font-mono-code truncate font-semibold text-[var(--ui-fg)]">
                  {selectedRun.commandPreview}
                </span>
                {selectedRun.outputTruncated ? (
                  <span className="shrink-0 rounded bg-[var(--ui-card)] px-1 text-[10px] text-[var(--ui-muted)]">
                    일부 생략됨
                  </span>
                ) : null}
              </div>

              <div className="flex shrink-0 items-center gap-1">
                {selectedRun.status === 'failed' || selectedRun.status === 'timed_out' ? (
                  <div className="flex items-center">
                    <Button
                      type="button"
                      variant="default"
                      size="sm"
                      onClick={() => void handleSendFailureToChat()}
                      className="h-6 rounded-r-none px-2 text-[11px]"
                    >
                      <Sparkles className="h-3 w-3" />
                      오류 로그 채팅에 전달
                    </Button>
                    <div ref={deliveryMenuRef} className="relative">
                      <button
                        type="button"
                        aria-expanded={deliveryMenuOpen}
                        aria-haspopup="menu"
                        aria-label="전달 방식 선택"
                        onClick={() => setDeliveryMenuOpen((prev) => !prev)}
                        className="inline-flex h-6 items-center rounded-r border-l border-white/25 bg-[var(--ui-primary)] px-1 text-white hover:brightness-110 cursor-pointer"
                      >
                        <ChevronDown className="h-3 w-3" />
                      </button>
                      {deliveryMenuOpen ? (
                        <div
                          role="menu"
                          className="absolute right-0 top-full z-40 mt-1 w-44 rounded-md border border-[var(--ui-border-strong)] bg-[var(--ui-card)] p-1 shadow-lg"
                        >
                          {DELIVERY_OPTIONS.map((opt) => (
                            <button
                              key={opt.value}
                              type="button"
                              role="menuitemradio"
                              aria-checked={deliveryMode === opt.value}
                              onClick={() => {
                                setDeliveryMode(opt.value);
                                setDeliveryMenuOpen(false);
                              }}
                              className={`flex w-full items-center rounded px-2 py-1.5 text-left text-[11.5px] cursor-pointer ${
                                deliveryMode === opt.value
                                  ? 'bg-[var(--ui-accent-soft)] font-medium text-[var(--ui-primary)]'
                                  : 'text-[var(--ui-fg)] hover:bg-[var(--ui-hover)]'
                              }`}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  </div>
                ) : null}
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={!selectedRun.output}
                  onClick={() =>
                    void copyAndNotify(
                      selectedRun.output,
                      `${selectedRun.label} 출력 로그를 복사했습니다.`,
                      onNotify,
                    )
                  }
                  className="h-6 px-2 text-[11px]"
                >
                  <Copy className="h-3 w-3" />
                  복사
                </Button>
              </div>
            </div>
            <pre className="font-mono-code min-h-[120px] flex-1 overflow-auto whitespace-pre-wrap break-words p-2.5 text-[11px] leading-relaxed text-[var(--ui-fg)]">
              {selectedRun.output ||
                (selectedRun.status === 'running' ? '출력 대기 중…' : '(출력 없음)')}
            </pre>
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

import { RotateCcw, SlidersHorizontal } from 'lucide-react';
import { type FormEvent, useEffect, useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { apiFetch } from '@/lib/sidecar';
import type {
  ChangeScope,
  GitBranchesResponse,
  TabId,
  WorkspaceDeliveryMode,
  WorkspacePreset,
  WorkspacePresetResponse,
} from '@/types';

const DEFAULT_WORKSPACE_PRESET: WorkspacePreset = {
  defaultTab: 'files',
  changeScope: 'working',
  hideTests: false,
  aiDeliveryMode: 'chat',
  devBranch: null,
  mainBranch: null,
};

interface WorkspacePresetDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  repoPath: string | null;
  isGitRepo: boolean;
  isMultiRepo?: boolean;
  presetRecord: WorkspacePresetResponse | null;
  currentView: {
    activeTab: TabId;
    changeScope: ChangeScope;
    hideTests: boolean;
    aiDeliveryMode: WorkspaceDeliveryMode;
  };
  onSaved: (record: WorkspacePresetResponse) => void;
  onReset: (record: WorkspacePresetResponse) => void;
  onNotify: (msg: string, isError?: boolean) => void;
}

const TAB_OPTIONS: Array<{ value: TabId; label: string }> = [
  { value: 'files', label: 'File' },
  { value: 'issues', label: 'Issue' },
  { value: 'git-graph', label: 'Graph' },
  { value: 'memo', label: 'Memo' },
];

const SCOPE_OPTIONS: Array<{ value: ChangeScope; label: string }> = [
  { value: 'working', label: '작업 중' },
  { value: 'pr', label: 'PR 전체' },
];

const DELIVERY_OPTIONS: Array<{ value: WorkspaceDeliveryMode; label: string }> = [
  { value: 'chat', label: '채팅 요청' },
  { value: 'attach', label: '알약 첨부' },
  { value: 'new-chat', label: '새 대화' },
];

export function WorkspacePresetDialog({
  open,
  onOpenChange,
  repoPath,
  isGitRepo,
  isMultiRepo = false,
  presetRecord,
  currentView,
  onSaved,
  onReset,
  onNotify,
}: WorkspacePresetDialogProps) {
  const [draft, setDraft] = useState<WorkspacePreset>(() => ({
    ...DEFAULT_WORKSPACE_PRESET,
  }));
  const [devBranchInput, setDevBranchInput] = useState('');
  const [mainBranchInput, setMainBranchInput] = useState('');
  const [branches, setBranches] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const devInputId = useId();
  const mainInputId = useId();
  const devHintId = useId();
  const hideTestsId = useId();
  const branchesListId = useId();
  const errorId = useId();

  useEffect(() => {
    if (!open) return;
    setError(null);
    setSaving(false);
    setResetting(false);
    const base = presetRecord?.preset ?? DEFAULT_WORKSPACE_PRESET;
    setDraft({ ...base });
    setDevBranchInput(base.devBranch ?? '');
    setMainBranchInput(base.mainBranch ?? '');

    if (!repoPath || (!isGitRepo && !isMultiRepo)) {
      setBranches([]);
      return;
    }
    let cancelled = false;
    const qs = new URLSearchParams({ repoPath });
    void apiFetch<GitBranchesResponse>(`/api/git/branches?${qs.toString()}`)
      .then((data) => {
        if (!cancelled && data.available && Array.isArray(data.branches)) {
          setBranches(data.branches);
        }
      })
      .catch(() => {
        if (!cancelled) setBranches([]);
      });
    return () => {
      cancelled = true;
    };
  }, [open, repoPath, isGitRepo, isMultiRepo, presetRecord]);

  const folderLabel = repoPath ? repoPath.split('/').filter(Boolean).pop() || repoPath : '';
  const isCustomized = Boolean(presetRecord?.isCustomized);

  const handleApplyCurrentView = () => {
    setDraft((prev) => ({
      ...prev,
      defaultTab: currentView.activeTab,
      changeScope: currentView.changeScope,
      hideTests: currentView.hideTests,
      aiDeliveryMode: currentView.aiDeliveryMode,
    }));
    setError(null);
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    if (!repoPath || saving || resetting) return;
    setSaving(true);
    setError(null);
    try {
      const res = await apiFetch<WorkspacePresetResponse & { ok?: boolean }>(
        '/api/workspace/presets',
        {
          method: 'PUT',
          body: JSON.stringify({
            repoPath,
            defaultTab: draft.defaultTab,
            changeScope: draft.changeScope,
            hideTests: draft.hideTests,
            aiDeliveryMode: draft.aiDeliveryMode,
            devBranch: devBranchInput.trim() || null,
            mainBranch: mainBranchInput.trim() || null,
          }),
        },
      );
      onSaved(res);
      onNotify(`"${folderLabel}" 워크스페이스 프리셋을 저장했습니다.`);
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleReset = async () => {
    if (!repoPath || saving || resetting) return;
    setResetting(true);
    setError(null);
    try {
      const res = await apiFetch<WorkspacePresetResponse & { ok?: boolean }>(
        '/api/workspace/presets',
        {
          method: 'DELETE',
          body: JSON.stringify({ repoPath }),
        },
      );
      onReset(res);
      onNotify(`"${folderLabel}" 프리셋을 기본값으로 초기화했습니다.`);
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setResetting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[min(480px,calc(100vw-24px))]">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-1.5">
            <SlidersHorizontal className="h-4 w-4 text-[var(--ui-primary)]" />
            워크스페이스 프리셋 설정
          </DialogTitle>
          {repoPath ? (
            <p
              className="font-mono-code truncate text-[11px] text-[var(--ui-muted)]"
              title={repoPath}
            >
              {folderLabel} · {isCustomized ? '프리셋 적용 중' : '기본값 사용 중'}
            </p>
          ) : null}
        </DialogHeader>

        {!repoPath ? (
          <div className="rounded-md border border-dashed border-[var(--ui-border-strong)] p-5 text-center text-xs text-[var(--ui-muted)]">
            먼저 워크스페이스를 열어주세요.
          </div>
        ) : (
          <form className="space-y-4" onSubmit={(e) => void handleSave(e)}>
            <div className="flex items-center justify-between gap-2 rounded-md border border-[var(--ui-border)] bg-[var(--ui-subtle)] px-2.5 py-1.5 text-[11.5px]">
              <span className="text-[var(--ui-soft)]">
                저장된 프리셋은 워크스페이스 전환 시 자동 적용됩니다.
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleApplyCurrentView}
                className="h-6 shrink-0 px-2 text-[11px]"
              >
                현재 보기 불러오기
              </Button>
            </div>

            <fieldset className="space-y-3 rounded-md border border-[var(--ui-border)] p-3">
              <legend className="px-1 text-xs font-semibold text-[var(--ui-fg)]">
                보기 프리셋
              </legend>

              <div className="space-y-1.5">
                <span className="block text-[11.5px] font-medium text-[var(--ui-soft)]">
                  기본 진입 탭
                </span>
                <div className="grid grid-cols-4 gap-1 rounded-md border border-[var(--ui-border)] bg-[var(--ui-subtle)] p-0.5">
                  {TAB_OPTIONS.map((opt) => {
                    const selected = draft.defaultTab === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => setDraft((prev) => ({ ...prev, defaultTab: opt.value }))}
                        className={`rounded px-2 py-1 text-xs transition-colors cursor-pointer ${
                          selected
                            ? 'bg-[var(--ui-card)] font-medium text-[var(--ui-fg)] shadow-xs'
                            : 'text-[var(--ui-muted)] hover:text-[var(--ui-fg)]'
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-1.5">
                <span className="block text-[11.5px] font-medium text-[var(--ui-soft)]">
                  변경 파일 기본 범위
                </span>
                <div className="grid grid-cols-2 gap-1 rounded-md border border-[var(--ui-border)] bg-[var(--ui-subtle)] p-0.5">
                  {SCOPE_OPTIONS.map((opt) => {
                    const selected = draft.changeScope === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => setDraft((prev) => ({ ...prev, changeScope: opt.value }))}
                        className={`rounded px-2 py-1 text-xs transition-colors cursor-pointer ${
                          selected
                            ? 'bg-[var(--ui-card)] font-medium text-[var(--ui-fg)] shadow-xs'
                            : 'text-[var(--ui-muted)] hover:text-[var(--ui-fg)]'
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-1.5">
                <span className="block text-[11.5px] font-medium text-[var(--ui-soft)]">
                  AI 전달 방식
                </span>
                <div className="grid grid-cols-3 gap-1 rounded-md border border-[var(--ui-border)] bg-[var(--ui-subtle)] p-0.5">
                  {DELIVERY_OPTIONS.map((opt) => {
                    const selected = draft.aiDeliveryMode === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => setDraft((prev) => ({ ...prev, aiDeliveryMode: opt.value }))}
                        className={`rounded px-2 py-1 text-xs transition-colors cursor-pointer ${
                          selected
                            ? 'bg-[var(--ui-card)] font-medium text-[var(--ui-fg)] shadow-xs'
                            : 'text-[var(--ui-muted)] hover:text-[var(--ui-fg)]'
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="flex items-center gap-2 pt-0.5">
                <input
                  id={hideTestsId}
                  type="checkbox"
                  checked={draft.hideTests}
                  onChange={(e) => setDraft((prev) => ({ ...prev, hideTests: e.target.checked }))}
                  className="h-3.5 w-3.5 rounded accent-[var(--ui-primary)]"
                />
                <label
                  htmlFor={hideTestsId}
                  className="text-xs text-[var(--ui-fg)] cursor-pointer select-none"
                >
                  변경 파일 목록에서 테스트 파일 기본 제외
                </label>
              </div>
            </fieldset>

            <fieldset className="space-y-3 rounded-md border border-[var(--ui-border)] p-3">
              <legend className="px-1 text-xs font-semibold text-[var(--ui-fg)]">
                기준 브랜치 규칙
              </legend>
              <p id={devHintId} className="text-[11px] leading-relaxed text-[var(--ui-muted)]">
                비워두면 저장소의 브랜치를 자동 탐지합니다. 지정한 브랜치가 존재하지 않을 경우에도
                자동 탐지로 안전하게 폴백합니다.
                {isMultiRepo
                  ? ' 멀티 레포에서는 각 하위 저장소에 해당 브랜치가 있을 때 우선 적용됩니다.'
                  : ''}
              </p>

              <div className="space-y-1">
                <label
                  htmlFor={devInputId}
                  className="block text-[11.5px] font-medium text-[var(--ui-soft)]"
                >
                  개발 기준 브랜치 (선택)
                </label>
                <Input
                  id={devInputId}
                  name="devBranch"
                  list={branches.length > 0 ? branchesListId : undefined}
                  value={devBranchInput}
                  onChange={(e) => {
                    setDevBranchInput(e.target.value);
                    if (error) setError(null);
                  }}
                  aria-describedby={error ? `${devHintId} ${errorId}` : devHintId}
                  aria-invalid={error ? true : undefined}
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  placeholder="자동 탐지 (dev / develop)"
                  className="font-mono-code text-xs"
                />
              </div>

              <div className="space-y-1">
                <label
                  htmlFor={mainInputId}
                  className="block text-[11.5px] font-medium text-[var(--ui-soft)]"
                >
                  배포 기준 브랜치 (선택)
                </label>
                <Input
                  id={mainInputId}
                  name="mainBranch"
                  list={branches.length > 0 ? branchesListId : undefined}
                  value={mainBranchInput}
                  onChange={(e) => {
                    setMainBranchInput(e.target.value);
                    if (error) setError(null);
                  }}
                  aria-describedby={error ? `${devHintId} ${errorId}` : devHintId}
                  aria-invalid={error ? true : undefined}
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  placeholder="자동 탐지 (main / master)"
                  className="font-mono-code text-xs"
                />
              </div>

              {branches.length > 0 ? (
                <datalist id={branchesListId}>
                  {branches.map((b) => (
                    <option key={b} value={b} />
                  ))}
                </datalist>
              ) : null}
            </fieldset>

            {error ? (
              <p id={errorId} role="alert" className="text-[11.5px] text-[var(--ui-bad)]">
                {error}
              </p>
            ) : null}

            <DialogFooter className="flex-wrap items-center justify-between gap-2 sm:justify-between">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={!isCustomized || saving || resetting}
                onClick={() => void handleReset()}
                className="text-[var(--ui-muted)] hover:text-[var(--ui-bad)]"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                {resetting ? '초기화 중…' : '기본값으로 초기화'}
              </Button>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => onOpenChange(false)}
                  disabled={saving || resetting}
                >
                  취소
                </Button>
                <Button type="submit" variant="default" disabled={saving || resetting}>
                  {saving ? '저장 중…' : '저장'}
                </Button>
              </div>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import type { GitHubIssue, GitHubLabel, IssueDraftPrefill } from '@/types';
import {
  applyIssueTitlePrefix,
  DEFAULT_NEW_ISSUE_BODY,
  DEFAULT_NEW_ISSUE_TITLE,
  detectIssueTitlePrefix,
  hasMeaningfulIssueTitle,
  ISSUE_TYPE_OPTIONS,
  parseLabelsCsv,
  toggleLabelInList,
} from '../../../../../src/issue-template.mjs';

/* ----------------------------------------------------------
 * Issue Create / Edit Modal
 * ---------------------------------------------------------- */
interface IssueModalProps {
  open: boolean;
  issue: GitHubIssue | null;
  draft?: IssueDraftPrefill | null;
  availableLabels?: GitHubLabel[];
  labelsLoading?: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmit: (payload: { title: string; body: string; labels: string[] }) => Promise<void>;
}

const VALID_HEX_COLOR_RE = /^[0-9a-fA-F]{6}$/;

export function IssueModal({
  open,
  issue,
  draft = null,
  availableLabels = [],
  labelsLoading = false,
  onOpenChange,
  onSubmit,
}: IssueModalProps) {
  const isCreate = issue === null;
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [labelsText, setLabelsText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const titleErrorId = useId();
  const bodyHintId = useId();

  useEffect(() => {
    if (!open) return;
    setError(null);
    setSaving(false);
    if (issue) {
      setTitle(issue.title || '');
      setBody(issue.body || '');
      setLabelsText((issue.labels || []).map((l) => l.name).join(', '));
      return;
    }
    if (draft) {
      setTitle(draft.title || DEFAULT_NEW_ISSUE_TITLE);
      setBody(draft.body || DEFAULT_NEW_ISSUE_BODY);
      setLabelsText((draft.labels || []).join(', '));
      requestAnimationFrame(() => {
        const el = titleInputRef.current;
        if (el) {
          el.focus();
          const len = (draft.title || DEFAULT_NEW_ISSUE_TITLE).length;
          el.setSelectionRange(len, len);
        }
      });
      return;
    }
    setTitle(DEFAULT_NEW_ISSUE_TITLE);
    setBody(DEFAULT_NEW_ISSUE_BODY);
    setLabelsText('');
    requestAnimationFrame(() => {
      const el = titleInputRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(DEFAULT_NEW_ISSUE_TITLE.length, DEFAULT_NEW_ISSUE_TITLE.length);
      }
    });
  }, [open, issue, draft]);

  const activePrefix = detectIssueTitlePrefix(title);
  const selectedLabels = useMemo(() => parseLabelsCsv(labelsText), [labelsText]);
  const canSubmit = hasMeaningfulIssueTitle(title);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[min(480px,calc(100vw-24px))]">
        <DialogHeader>
          <DialogTitle>{isCreate ? '새 이슈 등록' : `이슈 #${issue.number} 수정`}</DialogTitle>
          {isCreate && draft?.sourceMemoId ? (
            <p className="text-[11px] text-[var(--ui-primary)]">
              메모에서 초안을 불러왔습니다. 등록 전 제목·본문을 자유롭게 편집해 주세요.
            </p>
          ) : null}
        </DialogHeader>
        <form
          className="space-y-3"
          noValidate
          onSubmit={async (e) => {
            e.preventDefault();
            if (saving) return;
            if (!hasMeaningfulIssueTitle(title)) {
              setError('제목 한 줄 요약을 입력해 주세요.');
              titleInputRef.current?.focus();
              return;
            }
            setSaving(true);
            setError(null);
            try {
              await onSubmit({
                title: title.trim(),
                body,
                labels: parseLabelsCsv(labelsText),
              });
              onOpenChange(false);
            } catch (err) {
              setError(err instanceof Error ? err.message : String(err));
            } finally {
              setSaving(false);
            }
          }}
        >
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-[var(--ui-soft)]">제목</span>
              <div
                role="group"
                aria-label="이슈 유형 말머리"
                className="inline-flex items-center gap-1"
              >
                {ISSUE_TYPE_OPTIONS.map((opt) => {
                  const selected = activePrefix === opt.tag;
                  return (
                    <button
                      key={opt.tag}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => {
                        const nextTitle = applyIssueTitlePrefix(title, opt.tag);
                        setTitle(nextTitle);
                        if (error) setError(null);
                        requestAnimationFrame(() => {
                          const el = titleInputRef.current;
                          if (el) {
                            el.focus();
                            el.setSelectionRange(nextTitle.length, nextTitle.length);
                          }
                        });
                      }}
                      className={`rounded border px-1.5 py-0.5 text-[11px] font-medium transition-colors cursor-pointer ${
                        selected
                          ? 'border-[var(--ui-primary)] bg-[var(--ui-accent-soft)] text-[var(--ui-primary)]'
                          : 'border-[var(--ui-border-strong)] bg-[var(--ui-subtle)] text-[var(--ui-muted)] hover:text-[var(--ui-fg)]'
                      }`}
                    >
                      {opt.tag}
                    </button>
                  );
                })}
              </div>
            </div>
            <label className="block">
              <span className="sr-only">이슈 제목</span>
              <Input
                ref={titleInputRef}
                name="title"
                value={title}
                onChange={(e) => {
                  setTitle(e.target.value);
                  if (error) setError(null);
                }}
                required
                autoFocus
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? titleErrorId : undefined}
                placeholder="[기능] 한 줄 요약"
              />
            </label>
          </div>

          <label className="block space-y-1">
            <span className="text-xs font-medium text-[var(--ui-soft)]">본문</span>
            <Textarea
              name="body"
              rows={9}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              aria-describedby={bodyHintId}
              placeholder="배경, 완료 후 체감 변화, 주의사항을 적어주세요."
              className="font-mono-code text-[12px] leading-relaxed"
            />
            <span id={bodyHintId} className="block text-[11px] text-[var(--ui-muted)]">
              파일 경로·함수·패키지명 대신 요청 배경과 완료 후 체감 변화를 간결히 적어주세요.
              (주의사항은 없으면 생략)
            </span>
          </label>

          <div className="space-y-1.5">
            <label className="block space-y-1">
              <span className="text-xs font-medium text-[var(--ui-soft)]">
                라벨 (선택, 쉼표로 구분)
              </span>
              <Input
                name="labels"
                value={labelsText}
                onChange={(e) => setLabelsText(e.target.value)}
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                placeholder="enhancement, bug"
              />
            </label>

            {labelsLoading && availableLabels.length === 0 ? (
              <p role="status" className="text-[11px] text-[var(--ui-muted)]">
                저장소 라벨 불러오는 중…
              </p>
            ) : availableLabels.length > 0 ? (
              <div
                role="group"
                aria-label="저장소 라벨 선택"
                className="flex flex-wrap items-center gap-1 pt-0.5"
              >
                {availableLabels.map((lbl) => {
                  const selected = selectedLabels.includes(lbl.name);
                  const hex = lbl.color && VALID_HEX_COLOR_RE.test(lbl.color) ? lbl.color : null;
                  return (
                    <button
                      key={lbl.name}
                      type="button"
                      aria-pressed={selected}
                      title={lbl.description || lbl.name}
                      onClick={() => {
                        const next = toggleLabelInList(selectedLabels, lbl.name);
                        setLabelsText(next.join(', '));
                      }}
                      className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] transition-colors cursor-pointer ${
                        selected
                          ? 'border-[var(--ui-primary)] bg-[var(--ui-accent-soft)] font-medium text-[var(--ui-primary)]'
                          : 'border-[var(--ui-border-strong)] bg-[var(--ui-subtle)] text-[var(--ui-soft)] hover:bg-[var(--ui-hover)] hover:text-[var(--ui-fg)]'
                      }`}
                    >
                      {hex ? (
                        <span
                          aria-hidden="true"
                          className="h-2 w-2 shrink-0 rounded-full"
                          style={{ backgroundColor: `#${hex}` }}
                        />
                      ) : null}
                      <span>{lbl.name}</span>
                    </button>
                  );
                })}
              </div>
            ) : null}
          </div>

          {error ? (
            <p id={titleErrorId} role="alert" className="text-[11.5px] text-[var(--ui-bad)]">
              {error}
            </p>
          ) : null}

          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              취소
            </Button>
            <Button type="submit" variant="default" disabled={saving || !canSubmit}>
              {isCreate ? (saving ? '등록 중…' : '이슈 등록') : saving ? '저장 중…' : '저장'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/* ----------------------------------------------------------
 * Close Issue Modal
 * ---------------------------------------------------------- */
interface CloseIssueModalProps {
  open: boolean;
  issueNumber: number | null;
  onOpenChange: (open: boolean) => void;
  onSubmit: (payload: { reason: 'completed' | 'not planned'; comment: string }) => Promise<void>;
}

export function CloseIssueModal({
  open,
  issueNumber,
  onOpenChange,
  onSubmit,
}: CloseIssueModalProps) {
  const [reason, setReason] = useState<'completed' | 'not planned'>('completed');
  const [comment, setComment] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) {
      setReason('completed');
      setComment('');
    }
  }, [open]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>이슈 #{issueNumber ?? ''} 닫기 (Close)</DialogTitle>
        </DialogHeader>
        <form
          className="space-y-3"
          onSubmit={async (e) => {
            e.preventDefault();
            setSaving(true);
            try {
              await onSubmit({ reason, comment });
              onOpenChange(false);
            } finally {
              setSaving(false);
            }
          }}
        >
          <label className="block space-y-1">
            <span className="text-xs font-medium text-[var(--ui-soft)]">종료 사유</span>
            <select
              value={reason}
              onChange={(e) => setReason(e.target.value as 'completed' | 'not planned')}
              className="flex h-8 w-full rounded-md border border-[var(--ui-border-strong)] bg-[var(--ui-card)] px-2.5 text-[13px] text-[var(--ui-fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ui-primary)]"
            >
              <option value="completed">Completed (작업 완료)</option>
              <option value="not planned">Not planned (진행 안 함)</option>
            </select>
          </label>
          <label className="block space-y-1">
            <span className="text-xs font-medium text-[var(--ui-soft)]">마무리 코멘트 (선택)</span>
            <Textarea
              rows={3}
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              placeholder="종료 사유 또는 메모를 남길 수 있습니다."
            />
          </label>
          <DialogFooter>
            <Button type="button" variant="ghost" autoFocus onClick={() => onOpenChange(false)}>
              취소
            </Button>
            <Button type="submit" variant="destructive" disabled={saving}>
              {saving ? '처리 중…' : '이슈 닫기'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

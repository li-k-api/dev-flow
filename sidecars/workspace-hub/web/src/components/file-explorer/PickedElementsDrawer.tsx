import {
  Camera,
  ChevronDown,
  Copy,
  FileCode2,
  Layers,
  Loader2,
  MessageSquarePlus,
  Trash2,
  X,
} from 'lucide-react';
import { useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { formatLineRange } from '@/lib/html-picker';
import type { PromptDeliveryMode } from '@/lib/notify';
import { useDismiss } from '@/lib/use-dismiss';
import type { PickedElementEntry } from '@/types';

const DELIVERY_OPTIONS: Array<{ value: PromptDeliveryMode; shortLabel: string; label: string }> = [
  { value: 'chat', shortLabel: '채팅 요청', label: '현재 채팅에 바로 요청' },
  { value: 'attach', shortLabel: '알약 첨부', label: '컨텍스트 알약으로 첨부' },
  { value: 'new-chat', shortLabel: '새 대화', label: '새 대화로 요청' },
];

const COLOR_STYLE_KEYS = new Set(['color', 'background-color', 'fill', 'stroke']);

interface PickedElementsDrawerProps {
  entries: PickedElementEntry[];
  activeUid: string | null;
  multiMode: boolean;
  includeCapture: boolean;
  sharedNote: string;
  deliveryMode: PromptDeliveryMode;
  sending: boolean;
  onToggleMultiMode: () => void;
  onSelectEntry: (uid: string) => void;
  onRemoveEntry: (uid: string) => void;
  onClearAll: () => void;
  onToggleIncludeCapture: () => void;
  onChangeEntryNote: (uid: string, note: string) => void;
  onChangeSharedNote: (note: string) => void;
  onChangeDeliveryMode: (mode: PromptDeliveryMode) => void;
  onPickAncestor?: (index: number) => void;
  onCopy: () => void;
  onViewCode: (startLine: number, endLine: number) => void;
  onDispatch: () => void;
}

export function PickedElementsDrawer({
  entries,
  activeUid,
  multiMode,
  includeCapture,
  sharedNote,
  deliveryMode,
  sending,
  onToggleMultiMode,
  onSelectEntry,
  onRemoveEntry,
  onClearAll,
  onToggleIncludeCapture,
  onChangeEntryNote,
  onChangeSharedNote,
  onChangeDeliveryMode,
  onPickAncestor,
  onCopy,
  onViewCode,
  onDispatch,
}: PickedElementsDrawerProps) {
  const [deliveryMenuOpen, setDeliveryMenuOpen] = useState(false);
  const deliveryRef = useRef<HTMLDivElement | null>(null);
  useDismiss(deliveryMenuOpen, deliveryRef, () => setDeliveryMenuOpen(false));

  if (entries.length === 0) return null;

  const activeEntry = entries.find((e) => e.uid === activeUid) ?? entries[entries.length - 1];
  const comp = activeEntry.component;
  const stylePairs = Object.entries(comp.computedStyles || {});
  const readyCaptureCount = entries.filter(
    (e) => e.captureStatus === 'ready' && e.captureDataUrl,
  ).length;
  const hasAnyReadyCapture = readyCaptureCount > 0;
  const isBundled = entries.length > 1;
  const currentDelivery =
    DELIVERY_OPTIONS.find((o) => o.value === deliveryMode) ?? DELIVERY_OPTIONS[0];

  return (
    <div className="shrink-0 space-y-2 border-t border-[var(--ui-border)] bg-[var(--ui-card)] px-3.5 py-2.5 text-xs">
      {/* Top Bar: Multi-select toggle + Element pill strip */}
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
          <button
            type="button"
            aria-pressed={multiMode}
            onClick={onToggleMultiMode}
            title="켜두거나 Shift+클릭으로 여러 요소를 연속해서 담습니다 (최대 10개)"
            className={`inline-flex h-6 shrink-0 items-center gap-1 rounded border px-1.5 text-[10.5px] font-medium transition-colors cursor-pointer ${
              multiMode
                ? 'border-[color-mix(in_srgb,var(--ui-primary)_40%,transparent)] bg-[var(--ui-accent-soft)] text-[var(--ui-primary)]'
                : 'border-[var(--ui-border)] bg-[var(--ui-subtle)] text-[var(--ui-muted)] hover:text-[var(--ui-fg)]'
            }`}
          >
            <Layers className="h-3 w-3" />
            연속 담기{entries.length > 1 ? ` (${entries.length})` : ''}
          </button>

          {entries.length > 1
            ? entries.map((entry, idx) => {
                const selected = entry.uid === activeEntry.uid;
                return (
                  <span
                    key={entry.uid}
                    className={`inline-flex h-6 items-center gap-1 rounded border px-1.5 text-[10.5px] transition-colors ${
                      selected
                        ? 'border-[var(--ui-primary)] bg-[var(--ui-accent-soft)] text-[var(--ui-primary)] font-medium'
                        : 'border-[var(--ui-border)] bg-[var(--ui-bg)] text-[var(--ui-soft)]'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => onSelectEntry(entry.uid)}
                      className="font-mono-code max-w-[110px] truncate cursor-pointer"
                      title={entry.component.selector}
                    >
                      {idx + 1}. &lt;{entry.component.tagName}
                      {entry.component.id ? `#${entry.component.id}` : ''}&gt;
                    </button>
                    <button
                      type="button"
                      onClick={() => onRemoveEntry(entry.uid)}
                      aria-label="요소 제거"
                      className="rounded hover:bg-[var(--ui-hover)] cursor-pointer"
                    >
                      <X className="h-2.5 w-2.5" />
                    </button>
                  </span>
                );
              })
            : null}
        </div>

        <button
          type="button"
          onClick={onClearAll}
          title="선택 요소 비우기"
          aria-label="선택 요소 비우기"
          className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-[var(--ui-muted)] hover:bg-[var(--ui-hover)] hover:text-[var(--ui-fg)] cursor-pointer"
        >
          <Trash2 className="h-3 w-3" />
        </button>
      </div>

      {/* SVG Ancestor Breadcrumb */}
      {comp.ancestors && comp.ancestors.length > 1 && onPickAncestor ? (
        <div className="flex flex-wrap items-center gap-1 text-[11px]">
          {comp.ancestors.map((anc, idx) => {
            const isCurrent =
              anc.startLine === comp.startLine &&
              anc.tagName.toLowerCase() === comp.tagName.toLowerCase();
            return (
              <span
                key={`${anc.startLine}:${anc.tagName}:${idx}`}
                className="inline-flex items-center gap-1"
              >
                {idx > 0 ? <span className="text-[var(--ui-muted)]">›</span> : null}
                <button
                  type="button"
                  onClick={() => onPickAncestor(idx)}
                  className={`font-mono-code rounded px-1.5 py-0.5 cursor-pointer transition-colors ${
                    isCurrent
                      ? 'bg-[var(--ui-accent-soft)] font-semibold text-[var(--ui-primary)]'
                      : 'text-[var(--ui-muted)] hover:bg-[var(--ui-hover)] hover:text-[var(--ui-fg)]'
                  }`}
                  title={`L${anc.startLine} 선택`}
                >
                  {anc.tagName}
                  {anc.id ? `#${anc.id}` : ''}
                </button>
              </span>
            );
          })}
        </div>
      ) : null}

      {/* Active Element Header + Optional Capture Thumbnail */}
      <div className="flex items-start justify-between gap-2.5">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-1.5 font-medium text-[var(--ui-fg)]">
            <span className="font-mono-code rounded bg-[var(--ui-accent-soft)] px-1.5 py-0.5 text-[11px] text-[var(--ui-primary)]">
              {formatLineRange(comp.startLine, comp.endLine)}
            </span>
            <span className="font-mono-code truncate text-[12px]">
              &lt;{comp.tagName}
              {comp.id ? `#${comp.id}` : ''}
              {comp.classes.length > 0 ? `.${comp.classes.slice(0, 2).join('.')}` : ''}&gt;
            </span>
            {comp.boundingBox && comp.boundingBox.width > 0 && comp.boundingBox.height > 0 ? (
              <span className="font-mono-code tabular rounded bg-[var(--ui-subtle)] px-1.5 py-0.5 text-[10px] text-[var(--ui-muted)]">
                {comp.boundingBox.width}×{comp.boundingBox.height}px
              </span>
            ) : null}
          </div>
          <div className="font-mono-code truncate text-[11px] text-[var(--ui-muted)]">
            {comp.selector}
            {comp.textPreview ? ` · "${comp.textPreview}"` : ''}
          </div>
        </div>

        {activeEntry.captureStatus === 'ready' && activeEntry.captureDataUrl ? (
          <img
            src={activeEntry.captureDataUrl}
            alt="선택 요소 미리보기 캡처"
            className="h-12 w-20 shrink-0 rounded border border-[var(--ui-border-strong)] bg-[var(--ui-subtle)] object-contain"
          />
        ) : null}
      </div>

      {/* Concise Computed Styles */}
      {stylePairs.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1">
          {stylePairs.slice(0, 10).map(([key, val]) => (
            <span
              key={key}
              className="font-mono-code inline-flex items-center gap-1 rounded border border-[var(--ui-border)] bg-[var(--ui-subtle)] px-1.5 py-[1px] text-[10px] text-[var(--ui-soft)]"
              title={`${key}: ${val}`}
            >
              {COLOR_STYLE_KEYS.has(key) ? (
                <span
                  aria-hidden="true"
                  style={{ backgroundColor: val }}
                  className="inline-block h-2 w-2 rounded-full border border-black/15"
                />
              ) : null}
              <span className="text-[var(--ui-muted)]">{key}:</span>
              <span className="max-w-[96px] truncate">{val}</span>
            </span>
          ))}
        </div>
      ) : null}

      {/* Memo Input */}
      <div className="space-y-1">
        <input
          type="text"
          value={isBundled ? sharedNote : activeEntry.note}
          onChange={(e) => {
            if (isBundled) onChangeSharedNote(e.target.value);
            else onChangeEntryNote(activeEntry.uid, e.target.value);
          }}
          placeholder={
            isBundled
              ? `선택한 ${entries.length}개 요소에 대한 공통 수정 메모…`
              : '수정 메모 입력 (예: 여백을 넓히고 폰트를 굵게)'
          }
          aria-label="수정 메모"
          className="h-7 w-full rounded-md border border-[var(--ui-border-strong)] bg-[var(--ui-bg)] px-2.5 text-[11.5px] text-[var(--ui-fg)] placeholder:text-[var(--ui-muted)] focus:border-[var(--ui-primary)] focus:outline-none"
        />
        {isBundled ? (
          <input
            type="text"
            value={activeEntry.note}
            onChange={(e) => onChangeEntryNote(activeEntry.uid, e.target.value)}
            placeholder={`현재 요소(<${comp.tagName}>) 개별 메모 (선택)…`}
            aria-label="현재 요소 개별 메모"
            className="h-6 w-full rounded border border-[var(--ui-border)] bg-[var(--ui-subtle)] px-2 text-[11px] text-[var(--ui-soft)] placeholder:text-[var(--ui-muted)] focus:border-[var(--ui-primary)] focus:outline-none"
          />
        ) : null}
      </div>

      {/* Actions Row */}
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <Button type="button" variant="secondary" size="sm" onClick={onCopy}>
            <Copy className="h-3 w-3" />
            복사
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => onViewCode(comp.startLine, comp.endLine)}
          >
            <FileCode2 className="h-3 w-3" />
            코드 (L{comp.startLine})
          </Button>
          {hasAnyReadyCapture ? (
            <button
              type="button"
              aria-pressed={includeCapture}
              onClick={onToggleIncludeCapture}
              className={`inline-flex h-7 items-center gap-1 rounded border px-2 text-[11px] transition-colors cursor-pointer ${
                includeCapture
                  ? 'border-[color-mix(in_srgb,var(--ui-primary)_40%,transparent)] bg-[var(--ui-accent-soft)] text-[var(--ui-primary)] font-medium'
                  : 'border-[var(--ui-border)] bg-[var(--ui-subtle)] text-[var(--ui-muted)] hover:text-[var(--ui-fg)]'
              }`}
              title="요소 미리보기 캡처 이미지 포함 여부 전환"
            >
              <Camera className="h-3 w-3" />
              {includeCapture
                ? `캡처 포함${readyCaptureCount > 1 ? ` (${readyCaptureCount})` : ''}`
                : '텍스트만'}
            </button>
          ) : activeEntry.captureStatus === 'pending' ? (
            <span className="inline-flex items-center gap-1 text-[10.5px] text-[var(--ui-muted)]">
              <Loader2 className="h-3 w-3 animate-spin" />
              캡처 중…
            </span>
          ) : (
            <span className="text-[10.5px] text-[var(--ui-muted)]">
              텍스트 정보만 전달 (캡처 미지원 환경)
            </span>
          )}
        </div>

        <div className="flex items-center gap-1">
          <Button type="button" variant="default" size="sm" disabled={sending} onClick={onDispatch}>
            {sending ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <MessageSquarePlus className="h-3 w-3" />
            )}
            {isBundled
              ? `${entries.length}개 요소 ${currentDelivery.shortLabel}`
              : currentDelivery.shortLabel}
          </Button>
          <div ref={deliveryRef} className="relative">
            <button
              type="button"
              aria-expanded={deliveryMenuOpen}
              aria-haspopup="menu"
              aria-label="전달 방식 선택"
              onClick={() => setDeliveryMenuOpen((prev) => !prev)}
              className="inline-flex h-7 w-7 items-center justify-center rounded border border-[var(--ui-border-strong)] bg-[var(--ui-subtle)] text-[var(--ui-muted)] hover:bg-[var(--ui-hover)] hover:text-[var(--ui-fg)] cursor-pointer"
            >
              <ChevronDown className="h-3 w-3" />
            </button>
            {deliveryMenuOpen ? (
              <div
                role="menu"
                aria-label="전달 방식 선택"
                className="absolute bottom-full right-0 z-30 mb-1 w-44 rounded-md border border-[var(--ui-border-strong)] bg-[var(--ui-card)] p-1 shadow-lg"
              >
                {DELIVERY_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    role="menuitemradio"
                    aria-checked={deliveryMode === opt.value}
                    onClick={() => {
                      onChangeDeliveryMode(opt.value);
                      setDeliveryMenuOpen(false);
                    }}
                    className={`flex w-full items-center rounded px-2 py-1.5 text-left text-[11.5px] transition-colors cursor-pointer ${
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
      </div>
    </div>
  );
}

import { Columns2, Loader2, SlidersHorizontal } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { fetchRawAtRefAsDataUrl, fetchRawAtRefAsText } from '@/lib/sidecar';
import { sanitizeSvgMarkup } from '../../../../../../src/svg-sanitize.mjs';

type CompareMode = 'side-by-side' | 'slider';
type BgMode = 'checker' | 'light' | 'dark';

interface VisualDiffViewProps {
  repoPath: string;
  filePath: string;
  basePath: string;
  baseRef: string;
  kind: 'image' | 'svg';
  hasBaseRevision: boolean;
  deleted: boolean;
  currentRawUrl: string;
  currentSvgSource: string | null;
  currentSize: number;
}

function toSafeSvgDataUri(rawSvg: string): string {
  const safe = sanitizeSvgMarkup(rawSvg);
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(safe)}`;
}

function bgClassFor(mode: BgMode): string {
  if (mode === 'light') return 'bg-white';
  if (mode === 'dark') return 'bg-[#111827]';
  return 'bg-[repeating-conic-gradient(#d1d5db_0%_25%,#f3f4f6_0%_50%)] dark:bg-[repeating-conic-gradient(#374151_0%_25%,#1f2937_0%_50%)] bg-[length:16px_16px]';
}

function formatKb(bytes: number | null): string {
  if (bytes === null || bytes <= 0) return '';
  return bytes < 1024 ? `${bytes} B` : `${Math.round(bytes / 1024)} KB`;
}

export function VisualDiffView({
  repoPath,
  filePath,
  basePath,
  baseRef,
  kind,
  hasBaseRevision,
  deleted,
  currentRawUrl,
  currentSvgSource,
  currentSize,
}: VisualDiffViewProps) {
  const [mode, setMode] = useState<CompareMode>('side-by-side');
  const [bg, setBg] = useState<BgMode>('checker');
  const [split, setSplit] = useState(50);

  const [baseUrl, setBaseUrl] = useState<string | null>(null);
  const [baseLoading, setBaseLoading] = useState(false);
  const [baseError, setBaseError] = useState<string | null>(null);
  const [baseDims, setBaseDims] = useState<{ w: number; h: number } | null>(null);
  const [currDims, setCurrDims] = useState<{ w: number; h: number } | null>(null);

  const currentUrl = useMemo(() => {
    if (deleted) return null;
    if (kind === 'svg') {
      return currentSvgSource ? toSafeSvgDataUri(currentSvgSource) : null;
    }
    return currentRawUrl || null;
  }, [deleted, kind, currentSvgSource, currentRawUrl]);

  useEffect(() => {
    setBaseDims(null);
    setBaseError(null);
    if (!hasBaseRevision) {
      setBaseUrl(null);
      setBaseLoading(false);
      return;
    }
    let cancelled = false;
    setBaseLoading(true);
    const task =
      kind === 'svg'
        ? fetchRawAtRefAsText(repoPath, basePath, baseRef).then(toSafeSvgDataUri)
        : fetchRawAtRefAsDataUrl(repoPath, basePath, baseRef);

    task
      .then((url) => {
        if (!cancelled) setBaseUrl(url);
      })
      .catch((err) => {
        if (!cancelled) {
          setBaseUrl(null);
          setBaseError(err instanceof Error ? err.message : String(err));
        }
      })
      .finally(() => {
        if (!cancelled) setBaseLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [repoPath, basePath, baseRef, kind, hasBaseRevision]);

  const baseLabel = baseRef === 'HEAD' ? '이전 (HEAD)' : `이전 (${baseRef.slice(0, 7)})`;
  const bgClass = bgClassFor(bg);
  const canSlider = Boolean(baseUrl && currentUrl);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {/* Toolbar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--ui-border)] bg-[var(--ui-subtle)] px-3.5 py-1.5 text-xs">
        <div
          role="group"
          aria-label="시각 비교 모드"
          className="inline-flex items-center rounded-md border border-[var(--ui-border)] bg-[var(--ui-bg)] p-0.5"
        >
          <button
            type="button"
            aria-pressed={mode === 'side-by-side'}
            onClick={() => setMode('side-by-side')}
            className={`inline-flex h-6 items-center gap-1 rounded px-2 text-[11px] transition-colors cursor-pointer ${
              mode === 'side-by-side'
                ? 'bg-[var(--ui-card)] font-medium text-[var(--ui-fg)] shadow-xs'
                : 'text-[var(--ui-muted)] hover:text-[var(--ui-fg)]'
            }`}
          >
            <Columns2 className="h-3 w-3" />
            나란히
          </button>
          <button
            type="button"
            aria-pressed={mode === 'slider'}
            disabled={!canSlider}
            title={
              canSlider ? '슬라이더로 전후 비교' : '이전·현재 버전이 모두 있어야 사용 가능합니다'
            }
            onClick={() => setMode('slider')}
            className={`inline-flex h-6 items-center gap-1 rounded px-2 text-[11px] transition-colors cursor-pointer disabled:cursor-not-allowed disabled:opacity-45 ${
              mode === 'slider'
                ? 'bg-[var(--ui-card)] font-medium text-[var(--ui-fg)] shadow-xs'
                : 'text-[var(--ui-muted)] hover:text-[var(--ui-fg)]'
            }`}
          >
            <SlidersHorizontal className="h-3 w-3" />
            슬라이더
          </button>
        </div>

        <div
          role="group"
          aria-label="비교 배경"
          className="inline-flex items-center rounded-md border border-[var(--ui-border)] bg-[var(--ui-bg)] p-0.5 text-[11px]"
        >
          {(
            [
              { value: 'checker', label: '체커' },
              { value: 'light', label: '밝게' },
              { value: 'dark', label: '어둡게' },
            ] as const
          ).map((opt) => (
            <button
              key={opt.value}
              type="button"
              aria-pressed={bg === opt.value}
              onClick={() => setBg(opt.value)}
              className={`h-6 rounded px-1.5 transition-colors cursor-pointer ${
                bg === opt.value
                  ? 'bg-[var(--ui-card)] font-medium text-[var(--ui-fg)] shadow-xs'
                  : 'text-[var(--ui-muted)] hover:text-[var(--ui-fg)]'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {/* Body */}
      <div className="min-h-0 flex-1 overflow-auto p-4">
        {baseLoading ? (
          <div className="flex items-center justify-center gap-2 py-12 text-xs text-[var(--ui-muted)]">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            <span>이전 버전을 불러오는 중…</span>
          </div>
        ) : baseError && hasBaseRevision ? (
          <div className="rounded-md border border-dashed border-[var(--ui-bad)] p-4 text-center text-xs text-[var(--ui-bad)]">
            이전 버전을 불러오지 못했습니다: {baseError}
          </div>
        ) : mode === 'slider' && canSlider ? (
          <div className="mx-auto flex max-w-[680px] flex-col gap-3">
            <div className="flex items-center justify-between text-[11px] text-[var(--ui-muted)]">
              <span className="font-medium text-[var(--ui-bad)]">{baseLabel}</span>
              <span className="font-mono-code tabular">{split}%</span>
              <span className="font-medium text-[var(--ui-ok)]">현재 (작업 트리)</span>
            </div>
            <div
              className={`relative mx-auto w-full overflow-hidden rounded-md border border-[var(--ui-border-strong)] ${bgClass}`}
            >
              {/* Current (After) base layer */}
              <img
                src={currentUrl!}
                alt={`현재 버전: ${filePath}`}
                onLoad={(e) =>
                  setCurrDims({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })
                }
                className="block max-h-[60vh] w-full object-contain select-none"
                draggable={false}
              />
              {/* Previous (Before) clipped overlay layer */}
              <div
                style={{ clipPath: `inset(0 ${100 - split}% 0 0)` }}
                className="pointer-events-none absolute inset-0 flex items-center justify-center"
              >
                <img
                  src={baseUrl!}
                  alt={`이전 버전: ${basePath}`}
                  onLoad={(e) =>
                    setBaseDims({
                      w: e.currentTarget.naturalWidth,
                      h: e.currentTarget.naturalHeight,
                    })
                  }
                  className="block max-h-[60vh] w-full object-contain select-none"
                  draggable={false}
                />
              </div>
              {/* Split handle line */}
              <div
                aria-hidden="true"
                style={{ left: `${split}%` }}
                className="pointer-events-none absolute inset-y-0 w-0.5 -translate-x-1/2 bg-[var(--ui-primary)] shadow-[0_0_0_1px_rgba(255,255,255,0.8)]"
              />
            </div>
            <div className="flex items-center gap-2">
              <label htmlFor="visual-diff-slider" className="sr-only">
                변경 전후 비교 슬라이더
              </label>
              <input
                id="visual-diff-slider"
                type="range"
                min={0}
                max={100}
                step={1}
                value={split}
                aria-label="변경 전후 비교 슬라이더"
                onChange={(e) => setSplit(Number(e.target.value))}
                className="visual-diff-range w-full cursor-pointer"
              />
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between text-[11px]">
                <span className="font-medium text-[var(--ui-bad)]">{baseLabel}</span>
                {baseDims ? (
                  <span className="font-mono-code tabular text-[var(--ui-muted)]">
                    {baseDims.w}×{baseDims.h}
                  </span>
                ) : null}
              </div>
              <div
                className={`flex min-h-[160px] items-center justify-center rounded-md border border-[var(--ui-border)] p-3 ${bgClass}`}
              >
                {baseUrl ? (
                  <img
                    src={baseUrl}
                    alt={`이전 버전: ${basePath}`}
                    onLoad={(e) =>
                      setBaseDims({
                        w: e.currentTarget.naturalWidth,
                        h: e.currentTarget.naturalHeight,
                      })
                    }
                    className="max-h-[50vh] max-w-full object-contain"
                  />
                ) : (
                  <span className="rounded bg-[var(--ui-card)]/90 px-2.5 py-1 text-[11px] text-[var(--ui-muted)]">
                    신규 파일 (이전 버전 없음)
                  </span>
                )}
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between text-[11px]">
                <span className="font-medium text-[var(--ui-ok)]">현재 (작업 트리)</span>
                <span className="font-mono-code tabular text-[var(--ui-muted)]">
                  {currDims ? `${currDims.w}×${currDims.h}` : ''}
                  {currDims && currentSize > 0 ? ' · ' : ''}
                  {formatKb(currentSize)}
                </span>
              </div>
              <div
                className={`flex min-h-[160px] items-center justify-center rounded-md border border-[var(--ui-border)] p-3 ${bgClass}`}
              >
                {currentUrl ? (
                  <img
                    src={currentUrl}
                    alt={`현재 버전: ${filePath}`}
                    onLoad={(e) =>
                      setCurrDims({
                        w: e.currentTarget.naturalWidth,
                        h: e.currentTarget.naturalHeight,
                      })
                    }
                    className="max-h-[50vh] max-w-full object-contain"
                  />
                ) : (
                  <span className="rounded bg-[var(--ui-card)]/90 px-2.5 py-1 text-[11px] text-[var(--ui-muted)]">
                    삭제된 파일
                  </span>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

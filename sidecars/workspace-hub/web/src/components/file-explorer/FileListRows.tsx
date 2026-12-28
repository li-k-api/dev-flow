import { Folder, MoreVertical } from 'lucide-react';
import type { MouseEvent as ReactMouseEvent } from 'react';
import { FileIcon } from '@/components/FileIcon';
import type { ChangedFileSummary, FileSearchResult } from '@/types';
import { formatChangedSubtitle } from '../../../../../../src/file-changes.mjs';
import { ChangedCountPill, FileStatusBadge, PreviewBadge } from './FileBadges';
import type { ContextMenuTarget } from './FileContextMenu';
import { getPreviewBadgeLabel, getStatusTextClass, splitFilePath } from './utils';

interface ChangedFileRowProps {
  item: ChangedFileSummary;
  compact?: boolean;
  onOpen: (path: string) => void;
  onContextMenu: (ev: ReactMouseEvent, target: ContextMenuTarget) => void;
  onActionMenu: (ev: ReactMouseEvent<HTMLButtonElement>, target: ContextMenuTarget) => void;
}

/** A row in "변경된 파일" (also used for changed files matched by search). */
export function ChangedFileRow({
  item,
  compact = false,
  onOpen,
  onContextMenu,
  onActionMenu,
}: ChangedFileRowProps) {
  const { name } = splitFilePath(item.path);
  const dotIdx = name.lastIndexOf('.');
  const ext = dotIdx > 0 ? name.slice(dotIdx).toLowerCase() : '';
  const previewBadge = getPreviewBadgeLabel(name, ext);
  const rawSubtitle = formatChangedSubtitle(item);
  const subtitle =
    item.subRepo && rawSubtitle
      ? rawSubtitle === item.subRepo
        ? ''
        : rawSubtitle.startsWith(`${item.subRepo}/`)
          ? rawSubtitle.slice(item.subRepo.length + 1)
          : rawSubtitle
      : rawSubtitle;
  const rowTitle = item.oldPath ? `${item.oldPath} → ${item.path}` : item.path;
  const target: ContextMenuTarget = {
    path: item.path,
    name,
    type: 'file',
    ext,
    deleted: item.status === 'D',
    hasDiff: true,
    canRevealInTree: true,
  };

  return (
    <li
      onContextMenu={(ev) => onContextMenu(ev, target)}
      className="group flex w-full items-center gap-1 pl-3.5 pr-2 transition-colors hover:bg-[var(--ui-hover)]"
    >
      <button
        type="button"
        onClick={() => onOpen(item.path)}
        className={`flex min-w-0 flex-1 items-center justify-between gap-2 text-left cursor-pointer ${
          compact ? 'py-1.5' : 'py-2'
        }`}
        title={rowTitle}
      >
        <span className="flex min-w-0 flex-1 items-center gap-2">
          <FileIcon name={name} ext={ext} />
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-1.5">
              <span className={`truncate text-[13px] ${getStatusTextClass(item.status)}`}>
                {name}
              </span>
              {item.subRepo ? (
                <span className="font-mono-code shrink-0 rounded border border-[var(--ui-border)] bg-[var(--ui-card)] px-1 py-[0.5px] text-[9.5px] text-[var(--ui-soft)]">
                  {item.subRepo}
                </span>
              ) : null}
              <PreviewBadge label={previewBadge} />
            </span>
            {subtitle ? (
              <span className="font-mono-code block truncate text-[11px] text-[var(--ui-muted)]">
                {subtitle}
              </span>
            ) : null}
          </span>
        </span>
        <FileStatusBadge
          status={item.status}
          staged={item.staged}
          unstaged={item.unstaged}
          additions={item.additions}
          deletions={item.deletions}
        />
      </button>
      <button
        type="button"
        aria-label={`${name} 작업 메뉴`}
        aria-haspopup="menu"
        onClick={(ev) => {
          ev.stopPropagation();
          onActionMenu(ev, target);
        }}
        className="flex h-7 w-7 shrink-0 items-center justify-center rounded text-[var(--ui-muted)] opacity-75 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 focus-visible:opacity-100 hover:bg-[var(--ui-hover)] hover:text-[var(--ui-fg)] cursor-pointer"
      >
        <MoreVertical className="h-3.5 w-3.5" />
      </button>
    </li>
  );
}

interface SearchResultRowProps {
  item: FileSearchResult;
  onOpen: (path: string) => void;
  onRevealDir: (path: string) => void;
  onContextMenu: (ev: ReactMouseEvent, target: ContextMenuTarget) => void;
  onActionMenu: (ev: ReactMouseEvent<HTMLButtonElement>, target: ContextMenuTarget) => void;
}

/** A file or folder found by the workspace search. Folders reveal themselves in the tree. */
export function SearchResultRow({
  item,
  onOpen,
  onRevealDir,
  onContextMenu,
  onActionMenu,
}: SearchResultRowProps) {
  const { name, dir } = splitFilePath(item.path);
  const isDir = item.type === 'dir';
  const hasDirChanges = isDir && (item.changedCount ?? 0) > 0;
  const previewBadge = isDir ? null : getPreviewBadgeLabel(name, item.ext);
  const target: ContextMenuTarget = {
    path: item.path,
    name,
    type: isDir ? 'dir' : 'file',
    ext: item.ext,
    deleted: item.status === 'D',
    hasDiff: Boolean(!isDir && item.status),
    canRevealInTree: !isDir,
  };

  return (
    <li
      onContextMenu={(ev) => onContextMenu(ev, target)}
      className={`group flex w-full items-center gap-1 border-l-2 pr-2 pl-3 transition-colors ${
        hasDirChanges
          ? 'border-[var(--ui-changed)] bg-[color-mix(in_srgb,var(--ui-changed)_6%,transparent)] hover:bg-[color-mix(in_srgb,var(--ui-changed)_11%,transparent)]'
          : 'border-transparent hover:bg-[var(--ui-hover)]'
      }`}
    >
      <button
        type="button"
        onClick={() => (isDir ? onRevealDir(item.path) : onOpen(item.path))}
        className="flex min-w-0 flex-1 items-center justify-between gap-2 py-2 text-left cursor-pointer"
      >
        <span className="flex min-w-0 flex-1 items-center gap-2">
          {isDir ? (
            <Folder
              className={`h-3.5 w-3.5 shrink-0 ${
                hasDirChanges ? 'text-[var(--ui-changed)]' : 'text-[var(--ui-muted)]'
              }`}
            />
          ) : (
            <FileIcon name={name} ext={item.ext} />
          )}
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-1.5">
              <span
                className={`truncate text-[13px] ${
                  isDir
                    ? hasDirChanges
                      ? 'font-semibold text-[var(--ui-changed)]'
                      : 'text-[var(--ui-fg)]'
                    : getStatusTextClass(item.status)
                }`}
              >
                {name}
              </span>
              <PreviewBadge label={previewBadge} />
            </span>
            {dir ? (
              <span className="font-mono-code block truncate text-[11px] text-[var(--ui-muted)]">
                {dir}
              </span>
            ) : null}
          </span>
        </span>

        {isDir ? (
          hasDirChanges ? (
            <ChangedCountPill count={item.changedCount ?? 0} />
          ) : null
        ) : (
          <FileStatusBadge
            status={item.status}
            staged={item.staged}
            unstaged={item.unstaged}
            additions={item.additions}
            deletions={item.deletions}
          />
        )}
      </button>
      <button
        type="button"
        aria-label={`${name} 작업 메뉴`}
        aria-haspopup="menu"
        onClick={(ev) => {
          ev.stopPropagation();
          onActionMenu(ev, target);
        }}
        className="flex h-7 w-7 shrink-0 items-center justify-center rounded text-[var(--ui-muted)] opacity-75 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 focus-visible:opacity-100 hover:bg-[var(--ui-hover)] hover:text-[var(--ui-fg)] cursor-pointer"
      >
        <MoreVertical className="h-3.5 w-3.5" />
      </button>
    </li>
  );
}

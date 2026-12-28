import {
  ChevronDown,
  ChevronRight,
  Folder,
  FolderGit2,
  FolderOpen,
  GitBranch,
  Loader2,
  MoreVertical,
} from 'lucide-react';
import type { MutableRefObject, MouseEvent as ReactMouseEvent } from 'react';
import { FileIcon } from '@/components/FileIcon';
import type { FileTreeNode } from '@/types';
import { ChangedCountPill, FileStatusBadge, PreviewBadge } from './FileBadges';
import type { ContextMenuTarget } from './FileContextMenu';
import type { DirectoryTree } from './useDirectoryTree';
import type { TreeSelection } from './useTreeSelection';
import { getPreviewBadgeLabel, getStatusTextClass, treeNodeToTarget } from './utils';

const SELECTED_ROW_BG = 'bg-[color-mix(in_srgb,var(--ui-primary)_16%,transparent)]';

/** Keep Shift+click from starting a text selection across rows. */
const preventShiftTextSelect = (ev: ReactMouseEvent) => {
  if (ev.shiftKey) ev.preventDefault();
};

interface FileTreeNodesProps {
  nodes: FileTreeNode[];
  depth?: number;
  tree: DirectoryTree;
  selection: Pick<TreeSelection, 'selected' | 'handleClick'>;
  highlightedPath: string | null;
  dirRefs: MutableRefObject<Map<string, HTMLButtonElement>>;
  fileRefs: MutableRefObject<Map<string, HTMLButtonElement>>;
  onOpenFile: (path: string) => void;
  onContextMenu: (ev: ReactMouseEvent, target: ContextMenuTarget) => void;
  onActionMenu: (ev: ReactMouseEvent<HTMLButtonElement>, target: ContextMenuTarget) => void;
}

/** One level of the "전체 파일" tree; open folders render their children recursively. */
export function FileTreeNodes(props: FileTreeNodesProps) {
  const {
    nodes,
    depth = 0,
    tree,
    selection,
    highlightedPath,
    dirRefs,
    fileRefs,
    onOpenFile,
    onContextMenu,
    onActionMenu,
  } = props;
  return (
    <>
      {nodes.map((node) => {
        const target = treeNodeToTarget(node);
        if (node.type === 'dir') {
          const isOpen = tree.expandedDirs.has(node.path);
          const hasChanges = (node.changedCount ?? 0) > 0;
          const hasCached = Object.hasOwn(tree.loadedChildren, node.path);
          const children = hasCached ? tree.loadedChildren[node.path] : node.children;
          const isChildrenLoaded = Boolean(hasCached || node.childrenLoaded);
          const isDirTruncated = hasCached
            ? Boolean(tree.loadedDirTruncated[node.path])
            : Boolean(node.truncated);
          const isLoading = tree.loadingDirs.has(node.path);
          const isSelected = selection.selected.has(node.path);

          return (
            <div key={node.path}>
              <div
                data-selected={isSelected || undefined}
                style={{ paddingLeft: `${10 + depth * 14}px` }}
                className={`group flex w-full items-center gap-1 border-l-2 pr-2 transition-colors ${
                  hasChanges ? 'border-[var(--ui-changed)]' : 'border-transparent'
                } ${
                  isSelected
                    ? SELECTED_ROW_BG
                    : hasChanges
                      ? 'bg-[color-mix(in_srgb,var(--ui-changed)_6%,transparent)] hover:bg-[color-mix(in_srgb,var(--ui-changed)_11%,transparent)]'
                      : 'hover:bg-[var(--ui-hover)]'
                }`}
              >
                <button
                  ref={(el) => {
                    if (el) dirRefs.current.set(node.path, el);
                    else dirRefs.current.delete(node.path);
                  }}
                  type="button"
                  onContextMenu={(ev) => onContextMenu(ev, target)}
                  onMouseDown={preventShiftTextSelect}
                  onClick={(ev) => {
                    if (!selection.handleClick(ev, node.path)) tree.toggleDir(node);
                  }}
                  className="flex min-w-0 flex-1 items-center justify-between gap-2 py-1.5 text-left text-[13px] cursor-pointer"
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    {isLoading ? (
                      <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--ui-muted)]" />
                    ) : isOpen ? (
                      <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--ui-muted)]" />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--ui-muted)]" />
                    )}
                    {isOpen ? (
                      node.gitRepo ? (
                        <FolderGit2
                          className={`h-3.5 w-3.5 shrink-0 ${
                            hasChanges ? 'text-[var(--ui-changed)]' : 'text-[var(--ui-primary)]'
                          }`}
                        />
                      ) : (
                        <FolderOpen
                          className={`h-3.5 w-3.5 shrink-0 ${
                            hasChanges ? 'text-[var(--ui-changed)]' : 'text-[var(--ui-muted)]'
                          }`}
                        />
                      )
                    ) : node.gitRepo ? (
                      <FolderGit2
                        className={`h-3.5 w-3.5 shrink-0 ${
                          hasChanges ? 'text-[var(--ui-changed)]' : 'text-[var(--ui-primary)]'
                        }`}
                      />
                    ) : (
                      <Folder
                        className={`h-3.5 w-3.5 shrink-0 ${
                          hasChanges ? 'text-[var(--ui-changed)]' : 'text-[var(--ui-muted)]'
                        }`}
                      />
                    )}
                    <span
                      className={`truncate ${
                        hasChanges
                          ? 'font-semibold text-[var(--ui-changed)]'
                          : 'text-[var(--ui-soft)]'
                      }`}
                    >
                      {node.name}
                    </span>
                    {node.gitRepo?.branch ? (
                      <span
                        className="inline-flex shrink-0 items-center gap-0.5 rounded border border-[var(--ui-border)] bg-[var(--ui-subtle)] px-1 py-[0.5px] font-mono-code text-[9.5px] text-[var(--ui-muted)]"
                        title={`Git 저장소 (${node.gitRepo.branch})`}
                      >
                        <GitBranch className="h-2.5 w-2.5" />
                        <span className="max-w-[72px] truncate">{node.gitRepo.branch}</span>
                      </span>
                    ) : null}
                  </span>

                  {hasChanges ? <ChangedCountPill count={node.changedCount ?? 0} /> : null}
                </button>
                <button
                  type="button"
                  aria-label={`${node.name} 작업 메뉴`}
                  aria-haspopup="menu"
                  onClick={(ev) => {
                    ev.stopPropagation();
                    onActionMenu(ev, target);
                  }}
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded text-[var(--ui-muted)] opacity-75 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 focus-visible:opacity-100 hover:bg-[var(--ui-hover)] hover:text-[var(--ui-fg)] cursor-pointer"
                >
                  <MoreVertical className="h-3.5 w-3.5" />
                </button>
              </div>
              {isOpen ? (
                isLoading && !children?.length ? (
                  <div
                    style={{ paddingLeft: `${28 + depth * 14}px` }}
                    className="flex items-center gap-1.5 pr-3.5 py-1 text-[11.5px] text-[var(--ui-muted)]"
                  >
                    <Loader2 className="h-3 w-3 animate-spin" />
                    <span>불러오는 중…</span>
                  </div>
                ) : isChildrenLoaded && (!children || children.length === 0) ? (
                  <div
                    style={{ paddingLeft: `${28 + depth * 14}px` }}
                    className="pr-3.5 py-1 text-[11.5px] italic text-[var(--ui-muted)]"
                  >
                    빈 폴더
                  </div>
                ) : children?.length ? (
                  <>
                    <FileTreeNodes {...props} nodes={children} depth={depth + 1} />
                    {isDirTruncated ? (
                      <div
                        style={{ paddingLeft: `${28 + depth * 14}px` }}
                        className="pr-3.5 py-1 text-[11px] text-[var(--ui-muted)]"
                      >
                        항목이 많아 상위 5,000개만 표시되었습니다. 검색을 이용해 보세요.
                      </div>
                    ) : null}
                  </>
                ) : null
              ) : null}
            </div>
          );
        }

        const isSelected = selection.selected.has(node.path);
        const isHighlighted = highlightedPath === node.path;
        const previewBadge = getPreviewBadgeLabel(node.name, node.ext);
        return (
          <div
            key={node.path}
            data-selected={isSelected || undefined}
            style={{ paddingLeft: `${28 + depth * 14}px` }}
            className={`group flex w-full items-center gap-1 pr-2 transition-colors ${
              isSelected
                ? SELECTED_ROW_BG
                : isHighlighted
                  ? 'bg-[var(--ui-accent-soft)]'
                  : 'hover:bg-[var(--ui-hover)]'
            }`}
          >
            <button
              ref={(el) => {
                if (el) fileRefs.current.set(node.path, el);
                else fileRefs.current.delete(node.path);
              }}
              type="button"
              onContextMenu={(ev) => onContextMenu(ev, target)}
              onMouseDown={preventShiftTextSelect}
              onClick={(ev) => {
                if (!selection.handleClick(ev, node.path)) onOpenFile(node.path);
              }}
              className="flex min-w-0 flex-1 items-center justify-between gap-2 py-1.5 text-left text-[13px] cursor-pointer"
            >
              <span className="flex min-w-0 flex-1 items-center gap-1.5">
                <FileIcon name={node.name} ext={node.ext} />
                <span
                  className={`truncate ${getStatusTextClass(node.status, true)}`}
                  title={node.path}
                >
                  {node.name}
                </span>
                <PreviewBadge label={previewBadge} />
              </span>

              <FileStatusBadge
                status={node.status}
                staged={node.staged}
                unstaged={node.unstaged}
                additions={node.additions}
                deletions={node.deletions}
              />
            </button>
            <button
              type="button"
              aria-label={`${node.name} 작업 메뉴`}
              aria-haspopup="menu"
              onClick={(ev) => {
                ev.stopPropagation();
                onActionMenu(ev, target);
              }}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded text-[var(--ui-muted)] opacity-75 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 focus-visible:opacity-100 hover:bg-[var(--ui-hover)] hover:text-[var(--ui-fg)] cursor-pointer"
            >
              <MoreVertical className="h-3.5 w-3.5" />
            </button>
          </div>
        );
      })}
    </>
  );
}

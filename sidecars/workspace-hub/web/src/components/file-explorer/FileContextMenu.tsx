import {
  Copy,
  ExternalLink,
  FilePlus2,
  FolderOpen,
  FolderPlus,
  GitCompare,
  MessageSquarePlus,
  StickyNote,
} from 'lucide-react';
import { ContextMenu, MenuItem, MenuSeparator } from '@/components/ui/context-menu';
import { attachAndNotify, copyAndNotify, openNativeTabAndNotify } from '@/lib/notify';
import { apiFetch } from '@/lib/sidecar';
import { buildFileAttachment } from '../../../../../../src/chat-context.mjs';
import type { NewEntryKind } from './NewEntryDialog';
import { SelectionContextMenu } from './SelectionContextMenu';
import { isBrowserOpenableFile, joinRootPath } from './utils';

/** What was right-clicked in the file list. */
export interface ContextMenuTarget {
  path: string;
  name: string;
  type: 'dir' | 'file';
  ext?: string;
  deleted?: boolean;
  hasDiff?: boolean;
  canRevealInTree?: boolean;
}

export interface ContextMenuState extends ContextMenuTarget {
  x: number;
  y: number;
  /** Set when the menu acts on a multi-selection (two or more rows, in screen order). */
  selection?: ContextMenuTarget[];
}

interface FileContextMenuProps {
  contextMenu: ContextMenuState;
  repoPath: string;
  rootPath: string;
  mcpMode: boolean;
  onClose: () => void;
  onOpenDiff: (path: string) => void;
  /** Diff two selected files against each other (left → right). */
  onCompareFiles: (left: string, right: string) => void;
  onRevealInTree: (path: string) => void;
  /** Start creating a file or folder inside `parentDir` ('' = workspace root). */
  onNewEntry?: (kind: NewEntryKind, parentDir: string) => void;
  onCreateMemoForFile?: (relPath: string) => void;
  onNotify: (msg: string, isError?: boolean) => void;
}

/** Right-click menu for files and folders in the tree, changed list and search results. */
export function FileContextMenu({
  contextMenu,
  repoPath,
  rootPath,
  mcpMode,
  onClose,
  onOpenDiff,
  onCompareFiles,
  onRevealInTree,
  onNewEntry,
  onCreateMemoForFile,
  onNotify,
}: FileContextMenuProps) {
  if (contextMenu.selection && contextMenu.selection.length > 1) {
    return (
      <SelectionContextMenu
        x={contextMenu.x}
        y={contextMenu.y}
        targets={contextMenu.selection}
        rootPath={rootPath}
        onClose={onClose}
        onCompareFiles={onCompareFiles}
        onNotify={onNotify}
      />
    );
  }

  // A folder takes the new entry inside it; a file, next to it.
  const newEntryParent =
    contextMenu.type === 'dir'
      ? contextMenu.path
      : contextMenu.path.includes('/')
        ? contextMenu.path.slice(0, contextMenu.path.lastIndexOf('/'))
        : '';

  const handleNewEntry = (kind: NewEntryKind) => {
    onClose();
    onNewEntry?.(kind, newEntryParent);
  };

  const handleOpenDiff = () => {
    onClose();
    onOpenDiff(contextMenu.path);
  };

  const handleRevealInTree = () => {
    onClose();
    onRevealInTree(contextMenu.path);
  };

  const handleCopyRelativePath = async () => {
    const target = contextMenu.path;
    onClose();
    await copyAndNotify(target, `상대 경로를 복사했습니다: ${target}`, onNotify);
  };

  const handleCopyFullPath = async () => {
    const fullPath = joinRootPath(rootPath, contextMenu.path);
    onClose();
    await copyAndNotify(fullPath, `전체 경로를 복사했습니다: ${fullPath}`, onNotify);
  };

  const handleCopyFileName = async () => {
    const name = contextMenu.name || contextMenu.path.split('/').filter(Boolean).pop() || '';
    onClose();
    await copyAndNotify(name, `이름을 복사했습니다: ${name}`, onNotify);
  };

  const handleAttachContext = async () => {
    const { path: relPath, name, type } = contextMenu;
    onClose();
    await attachAndNotify(
      buildFileAttachment({ rootPath: rootPath || repoPath, relPath, name, type }),
      relPath,
      onNotify,
    );
  };

  const handleOpenInNativeTab = async () => {
    const relPath = contextMenu.path;
    const fullPath = joinRootPath(rootPath, relPath);
    onClose();
    await openNativeTabAndNotify(fullPath, relPath, onNotify);
  };

  const handleOpenInBrowser = async () => {
    const relPath = contextMenu.path;
    onClose();
    try {
      await apiFetch<{ ok: boolean; url: string }>('/api/files/open-external', {
        method: 'POST',
        body: JSON.stringify({ repoPath, path: relPath }),
      });
      onNotify(`외부 브라우저에서 열었습니다: ${contextMenu.name}`);
    } catch (err) {
      onNotify(
        `외부 브라우저 열기 실패: ${err instanceof Error ? err.message : String(err)}`,
        true,
      );
    }
  };

  return (
    <ContextMenu x={contextMenu.x} y={contextMenu.y} label="파일 작업 메뉴" onClose={onClose}>
      {!contextMenu.deleted ? (
        <>
          <MenuItem
            icon={<MessageSquarePlus className="h-3.5 w-3.5 text-[var(--ui-primary)]" />}
            onSelect={() => void handleAttachContext()}
          >
            컨텍스트로 첨부
          </MenuItem>
          {contextMenu.type === 'file' && onCreateMemoForFile ? (
            <MenuItem
              icon={<StickyNote className="h-3.5 w-3.5 text-[var(--ui-warn)]" />}
              onSelect={() => {
                const targetPath = contextMenu.path;
                onClose();
                onCreateMemoForFile(targetPath);
              }}
            >
              이 파일에 메모 작성
            </MenuItem>
          ) : null}
          <MenuSeparator />
        </>
      ) : null}
      {contextMenu.type === 'file' && (contextMenu.hasDiff || contextMenu.canRevealInTree) ? (
        <>
          {contextMenu.hasDiff ? (
            <MenuItem
              icon={<GitCompare className="h-3.5 w-3.5 text-[var(--ui-changed)]" />}
              onSelect={handleOpenDiff}
            >
              Diff 바로 보기
            </MenuItem>
          ) : null}
          {contextMenu.canRevealInTree ? (
            <MenuItem
              icon={<FolderOpen className="h-3.5 w-3.5 text-[var(--ui-primary)]" />}
              onSelect={handleRevealInTree}
            >
              트리에서 위치 보기
            </MenuItem>
          ) : null}
          <MenuSeparator />
        </>
      ) : null}
      {onNewEntry && !contextMenu.deleted ? (
        <>
          <MenuItem
            icon={<FilePlus2 className="h-3.5 w-3.5 text-[var(--ui-muted)]" />}
            onSelect={() => handleNewEntry('file')}
          >
            {contextMenu.type === 'dir' ? '이 폴더에 새 파일' : '같은 폴더에 새 파일'}
          </MenuItem>
          <MenuItem
            icon={<FolderPlus className="h-3.5 w-3.5 text-[var(--ui-muted)]" />}
            onSelect={() => handleNewEntry('dir')}
          >
            {contextMenu.type === 'dir' ? '이 폴더에 새 폴더' : '같은 폴더에 새 폴더'}
          </MenuItem>
          <MenuSeparator />
        </>
      ) : null}
      <MenuItem
        icon={<Copy className="h-3.5 w-3.5 text-[var(--ui-muted)]" />}
        onSelect={() => void handleCopyRelativePath()}
      >
        상대 경로 복사
      </MenuItem>
      <MenuItem
        icon={<Copy className="h-3.5 w-3.5 text-[var(--ui-muted)]" />}
        onSelect={() => void handleCopyFileName()}
      >
        {contextMenu.type === 'dir' ? '폴더명 복사' : '파일명 복사'}
      </MenuItem>
      <MenuItem
        icon={<Copy className="h-3.5 w-3.5 text-[var(--ui-muted)]" />}
        onSelect={() => void handleCopyFullPath()}
      >
        전체 경로 복사
      </MenuItem>
      {contextMenu.type === 'file' &&
      !contextMenu.deleted &&
      (mcpMode || isBrowserOpenableFile(contextMenu.name, contextMenu.ext)) ? (
        <>
          <MenuSeparator />
          {mcpMode ? (
            <MenuItem
              icon={<ExternalLink className="h-3.5 w-3.5 text-[var(--ui-primary)]" />}
              onSelect={() => void handleOpenInNativeTab()}
            >
              파일 탭에서 열기
            </MenuItem>
          ) : isBrowserOpenableFile(contextMenu.name, contextMenu.ext) ? (
            <MenuItem
              icon={<ExternalLink className="h-3.5 w-3.5 text-[var(--ui-primary)]" />}
              onSelect={() => void handleOpenInBrowser()}
            >
              외부 브라우저에서 열기
            </MenuItem>
          ) : null}
        </>
      ) : null}
    </ContextMenu>
  );
}

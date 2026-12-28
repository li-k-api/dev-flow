import { Copy, GitCompare, MessageSquarePlus } from 'lucide-react';
import { ContextMenu, MenuItem, MenuSeparator } from '@/components/ui/context-menu';
import { attachAndNotify, copyAndNotify } from '@/lib/notify';
import {
  buildFileAttachment,
  formatSelectionGroupLabel,
} from '../../../../../../src/chat-context.mjs';
import { dropCoveredItems } from '../../../../../../src/tree-selection.mjs';
import type { ContextMenuTarget } from './FileContextMenu';
import { joinRootPath } from './utils';

interface SelectionContextMenuProps {
  x: number;
  y: number;
  /** Two or more selected rows, in screen order. */
  targets: ContextMenuTarget[];
  rootPath: string;
  onClose: () => void;
  onCompareFiles: (left: string, right: string) => void;
  onNotify: (msg: string, isError?: boolean) => void;
}

/** Right-click menu for several selected tree rows: compare two files, attach, or copy paths. */
export function SelectionContextMenu({
  x,
  y,
  targets,
  rootPath,
  onClose,
  onCompareFiles,
  onNotify,
}: SelectionContextMenuProps) {
  const count = targets.length;
  // A selected folder already covers what is inside it; deleted files can't be attached.
  const attachable = dropCoveredItems(targets.filter((t) => !t.deleted));
  const allDirs = targets.every((t) => t.type === 'dir');
  const allFiles = targets.every((t) => t.type === 'file');
  const nameLabel = allFiles ? '파일명' : allDirs ? '폴더명' : '이름';
  const canCompare = count === 2 && allFiles && targets.every((t) => !t.deleted);

  const copyLines = async (lines: string[], what: string) => {
    onClose();
    await copyAndNotify(lines.join('\n'), `${what} ${lines.length}개를 복사했습니다.`, onNotify);
  };

  const handleAttach = async () => {
    onClose();
    const groupLabel = formatSelectionGroupLabel(attachable);
    await attachAndNotify(
      attachable.map((t) =>
        buildFileAttachment({
          rootPath,
          relPath: t.path,
          name: t.name,
          type: t.type,
        }),
      ),
      groupLabel,
      onNotify,
      { groupLabel },
    );
  };

  return (
    <ContextMenu x={x} y={y} label={`선택한 ${count}개 항목 작업 메뉴`} onClose={onClose}>
      <div className="px-2.5 pt-1 pb-1.5 text-[11px] text-[var(--ui-muted)]">
        {count}개 항목 선택됨
      </div>
      {canCompare ? (
        <>
          <MenuItem
            icon={<GitCompare className="h-3.5 w-3.5 text-[var(--ui-changed)]" />}
            onSelect={() => {
              onClose();
              onCompareFiles(targets[0].path, targets[1].path);
            }}
          >
            선택한 두 파일 비교
          </MenuItem>
          <MenuSeparator />
        </>
      ) : null}
      {attachable.length > 0 ? (
        <>
          <MenuItem
            icon={<MessageSquarePlus className="h-3.5 w-3.5 text-[var(--ui-primary)]" />}
            onSelect={() => void handleAttach()}
          >
            컨텍스트로 첨부 ({attachable.length}개)
          </MenuItem>
          <MenuSeparator />
        </>
      ) : null}
      <MenuItem
        icon={<Copy className="h-3.5 w-3.5 text-[var(--ui-muted)]" />}
        onSelect={() =>
          void copyLines(
            targets.map((t) => t.path),
            '상대 경로',
          )
        }
      >
        상대 경로 복사
      </MenuItem>
      <MenuItem
        icon={<Copy className="h-3.5 w-3.5 text-[var(--ui-muted)]" />}
        onSelect={() =>
          void copyLines(
            targets.map((t) => t.name),
            nameLabel,
          )
        }
      >
        {nameLabel} 복사
      </MenuItem>
      <MenuItem
        icon={<Copy className="h-3.5 w-3.5 text-[var(--ui-muted)]" />}
        onSelect={() =>
          void copyLines(
            targets.map((t) => joinRootPath(rootPath, t.path)),
            '전체 경로',
          )
        }
      >
        전체 경로 복사
      </MenuItem>
    </ContextMenu>
  );
}

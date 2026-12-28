export const ANTIGRAVITY_UI_META_KEY = 'com.google.antigravity/ui';

/**
 * Join a workspace root path with a workspace-relative path without creating
 * a bogus leading slash when `rootPath` is empty.
 *
 * @param {string} rootPath
 * @param {string} relPath
 * @returns {string}
 */
export function joinWorkspacePath(rootPath, relPath) {
  const trimmedRoot = typeof rootPath === 'string' ? rootPath.trim().replace(/\/+$/, '') : '';
  const trimmedRel = typeof relPath === 'string' ? relPath.trim().replace(/^\/+/, '') : '';
  if (!trimmedRoot) return trimmedRel || (typeof relPath === 'string' ? relPath : '');
  if (!trimmedRel) return trimmedRoot;
  return `${trimmedRoot}/${trimmedRel}`;
}

/**
 * Return the final path segment for display labels.
 *
 * @param {string} filePath
 * @returns {string}
 */
export function getBaseName(filePath) {
  if (typeof filePath !== 'string' || !filePath) return '';
  const normalized = filePath.replace(/\\/g, '/');
  const parts = normalized.split('/').filter(Boolean);
  return parts[parts.length - 1] || filePath;
}

/**
 * Build MCP `ui/update-model-context` text content blocks with optional
 * `com.google.antigravity/ui` metadata (`label`, `description`, and `group` for 2+ items).
 *
 * @param {Array<{ comment: string, label?: string, description?: string, groupLabel?: string }>} payloads
 * @param {{ groupLabel?: string }} [options]
 */
export function buildModelContextBlocks(payloads, options = {}) {
  if (!Array.isArray(payloads) || payloads.length === 0) return [];
  const isGrouped = payloads.length >= 2;
  const resolvedGroupLabel = isGrouped
    ? options.groupLabel?.trim() ||
      payloads.find((p) => p?.groupLabel?.trim())?.groupLabel?.trim() ||
      `항목 ${payloads.length}개`
    : '';

  const blocks = payloads.map((item) => {
    const uiMeta = {};
    if (item?.label?.trim()) {
      uiMeta.label = item.label.trim();
    }
    if (item?.description?.trim()) {
      uiMeta.description = item.description.trim();
    }
    if (isGrouped) {
      uiMeta.group = { label: resolvedGroupLabel };
    }
    if (Object.keys(uiMeta).length > 0) {
      return {
        type: 'text',
        text: item.comment,
        _meta: {
          [ANTIGRAVITY_UI_META_KEY]: uiMeta,
        },
      };
    }
    return {
      type: 'text',
      text: item.comment,
    };
  });

  // Append optional MCP resource_link / image blocks attached to items.
  for (const item of payloads) {
    if (Array.isArray(item?.resourceLinks)) {
      for (const link of item.resourceLinks) {
        if (!link?.uri || !link?.name) continue;
        blocks.push({
          type: 'resource_link',
          uri: link.uri,
          name: link.name,
          ...(link.mimeType ? { mimeType: link.mimeType } : {}),
          ...(link.title ? { title: link.title } : {}),
        });
      }
    }
    if (Array.isArray(item?.images)) {
      for (const img of item.images) {
        if (!img?.data || !img?.mimeType) continue;
        blocks.push({
          type: 'image',
          data: img.data,
          mimeType: img.mimeType,
        });
      }
    }
  }

  return blocks;
}

/**
 * Build a concise Korean pill group label for multi-selected files/folders.
 *
 * @param {Array<{ type: 'dir' | 'file' }>} targets
 * @returns {string}
 */
export function formatSelectionGroupLabel(targets) {
  if (!Array.isArray(targets) || targets.length === 0) return '0개 항목';
  const allFiles = targets.every((t) => t.type === 'file');
  if (allFiles) return `파일 ${targets.length}개`;
  const allDirs = targets.every((t) => t.type === 'dir');
  if (allDirs) return `폴더 ${targets.length}개`;
  return `파일·폴더 ${targets.length}개`;
}

/**
 * Build a chat attachment descriptor for a workspace file or directory.
 *
 * @param {{ rootPath: string, relPath: string, name?: string, type: 'dir' | 'file' }} input
 */
export function buildFileAttachment({ rootPath, relPath, name, type }) {
  const fullPath = joinWorkspacePath(rootPath, relPath);
  const baseName = (typeof name === 'string' && name.trim()) || getBaseName(relPath);
  const kindLabel = type === 'dir' ? '폴더' : '파일';
  return {
    comment: `${kindLabel}: ${fullPath}`,
    label: type === 'dir' ? `${baseName}/` : baseName,
    description: `${kindLabel} · ${fullPath}`,
  };
}

/**
 * Build a chat attachment descriptor for a selected code line range.
 *
 * @param {{ rootPath: string, filePath: string, lineRange: string }} input
 */
export function buildCodeSelectionAttachment({ rootPath, filePath, lineRange }) {
  const fullPath = joinWorkspacePath(rootPath, filePath);
  const baseName = getBaseName(filePath);
  return {
    comment: `[Code] ${fullPath}:${lineRange}\n---\n`,
    label: `${baseName}:${lineRange}`,
    description: `코드 선택 · ${fullPath}:${lineRange}`,
  };
}

/**
 * Build a chat attachment descriptor for a picked HTML or SVG preview element.
 *
 * @param {{
 *   rootPath: string,
 *   filePath: string,
 *   lineRange: string,
 *   tagName: string,
 *   id?: string | null,
 *   selector?: string,
 *   kind?: 'html' | 'svg',
 *   comment: string,
 * }} input
 */
export function buildPickedElementAttachment({
  rootPath,
  filePath,
  lineRange,
  tagName,
  id,
  selector,
  kind,
  comment,
  note,
  resourceLinks,
  images,
}) {
  const fullPath = joinWorkspacePath(rootPath, filePath);
  const baseName = getBaseName(filePath);
  const tagChip = `<${tagName}${id ? `#${id}` : ''}>`;
  const kindLabel = kind === 'svg' ? 'SVG 요소' : 'HTML 요소';
  const noteSuffix =
    typeof note === 'string' && note.trim() ? ` · "${note.trim().slice(0, 32)}"` : '';
  return {
    comment,
    label: `${baseName}:${lineRange} ${tagChip}`,
    description: `${kindLabel} · ${fullPath}:${lineRange}${selector ? ` (${selector})` : ''}${noteSuffix}`,
    ...(Array.isArray(resourceLinks) && resourceLinks.length > 0 ? { resourceLinks } : {}),
    ...(Array.isArray(images) && images.length > 0 ? { images } : {}),
  };
}

/**
 * Build a chat attachment descriptor for a bundle of 2+ picked HTML/SVG elements.
 *
 * @param {{
 *   rootPath: string,
 *   filePath: string,
 *   kind?: 'html' | 'svg',
 *   count: number,
 *   prompt: string,
 *   resourceLinks?: Array<{ uri: string, name: string, mimeType?: string, title?: string }>,
 *   images?: Array<{ data: string, mimeType: string }>,
 * }} input
 */
export function buildPickedElementsBundleAttachment({
  rootPath,
  filePath,
  kind,
  count,
  prompt,
  resourceLinks,
  images,
}) {
  const fullPath = joinWorkspacePath(rootPath, filePath);
  const baseName = getBaseName(filePath);
  const kindLabel = kind === 'svg' ? 'SVG' : 'HTML';
  return {
    comment: prompt,
    label: `${kindLabel} 수정 지시 · 요소 ${count}개`,
    description: `${baseName} · ${fullPath} (${count}개 요소 묶음)`,
    ...(Array.isArray(resourceLinks) && resourceLinks.length > 0 ? { resourceLinks } : {}),
    ...(Array.isArray(images) && images.length > 0 ? { images } : {}),
  };
}

/**
 * Build a chat attachment descriptor for AI diff actions (commit draft, code review, conflict help).
 *
 * @param {{
 *   kind: 'commit-draft' | 'review' | 'conflict-help',
 *   bundle?: {
 *     branch?: string | null,
 *     resolvedMode?: string,
 *     mode?: string,
 *     files?: Array<unknown>,
 *     totalAdditions?: number,
 *     totalDeletions?: number,
 *   } | null,
 *   fileCount?: number,
 *   prompt: string,
 * }} input
 */
export function buildDiffActionAttachment({ kind, bundle = null, fileCount, prompt }) {
  const count =
    typeof fileCount === 'number'
      ? fileCount
      : Array.isArray(bundle?.files)
        ? bundle.files.length
        : 0;
  const resolvedMode = bundle?.resolvedMode || bundle?.mode || '';
  const modeTag =
    resolvedMode === 'staged' ? ' (Staged)' : resolvedMode === 'branch' ? ' (PR 전체)' : '';

  const actionLabel =
    kind === 'commit-draft' ? '커밋 초안' : kind === 'review' ? 'AI 리뷰' : '충돌 해결';
  const label = `${actionLabel} · 파일 ${count}개${modeTag}`;

  const descParts = [actionLabel];
  if (bundle?.branch) descParts.push(bundle.branch);
  descParts.push(`파일 ${count}개`);
  if (typeof bundle?.totalAdditions === 'number' && typeof bundle?.totalDeletions === 'number') {
    descParts.push(`+${bundle.totalAdditions} / -${bundle.totalDeletions}`);
  }

  return {
    comment: prompt,
    label,
    description: descParts.join(' · '),
  };
}

/**
 * Build a chat attachment descriptor for a failed/timed-out workspace quality check log.
 *
 * @param {{
 *   run: {
 *     label?: string,
 *     checkId?: string,
 *     commandPreview?: string,
 *     status?: string,
 *     exitCode?: number | null,
 *     durationMs?: number | null,
 *   },
 *   prompt: string,
 * }} input
 */
export function buildCheckFailureAttachment({ run, prompt }) {
  const name = run?.label || run?.checkId || 'check';
  const statusTag = run?.status === 'timed_out' ? '시간 초과' : '점검 실패';
  const descParts = [statusTag];
  if (run?.commandPreview) descParts.push(run.commandPreview);
  if (typeof run?.exitCode === 'number') descParts.push(`exit ${run.exitCode}`);
  if (typeof run?.durationMs === 'number' && Number.isFinite(run.durationMs)) {
    descParts.push(
      run.durationMs < 1000
        ? `${Math.round(run.durationMs)}ms`
        : `${(run.durationMs / 1000).toFixed(1)}s`,
    );
  }
  return {
    comment: prompt,
    label: `${statusTag} · ${name}`,
    description: descParts.join(' · '),
  };
}

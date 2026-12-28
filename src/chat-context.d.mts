export const ANTIGRAVITY_UI_META_KEY: 'com.google.antigravity/ui';

export interface ChatAttachment {
  comment: string;
  label?: string;
  description?: string;
  groupLabel?: string;
}

export interface AntigravityContextUiMeta {
  label?: string;
  description?: string;
  group?: { label: string };
}

export interface ModelContextTextBlock {
  type: 'text';
  text: string;
  _meta?: Record<string, unknown>;
}

export function joinWorkspacePath(rootPath: string, relPath: string): string;
export function getBaseName(filePath: string): string;
export function buildModelContextBlocks(
  payloads: ChatAttachment[],
  options?: { groupLabel?: string },
): ModelContextTextBlock[];
export function formatSelectionGroupLabel(targets: Array<{ type: 'dir' | 'file' }>): string;
export function buildFileAttachment(input: {
  rootPath: string;
  relPath: string;
  name?: string;
  type: 'dir' | 'file';
}): ChatAttachment;
export function buildCodeSelectionAttachment(input: {
  rootPath: string;
  filePath: string;
  lineRange: string;
}): ChatAttachment;
export function buildPickedElementAttachment(input: {
  rootPath: string;
  filePath: string;
  lineRange: string;
  tagName: string;
  id?: string | null;
  selector?: string;
  kind?: 'html' | 'svg';
  comment: string;
}): ChatAttachment;
export function buildDiffActionAttachment(input: {
  kind: 'commit-draft' | 'review' | 'conflict-help';
  bundle?: {
    branch?: string | null;
    resolvedMode?: string;
    mode?: string;
    files?: Array<unknown>;
    totalAdditions?: number;
    totalDeletions?: number;
  } | null;
  fileCount?: number;
  prompt: string;
}): ChatAttachment;

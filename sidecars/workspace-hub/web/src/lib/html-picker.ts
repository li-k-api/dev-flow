import type { PickedHtmlComponent } from '@/types';
import { joinWorkspacePath } from '../../../../../src/chat-context.mjs';

const SUMMARY_ATTR_KEYS = [
  'viewBox',
  'width',
  'height',
  'fill',
  'stroke',
  'stroke-width',
  'd',
  'cx',
  'cy',
  'r',
  'x',
  'y',
  'points',
  'role',
  'aria-label',
  'type',
  'name',
  'href',
];

export function formatLineRange(startLine: number, endLine: number): string {
  return endLine > startLine ? `L${startLine}-L${endLine}` : `L${startLine}`;
}

export function formatElementTagSummary(picked: PickedHtmlComponent): string {
  const parts = [picked.tagName];
  if (picked.id) {
    parts.push(`id="${picked.id}"`);
  }
  if (picked.classes.length > 0) {
    parts.push(`class="${picked.classes.slice(0, 4).join(' ')}"`);
  }
  for (const key of SUMMARY_ATTR_KEYS) {
    const val = picked.attributes?.[key];
    if (val) {
      parts.push(`${key}="${val}"`);
    }
  }
  return `<${parts.join(' ')}>`;
}

export function formatPickedComponentSummary(
  picked: PickedHtmlComponent,
  rootPath?: string,
): string {
  const lineRange = formatLineRange(picked.startLine, picked.endLine);
  const tagSummary = formatElementTagSummary(picked);
  const headerPrefix = picked.kind === 'svg' ? '[SVG Element]' : '[HTML Component]';
  const targetPath = rootPath ? joinWorkspacePath(rootPath, picked.filePath) : picked.filePath;
  const lines = [
    `${headerPrefix} ${targetPath}:${lineRange}`,
    `- Element: ${tagSummary} (selector: ${picked.selector})`,
  ];
  if (picked.textPreview) {
    lines.push(`- Text: "${picked.textPreview}"`);
  }
  return `${lines.join('\n')}\n---\n`;
}

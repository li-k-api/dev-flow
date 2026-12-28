import { joinWorkspacePath } from './chat-context.mjs';

export const HTML_COMPUTED_STYLE_KEYS = [
  'display',
  'position',
  'flex-direction',
  'justify-content',
  'align-items',
  'gap',
  'padding',
  'margin',
  'color',
  'background-color',
  'font-family',
  'font-size',
  'font-weight',
  'line-height',
  'text-align',
  'border-radius',
  'border',
  'opacity',
];

export const SVG_COMPUTED_STYLE_KEYS = [
  'fill',
  'stroke',
  'stroke-width',
  'opacity',
  'font-size',
  'font-weight',
];

const IGNORED_VALUES = new Set([
  '',
  'none',
  'normal',
  'auto',
  'static',
  '0px',
  '0px 0px',
  '0px 0px 0px 0px',
  'transparent',
  'rgba(0, 0, 0, 0)',
  'start',
  'row',
  'visible',
  'baseline',
]);

function trimPrimaryFontFamily(value) {
  const first = String(value || '')
    .split(',')[0]
    ?.trim()
    .replace(/^['"]|['"]$/g, '');
  if (!first) return '';
  return first.length > 36 ? `${first.slice(0, 33)}...` : first;
}

function shouldSkipStyleEntry(key, val) {
  const lower = val.toLowerCase();
  if (IGNORED_VALUES.has(lower)) return true;
  if (key === 'opacity' && (lower === '1' || lower === '1.0')) return true;
  if (key === 'border' && /^0px\s+none\b/i.test(lower)) return true;
  if (key === 'stroke' && lower === 'none') return true;
  if (key === 'stroke-width' && (lower === '0px' || lower === '1px')) return true;
  if (key === 'font-weight' && lower === '400') return true;
  if (key === 'flex-direction' && lower === 'row') return true;
  return false;
}

/**
 * Keep only concise layout, color, typography (or SVG stroke/fill) computed style
 * entries while dropping browser defaults so prompts stay focused and compact.
 *
 * @param {Record<string, unknown> | null | undefined} rawStyles
 * @param {'html' | 'svg'} [kind]
 * @returns {Record<string, string>}
 */
export function filterConciseComputedStyles(rawStyles, kind = 'html') {
  if (!rawStyles || typeof rawStyles !== 'object') return {};
  const keys = kind === 'svg' ? SVG_COMPUTED_STYLE_KEYS : HTML_COMPUTED_STYLE_KEYS;
  const out = {};
  for (const key of keys) {
    const raw = rawStyles[key];
    if (typeof raw !== 'string') continue;
    let val = raw.replace(/\s+/g, ' ').trim();
    if (!val) continue;
    if (key === 'font-family') {
      val = trimPrimaryFontFamily(val);
    }
    if (!val || shouldSkipStyleEntry(key, val)) continue;
    out[key] = val.length > 64 ? `${val.slice(0, 61)}...` : val;
  }
  return out;
}

function formatLineRange(startLine, endLine) {
  return endLine > startLine ? `L${startLine}-L${endLine}` : `L${startLine}`;
}

function formatTagHeader(component) {
  const parts = [component.tagName];
  if (component.id) parts.push(`id="${component.id}"`);
  if (Array.isArray(component.classes) && component.classes.length > 0) {
    parts.push(`class="${component.classes.slice(0, 4).join(' ')}"`);
  }
  return `<${parts.join(' ')}>`;
}

function formatElementBlock(entry, rootPath) {
  const c = entry.component;
  const lineRange = formatLineRange(c.startLine, c.endLine);
  const headerPrefix = c.kind === 'svg' ? '[SVG Element]' : '[HTML Component]';
  const targetPath = rootPath ? joinWorkspacePath(rootPath, c.filePath) : c.filePath;
  const lines = [
    `${headerPrefix} ${targetPath}:${lineRange}`,
    `- Element: ${formatTagHeader(c)} (selector: ${c.selector})`,
  ];
  if (c.boundingBox && c.boundingBox.width > 0 && c.boundingBox.height > 0) {
    lines.push(`- Size: ${Math.round(c.boundingBox.width)}×${Math.round(c.boundingBox.height)}px`);
  }
  if (c.textPreview) {
    lines.push(`- Text: "${c.textPreview}"`);
  }
  const styleEntries = Object.entries(c.computedStyles || {});
  if (styleEntries.length > 0) {
    const formatted = styleEntries.map(([k, v]) => `${k}: ${v}`).join('; ');
    lines.push(`- Computed style: ${formatted}`);
  }
  const note = typeof entry.note === 'string' ? entry.note.trim() : '';
  if (note) {
    lines.push(`- 수정 메모: ${note}`);
  }
  return lines.join('\n');
}

/**
 * Format a single picked element into an agent-ready instruction prompt.
 *
 * @param {{ component: any, note?: string }} entry
 * @param {{ rootPath?: string, captureUri?: string | null }} [options]
 */
export function formatPickedElementPrompt(entry, options = {}) {
  const parts = [formatElementBlock(entry, options.rootPath)];
  if (options.captureUri) {
    parts.push(`- 캡처 리소스: ${options.captureUri}`);
  }
  return `${parts.join('\n')}\n---\n`;
}

/**
 * Format multiple picked elements into one cohesive modification prompt.
 *
 * @param {Array<{ component: any, note?: string }>} entries
 * @param {{ rootPath?: string, sharedNote?: string, captureUris?: Array<string | null | undefined> }} [options]
 */
export function formatPickedElementsBundlePrompt(entries, options = {}) {
  if (!Array.isArray(entries) || entries.length === 0) return '';
  const cleanShared = typeof options.sharedNote === 'string' ? options.sharedNote.trim() : '';
  const captureUris = Array.isArray(options.captureUris) ? options.captureUris : [];

  if (entries.length === 1) {
    const single = {
      component: entries[0].component,
      note: [entries[0].note, cleanShared]
        .map((s) => (typeof s === 'string' ? s.trim() : ''))
        .filter(Boolean)
        .join(' / '),
    };
    const firstUri =
      typeof captureUris[0] === 'string' && captureUris[0].trim() ? captureUris[0].trim() : null;
    return formatPickedElementPrompt(single, {
      rootPath: options.rootPath,
      captureUri: firstUri,
    });
  }

  const sections = [`미리보기에서 선택한 요소 ${entries.length}개를 수정해 주세요.`];
  if (cleanShared) {
    sections.push(`\n[공통 요청]\n${cleanShared}`);
  }
  sections.push('');
  entries.forEach((entry, idx) => {
    sections.push(`### 요소 ${idx + 1}\n${formatElementBlock(entry, options.rootPath)}`);
    const uri = captureUris[idx];
    if (typeof uri === 'string' && uri.trim()) {
      sections.push(`- 캡처 리소스: ${uri.trim()}`);
    }
    sections.push('');
  });
  const extraUris = captureUris
    .slice(entries.length)
    .filter((u) => typeof u === 'string' && u.trim())
    .map((u) => u.trim());
  if (extraUris.length > 0) {
    sections.push(`추가 캡처 리소스: ${extraUris.join(', ')}`);
  }
  return `${sections.join('\n').trim()}\n---\n`;
}

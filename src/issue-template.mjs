export const ISSUE_TYPE_OPTIONS = [
  { tag: '[기능]', label: '기능' },
  { tag: '[개선]', label: '개선' },
  { tag: '[버그]', label: '버그' },
];

export const DEFAULT_NEW_ISSUE_TITLE = '[기능] ';

export const DEFAULT_NEW_ISSUE_BODY = [
  '## 왜 하나요?',
  '',
  '- ',
  '',
  '## 끝나면 뭐가 달라지나요?',
  '',
  '- [ ] ',
  '',
  '## 주의사항',
  '',
  '- ',
].join('\n');

const PREFIX_MATCH_RE = /^(\[(?:기능|개선|버그)\])/;
const PREFIX_STRIP_RE = /^\s*\[(?:기능|개선|버그)\]\s*/;
const BARE_PREFIX_RE = /^\[(?:기능|개선|버그)\]\s*$/;

/**
 * Detect the leading issue type prefix (`[기능]`, `[개선]`, or `[버그]`) if present.
 *
 * @param {string} title
 * @returns {'[기능]' | '[개선]' | '[버그]' | null}
 */
export function detectIssueTitlePrefix(title) {
  if (typeof title !== 'string') return null;
  const match = title.trimStart().match(PREFIX_MATCH_RE);
  return match ? /** @type {'[기능]' | '[개선]' | '[버그]'} */ (match[1]) : null;
}

/**
 * Replace (or prepend) the leading issue type prefix on a title string.
 *
 * @param {string} title
 * @param {'[기능]' | '[개선]' | '[버그]'} prefixTag
 * @returns {string}
 */
export function applyIssueTitlePrefix(title, prefixTag) {
  const rest = typeof title === 'string' ? title.replace(PREFIX_STRIP_RE, '') : '';
  return `${prefixTag} ${rest}`;
}

/**
 * Return true iff the issue title contains summary text beyond an optional bare type prefix.
 *
 * @param {string} title
 * @returns {boolean}
 */
export function hasMeaningfulIssueTitle(title) {
  if (typeof title !== 'string') return false;
  const trimmed = title.trim();
  if (!trimmed) return false;
  return trimmed.replace(BARE_PREFIX_RE, '').trim().length > 0;
}

/**
 * Parse a comma-separated label string into trimmed, deduplicated label names.
 *
 * @param {string} text
 * @returns {string[]}
 */
export function parseLabelsCsv(text) {
  if (typeof text !== 'string' || !text.trim()) return [];
  const seen = new Set();
  const out = [];
  for (const raw of text.split(',')) {
    const clean = raw.trim();
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

/**
 * Toggle a label name in a list of selected labels.
 *
 * @param {string[]} currentLabels
 * @param {string} labelName
 * @returns {string[]}
 */
export function toggleLabelInList(currentLabels, labelName) {
  const clean = typeof labelName === 'string' ? labelName.trim() : '';
  const list = Array.isArray(currentLabels) ? currentLabels : [];
  if (!clean) return [...list];
  if (list.includes(clean)) {
    return list.filter((item) => item !== clean);
  }
  return [...list, clean];
}

import { renderMermaidSVG } from 'beautiful-mermaid';
import { sanitizeSvgMarkup } from './svg-sanitize.mjs';

const MAX_DIAGRAM_SOURCE_BYTES = 64 * 1024;
const UNSUPPORTED_DIRECTIVE_RE =
  /^\s*(?:%%[^\n]*\n\s*)*(gantt|pie|gitGraph|mindmap|timeline|journey|quadrantChart|sankey(?:-beta)?|c4\w*|requirementDiagram|block-beta|kanban|packet(?:-beta)?)\b/i;

const LIGHT_THEME_OPTIONS = {
  bg: '#ffffff',
  fg: '#111827',
  line: '#64748b',
  accent: '#2563eb',
  muted: '#475569',
  surface: '#f8fafc',
  border: '#cbd5e1',
  transparent: true,
};

const DARK_THEME_OPTIONS = {
  bg: '#12141a',
  fg: '#eceef2',
  line: '#94a3b8',
  accent: '#5e8bff',
  muted: '#cbd5e1',
  surface: '#191c24',
  border: '#334155',
  transparent: true,
};

/**
 * Synchronously render a Mermaid diagram source into a sanitized pure SVG string
 * with zero browser DOM dependency and zero `<foreignObject>` usage.
 *
 * @param {string} source
 * @param {{ theme?: 'light' | 'dark' }} [options]
 */
export function renderMermaidToSafeSvg(source, { theme = 'light' } = {}) {
  if (typeof source !== 'string' || !source.trim()) {
    return {
      ok: false,
      unsupported: false,
      error: '다이어그램 코드가 비어 있습니다.',
    };
  }
  if (Buffer.byteLength(source, 'utf-8') > MAX_DIAGRAM_SOURCE_BYTES) {
    return {
      ok: false,
      unsupported: false,
      error: '다이어그램 크기가 64 KB 제한을 초과했습니다.',
    };
  }

  const unsupportedMatch = source.match(UNSUPPORTED_DIRECTIVE_RE);
  if (unsupportedMatch) {
    return {
      ok: false,
      unsupported: true,
      error: `현재 오프라인 렌더러에서 지원하지 않는 다이어그램 유형(${unsupportedMatch[1]})입니다. 원문 코드로 확인해 주세요.`,
    };
  }

  const themeOpts = theme === 'dark' ? DARK_THEME_OPTIONS : LIGHT_THEME_OPTIONS;

  try {
    const rawSvg = renderMermaidSVG(source, themeOpts);
    const safeSvg = sanitizeSvgMarkup(rawSvg);
    if (!/<svg\b/i.test(safeSvg)) {
      return {
        ok: false,
        unsupported: false,
        error: '다이어그램 SVG를 안전하게 생성할 수 없습니다.',
      };
    }
    return {
      ok: true,
      svg: safeSvg,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      unsupported: false,
      error: `다이어그램 문법 오류: ${msg}`,
    };
  }
}

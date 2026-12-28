import { apiFetch } from '@/lib/sidecar';
import {
  BLOCKED_SVG_TAGS,
  isDangerousSmilAttributeName,
  isSafeSvgUri,
  SMIL_TAGS,
  sanitizeCssText,
} from '../../../../../src/svg-sanitize.mjs';

const SVG_NS = 'http://www.w3.org/2000/svg';
const URI_ATTRS = new Set(['href', 'xlink:href', 'src', 'action', 'formaction', 'data', 'poster']);

interface DiagramRenderResult {
  ok: boolean;
  svg?: string;
  error?: string;
  unsupported?: boolean;
}

interface DiagramBatchResponse {
  results: Record<string, DiagramRenderResult>;
}

/**
 * Parse a server-sanitized SVG string via XML DOMParser and perform a second
 * defense-in-depth DOM walk before returning an importable SVG element.
 */
function parseAndVerifyDiagramSvg(rawSvg: string): SVGSVGElement | null {
  const parser = new DOMParser();
  const parsed = parser.parseFromString(rawSvg, 'image/svg+xml');
  if (parsed.querySelector('parsererror')) return null;
  const root = parsed.documentElement;
  if (root?.localName.toLowerCase() !== 'svg') return null;

  const svgEl = root as unknown as SVGSVGElement;
  const toRemove: Element[] = [];
  const allElements = [svgEl, ...Array.from(svgEl.querySelectorAll('*'))];
  for (const el of allElements) {
    const local = el.localName.toLowerCase();
    const attrs = Array.from(el.attributes);
    if (el.namespaceURI !== SVG_NS || BLOCKED_SVG_TAGS.has(local)) {
      if (el !== svgEl) toRemove.push(el);
      continue;
    }
    if (
      SMIL_TAGS.has(local) &&
      attrs.some(
        (a) =>
          a.localName.toLowerCase() === 'attributename' && isDangerousSmilAttributeName(a.value),
      )
    ) {
      if (el !== svgEl) toRemove.push(el);
      continue;
    }
    if (local === 'style') {
      el.textContent = sanitizeCssText(el.textContent || '');
    }
    for (const attr of attrs) {
      const nameLower = attr.name.toLowerCase();
      const localAttr = attr.localName.toLowerCase();
      if (nameLower.startsWith('on') || localAttr.startsWith('on')) {
        el.removeAttribute(attr.name);
        continue;
      }
      if (localAttr === 'style') {
        el.setAttribute(attr.name, sanitizeCssText(attr.value));
        continue;
      }
      if ((URI_ATTRS.has(nameLower) || URI_ATTRS.has(localAttr)) && !isSafeSvgUri(attr.value)) {
        el.removeAttribute(attr.name);
      }
    }
  }
  for (const el of toRemove) el.remove();

  return document.importNode(svgEl, true) as SVGSVGElement;
}

/**
 * Hydrate all `.md-diagram-block[data-md-diagram="mermaid"]` elements inside `article`
 * via a single batched sidecar RPC to `POST /api/diagrams/render`.
 * Errors and unsupported diagram types are isolated per block with automatic source fallback.
 */
export async function hydrateMarkdownDiagrams(
  article: HTMLElement,
  { theme, isCancelled }: { theme: 'light' | 'dark'; isCancelled: () => boolean },
): Promise<void> {
  const blocks = Array.from(
    article.querySelectorAll<HTMLElement>('.md-diagram-block[data-md-diagram="mermaid"]'),
  );
  if (blocks.length === 0) return;

  const requestBlocks: Array<{ id: string; source: string }> = [];
  const blockMap = new Map<string, HTMLElement>();
  blocks.forEach((block, idx) => {
    const id = `d-${idx}`;
    const source = block.querySelector('pre.md-diagram-source > code')?.textContent ?? '';
    blockMap.set(id, block);
    requestBlocks.push({ id, source });
  });

  // Render in batches of 20 to respect server request caps.
  for (let offset = 0; offset < requestBlocks.length; offset += 20) {
    if (isCancelled()) return;
    const chunk = requestBlocks.slice(offset, offset + 20);
    let results: Record<string, DiagramRenderResult> = {};
    try {
      const resp = await apiFetch<DiagramBatchResponse>('/api/diagrams/render', {
        method: 'POST',
        body: JSON.stringify({ blocks: chunk, theme }),
      });
      results = resp?.results ?? {};
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      for (const item of chunk) {
        results[item.id] = { ok: false, error: `다이어그램 렌더 요청 실패: ${msg}` };
      }
    }
    if (isCancelled()) return;

    for (const item of chunk) {
      const blockEl = blockMap.get(item.id);
      if (!blockEl) continue;
      const stageEl = blockEl.querySelector<HTMLElement>('[data-md-diagram-stage="true"]');
      const errorEl = blockEl.querySelector<HTMLElement>('[data-md-diagram-error="true"]');
      const toggleBtn = blockEl.querySelector<HTMLButtonElement>(
        'button[data-md-diagram-toggle="true"]',
      );
      const outcome = results[item.id];
      if (!stageEl || !errorEl) continue;

      if (outcome?.ok && outcome.svg) {
        const svgEl = parseAndVerifyDiagramSvg(outcome.svg);
        if (svgEl) {
          stageEl.replaceChildren(svgEl);
          errorEl.hidden = true;
          errorEl.textContent = '';
          blockEl.dataset.mdDiagramView = 'diagram';
          if (toggleBtn) {
            toggleBtn.textContent = '원문 보기';
            toggleBtn.setAttribute('aria-label', '원문 보기');
          }
          continue;
        }
      }

      // Error or unsupported diagram type: isolate inside this block and show source.
      stageEl.replaceChildren();
      errorEl.hidden = false;
      errorEl.textContent = outcome?.error || '다이어그램을 표시할 수 없습니다.';
      blockEl.dataset.mdDiagramView = 'source';
      if (toggleBtn) {
        toggleBtn.textContent = '다이어그램 보기';
        toggleBtn.setAttribute('aria-label', '다이어그램 보기');
      }
    }
  }
}

/** Toggle a single Mermaid block between rendered diagram and raw source code. */
export function handleMarkdownDiagramToggleClick(e: { target: EventTarget | null }): boolean {
  const targetEl = e.target instanceof Element ? e.target : null;
  const btn = targetEl?.closest<HTMLButtonElement>('button[data-md-diagram-toggle="true"]');
  if (!btn) return false;
  const block = btn.closest<HTMLElement>('.md-diagram-block');
  if (!block) return false;
  const nextView = block.dataset.mdDiagramView === 'source' ? 'diagram' : 'source';
  block.dataset.mdDiagramView = nextView;
  const label = nextView === 'source' ? '다이어그램 보기' : '원문 보기';
  btn.textContent = label;
  btn.setAttribute('aria-label', label);
  return true;
}

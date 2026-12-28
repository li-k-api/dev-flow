import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { captureSvgElementPreview, type ElementCaptureResult } from '@/lib/element-capture';
import type { PickedElementAncestor, PickedHtmlComponent } from '@/types';
import { handlePreviewAnchorInteraction } from '../../../../../../src/html-source-map.mjs';
import {
  filterConciseComputedStyles,
  SVG_COMPUTED_STYLE_KEYS,
} from '../../../../../../src/picker-context.mjs';
import {
  annotateSvgWithLineNumbers,
  BLOCKED_SVG_TAGS,
  isDangerousSmilAttributeName,
  isSafeSvgUri,
  SMIL_TAGS,
  sanitizeCssText,
  sanitizeSvgMarkup,
} from '../../../../../../src/svg-sanitize.mjs';

export type SvgBgMode = 'checker' | 'light' | 'dark';

export interface SvgMeta {
  width: number;
  height: number;
  viewBox: string;
}

export interface SvgPreviewPaneProps {
  svgSource: string;
  filePath: string;
  pickerEnabled: boolean;
  zoom: 'fit' | number;
  bg: SvgBgMode;
  ancestorPickRequest: { index: number; seq: number } | null;
  onMetaChange: (meta: SvgMeta | null) => void;
  onPick: (picked: PickedHtmlComponent) => void;
  onCaptureReady?: (picked: PickedHtmlComponent, result: ElementCaptureResult) => void;
  onEscapePicker: () => void;
  onOpenCode?: () => void;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const URI_ATTRS = new Set(['href', 'xlink:href', 'src', 'action', 'formaction', 'data', 'poster']);

const SHADOW_STYLES = `
  *, *::before, *::after { box-sizing: border-box; }
  :host {
    display: block;
    width: 100%;
    height: 100%;
    overflow: hidden;
  }
  #__devflow_svg_shell__ {
    position: relative;
    width: 100%;
    height: 100%;
    overflow: hidden;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  }
  #__devflow_svg_viewport__ {
    width: 100%;
    height: 100%;
    overflow: auto;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 16px;
  }
  #__devflow_svg_viewport__.bg-checker {
    background-color: #f3f4f6;
    background-image:
      linear-gradient(45deg, #e5e7eb 25%, transparent 25%),
      linear-gradient(-45deg, #e5e7eb 25%, transparent 25%),
      linear-gradient(45deg, transparent 75%, #e5e7eb 75%),
      linear-gradient(-45deg, transparent 75%, #e5e7eb 75%);
    background-size: 16px 16px;
    background-position: 0 0, 0 8px, 8px -8px, -8px 0;
  }
  #__devflow_svg_viewport__.bg-light {
    background: #ffffff;
  }
  #__devflow_svg_viewport__.bg-dark {
    background: #111827;
  }
  #__devflow_svg_stage__ {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    margin: auto;
  }
  #__devflow_svg_stage__.picker-active {
    cursor: crosshair;
  }
  #__devflow_svg_stage__.picker-active svg [data-ag-line] {
    pointer-events: all;
  }
  #__devflow_svg_stage__ svg {
    display: block;
    max-width: none;
    max-height: none;
  }
  #__devflow_svg_hover__, #__devflow_svg_select__, #__devflow_svg_tip__ {
    position: absolute;
    display: none;
    pointer-events: none;
    box-sizing: border-box;
  }
  #__devflow_svg_hover__ {
    border: 1.5px dashed #3b82f6;
    background: rgba(59, 130, 246, 0.12);
    border-radius: 2px;
    z-index: 20;
  }
  #__devflow_svg_select__ {
    border: 2px solid #2563eb;
    background: rgba(37, 99, 235, 0.14);
    border-radius: 2px;
    z-index: 21;
  }
  #__devflow_svg_tip__ {
    background: #0f172a;
    color: #f8fafc;
    font: 600 11px/1.35 ui-monospace, SFMono-Regular, Menlo, monospace;
    padding: 3px 7px;
    border-radius: 4px;
    box-shadow: 0 4px 12px rgba(0, 0, 0, 0.35);
    white-space: nowrap;
    max-width: 320px;
    overflow: hidden;
    text-overflow: ellipsis;
    z-index: 22;
  }
`;

function parseXmlSvg(markup: string): SVGSVGElement | null {
  const parser = new DOMParser();
  const parsed = parser.parseFromString(markup, 'image/svg+xml');
  if (parsed.querySelector('parsererror')) return null;
  const root = parsed.documentElement;
  if (root?.localName.toLowerCase() !== 'svg') return null;
  return root as unknown as SVGSVGElement;
}

function parseSafeSvgElement(rawSvg: string): SVGSVGElement | null {
  const annotated = annotateSvgWithLineNumbers(rawSvg);
  const safeMarkup = sanitizeSvgMarkup(annotated);
  if (!/<svg\b/i.test(safeMarkup)) return null;

  let svgEl = parseXmlSvg(safeMarkup);
  if (!svgEl) {
    // Retry once when root <svg> omits xmlns="http://www.w3.org/2000/svg"
    const patched = safeMarkup.replace(/<svg\b([^>]*)>/i, (full, attrs: string) => {
      if (/\bxmlns\s*=/i.test(attrs)) return full;
      return `<svg xmlns="${SVG_NS}"${attrs}>`;
    });
    if (patched !== safeMarkup) {
      svgEl = parseXmlSvg(patched);
    }
  }
  if (!svgEl) return null;

  // Defense-in-depth DOM walk before mounting into Shadow DOM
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
        (attr) =>
          attr.localName.toLowerCase() === 'attributename' &&
          isDangerousSmilAttributeName(attr.value),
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
      if (URI_ATTRS.has(nameLower) || URI_ATTRS.has(localAttr)) {
        if (!isSafeSvgUri(attr.value)) {
          el.removeAttribute(attr.name);
        }
      }
    }
  }
  for (const el of toRemove) {
    el.remove();
  }

  return document.importNode(svgEl, true) as SVGSVGElement;
}

function getClasses(el: Element | null): string[] {
  const raw = el?.getAttribute?.('class') ?? '';
  return raw.trim() ? raw.trim().split(/\s+/).filter(Boolean) : [];
}

function buildTagLabel(el: Element): string {
  const tag = el.tagName || 'svg';
  const id = el.id ? `#${el.id}` : '';
  const clsList = getClasses(el).slice(0, 2);
  const cls = clsList.length ? `.${clsList.join('.')}` : '';
  return `<${tag}${id}${cls}>`;
}

function buildSelector(el: Element, stage: HTMLElement): string {
  const parts: string[] = [];
  let cur: Element | null = el;
  while (cur && cur.nodeType === 1 && parts.length < 5) {
    if (cur === stage) break;
    const tag = cur.tagName || 'element';
    if (cur.id) {
      parts.unshift(`${tag}#${cur.id}`);
      break;
    }
    const clsList = getClasses(cur).slice(0, 2);
    let seg = tag + (clsList.length ? `.${clsList.join('.')}` : '');
    const parent: Element | null = cur.parentElement;
    if (parent && parent !== stage && !clsList.length) {
      const siblings = Array.from(parent.children).filter((c) => c.tagName === cur?.tagName);
      if (siblings.length > 1) {
        seg += `:nth-of-type(${siblings.indexOf(cur) + 1})`;
      }
    }
    parts.unshift(seg);
    if (tag.toLowerCase() === 'svg') break;
    cur = parent;
  }
  return parts.join(' > ');
}

function collectAncestors(el: Element, stage: HTMLElement): PickedElementAncestor[] {
  const chain: PickedElementAncestor[] = [];
  let cur: Element | null = el;
  while (cur && cur.nodeType === 1 && cur !== stage) {
    if (cur.hasAttribute('data-ag-line')) {
      const startLine = Number(cur.getAttribute('data-ag-line')) || 1;
      const endLine = Number(cur.getAttribute('data-ag-end-line')) || startLine;
      chain.unshift({
        tagName: cur.tagName || 'element',
        id: cur.id || null,
        startLine,
        endLine,
        selector: buildSelector(cur, stage),
      });
    }
    if (cur.tagName.toLowerCase() === 'svg') break;
    cur = cur.parentElement;
  }
  return chain;
}

function collectMetadata(
  el: Element,
  stage: HTMLElement,
  filePath: string,
  append: boolean,
): PickedHtmlComponent {
  const startLine = Number(el.getAttribute('data-ag-line')) || 1;
  const endLine = Number(el.getAttribute('data-ag-end-line')) || startLine;
  const tagName = el.tagName || 'svg';
  const id = el.id || null;
  const classes = getClasses(el);
  const textRaw = (el.textContent || '').replace(/\s+/g, ' ').trim();
  const textPreview =
    tagName.toLowerCase() === 'svg'
      ? ''
      : textRaw.length > 80
        ? `${textRaw.slice(0, 77)}...`
        : textRaw;
  const attrNames = [
    'viewBox',
    'width',
    'height',
    'fill',
    'stroke',
    'stroke-width',
    'transform',
    'd',
    'cx',
    'cy',
    'r',
    'rx',
    'ry',
    'x',
    'y',
    'points',
    'href',
    'xlink:href',
    'role',
    'aria-label',
  ];
  const attributes: Record<string, string> = {};
  for (const name of attrNames) {
    const val = el.getAttribute(name);
    if (val) attributes[name] = val.length > 48 ? `${val.slice(0, 45)}...` : val;
  }
  const rawStyles: Record<string, string> = {};
  try {
    const cs = window.getComputedStyle(el);
    for (const key of SVG_COMPUTED_STYLE_KEYS) {
      const val = cs.getPropertyValue(key);
      if (val) rawStyles[key] = val;
    }
  } catch {
    // Ignore getComputedStyle failure
  }
  const rect = el.getBoundingClientRect();
  const boundingBox = { width: Math.round(rect.width), height: Math.round(rect.height) };
  const clone = el.cloneNode(false) as Element;
  clone.removeAttribute('data-ag-line');
  clone.removeAttribute('data-ag-end-line');
  let outerSnippet = (clone.outerHTML || `<${tagName}>`).replace(/\s+/g, ' ').trim();
  if (outerSnippet.length > 140) outerSnippet = `${outerSnippet.slice(0, 137)}...`;
  return {
    kind: 'svg',
    filePath,
    startLine,
    endLine,
    tagName,
    id,
    classes,
    selector: buildSelector(el, stage),
    textPreview,
    attributes,
    outerSnippet,
    ancestors: collectAncestors(el, stage),
    computedStyles: filterConciseComputedStyles(rawStyles, 'svg'),
    boundingBox,
    append,
  };
}

function parseExplicitDimension(raw: string | null): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.endsWith('%')) return null;
  const num = Number.parseFloat(trimmed);
  return Number.isFinite(num) && num > 0 ? num : null;
}

function ensureSvgIntrinsic(svg: SVGSVGElement): SvgMeta {
  let vbAttr = svg.getAttribute('viewBox') || '';
  let w = 0;
  let h = 0;

  if (svg.viewBox?.baseVal && svg.viewBox.baseVal.width > 0 && svg.viewBox.baseVal.height > 0) {
    w = svg.viewBox.baseVal.width;
    h = svg.viewBox.baseVal.height;
  }

  if (!w || !h) {
    const rawW = parseExplicitDimension(svg.getAttribute('width'));
    const rawH = parseExplicitDimension(svg.getAttribute('height'));
    if (rawW && rawH) {
      w = rawW;
      h = rawH;
      if (!vbAttr) {
        svg.setAttribute('viewBox', `0 0 ${rawW} ${rawH}`);
        vbAttr = svg.getAttribute('viewBox') || '';
      }
    }
  }

  if (!w || !h) {
    try {
      const box = svg.getBBox();
      if (box && box.width > 0 && box.height > 0) {
        w = box.width;
        h = box.height;
        if (!vbAttr) {
          svg.setAttribute('viewBox', `${box.x} ${box.y} ${box.width} ${box.height}`);
          vbAttr = svg.getAttribute('viewBox') || '';
        }
      }
    } catch {
      // Ignore getBBox failure on non-rendered shapes
    }
  }

  if (!w || !h) {
    w = 300;
    h = 150;
  }

  return { width: w, height: h, viewBox: vbAttr };
}

interface ShadowRefs {
  shell: HTMLDivElement;
  viewport: HTMLDivElement;
  stage: HTMLDivElement;
  hoverBox: HTMLDivElement;
  selectBox: HTMLDivElement;
  hoverTip: HTMLDivElement;
}

/**
 * Inline interactive SVG viewer backed by Shadow DOM and XML `DOMParser`.
 * Works inside Antigravity MCP App where nested `<iframe>` elements are blocked by CSP.
 */
export function SvgPreviewPane({
  svgSource,
  filePath,
  pickerEnabled,
  zoom,
  bg,
  ancestorPickRequest,
  onMetaChange,
  onPick,
  onCaptureReady,
  onEscapePicker,
  onOpenCode,
}: SvgPreviewPaneProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const shadowRefs = useRef<ShadowRefs | null>(null);
  const hoveredElRef = useRef<Element | null>(null);
  const selectedElRef = useRef<Element | null>(null);
  const intrinsicRef = useRef<SvgMeta | null>(null);
  const lastAncestorSeqRef = useRef<number>(-1);
  const [parseError, setParseError] = useState(false);

  const pickerEnabledRef = useRef(pickerEnabled);
  pickerEnabledRef.current = pickerEnabled;
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const bgRef = useRef(bg);
  bgRef.current = bg;
  const filePathRef = useRef(filePath);
  filePathRef.current = filePath;
  const onPickRef = useRef(onPick);
  onPickRef.current = onPick;
  const onCaptureReadyRef = useRef(onCaptureReady);
  onCaptureReadyRef.current = onCaptureReady;
  const onEscapeRef = useRef(onEscapePicker);
  onEscapeRef.current = onEscapePicker;
  const onMetaChangeRef = useRef(onMetaChange);
  onMetaChangeRef.current = onMetaChange;

  const positionBox = (box: HTMLDivElement, shellRect: DOMRect, el: Element | null) => {
    if (!el?.isConnected) {
      box.style.display = 'none';
      return;
    }
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 && rect.height <= 0) {
      box.style.display = 'none';
      return;
    }
    box.style.display = 'block';
    box.style.left = `${rect.left - shellRect.left}px`;
    box.style.top = `${rect.top - shellRect.top}px`;
    box.style.width = `${Math.max(2, rect.width)}px`;
    box.style.height = `${Math.max(2, rect.height)}px`;
  };

  const syncOverlaysRef = useRef<() => void>(() => {});
  syncOverlaysRef.current = () => {
    const refs = shadowRefs.current;
    if (!refs) return;
    const shellRect = refs.shell.getBoundingClientRect();
    const hovered = hoveredElRef.current;

    if (pickerEnabledRef.current && hovered?.isConnected) {
      positionBox(refs.hoverBox, shellRect, hovered);
      const rect = hovered.getBoundingClientRect();
      const sLine = Number(hovered.getAttribute('data-ag-line')) || 1;
      const eLine = Number(hovered.getAttribute('data-ag-end-line')) || sLine;
      const lineLabel = eLine > sLine ? `L${sLine}-L${eLine}` : `L${sLine}`;
      refs.hoverTip.textContent = `${buildTagLabel(hovered)} · ${lineLabel}`;
      refs.hoverTip.style.display = 'block';
      const relTop = rect.top - shellRect.top;
      const relBottom = rect.bottom - shellRect.top;
      const relLeft = rect.left - shellRect.left;
      const tipTop = relTop > 28 ? relTop - 24 : Math.min(shellRect.height - 24, relBottom + 4);
      const tipLeft = Math.max(4, Math.min(Math.max(4, shellRect.width - 220), relLeft));
      refs.hoverTip.style.top = `${Math.max(4, tipTop)}px`;
      refs.hoverTip.style.left = `${tipLeft}px`;
    } else {
      refs.hoverBox.style.display = 'none';
      refs.hoverTip.style.display = 'none';
    }

    positionBox(refs.selectBox, shellRect, selectedElRef.current);
  };

  const applyZoomRef = useRef<(nextZoom: 'fit' | number) => void>(() => {});
  applyZoomRef.current = (nextZoom) => {
    const refs = shadowRefs.current;
    const svg = refs?.stage.querySelector('svg');
    if (!refs || !svg) return;
    const meta = intrinsicRef.current ?? ensureSvgIntrinsic(svg);
    intrinsicRef.current = meta;
    if (nextZoom === 'fit') {
      const pad = 32;
      const availW = Math.max(80, refs.viewport.clientWidth - pad);
      const availH = Math.max(80, refs.viewport.clientHeight - pad);
      let scale = Math.min(availW / meta.width, availH / meta.height);
      if (!Number.isFinite(scale) || scale <= 0) scale = 1;
      svg.style.width = `${Math.max(24, Math.round(meta.width * scale))}px`;
      svg.style.height = `${Math.max(24, Math.round(meta.height * scale))}px`;
    } else {
      const pct = Math.max(25, Math.min(800, Number(nextZoom) || 100));
      svg.style.width = `${Math.max(16, Math.round((meta.width * pct) / 100))}px`;
      svg.style.height = `${Math.max(16, Math.round((meta.height * pct) / 100))}px`;
    }
    syncOverlaysRef.current();
  };

  const pickElementRef = useRef<(el: Element, append?: boolean) => void>(() => {});
  pickElementRef.current = (el, append = false) => {
    const refs = shadowRefs.current;
    if (!refs) return;
    selectedElRef.current = el;
    syncOverlaysRef.current();
    const picked = collectMetadata(el, refs.stage, filePathRef.current, append);
    onPickRef.current(picked);
    if (onCaptureReadyRef.current) {
      const svgRoot = refs.stage.querySelector('svg');
      void captureSvgElementPreview(svgRoot, el, { bg: bgRef.current }).then((res) => {
        onCaptureReadyRef.current?.(picked, res);
      });
    }
  };

  // Create Shadow DOM scaffold once and bind listeners
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const shadow = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
    shadow.replaceChildren();

    const styleEl = document.createElement('style');
    styleEl.textContent = SHADOW_STYLES;

    const shell = document.createElement('div');
    shell.id = '__devflow_svg_shell__';

    const viewport = document.createElement('div');
    viewport.id = '__devflow_svg_viewport__';
    viewport.className = 'bg-checker';

    const stage = document.createElement('div');
    stage.id = '__devflow_svg_stage__';

    const hoverBox = document.createElement('div');
    hoverBox.id = '__devflow_svg_hover__';

    const selectBox = document.createElement('div');
    selectBox.id = '__devflow_svg_select__';

    const hoverTip = document.createElement('div');
    hoverTip.id = '__devflow_svg_tip__';

    viewport.appendChild(stage);
    shell.append(viewport, hoverBox, selectBox, hoverTip);
    shadow.append(styleEl, shell);

    shadowRefs.current = { shell, viewport, stage, hoverBox, selectBox, hoverTip };

    let downX = 0;
    let downY = 0;

    const findTargetEl = (node: EventTarget | null): Element | null => {
      if (!(node instanceof Element)) return null;
      const el = node.closest('[data-ag-line]');
      if (!el || !stage.contains(el)) return null;
      return el;
    };

    const onPointerDown = (ev: PointerEvent) => {
      downX = ev.clientX;
      downY = ev.clientY;
    };
    const onMouseMove = (ev: MouseEvent) => {
      if (!pickerEnabledRef.current) return;
      hoveredElRef.current = findTargetEl(ev.target);
      syncOverlaysRef.current();
    };
    const onMouseLeave = () => {
      hoveredElRef.current = null;
      syncOverlaysRef.current();
    };
    const onClick = (ev: MouseEvent) => {
      if (!pickerEnabledRef.current) {
        handlePreviewAnchorInteraction(ev, stage, { eventType: 'click' });
        return;
      }
      const dx = ev.clientX - downX;
      const dy = ev.clientY - downY;
      if (dx * dx + dy * dy > 64) {
        handlePreviewAnchorInteraction(ev, stage, { eventType: 'click' });
        return;
      }
      const el = findTargetEl(ev.target);
      if (!el) {
        handlePreviewAnchorInteraction(ev, stage, { eventType: 'click' });
        return;
      }
      ev.preventDefault();
      ev.stopPropagation();
      pickElementRef.current(el, ev.shiftKey);
    };
    const onAuxClick = (ev: MouseEvent) => {
      handlePreviewAnchorInteraction(ev, stage, {
        eventType: 'auxclick',
        pickerEnabled: pickerEnabledRef.current,
      });
    };
    const onScroll = () => syncOverlaysRef.current();

    stage.addEventListener('pointerdown', onPointerDown, true);
    stage.addEventListener('mousemove', onMouseMove, true);
    stage.addEventListener('mouseleave', onMouseLeave);
    stage.addEventListener('click', onClick, true);
    stage.addEventListener('auxclick', onAuxClick, true);
    viewport.addEventListener('scroll', onScroll, { passive: true });

    const ro = new ResizeObserver(() => {
      if (zoomRef.current === 'fit') {
        applyZoomRef.current('fit');
      } else {
        syncOverlaysRef.current();
      }
    });
    ro.observe(viewport);

    return () => {
      ro.disconnect();
      stage.removeEventListener('pointerdown', onPointerDown, true);
      stage.removeEventListener('mousemove', onMouseMove, true);
      stage.removeEventListener('mouseleave', onMouseLeave);
      stage.removeEventListener('click', onClick, true);
      stage.removeEventListener('auxclick', onAuxClick, true);
      viewport.removeEventListener('scroll', onScroll);
      shadowRefs.current = null;
    };
  }, []);

  // Parse, sanitize, and mount SVG whenever source changes
  useEffect(() => {
    const refs = shadowRefs.current;
    if (!refs) return;
    hoveredElRef.current = null;
    selectedElRef.current = null;
    intrinsicRef.current = null;
    refs.stage.replaceChildren();

    const svgEl = parseSafeSvgElement(svgSource);
    if (!svgEl) {
      setParseError(true);
      onMetaChangeRef.current(null);
      syncOverlaysRef.current();
      return;
    }

    setParseError(false);
    refs.stage.appendChild(svgEl);
    const meta = ensureSvgIntrinsic(svgEl);
    intrinsicRef.current = meta;
    onMetaChangeRef.current(meta);
    applyZoomRef.current(zoomRef.current);
    refs.stage.classList.toggle('picker-active', pickerEnabledRef.current);
  }, [svgSource]);

  // Sync background mode
  useEffect(() => {
    const refs = shadowRefs.current;
    if (!refs) return;
    const mode: SvgBgMode = bg === 'light' || bg === 'dark' ? bg : 'checker';
    refs.viewport.className = `bg-${mode}`;
  }, [bg]);

  // Sync zoom mode
  useEffect(() => {
    applyZoomRef.current(zoom);
  }, [zoom]);

  // Sync picker state
  useEffect(() => {
    const refs = shadowRefs.current;
    if (!refs) return;
    refs.stage.classList.toggle('picker-active', pickerEnabled);
    if (!pickerEnabled) hoveredElRef.current = null;
    syncOverlaysRef.current();
  }, [pickerEnabled]);

  // Handle ancestor breadcrumb selection from parent toolbar
  useEffect(() => {
    if (!ancestorPickRequest || ancestorPickRequest.seq === lastAncestorSeqRef.current) return;
    lastAncestorSeqRef.current = ancestorPickRequest.seq;
    const refs = shadowRefs.current;
    const selected = selectedElRef.current;
    if (!refs || !selected) return;
    const chain = collectAncestors(selected, refs.stage);
    const idx = ancestorPickRequest.index;
    if (idx < 0 || idx >= chain.length) return;
    const targetAnc = chain[idx];
    let cur: Element | null = selected;
    const stepsUp = chain.length - 1 - idx;
    for (let s = 0; s < stepsUp && cur; s += 1) {
      cur = cur.parentElement;
    }
    if (cur && Number(cur.getAttribute('data-ag-line')) === targetAnc.startLine) {
      pickElementRef.current(cur);
    }
  }, [ancestorPickRequest]);

  // ESC closes picker while enabled
  useEffect(() => {
    if (!pickerEnabled) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        onEscapeRef.current();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [pickerEnabled]);

  return (
    <div className="relative min-h-0 flex-1 overflow-hidden">
      <div
        ref={hostRef}
        className={`h-full w-full overflow-hidden ${parseError ? 'invisible' : ''}`}
      />
      {parseError ? (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-[var(--ui-subtle)] p-6 text-center text-xs text-[var(--ui-muted)]">
          <p>유효한 SVG 마크업을 표시할 수 없습니다.</p>
          {onOpenCode ? (
            <Button type="button" variant="outline" size="sm" onClick={onOpenCode}>
              코드 보기
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

import { useEffect, useRef, useState } from 'react';
import { isLocalRelativeAssetUrl, resolveRelativeAssetPath } from '@/lib/asset-paths';
import { captureHtmlElementPreview, type ElementCaptureResult } from '@/lib/element-capture';
import { fetchRawAsDataUrl, fetchRawAsText } from '@/lib/sidecar';
import type { PickedHtmlComponent } from '@/types';
import {
  annotateHtmlWithLineNumbers,
  HTML_PREVIEW_URI_ATTRS,
  handlePreviewAnchorInteraction,
  isBlockedHtmlPreviewElement,
  isUnsafeHtmlPreviewUri,
  sanitizeAndScopeHtmlCss,
} from '../../../../../../src/html-source-map.mjs';
import {
  filterConciseComputedStyles,
  HTML_COMPUTED_STYLE_KEYS,
} from '../../../../../../src/picker-context.mjs';
import { createCachedAssetLoader } from '../../../../../../src/preview-parsers.mjs';
import { sanitizeCssText, stripCssComments } from '../../../../../../src/svg-sanitize.mjs';

export interface HtmlPreviewPaneProps {
  htmlSource: string;
  repoPath: string;
  filePath: string;
  pickerEnabled: boolean;
  findQuery: string;
  findCaseSensitive: boolean;
  findActiveIndex: number;
  onFindMatchCountChange: (total: number) => void;
  onPick: (picked: PickedHtmlComponent) => void;
  onCaptureReady?: (picked: PickedHtmlComponent, result: ElementCaptureResult) => void;
  onEscapePicker: () => void;
  onHasScriptsChange?: (hasScripts: boolean) => void;
}

const MAX_EXTERNAL_STYLESHEETS = 10;
const MAX_LOCAL_ASSETS = 30;

const CSS_URL_RE = /url\s*\((\s*(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')\s*|[^)]*)\)/gi;

const SHADOW_BASE_STYLES = `
  :host {
    display: block;
    width: 100%;
    height: 100%;
    overflow: hidden;
    color: #111827;
    background: #ffffff;
  }
  #__devflow_html_shell__ {
    position: relative;
    width: 100%;
    height: 100%;
    overflow: hidden;
  }
  #__devflow_html_viewport__ {
    width: 100%;
    height: 100%;
    overflow: auto;
    background: #ffffff;
    color: #111827;
  }
  #__devflow_html_root__ {
    min-height: 100%;
  }
  #__devflow_html_body__ {
    margin: 8px;
  }
  #__devflow_html_viewport__.picker-active {
    cursor: crosshair;
  }
  mark[data-devflow-find="true"] {
    background: #fef08a;
    color: #111827;
    border-radius: 2px;
    padding: 0;
  }
  mark[data-devflow-find="true"][data-devflow-find-active="true"] {
    background: #f97316;
    color: #ffffff;
    outline: 1px solid #ea580c;
  }
  #__devflow_html_hover__, #__devflow_html_tip__ {
    position: absolute;
    display: none;
    pointer-events: none;
    box-sizing: border-box;
  }
  #__devflow_html_hover__ {
    border: 2px solid #2563eb;
    background: rgba(37, 99, 235, 0.14);
    border-radius: 3px;
    z-index: 2147483645;
  }
  #__devflow_html_tip__ {
    background: #0f172a;
    color: #f8fafc;
    font: 600 11px/1.35 ui-monospace, SFMono-Regular, Menlo, monospace;
    padding: 3px 7px;
    border-radius: 4px;
    box-shadow: 0 4px 12px rgba(0, 0, 0, 0.35);
    white-space: nowrap;
    max-width: 340px;
    overflow: hidden;
    text-overflow: ellipsis;
    z-index: 2147483646;
  }
`;

function buildTagLabel(el: Element): string {
  const tag = el.tagName ? el.tagName.toLowerCase() : 'element';
  const id = el.id ? `#${el.id}` : '';
  const clsAttr = el.getAttribute('class') || '';
  const clsList = clsAttr.trim() ? clsAttr.trim().split(/\s+/).filter(Boolean).slice(0, 2) : [];
  const cls = clsList.length ? `.${clsList.join('.')}` : '';
  return `<${tag}${id}${cls}>`;
}

function buildSelector(el: Element, bodyEl: HTMLElement): string {
  const parts: string[] = [];
  let cur: Element | null = el;
  while (cur && cur.nodeType === 1 && parts.length < 4) {
    if (cur === bodyEl) {
      parts.unshift('body');
      break;
    }
    const tag = cur.tagName.toLowerCase();
    if (cur.id) {
      parts.unshift(`${tag}#${cur.id}`);
      break;
    }
    const clsAttr = cur.getAttribute('class') || '';
    const clsList = clsAttr.trim() ? clsAttr.trim().split(/\s+/).filter(Boolean).slice(0, 2) : [];
    let seg = tag + (clsList.length ? `.${clsList.join('.')}` : '');
    const parent: Element | null = cur.parentElement;
    if (parent && !clsList.length && tag !== 'html' && tag !== 'body') {
      const siblings = Array.from(parent.children).filter((c) => c.tagName === cur?.tagName);
      if (siblings.length > 1) {
        seg += `:nth-of-type(${siblings.indexOf(cur) + 1})`;
      }
    }
    parts.unshift(seg);
    cur = parent;
  }
  return parts.join(' > ');
}

function collectMetadata(
  el: Element,
  bodyEl: HTMLElement,
  filePath: string,
  append: boolean,
): PickedHtmlComponent {
  const startLine = Number(el.getAttribute('data-ag-line')) || 1;
  const endLine = Number(el.getAttribute('data-ag-end-line')) || startLine;
  const tagName = el.tagName ? el.tagName.toLowerCase() : 'element';
  const id = el.id || null;
  const clsAttr = el.getAttribute('class') || '';
  const classes = clsAttr.trim() ? clsAttr.trim().split(/\s+/).filter(Boolean) : [];
  const textRaw = (el.textContent || '').replace(/\s+/g, ' ').trim();
  const textPreview = textRaw.length > 80 ? `${textRaw.slice(0, 77)}...` : textRaw;
  const attrNames = ['role', 'aria-label', 'name', 'type', 'href', 'src', 'placeholder'];
  const attributes: Record<string, string> = {};
  for (const name of attrNames) {
    const val = el.getAttribute(name);
    if (val) attributes[name] = val.length > 60 ? `${val.slice(0, 57)}...` : val;
  }
  const rawStyles: Record<string, string> = {};
  try {
    const cs = window.getComputedStyle(el);
    for (const key of HTML_COMPUTED_STYLE_KEYS) {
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
  if (outerSnippet.length > 120) outerSnippet = `${outerSnippet.slice(0, 117)}...`;
  return {
    kind: 'html',
    filePath,
    startLine,
    endLine,
    tagName,
    id,
    classes,
    selector: buildSelector(el, bodyEl),
    textPreview,
    attributes,
    outerSnippet,
    computedStyles: filterConciseComputedStyles(rawStyles, 'html'),
    boundingBox,
    append,
  };
}

function copySafeAttributes(src: Element, dst: HTMLElement, attrs: string[]) {
  for (const name of attrs) {
    const val = src.getAttribute(name);
    if (!val) continue;
    if (name === 'style') {
      dst.setAttribute('style', sanitizeCssText(val));
    } else {
      dst.setAttribute(name, val);
    }
  }
}

function sanitizeBodyTree(body: HTMLElement, filePath: string): DocumentFragment {
  const frag = document.createDocumentFragment();
  const all = Array.from(body.querySelectorAll('*'));
  const toRemove: Element[] = [];

  for (const el of all) {
    const tag = (el.localName || el.tagName).toLowerCase();
    const attrs = Array.from(el.attributes);
    if (isBlockedHtmlPreviewElement(tag, attrs)) {
      toRemove.push(el);
      continue;
    }
    for (const attr of attrs) {
      const nameLower = attr.name.toLowerCase();
      const colonIdx = nameLower.indexOf(':');
      const localAttr = colonIdx === -1 ? nameLower : nameLower.slice(colonIdx + 1);
      if (nameLower.startsWith('on') || localAttr.startsWith('on')) {
        el.removeAttribute(attr.name);
        continue;
      }
      if (localAttr === 'style') {
        el.setAttribute(attr.name, sanitizeCssText(attr.value));
        continue;
      }
      if (HTML_PREVIEW_URI_ATTRS.has(nameLower) || HTML_PREVIEW_URI_ATTRS.has(localAttr)) {
        if (isUnsafeHtmlPreviewUri(attr.value)) {
          el.removeAttribute(attr.name);
          continue;
        }
        if (localAttr === 'srcset') {
          // Avoid issuing blocked relative network requests from srcset in Shadow DOM
          el.removeAttribute(attr.name);
          continue;
        }
        if (
          (tag === 'img' || tag === 'source') &&
          localAttr === 'src' &&
          isLocalRelativeAssetUrl(attr.value)
        ) {
          const resolved = resolveRelativeAssetPath(filePath, attr.value);
          if (resolved) el.setAttribute('data-devflow-rel-src', resolved);
          el.removeAttribute(attr.name);
          continue;
        }
        if (
          tag === 'image' &&
          (nameLower === 'href' || nameLower === 'xlink:href' || localAttr === 'href') &&
          isLocalRelativeAssetUrl(attr.value)
        ) {
          const resolved = resolveRelativeAssetPath(filePath, attr.value);
          if (resolved) el.setAttribute('data-devflow-rel-href', resolved);
          el.removeAttribute(attr.name);
        }
      }
    }
  }

  for (const el of toRemove) {
    el.remove();
  }

  for (const child of Array.from(body.childNodes)) {
    frag.appendChild(document.importNode(child, true));
  }
  return frag;
}

function unwrapFindMarks(root: HTMLElement) {
  const marks = root.querySelectorAll('mark[data-devflow-find="true"]');
  if (!marks.length) return;
  const parents = new Set<Node>();
  for (const mark of Array.from(marks)) {
    const parent = mark.parentNode;
    if (!parent) continue;
    parents.add(parent);
    parent.replaceChild(document.createTextNode(mark.textContent || ''), mark);
  }
  for (const parent of parents) {
    parent.normalize();
  }
}

function isFindExcludedElement(el: Element): boolean {
  const tag = el.tagName.toUpperCase();
  return (
    tag === 'SCRIPT' ||
    tag === 'STYLE' ||
    tag === 'NOSCRIPT' ||
    tag === 'TEXTAREA' ||
    tag === 'TITLE'
  );
}

async function resolveCssRelativeUrls(
  css: string,
  baseCssPath: string,
  loadAsset: (relPath: string) => Promise<string | null>,
): Promise<string> {
  const matches = Array.from(css.matchAll(CSS_URL_RE));
  if (matches.length === 0) return css;

  const replacements = new Map<string, string>();
  const pendingByToken = new Map<string, string>();
  for (const match of matches) {
    const rawInner = match[1] ?? '';
    const cleaned = rawInner
      .trim()
      .replace(/^['"]|['"]$/g, '')
      .trim();
    if (!isLocalRelativeAssetUrl(cleaned)) continue;
    const relPath = resolveRelativeAssetPath(baseCssPath, cleaned);
    if (!relPath) {
      replacements.set(match[0], 'none');
      continue;
    }
    if (!pendingByToken.has(match[0])) {
      pendingByToken.set(match[0], relPath);
    }
  }

  if (pendingByToken.size > 0) {
    const uniqueRelPaths = Array.from(new Set(pendingByToken.values()));
    const resolvedByPath = new Map<string, string | null>();
    await Promise.all(
      uniqueRelPaths.map(async (relPath) => {
        resolvedByPath.set(relPath, await loadAsset(relPath));
      }),
    );
    for (const [token, relPath] of pendingByToken.entries()) {
      const resolved = resolvedByPath.get(relPath);
      replacements.set(token, resolved ? `url("${resolved}")` : 'none');
    }
  }

  if (replacements.size === 0) return css;
  return css.replace(CSS_URL_RE, (full) => replacements.get(full) ?? full);
}

function stripRemainingRelativeCssUrls(css: string): string {
  return css.replace(CSS_URL_RE, (full, inner: string) => {
    const cleaned = inner
      .trim()
      .replace(/^['"]|['"]$/g, '')
      .trim();
    return isLocalRelativeAssetUrl(cleaned) ? 'none' : full;
  });
}

interface HtmlShadowRefs {
  shadow: ShadowRoot;
  shell: HTMLDivElement;
  viewport: HTMLDivElement;
  styleHost: HTMLDivElement;
  rootDiv: HTMLDivElement;
  bodyDiv: HTMLDivElement;
  hoverBox: HTMLDivElement;
  hoverTip: HTMLDivElement;
}

interface StyleSheetEntry {
  kind: 'inline' | 'external';
  text?: string;
  relPath?: string;
}

/**
 * Static Shadow DOM HTML viewer for Antigravity MCP App where nested `<iframe>`
 * elements are blocked by host CSP. Supports scoped styles, local CSS/image inlining,
 * Component Picker, and document find.
 */
export function HtmlPreviewPane({
  htmlSource,
  repoPath,
  filePath,
  pickerEnabled,
  findQuery,
  findCaseSensitive,
  findActiveIndex,
  onFindMatchCountChange,
  onPick,
  onCaptureReady,
  onEscapePicker,
  onHasScriptsChange,
}: HtmlPreviewPaneProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const shadowRefs = useRef<HtmlShadowRefs | null>(null);
  const hoveredElRef = useRef<Element | null>(null);
  const [renderGen, setRenderGen] = useState(0);

  const pickerEnabledRef = useRef(pickerEnabled);
  pickerEnabledRef.current = pickerEnabled;
  const filePathRef = useRef(filePath);
  filePathRef.current = filePath;
  const onPickRef = useRef(onPick);
  onPickRef.current = onPick;
  const onCaptureReadyRef = useRef(onCaptureReady);
  onCaptureReadyRef.current = onCaptureReady;
  const onEscapeRef = useRef(onEscapePicker);
  onEscapeRef.current = onEscapePicker;
  const onFindCountRef = useRef(onFindMatchCountChange);
  onFindCountRef.current = onFindMatchCountChange;
  const onHasScriptsRef = useRef(onHasScriptsChange);
  onHasScriptsRef.current = onHasScriptsChange;

  const updateHighlightRef = useRef<(el: Element | null) => void>(() => {});
  updateHighlightRef.current = (el) => {
    const refs = shadowRefs.current;
    if (!refs || !pickerEnabledRef.current || !el?.isConnected) {
      if (refs) {
        refs.hoverBox.style.display = 'none';
        refs.hoverTip.style.display = 'none';
      }
      hoveredElRef.current = null;
      return;
    }
    hoveredElRef.current = el;
    const shellRect = refs.shell.getBoundingClientRect();
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 && rect.height <= 0) {
      refs.hoverBox.style.display = 'none';
      refs.hoverTip.style.display = 'none';
      return;
    }
    refs.hoverBox.style.display = 'block';
    refs.hoverBox.style.left = `${rect.left - shellRect.left}px`;
    refs.hoverBox.style.top = `${rect.top - shellRect.top}px`;
    refs.hoverBox.style.width = `${Math.max(2, rect.width)}px`;
    refs.hoverBox.style.height = `${Math.max(2, rect.height)}px`;

    const sLine = Number(el.getAttribute('data-ag-line')) || 1;
    const eLine = Number(el.getAttribute('data-ag-end-line')) || sLine;
    const lineLabel = eLine > sLine ? `L${sLine}-L${eLine}` : `L${sLine}`;
    refs.hoverTip.textContent = `${buildTagLabel(el)} · ${lineLabel}`;
    refs.hoverTip.style.display = 'block';
    const relTop = rect.top - shellRect.top;
    const relBottom = rect.bottom - shellRect.top;
    const relLeft = rect.left - shellRect.left;
    const tipTop = relTop > 28 ? relTop - 24 : Math.min(shellRect.height - 24, relBottom + 4);
    const tipLeft = Math.max(4, Math.min(Math.max(4, shellRect.width - 220), relLeft));
    refs.hoverTip.style.top = `${Math.max(4, tipTop)}px`;
    refs.hoverTip.style.left = `${tipLeft}px`;
  };

  // Mount Shadow DOM scaffold once and attach interaction listeners
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const shadow = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
    shadow.replaceChildren();

    const baseStyle = document.createElement('style');
    baseStyle.textContent = SHADOW_BASE_STYLES;

    const styleHost = document.createElement('div');
    styleHost.id = '__devflow_html_styles__';
    styleHost.style.display = 'none';

    const shell = document.createElement('div');
    shell.id = '__devflow_html_shell__';

    const viewport = document.createElement('div');
    viewport.id = '__devflow_html_viewport__';

    const rootDiv = document.createElement('div');
    rootDiv.id = '__devflow_html_root__';

    const bodyDiv = document.createElement('div');
    bodyDiv.id = '__devflow_html_body__';

    const hoverBox = document.createElement('div');
    hoverBox.id = '__devflow_html_hover__';

    const hoverTip = document.createElement('div');
    hoverTip.id = '__devflow_html_tip__';

    rootDiv.appendChild(bodyDiv);
    viewport.appendChild(rootDiv);
    shell.append(viewport, hoverBox, hoverTip);
    shadow.append(baseStyle, styleHost, shell);

    shadowRefs.current = {
      shadow,
      shell,
      viewport,
      styleHost,
      rootDiv,
      bodyDiv,
      hoverBox,
      hoverTip,
    };

    const findTargetEl = (node: EventTarget | null): Element | null => {
      if (!(node instanceof Element)) return null;
      const el = node.closest('[data-ag-line]');
      if (!el || (!bodyDiv.contains(el) && el !== bodyDiv)) return null;
      return el;
    };

    const onMouseMove = (ev: MouseEvent) => {
      if (!pickerEnabledRef.current) return;
      updateHighlightRef.current(findTargetEl(ev.target));
    };
    const onMouseLeave = () => updateHighlightRef.current(null);
    const onScroll = () => {
      if (pickerEnabledRef.current && hoveredElRef.current) {
        updateHighlightRef.current(hoveredElRef.current);
      }
    };
    const onClick = (ev: MouseEvent) => {
      if (pickerEnabledRef.current) {
        const target = findTargetEl(ev.target);
        if (!target) {
          handlePreviewAnchorInteraction(ev, bodyDiv, { eventType: 'click' });
          return;
        }
        ev.preventDefault();
        ev.stopPropagation();
        const picked = collectMetadata(target, bodyDiv, filePathRef.current, ev.shiftKey);
        onPickRef.current(picked);
        if (onCaptureReadyRef.current) {
          void captureHtmlElementPreview(target).then((res) => {
            onCaptureReadyRef.current?.(picked, res);
          });
        }
        return;
      }
      handlePreviewAnchorInteraction(ev, bodyDiv, {
        eventType: 'click',
        onScrollToId: (targetId) => {
          const dest = shadow.getElementById(targetId);
          dest?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        },
      });
    };
    const onAuxClick = (ev: MouseEvent) => {
      handlePreviewAnchorInteraction(ev, bodyDiv, {
        eventType: 'auxclick',
        pickerEnabled: pickerEnabledRef.current,
      });
    };
    const onSubmit = (ev: Event) => {
      ev.preventDefault();
    };

    viewport.addEventListener('mousemove', onMouseMove, true);
    viewport.addEventListener('mouseleave', onMouseLeave);
    viewport.addEventListener('scroll', onScroll, { passive: true });
    viewport.addEventListener('click', onClick, true);
    viewport.addEventListener('auxclick', onAuxClick, true);
    viewport.addEventListener('submit', onSubmit, true);

    return () => {
      viewport.removeEventListener('mousemove', onMouseMove, true);
      viewport.removeEventListener('mouseleave', onMouseLeave);
      viewport.removeEventListener('scroll', onScroll);
      viewport.removeEventListener('click', onClick, true);
      viewport.removeEventListener('auxclick', onAuxClick, true);
      viewport.removeEventListener('submit', onSubmit, true);
      shadowRefs.current = null;
    };
  }, []);

  // Parse, sanitize, mount HTML & asynchronously inline local CSS/images
  useEffect(() => {
    const refs = shadowRefs.current;
    if (!refs) return;
    let cancelled = false;

    const annotated = annotateHtmlWithLineNumbers(htmlSource);
    const doc = new DOMParser().parseFromString(annotated, 'text/html');
    onHasScriptsRef.current?.(doc.querySelector('script') !== null);

    // Collect stylesheets in document order
    const entries: StyleSheetEntry[] = [];
    let externalCount = 0;
    for (const el of Array.from(doc.querySelectorAll('style, link[rel~="stylesheet"][href]'))) {
      if (el.tagName.toLowerCase() === 'style') {
        entries.push({ kind: 'inline', text: el.textContent || '' });
      } else {
        const href = el.getAttribute('href') || '';
        if (externalCount < MAX_EXTERNAL_STYLESHEETS && isLocalRelativeAssetUrl(href)) {
          const relPath = resolveRelativeAssetPath(filePath, href);
          if (relPath) {
            externalCount += 1;
            entries.push({ kind: 'external', relPath });
          }
        }
      }
    }

    // Reset root & body wrappers while preserving safe top-level attributes
    refs.rootDiv.removeAttribute('class');
    refs.rootDiv.removeAttribute('lang');
    refs.rootDiv.removeAttribute('style');
    copySafeAttributes(doc.documentElement, refs.rootDiv, ['class', 'lang', 'style']);

    refs.bodyDiv.removeAttribute('class');
    refs.bodyDiv.removeAttribute('id');
    refs.bodyDiv.removeAttribute('style');
    copySafeAttributes(doc.body, refs.bodyDiv, ['class', 'id', 'style']);

    // Immediately mount sanitized inline <style> tags (relative URLs stripped to avoid CSP noise)
    refs.styleHost.replaceChildren();
    const mountedStyleEls: HTMLStyleElement[] = [];
    for (const entry of entries) {
      const styleEl = document.createElement('style');
      if (entry.kind === 'inline' && entry.text) {
        const scoped = sanitizeAndScopeHtmlCss(entry.text, { keepRelativeUrls: false });
        styleEl.textContent = scoped;
      }
      refs.styleHost.appendChild(styleEl);
      mountedStyleEls.push(styleEl);
    }

    // Mount sanitized body content
    hoveredElRef.current = null;
    refs.hoverBox.style.display = 'none';
    refs.hoverTip.style.display = 'none';
    refs.bodyDiv.replaceChildren(sanitizeBodyTree(doc.body, filePath));
    setRenderGen((n) => n + 1);

    // Asynchronously load local stylesheets, CSS url(...) assets, and local images in parallel
    const loadAsset = createCachedAssetLoader(
      (relPath) => fetchRawAsDataUrl(repoPath, relPath),
      MAX_LOCAL_ASSETS,
    );

    const hydrateAssets = async () => {
      const styleTasks = entries.map(async (entry, i) => {
        const styleEl = mountedStyleEls[i];
        if (!styleEl) return;

        if (entry.kind === 'external' && entry.relPath) {
          try {
            const rawCss = await fetchRawAsText(repoPath, entry.relPath);
            if (cancelled) return;
            const scoped = sanitizeAndScopeHtmlCss(rawCss, { keepRelativeUrls: true });
            const inlined = await resolveCssRelativeUrls(scoped, entry.relPath, loadAsset);
            if (cancelled) return;
            styleEl.textContent = stripRemainingRelativeCssUrls(inlined);
          } catch {
            // Keep empty stylesheet on read failure
          }
        } else if (
          entry.kind === 'inline' &&
          entry.text &&
          /url\s*\(/i.test(stripCssComments(entry.text))
        ) {
          const scopedWithRel = sanitizeAndScopeHtmlCss(entry.text, { keepRelativeUrls: true });
          const inlined = await resolveCssRelativeUrls(scopedWithRel, filePath, loadAsset);
          if (cancelled) return;
          styleEl.textContent = stripRemainingRelativeCssUrls(inlined);
        }
      });

      const relImages = Array.from(
        refs.bodyDiv.querySelectorAll('[data-devflow-rel-src], [data-devflow-rel-href]'),
      );
      const imageTasks = relImages.map(async (node) => {
        const isHref = node.hasAttribute('data-devflow-rel-href');
        const relPath =
          node.getAttribute(isHref ? 'data-devflow-rel-href' : 'data-devflow-rel-src') || '';
        if (!relPath) return;
        const dataUrl = await loadAsset(relPath);
        if (cancelled) return;
        if (dataUrl) {
          node.setAttribute(isHref ? 'href' : 'src', dataUrl);
        }
      });

      await Promise.all([...styleTasks, ...imageTasks]);
    };

    void hydrateAssets();

    return () => {
      cancelled = true;
    };
  }, [htmlSource, repoPath, filePath]);

  // Sync picker cursor and overlay state
  useEffect(() => {
    const refs = shadowRefs.current;
    if (!refs) return;
    refs.viewport.classList.toggle('picker-active', pickerEnabled);
    if (!pickerEnabled) {
      updateHighlightRef.current(null);
    }
  }, [pickerEnabled]);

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

  // Document find inside Shadow DOM
  useEffect(() => {
    const refs = shadowRefs.current;
    if (!refs) return;
    const root = refs.bodyDiv;
    unwrapFindMarks(root);

    if (!findQuery) {
      onFindCountRef.current(0);
      return;
    }

    const needle = findCaseSensitive ? findQuery : findQuery.toLowerCase();
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const matchingNodes: Text[] = [];
    let current = walker.nextNode();
    while (current) {
      const textNode = current as Text;
      const parentEl = textNode.parentElement;
      if (parentEl && !isFindExcludedElement(parentEl) && textNode.nodeValue) {
        const hay = findCaseSensitive ? textNode.nodeValue : textNode.nodeValue.toLowerCase();
        if (hay.includes(needle)) matchingNodes.push(textNode);
      }
      current = walker.nextNode();
    }

    const marks: HTMLElement[] = [];
    for (const textNode of matchingNodes) {
      const text = textNode.nodeValue || '';
      const hay = findCaseSensitive ? text : text.toLowerCase();
      const frag = document.createDocumentFragment();
      let cursor = 0;
      let idx = hay.indexOf(needle, cursor);
      while (idx !== -1) {
        if (idx > cursor) {
          frag.appendChild(document.createTextNode(text.slice(cursor, idx)));
        }
        const mark = document.createElement('mark');
        mark.setAttribute('data-devflow-find', 'true');
        mark.textContent = text.slice(idx, idx + findQuery.length);
        frag.appendChild(mark);
        marks.push(mark);
        cursor = idx + findQuery.length;
        idx = hay.indexOf(needle, cursor);
      }
      if (cursor < text.length) {
        frag.appendChild(document.createTextNode(text.slice(cursor)));
      }
      textNode.parentNode?.replaceChild(frag, textNode);
    }

    onFindCountRef.current(marks.length);
    if (marks.length > 0) {
      const resolved = ((findActiveIndex % marks.length) + marks.length) % marks.length;
      const activeMark = marks[resolved];
      activeMark.setAttribute('data-devflow-find-active', 'true');
      activeMark.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }

    return () => {
      unwrapFindMarks(root);
    };
  }, [findQuery, findCaseSensitive, findActiveIndex, renderGen]);

  return <div ref={hostRef} className="relative min-h-0 flex-1 overflow-hidden bg-white" />;
}

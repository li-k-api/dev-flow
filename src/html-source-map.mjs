import { isDangerousSmilAttributeName, SMIL_TAGS, stripCssComments } from './svg-sanitize.mjs';

const VOID_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);

const RAW_TEXT_TAGS = new Set(['script', 'style']);

function isAsciiLetter(ch) {
  return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z');
}

function isTagNameChar(ch) {
  return isAsciiLetter(ch) || (ch >= '0' && ch <= '9') || ch === '-' || ch === ':' || ch === '_';
}

function isWhitespace(ch) {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f';
}

function escapeHtmlAttr(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Scan raw HTML in a single pass and inject `data-ag-line` and `data-ag-end-line`
 * onto every HTML element's opening tag using accurate 1-based source line numbers.
 */
export function annotateHtmlWithLineNumbers(html) {
  if (typeof html !== 'string' || html.length === 0) {
    return typeof html === 'string' ? html : '';
  }

  const len = html.length;
  const annotations = [];
  const openStack = [];
  let line = 1;
  let i = 0;

  while (i < len) {
    const ch = html[i];
    if (ch !== '<') {
      if (ch === '\n') line += 1;
      i += 1;
      continue;
    }

    // HTML Comment <!-- ... -->
    if (html.startsWith('<!--', i)) {
      const closeIdx = html.indexOf('-->', i + 4);
      const end = closeIdx === -1 ? len : closeIdx + 3;
      for (let j = i; j < end; j += 1) {
        if (html[j] === '\n') line += 1;
      }
      i = end;
      continue;
    }

    // CDATA <![CDATA[ ... ]]>
    if (html.startsWith('<![CDATA[', i)) {
      const closeIdx = html.indexOf(']]>', i + 9);
      const end = closeIdx === -1 ? len : closeIdx + 3;
      for (let j = i; j < end; j += 1) {
        if (html[j] === '\n') line += 1;
      }
      i = end;
      continue;
    }

    // Declaration / DOCTYPE / Processing instruction (<!...> or <?...>)
    if (html[i + 1] === '!' || html[i + 1] === '?') {
      let quote = null;
      i += 2;
      while (i < len) {
        const c = html[i];
        if (c === '\n') line += 1;
        if (quote) {
          if (c === quote) quote = null;
        } else if (c === '"' || c === "'") {
          quote = c;
        } else if (c === '>') {
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }

    // Closing tag </tagName ...>
    if (html[i + 1] === '/') {
      const closeLine = line;
      let j = i + 2;
      while (j < len && isWhitespace(html[j])) {
        if (html[j] === '\n') line += 1;
        j += 1;
      }
      const nameStart = j;
      if (j < len && isAsciiLetter(html[j])) {
        j += 1;
        while (j < len && isTagNameChar(html[j])) j += 1;
        const closeTag = html.slice(nameStart, j).toLowerCase();
        while (j < len) {
          if (html[j] === '\n') line += 1;
          if (html[j] === '>') {
            j += 1;
            break;
          }
          j += 1;
        }
        for (let k = openStack.length - 1; k >= 0; k -= 1) {
          if (openStack[k].tagName === closeTag) {
            while (openStack.length - 1 >= k) {
              const popped = openStack.pop();
              popped.endLine = closeLine;
            }
            break;
          }
        }
        i = j;
        continue;
      }
      i += 1;
      continue;
    }

    // Opening tag <tagName ...>
    if (i + 1 < len && isAsciiLetter(html[i + 1])) {
      const startLine = line;
      let j = i + 1;
      while (j < len && isTagNameChar(html[j])) j += 1;
      const tagName = html.slice(i + 1, j).toLowerCase();

      // Next character after tagName must be whitespace, '/', or '>'
      if (j < len && !isWhitespace(html[j]) && html[j] !== '/' && html[j] !== '>') {
        i += 1;
        continue;
      }

      let quote = null;
      let gtPos = -1;
      let inAttrValue = false;
      let sawEq = false;

      while (j < len) {
        const c = html[j];
        if (c === '\n') line += 1;
        if (quote) {
          if (c === quote) {
            quote = null;
            inAttrValue = false;
            sawEq = false;
          }
        } else if (c === '"' || c === "'") {
          quote = c;
          inAttrValue = true;
          sawEq = false;
        } else if (c === '=') {
          sawEq = true;
        } else if (isWhitespace(c)) {
          if (!sawEq) {
            inAttrValue = false;
          }
        } else if (c === '>') {
          gtPos = j;
          j += 1;
          break;
        } else if (sawEq) {
          inAttrValue = true;
          sawEq = false;
        }
        j += 1;
      }

      if (gtPos === -1) {
        i = j;
        continue;
      }

      const rawTagText = html.slice(i, gtPos + 1);
      const alreadyAnnotated = /\bdata-ag-line\s*=/.test(rawTagText);
      const prevChar = gtPos > i + 1 ? html[gtPos - 1] : '';
      const beforeSlash = gtPos > i + 2 ? html[gtPos - 2] : '';
      const isSelfClosingSlash =
        prevChar === '/' &&
        (!inAttrValue ||
          isWhitespace(beforeSlash) ||
          beforeSlash === '"' ||
          beforeSlash === "'" ||
          gtPos - 1 === i + 1 + tagName.length);

      const isVoid = VOID_TAGS.has(tagName) || isSelfClosingSlash;
      const insertPos = isSelfClosingSlash ? gtPos - 1 : gtPos;

      const record = {
        insertPos,
        tagName,
        startLine,
        endLine: startLine,
        alreadyAnnotated,
      };
      annotations.push(record);

      if (!isVoid) {
        openStack.push(record);
      }

      i = j;

      // For <script> and <style>, skip raw text content until matching </tagName>
      if (!isVoid && RAW_TEXT_TAGS.has(tagName)) {
        const closeNeedle = `</${tagName}`;
        const lowerHtml = html.toLowerCase();
        let searchFrom = i;
        while (searchFrom < len) {
          const found = lowerHtml.indexOf(closeNeedle, searchFrom);
          if (found === -1) {
            for (let k = i; k < len; k += 1) {
              if (html[k] === '\n') line += 1;
            }
            i = len;
            break;
          }
          const afterName = found + closeNeedle.length;
          const nextCh = afterName < len ? html[afterName] : '';
          if (nextCh === '>' || isWhitespace(nextCh)) {
            for (let k = i; k < found; k += 1) {
              if (html[k] === '\n') line += 1;
            }
            const closeTagLine = line;
            let endGt = afterName;
            while (endGt < len) {
              if (html[endGt] === '\n') line += 1;
              if (html[endGt] === '>') {
                endGt += 1;
                break;
              }
              endGt += 1;
            }
            for (let k = openStack.length - 1; k >= 0; k -= 1) {
              if (openStack[k].tagName === tagName) {
                while (openStack.length - 1 >= k) {
                  const popped = openStack.pop();
                  popped.endLine = closeTagLine;
                }
                break;
              }
            }
            i = endGt;
            break;
          }
          searchFrom = afterName;
        }
      }

      continue;
    }

    i += 1;
  }

  if (annotations.length === 0) return html;

  let out = '';
  let cursor = 0;
  for (const ann of annotations) {
    out += html.slice(cursor, ann.insertPos);
    if (!ann.alreadyAnnotated) {
      out += ` data-ag-line="${ann.startLine}" data-ag-end-line="${ann.endLine}"`;
    }
    cursor = ann.insertPos;
  }
  out += html.slice(cursor);
  return out;
}

function buildPickerScript(filePath) {
  const serializedPath = JSON.stringify(String(filePath || ''));
  return `<script data-devflow-picker="true">
(function() {
  if (window.__devflowPickerInit) return;
  window.__devflowPickerInit = true;
  var FILE_PATH = ${serializedPath};
  var enabled = false;
  var overlay = null;
  var tooltip = null;
  var currentTarget = null;

  function ensureOverlay() {
    if (overlay && tooltip) return;
    var root = document.getElementById('__devflow_picker_root__');
    if (!root) {
      root = document.createElement('div');
      root.id = '__devflow_picker_root__';
      root.setAttribute('data-devflow-internal', 'true');
      root.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483645;';
      (document.body || document.documentElement).appendChild(root);
    }
    overlay = document.createElement('div');
    overlay.setAttribute('data-devflow-internal', 'true');
    overlay.style.cssText = 'position:fixed;display:none;pointer-events:none;border:2px solid #2563eb;background:rgba(37,99,235,0.14);border-radius:3px;box-sizing:border-box;z-index:2147483646;transition:all 40ms ease-out;';
    tooltip = document.createElement('div');
    tooltip.setAttribute('data-devflow-internal', 'true');
    tooltip.style.cssText = 'position:fixed;display:none;pointer-events:none;background:#0f172a;color:#f8fafc;font:600 11px/1.35 ui-monospace,SFMono-Regular,Menlo,monospace;padding:3px 7px;border-radius:4px;box-shadow:0 4px 12px rgba(0,0,0,0.35);white-space:nowrap;max-width:340px;overflow:hidden;text-overflow:ellipsis;z-index:2147483647;';
    root.appendChild(overlay);
    root.appendChild(tooltip);
  }

  function hideOverlay() {
    currentTarget = null;
    if (overlay) overlay.style.display = 'none';
    if (tooltip) tooltip.style.display = 'none';
  }

  function setEnabled(next) {
    enabled = Boolean(next);
    if (document.documentElement) {
      document.documentElement.style.cursor = enabled ? 'crosshair' : '';
    }
    if (!enabled) {
      hideOverlay();
    } else {
      ensureOverlay();
    }
  }

  function isInternal(el) {
    return Boolean(el && el.closest && el.closest('[data-devflow-internal="true"]'));
  }

  function buildTagLabel(el) {
    var tag = el.tagName ? el.tagName.toLowerCase() : 'element';
    var id = el.id ? '#' + el.id : '';
    var clsList = typeof el.className === 'string'
      ? el.className.trim().split(/\\s+/).filter(Boolean).slice(0, 2)
      : [];
    var cls = clsList.length ? '.' + clsList.join('.') : '';
    return '<' + tag + id + cls + '>';
  }

  function buildSelector(el) {
    var parts = [];
    var cur = el;
    while (cur && cur.nodeType === 1 && parts.length < 4) {
      var tag = cur.tagName.toLowerCase();
      if (cur.id) {
        parts.unshift(tag + '#' + cur.id);
        break;
      }
      var clsList = typeof cur.className === 'string'
        ? cur.className.trim().split(/\\s+/).filter(Boolean).slice(0, 2)
        : [];
      var seg = tag + (clsList.length ? '.' + clsList.join('.') : '');
      var parent = cur.parentElement;
      if (parent && !clsList.length && tag !== 'html' && tag !== 'body') {
        var siblings = Array.prototype.filter.call(parent.children, function(c) {
          return c.tagName === cur.tagName;
        });
        if (siblings.length > 1) {
          seg += ':nth-of-type(' + (siblings.indexOf(cur) + 1) + ')';
        }
      }
      parts.unshift(seg);
      if (tag === 'body') break;
      cur = parent;
    }
    return parts.join(' > ');
  }

  function collectMetadata(el, append) {
    var startLine = Number(el.getAttribute('data-ag-line')) || 1;
    var endLine = Number(el.getAttribute('data-ag-end-line')) || startLine;
    var tagName = el.tagName ? el.tagName.toLowerCase() : 'element';
    var id = el.id || null;
    var classes = typeof el.className === 'string'
      ? el.className.trim().split(/\\s+/).filter(Boolean)
      : [];
    var textRaw = (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim();
    var textPreview = textRaw.length > 80 ? textRaw.slice(0, 77) + '...' : textRaw;
    var attrNames = ['role', 'aria-label', 'name', 'type', 'href', 'src', 'placeholder'];
    var attributes = {};
    for (var k = 0; k < attrNames.length; k += 1) {
      var val = el.getAttribute(attrNames[k]);
      if (val) attributes[attrNames[k]] = val.length > 60 ? val.slice(0, 57) + '...' : val;
    }
    var styleKeys = ['display','position','flex-direction','justify-content','align-items','gap','padding','margin','color','background-color','font-family','font-size','font-weight','line-height','text-align','border-radius','border','opacity'];
    var computedStyles = {};
    try {
      var cs = window.getComputedStyle(el);
      for (var s = 0; s < styleKeys.length; s += 1) {
        var sv = cs.getPropertyValue(styleKeys[s]);
        if (sv) computedStyles[styleKeys[s]] = sv;
      }
    } catch (e) {}
    var rect = el.getBoundingClientRect();
    var boundingBox = { width: Math.round(rect.width), height: Math.round(rect.height) };
    var clone = el.cloneNode(false);
    if (clone && clone.removeAttribute) {
      clone.removeAttribute('data-ag-line');
      clone.removeAttribute('data-ag-end-line');
    }
    var outerSnippet = (clone && clone.outerHTML ? clone.outerHTML : '<' + tagName + '>').replace(/\\s+/g, ' ').trim();
    if (outerSnippet.length > 120) outerSnippet = outerSnippet.slice(0, 117) + '...';
    return {
      kind: 'html',
      filePath: FILE_PATH,
      startLine: startLine,
      endLine: endLine,
      tagName: tagName,
      id: id,
      classes: classes,
      selector: buildSelector(el),
      textPreview: textPreview,
      attributes: attributes,
      outerSnippet: outerSnippet,
      computedStyles: computedStyles,
      boundingBox: boundingBox,
      append: Boolean(append)
    };
  }

  function updateHighlight(target) {
    if (!enabled) return;
    var el = target && target.closest ? target.closest('[data-ag-line]') : null;
    if (!el || isInternal(el)) {
      hideOverlay();
      return;
    }
    ensureOverlay();
    currentTarget = el;
    var rect = el.getBoundingClientRect();
    overlay.style.display = 'block';
    overlay.style.left = Math.max(0, rect.left) + 'px';
    overlay.style.top = Math.max(0, rect.top) + 'px';
    overlay.style.width = Math.max(2, rect.width) + 'px';
    overlay.style.height = Math.max(2, rect.height) + 'px';

    var startLine = Number(el.getAttribute('data-ag-line')) || 1;
    var endLine = Number(el.getAttribute('data-ag-end-line')) || startLine;
    var lineLabel = endLine > startLine ? 'L' + startLine + '-L' + endLine : 'L' + startLine;
    tooltip.textContent = buildTagLabel(el) + ' · ' + lineLabel;
    tooltip.style.display = 'block';
    var tipTop = rect.top > 28 ? rect.top - 24 : Math.min(window.innerHeight - 24, rect.bottom + 4);
    var tipLeft = Math.max(4, Math.min(window.innerWidth - 220, rect.left));
    tooltip.style.top = tipTop + 'px';
    tooltip.style.left = tipLeft + 'px';
  }

  var findStyleInjected = false;

  function ensureFindStyle() {
    if (findStyleInjected) return;
    findStyleInjected = true;
    var style = document.createElement('style');
    style.setAttribute('data-devflow-internal', 'true');
    style.textContent =
      'mark[data-devflow-find="true"]{background:#fef08a;color:#111827;border-radius:2px;padding:0;}' +
      'mark[data-devflow-find="true"][data-devflow-find-active="true"]{background:#f97316;color:#ffffff;outline:1px solid #ea580c;}';
    (document.head || document.documentElement).appendChild(style);
  }

  function clearFindHighlights() {
    var marks = document.querySelectorAll('mark[data-devflow-find="true"]');
    if (!marks.length) return;
    var parents = [];
    for (var m = 0; m < marks.length; m += 1) {
      var mark = marks[m];
      var parent = mark.parentNode;
      if (!parent) continue;
      if (parents.indexOf(parent) === -1) parents.push(parent);
      parent.replaceChild(document.createTextNode(mark.textContent || ''), mark);
    }
    for (var p = 0; p < parents.length; p += 1) {
      parents[p].normalize();
    }
  }

  function isFindExcludedElement(el) {
    if (!el) return true;
    if (isInternal(el)) return true;
    var tag = el.tagName ? el.tagName.toUpperCase() : '';
    return (
      tag === 'SCRIPT' ||
      tag === 'STYLE' ||
      tag === 'NOSCRIPT' ||
      tag === 'TEXTAREA' ||
      tag === 'TITLE'
    );
  }

  function applyFind(rawQuery, caseSensitive, activeIndex) {
    clearFindHighlights();
    var query = typeof rawQuery === 'string' ? rawQuery : '';
    if (!query) {
      window.parent.postMessage({ type: 'devflow-find-result', total: 0, activeIndex: -1 }, '*');
      return;
    }
    ensureFindStyle();
    var root = document.body || document.documentElement;
    if (!root) {
      window.parent.postMessage({ type: 'devflow-find-result', total: 0, activeIndex: -1 }, '*');
      return;
    }

    var needle = caseSensitive ? query : query.toLowerCase();
    var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
    var textNodes = [];
    var node;
    while ((node = walker.nextNode())) {
      var parentEl = node.parentElement;
      if (!parentEl || isFindExcludedElement(parentEl)) continue;
      if (!node.nodeValue) continue;
      var hay = caseSensitive ? node.nodeValue : node.nodeValue.toLowerCase();
      if (hay.indexOf(needle) !== -1) {
        textNodes.push(node);
      }
    }

    var marks = [];
    for (var t = 0; t < textNodes.length; t += 1) {
      var txtNode = textNodes[t];
      var text = txtNode.nodeValue || '';
      var hayText = caseSensitive ? text : text.toLowerCase();
      var frag = document.createDocumentFragment();
      var cursor = 0;
      var idx = hayText.indexOf(needle, cursor);
      while (idx !== -1) {
        if (idx > cursor) {
          frag.appendChild(document.createTextNode(text.slice(cursor, idx)));
        }
        var markEl = document.createElement('mark');
        markEl.setAttribute('data-devflow-find', 'true');
        markEl.textContent = text.slice(idx, idx + query.length);
        frag.appendChild(markEl);
        marks.push(markEl);
        cursor = idx + query.length;
        idx = hayText.indexOf(needle, cursor);
      }
      if (cursor < text.length) {
        frag.appendChild(document.createTextNode(text.slice(cursor)));
      }
      if (txtNode.parentNode) {
        txtNode.parentNode.replaceChild(frag, txtNode);
      }
    }

    var resolvedIndex = -1;
    if (marks.length > 0) {
      var rawIdx = Number(activeIndex) || 0;
      resolvedIndex = ((rawIdx % marks.length) + marks.length) % marks.length;
      var activeMark = marks[resolvedIndex];
      activeMark.setAttribute('data-devflow-find-active', 'true');
      try {
        activeMark.scrollIntoView({ block: 'center', behavior: 'smooth' });
      } catch {
        activeMark.scrollIntoView();
      }
    }
    window.parent.postMessage(
      { type: 'devflow-find-result', total: marks.length, activeIndex: resolvedIndex },
      '*'
    );
  }

  window.addEventListener('message', function(ev) {
    if (!ev.data || typeof ev.data !== 'object') return;
    if (ev.data.type === 'devflow-picker-toggle') {
      setEnabled(Boolean(ev.data.enabled));
    } else if (ev.data.type === 'devflow-find') {
      applyFind(ev.data.query || '', Boolean(ev.data.caseSensitive), Number(ev.data.activeIndex) || 0);
    } else if (ev.data.type === 'devflow-find-clear') {
      clearFindHighlights();
    }
  });

  document.addEventListener('mousemove', function(ev) {
    if (!enabled) return;
    updateHighlight(ev.target);
  }, true);

  document.addEventListener('scroll', function() {
    if (enabled && currentTarget) updateHighlight(currentTarget);
  }, true);

  document.addEventListener('click', function(ev) {
    if (!enabled) return;
    ev.preventDefault();
    ev.stopPropagation();
    ev.stopImmediatePropagation();
    var target = ev.target && ev.target.closest ? ev.target.closest('[data-ag-line]') : null;
    if (!target || isInternal(target)) return;
    var payload = collectMetadata(target, ev.shiftKey);
    window.parent.postMessage({ type: 'devflow-component-picked', payload: payload }, '*');
  }, true);

  document.addEventListener('auxclick', function(ev) {
    if (!enabled) return;
    ev.preventDefault();
    ev.stopPropagation();
    ev.stopImmediatePropagation();
  }, true);

  document.addEventListener('keydown', function(ev) {
    if ((ev.metaKey || ev.ctrlKey) && !ev.altKey && ev.key && ev.key.toLowerCase() === 'f') {
      ev.preventDefault();
      ev.stopPropagation();
      window.parent.postMessage({ type: 'devflow-find-open' }, '*');
      return;
    }
    if (enabled && ev.key === 'Escape') {
      ev.preventDefault();
      setEnabled(false);
      window.parent.postMessage({ type: 'devflow-picker-escaped' }, '*');
    }
  }, true);

  function notifyReady() {
    window.parent.postMessage({ type: 'devflow-preview-ready' }, '*');
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', notifyReady);
  } else {
    notifyReady();
  }
})();
</script>`;
}

const PREVIEW_BOOT_SCRIPT =
  '<script data-devflow-boot="true">(function(){try{window.parent.postMessage({type:"devflow-preview-boot"},"*");}catch(e){}})();</script>';

/**
 * Annotate HTML with source line numbers and inject a <base> tag, an early boot signal,
 * and the interactive Component Picker script for sidecar iframe previews.
 */
export function buildHtmlPreviewDocument(html, { filePath = '', baseHref = '' } = {}) {
  let doc = annotateHtmlWithLineNumbers(html);
  const baseTag = baseHref ? `<base href="${escapeHtmlAttr(baseHref)}" />` : '';
  const headInjection = [baseTag, PREVIEW_BOOT_SCRIPT].filter(Boolean).join('\n');

  if (/<head\b[^>]*>/i.test(doc)) {
    doc = doc.replace(/<head\b[^>]*>/i, (m) => `${m}\n${headInjection}`);
  } else if (/<html\b[^>]*>/i.test(doc)) {
    doc = doc.replace(/<html\b[^>]*>/i, (m) => `${m}\n<head>\n${headInjection}\n</head>`);
  } else {
    doc = `${headInjection}\n${doc}`;
  }

  const pickerScript = buildPickerScript(filePath);
  const lower = doc.toLowerCase();
  const bodyCloseIdx = lower.lastIndexOf('</body>');
  if (bodyCloseIdx !== -1) {
    doc = `${doc.slice(0, bodyCloseIdx)}${pickerScript}\n${doc.slice(bodyCloseIdx)}`;
  } else {
    const htmlCloseIdx = lower.lastIndexOf('</html>');
    if (htmlCloseIdx !== -1) {
      doc = `${doc.slice(0, htmlCloseIdx)}${pickerScript}\n${doc.slice(htmlCloseIdx)}`;
    } else {
      doc = `${doc}\n${pickerScript}`;
    }
  }

  return doc;
}

export const BLOCKED_HTML_PREVIEW_TAGS = new Set([
  'script',
  'iframe',
  'frame',
  'frameset',
  'object',
  'embed',
  'applet',
  'base',
  'meta',
  'link',
  'portal',
  'style',
  'handler',
  'listener',
]);

export const HTML_PREVIEW_URI_ATTRS = new Set([
  'href',
  'xlink:href',
  'src',
  'srcset',
  'action',
  'formaction',
  'poster',
  'data',
]);

const UNSAFE_HTML_SCHEME_RE = /^(?:javascript|vbscript):/i;
const UNSAFE_HTML_DATA_RE =
  /^data:(?:text\/html|application\/xhtml\+xml|image\/svg\+xml|text\/xml|application\/xml|(?:text|application)\/javascript)/i;
const RULE_LIST_AT_RULES = /^@(?:media|supports|layer|container|scope|starting-style)\b/i;
const SAFE_HTML_RASTER_DATA_URI_RE =
  /^data:image\/(?:png|jpeg|jpg|gif|webp);base64,[a-z0-9+/=\s]+$/i;
const CSS_SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i;
const HTML_CSS_URL_RE = /url\s*\((\s*(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')\s*|[^)]*)\)/gi;

function decodeCssHtmlEntities(raw) {
  if (!raw?.includes('&')) return raw;
  return raw
    .replace(/&#x([0-9a-f]+);?/gi, (_m, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : '';
    })
    .replace(/&#(\d+);?/g, (_m, dec) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : '';
    })
    .replace(/&colon;/gi, ':')
    .replace(/&tab;/gi, '\t')
    .replace(/&newline;/gi, '\n')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&');
}

export function isUnsafeHtmlPreviewUri(rawValue) {
  const decoded = decodeCssHtmlEntities(String(rawValue ?? ''));
  let compact = '';
  for (let i = 0; i < decoded.length; i += 1) {
    const code = decoded.charCodeAt(i);
    if (code > 32 && code !== 127) {
      compact += decoded[i];
    }
  }
  if (!compact) return false;
  return UNSAFE_HTML_SCHEME_RE.test(compact) || UNSAFE_HTML_DATA_RE.test(compact);
}

export function isBlockedHtmlPreviewElement(tagName, attributes = []) {
  const tag = String(tagName || '').toLowerCase();
  const colonIdx = tag.indexOf(':');
  const localTag = colonIdx === -1 ? tag : tag.slice(colonIdx + 1);
  if (BLOCKED_HTML_PREVIEW_TAGS.has(tag) || BLOCKED_HTML_PREVIEW_TAGS.has(localTag)) {
    return true;
  }
  if (SMIL_TAGS.has(localTag) && attributes) {
    for (const attr of attributes) {
      const name = String(attr?.name || '').toLowerCase();
      const attrColonIdx = name.indexOf(':');
      const localAttr = attrColonIdx === -1 ? name : name.slice(attrColonIdx + 1);
      if (localAttr === 'attributename' && isDangerousSmilAttributeName(attr?.value ?? '')) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Intercept `click` and `auxclick` events on links inside Shadow DOM previews so
 * untrusted documents cannot navigate away or open tabs via middle-click.
 */
export function handlePreviewAnchorInteraction(ev, container, options = {}) {
  const eventType = options.eventType || ev?.type || 'click';
  const pickerEnabled = Boolean(options.pickerEnabled);
  const target = ev?.target;
  const anchor = target && typeof target.closest === 'function' ? target.closest('a, area') : null;
  const insideContainer = Boolean(
    anchor && container && typeof container.contains === 'function' && container.contains(anchor),
  );

  if (eventType === 'auxclick') {
    if (pickerEnabled || insideContainer) {
      ev?.preventDefault?.();
      if (pickerEnabled) {
        ev?.stopPropagation?.();
      }
      return true;
    }
    return false;
  }

  if (pickerEnabled || !insideContainer) return false;

  const rawHref = anchor.getAttribute?.('href') ?? anchor.getAttribute?.('xlink:href');
  if (rawHref === null || rawHref === undefined) return false;

  ev?.preventDefault?.();
  const href = String(rawHref).trim();
  if (href.startsWith('#') && href.length > 1) {
    let targetId = href.slice(1);
    try {
      targetId = decodeURIComponent(targetId);
    } catch {
      // Keep raw fragment id when percent-encoding is malformed
    }
    options.onScrollToId?.(targetId);
  }
  return true;
}

function isIdentChar(ch) {
  if (!ch) return false;
  return (
    (ch >= 'a' && ch <= 'z') ||
    (ch >= 'A' && ch <= 'Z') ||
    (ch >= '0' && ch <= '9') ||
    ch === '-' ||
    ch === '_'
  );
}

function isSelectorPrefixChar(ch) {
  if (!ch) return false;
  return ch === '.' || ch === '#' || ch === ':' || isIdentChar(ch);
}

function scopeSelectorChunk(selector) {
  const len = selector.length;
  let out = '';
  let i = 0;
  let inAttrBracket = 0;

  while (i < len) {
    const ch = selector[i];

    // Preserve comments verbatim
    if (ch === '/' && selector[i + 1] === '*') {
      const end = selector.indexOf('*/', i + 2);
      const stop = end === -1 ? len : end + 2;
      out += selector.slice(i, stop);
      i = stop;
      continue;
    }

    // Preserve quoted strings verbatim
    if (ch === '"' || ch === "'") {
      const quote = ch;
      let j = i + 1;
      while (j < len) {
        if (selector[j] === '\\') {
          j += 2;
          continue;
        }
        if (selector[j] === quote) {
          j += 1;
          break;
        }
        j += 1;
      }
      out += selector.slice(i, j);
      i = j;
      continue;
    }

    // Track attribute selectors [...] so attribute names/values aren't rewritten
    if (ch === '[') {
      inAttrBracket += 1;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === ']' && inAttrBracket > 0) {
      inAttrBracket -= 1;
      out += ch;
      i += 1;
      continue;
    }

    if (inAttrBracket === 0) {
      // :root -> :host
      if (ch === ':' && selector.slice(i, i + 5).toLowerCase() === ':root') {
        const after = selector[i + 5];
        if (!isIdentChar(after)) {
          out += ':host';
          i += 5;
          continue;
        }
      }

      const prev = i > 0 ? selector[i - 1] : '';
      if (!isSelectorPrefixChar(prev)) {
        const lower4 = selector.slice(i, i + 4).toLowerCase();
        if (lower4 === 'html' && !isIdentChar(selector[i + 4])) {
          out += '#__devflow_html_root__';
          i += 4;
          continue;
        }
        if (lower4 === 'body' && !isIdentChar(selector[i + 4])) {
          out += '#__devflow_html_body__';
          i += 4;
          continue;
        }
      }
    }

    out += ch;
    i += 1;
  }

  return out;
}

function isAllowedCssUrl(rawInner, keepRelativeUrls) {
  const cleaned = decodeCssHtmlEntities(String(rawInner ?? ''))
    .trim()
    .replace(/^['"]|['"]$/g, '')
    .trim();
  if (!cleaned) return false;
  let compact = '';
  for (let i = 0; i < cleaned.length; i += 1) {
    const code = cleaned.charCodeAt(i);
    if (code > 32 && code !== 127) {
      compact += cleaned[i];
    }
  }
  if (!compact) return false;
  if (compact.startsWith('#')) return true;
  if (SAFE_HTML_RASTER_DATA_URI_RE.test(compact)) return true;
  if (!keepRelativeUrls) return false;
  if (compact.startsWith('//')) return false;
  if (CSS_SCHEME_RE.test(compact)) return false;
  return true;
}

function sanitizeCssDeclarationChunk(chunk, keepRelativeUrls) {
  if (!chunk) return '';
  let out = String(chunk);
  out = out.replace(/@import\b[^;{}]*(?:;|$)/gi, '');
  out = out.replace(/expression\s*\(/gi, 'blocked(');
  out = out.replace(/-moz-binding\s*:/gi, 'blocked:');
  out = out.replace(/(?:java|vb)script\s*:/gi, 'blocked:');
  out = out.replace(HTML_CSS_URL_RE, (full, inner) => {
    return isAllowedCssUrl(inner, keepRelativeUrls) ? full : 'none';
  });
  return out;
}

/**
 * Sanitize CSS for Shadow DOM inline HTML previews and scope top-level document
 * selectors (`:root` -> `:host`, `html` -> `#__devflow_html_root__`, `body` -> `#__devflow_html_body__`)
 * strictly in selector positions.
 */
export function sanitizeAndScopeHtmlCss(cssText, { keepRelativeUrls = false } = {}) {
  if (!cssText) return '';
  const src = stripCssComments(String(cssText));
  const len = src.length;
  const blockStack = []; // 'rule-list' | 'skip'
  let out = '';
  let segStart = 0;
  let i = 0;

  const isInRuleList = () => {
    if (blockStack.length === 0) return true;
    return blockStack[blockStack.length - 1] === 'rule-list';
  };

  while (i < len) {
    const ch = src[i];

    // Skip CSS comments without interpreting braces/semicolons inside them
    if (ch === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      i = end === -1 ? len : end + 2;
      continue;
    }

    // Skip quoted strings
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i += 1;
      while (i < len) {
        if (src[i] === '\\') {
          i += 2;
          continue;
        }
        if (src[i] === quote) {
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }

    if (ch === ';') {
      if (isInRuleList()) {
        const statement = src.slice(segStart, i + 1);
        const trimmed = statement.replace(/^\s*(?:\/\*[\s\S]*?\*\/\s*)*/, '');
        if (!/^@import\b/i.test(trimmed)) {
          out += sanitizeCssDeclarationChunk(statement, keepRelativeUrls);
        }
        segStart = i + 1;
      }
      i += 1;
      continue;
    }

    if (ch === '{') {
      if (isInRuleList()) {
        const prelude = src.slice(segStart, i);
        const trimmed = prelude.replace(/^\s*(?:\/\*[\s\S]*?\*\/\s*)*/, '');
        if (trimmed.startsWith('@')) {
          out += `${sanitizeCssDeclarationChunk(prelude, keepRelativeUrls)}{`;
          blockStack.push(RULE_LIST_AT_RULES.test(trimmed) ? 'rule-list' : 'skip');
        } else {
          out += `${scopeSelectorChunk(prelude)}{`;
          blockStack.push('skip');
        }
      } else {
        out += `${sanitizeCssDeclarationChunk(src.slice(segStart, i), keepRelativeUrls)}{`;
        blockStack.push('skip');
      }
      segStart = i + 1;
      i += 1;
      continue;
    }

    if (ch === '}') {
      const body = src.slice(segStart, i);
      if (isInRuleList()) {
        const trimmed = body.replace(/^\s*(?:\/\*[\s\S]*?\*\/\s*)*/, '');
        if (!/^@import\b/i.test(trimmed)) {
          out += sanitizeCssDeclarationChunk(body, keepRelativeUrls);
        }
      } else {
        out += sanitizeCssDeclarationChunk(body, keepRelativeUrls);
      }
      out += '}';
      if (blockStack.length > 0) blockStack.pop();
      segStart = i + 1;
      i += 1;
      continue;
    }

    i += 1;
  }

  if (segStart < len) {
    const tail = src.slice(segStart);
    if (isInRuleList()) {
      const trimmed = tail.replace(/^\s*(?:\/\*[\s\S]*?\*\/\s*)*/, '');
      if (!/^@import\b/i.test(trimmed)) {
        out += sanitizeCssDeclarationChunk(tail, keepRelativeUrls);
      }
    } else {
      out += sanitizeCssDeclarationChunk(tail, keepRelativeUrls);
    }
  }

  return out;
}

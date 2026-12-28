import { createHash } from 'node:crypto';
import { annotateSvgWithLineNumbers, sanitizeSvgMarkup } from './svg-sanitize.mjs';

export { annotateSvgWithLineNumbers, sanitizeSvgMarkup };

function buildSvgPickerScriptBody(filePath) {
  const serializedPath = JSON.stringify(String(filePath || ''));
  return `(function() {
  if (window.__devflowSvgInit) return;
  window.__devflowSvgInit = true;
  var FILE_PATH = ${serializedPath};
  var stage = document.getElementById('__devflow_svg_stage__');
  var viewport = document.getElementById('__devflow_svg_viewport__');
  var hoverBox = document.getElementById('__devflow_svg_hover__');
  var selectBox = document.getElementById('__devflow_svg_select__');
  var hoverTip = document.getElementById('__devflow_svg_tip__');

  var pickerEnabled = true;
  var zoomMode = 'fit';
  var bgMode = 'checker';
  var hoveredEl = null;
  var selectedEl = null;
  var downX = 0;
  var downY = 0;
  var svgIntrinsic = { width: 0, height: 0, viewBox: '' };

  function getSvgRoot() {
    return stage ? stage.querySelector('svg') : null;
  }

  function ensureSvgIntrinsic(svg) {
    if (!svg) return svgIntrinsic;
    var vbAttr = svg.getAttribute('viewBox') || '';
    var w = 0;
    var h = 0;
    if (svg.viewBox && svg.viewBox.baseVal && svg.viewBox.baseVal.width > 0 && svg.viewBox.baseVal.height > 0) {
      w = svg.viewBox.baseVal.width;
      h = svg.viewBox.baseVal.height;
    }
    if (!w || !h) {
      var rawW = parseFloat(svg.getAttribute('width') || '');
      var rawH = parseFloat(svg.getAttribute('height') || '');
      if (isFinite(rawW) && rawW > 0 && isFinite(rawH) && rawH > 0) {
        w = rawW;
        h = rawH;
        if (!vbAttr) {
          svg.setAttribute('viewBox', '0 0 ' + rawW + ' ' + rawH);
          vbAttr = svg.getAttribute('viewBox') || '';
        }
      }
    }
    if (!w || !h) {
      try {
        var box = svg.getBBox();
        if (box && box.width > 0 && box.height > 0) {
          w = box.width;
          h = box.height;
          if (!vbAttr) {
            svg.setAttribute('viewBox', box.x + ' ' + box.y + ' ' + box.width + ' ' + box.height);
            vbAttr = svg.getAttribute('viewBox') || '';
          }
        }
      } catch (e) {}
    }
    if (!w || !h) {
      w = 300;
      h = 150;
    }
    svgIntrinsic = { width: w, height: h, viewBox: vbAttr };
    return svgIntrinsic;
  }

  function applyBackground(bg) {
    bgMode = bg === 'light' || bg === 'dark' ? bg : 'checker';
    if (!viewport) return;
    viewport.className = 'bg-' + bgMode;
  }

  function applyZoom(nextZoom) {
    zoomMode = nextZoom;
    var svg = getSvgRoot();
    if (!svg || !viewport) return;
    var meta = ensureSvgIntrinsic(svg);
    if (zoomMode === 'fit') {
      var pad = 32;
      var availW = Math.max(80, viewport.clientWidth - pad);
      var availH = Math.max(80, viewport.clientHeight - pad);
      var scale = Math.min(availW / meta.width, availH / meta.height);
      if (!isFinite(scale) || scale <= 0) scale = 1;
      svg.style.width = Math.max(24, Math.round(meta.width * scale)) + 'px';
      svg.style.height = Math.max(24, Math.round(meta.height * scale)) + 'px';
    } else {
      var pct = Math.max(25, Math.min(800, Number(zoomMode) || 100));
      svg.style.width = Math.max(16, Math.round((meta.width * pct) / 100)) + 'px';
      svg.style.height = Math.max(16, Math.round((meta.height * pct) / 100)) + 'px';
    }
    syncOverlays();
  }

  function positionBox(box, el) {
    if (!box) return;
    if (!el || !el.isConnected) {
      box.style.display = 'none';
      return;
    }
    var rect = el.getBoundingClientRect();
    if (rect.width <= 0 && rect.height <= 0) {
      box.style.display = 'none';
      return;
    }
    box.style.display = 'block';
    box.style.left = Math.max(0, rect.left) + 'px';
    box.style.top = Math.max(0, rect.top) + 'px';
    box.style.width = Math.max(2, rect.width) + 'px';
    box.style.height = Math.max(2, rect.height) + 'px';
  }

  function buildTagLabel(el) {
    var tag = el.tagName || 'svg';
    var id = el.id ? '#' + el.id : '';
    var clsAttr = el.getAttribute ? (el.getAttribute('class') || '') : '';
    var clsList = clsAttr.trim() ? clsAttr.trim().split(/\\s+/).filter(Boolean).slice(0, 2) : [];
    var cls = clsList.length ? '.' + clsList.join('.') : '';
    return '<' + tag + id + cls + '>';
  }

  function syncOverlays() {
    if (pickerEnabled && hoveredEl) {
      positionBox(hoverBox, hoveredEl);
      if (hoverTip && hoveredEl.isConnected) {
        var rect = hoveredEl.getBoundingClientRect();
        var sLine = Number(hoveredEl.getAttribute('data-ag-line')) || 1;
        var eLine = Number(hoveredEl.getAttribute('data-ag-end-line')) || sLine;
        var lineLabel = eLine > sLine ? 'L' + sLine + '-L' + eLine : 'L' + sLine;
        hoverTip.textContent = buildTagLabel(hoveredEl) + ' · ' + lineLabel;
        hoverTip.style.display = 'block';
        var tipTop = rect.top > 28 ? rect.top - 24 : Math.min(window.innerHeight - 24, rect.bottom + 4);
        var tipLeft = Math.max(4, Math.min(window.innerWidth - 220, rect.left));
        hoverTip.style.top = tipTop + 'px';
        hoverTip.style.left = tipLeft + 'px';
      }
    } else {
      if (hoverBox) hoverBox.style.display = 'none';
      if (hoverTip) hoverTip.style.display = 'none';
    }
    positionBox(selectBox, selectedEl);
  }

  function setPickerEnabled(next) {
    pickerEnabled = Boolean(next);
    if (stage) {
      stage.classList.toggle('picker-active', pickerEnabled);
    }
    if (!pickerEnabled) {
      hoveredEl = null;
    }
    syncOverlays();
  }

  function getClasses(el) {
    var raw = el && el.getAttribute ? (el.getAttribute('class') || '') : '';
    return raw.trim() ? raw.trim().split(/\\s+/).filter(Boolean) : [];
  }

  function buildSelector(el) {
    var parts = [];
    var cur = el;
    while (cur && cur.nodeType === 1 && parts.length < 5) {
      if (cur === stage || cur === document.body || cur === document.documentElement) break;
      var tag = cur.tagName || 'element';
      if (cur.id) {
        parts.unshift(tag + '#' + cur.id);
        break;
      }
      var clsList = getClasses(cur).slice(0, 2);
      var seg = tag + (clsList.length ? '.' + clsList.join('.') : '');
      var parent = cur.parentElement;
      if (parent && parent !== stage && !clsList.length) {
        var siblings = Array.prototype.filter.call(parent.children, function(c) {
          return c.tagName === cur.tagName;
        });
        if (siblings.length > 1) {
          seg += ':nth-of-type(' + (siblings.indexOf(cur) + 1) + ')';
        }
      }
      parts.unshift(seg);
      if (tag.toLowerCase() === 'svg') break;
      cur = parent;
    }
    return parts.join(' > ');
  }

  function collectAncestors(el) {
    var chain = [];
    var cur = el;
    while (cur && cur.nodeType === 1 && cur !== stage && cur !== document.body) {
      if (cur.hasAttribute && cur.hasAttribute('data-ag-line')) {
        var sLine = Number(cur.getAttribute('data-ag-line')) || 1;
        var eLine = Number(cur.getAttribute('data-ag-end-line')) || sLine;
        chain.unshift({
          tagName: cur.tagName || 'element',
          id: cur.id || null,
          startLine: sLine,
          endLine: eLine,
          selector: buildSelector(cur)
        });
      }
      if (cur.tagName && cur.tagName.toLowerCase() === 'svg') break;
      cur = cur.parentElement;
    }
    return chain;
  }

  function collectMetadata(el, append) {
    var startLine = Number(el.getAttribute('data-ag-line')) || 1;
    var endLine = Number(el.getAttribute('data-ag-end-line')) || startLine;
    var tagName = el.tagName || 'svg';
    var id = el.id || null;
    var classes = getClasses(el);
    var textRaw = (el.textContent || '').replace(/\\s+/g, ' ').trim();
    var textPreview = tagName.toLowerCase() === 'svg'
      ? ''
      : (textRaw.length > 80 ? textRaw.slice(0, 77) + '...' : textRaw);
    var attrNames = [
      'viewBox', 'width', 'height', 'fill', 'stroke', 'stroke-width',
      'transform', 'd', 'cx', 'cy', 'r', 'rx', 'ry', 'x', 'y',
      'points', 'href', 'xlink:href', 'role', 'aria-label'
    ];
    var attributes = {};
    for (var k = 0; k < attrNames.length; k += 1) {
      var val = el.getAttribute(attrNames[k]);
      if (val) attributes[attrNames[k]] = val.length > 48 ? val.slice(0, 45) + '...' : val;
    }
    var styleKeys = ['fill','stroke','stroke-width','opacity','font-size','font-weight'];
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
    if (outerSnippet.length > 140) outerSnippet = outerSnippet.slice(0, 137) + '...';
    return {
      kind: 'svg',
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
      ancestors: collectAncestors(el),
      computedStyles: computedStyles,
      boundingBox: boundingBox,
      append: Boolean(append)
    };
  }

  function findTargetEl(node) {
    if (!node || !stage) return null;
    var el = node.closest ? node.closest('[data-ag-line]') : null;
    if (!el || !stage.contains(el)) return null;
    return el;
  }

  function pickElement(el, append) {
    if (!el) return;
    selectedEl = el;
    syncOverlays();
    window.parent.postMessage({ type: 'devflow-component-picked', payload: collectMetadata(el, append) }, '*');
  }

  if (stage) {
    stage.addEventListener('pointerdown', function(ev) {
      downX = ev.clientX;
      downY = ev.clientY;
    }, true);

    stage.addEventListener('mousemove', function(ev) {
      if (!pickerEnabled) return;
      hoveredEl = findTargetEl(ev.target);
      syncOverlays();
    }, true);

    stage.addEventListener('mouseleave', function() {
      hoveredEl = null;
      syncOverlays();
    });

    stage.addEventListener('click', function(ev) {
      var target = ev.target;
      var anchor = target && target.closest ? target.closest('a, area') : null;
      var insideAnchor = Boolean(anchor && stage.contains(anchor));
      if (!pickerEnabled) {
        if (insideAnchor) ev.preventDefault();
        return;
      }
      var dx = ev.clientX - downX;
      var dy = ev.clientY - downY;
      if (dx * dx + dy * dy > 64) {
        if (insideAnchor) ev.preventDefault();
        return;
      }
      var el = findTargetEl(ev.target);
      if (!el) {
        if (insideAnchor) ev.preventDefault();
        return;
      }
      ev.preventDefault();
      ev.stopPropagation();
      pickElement(el, ev.shiftKey);
    }, true);

    stage.addEventListener('auxclick', function(ev) {
      var target = ev.target;
      var anchor = target && target.closest ? target.closest('a, area') : null;
      if (pickerEnabled || (anchor && stage.contains(anchor))) {
        ev.preventDefault();
        if (pickerEnabled) ev.stopPropagation();
      }
    }, true);
  }

  if (viewport) {
    viewport.addEventListener('scroll', syncOverlays, { passive: true });
  }
  window.addEventListener('resize', function() {
    if (zoomMode === 'fit') applyZoom('fit');
    else syncOverlays();
  });

  window.addEventListener('message', function(ev) {
    if (!ev.data || typeof ev.data !== 'object') return;
    if (ev.data.type === 'devflow-picker-toggle') {
      setPickerEnabled(Boolean(ev.data.enabled));
    } else if (ev.data.type === 'devflow-svg-view') {
      if (ev.data.bg) applyBackground(ev.data.bg);
      if (ev.data.zoom !== undefined) applyZoom(ev.data.zoom);
    } else if (ev.data.type === 'devflow-svg-pick-ancestor' && selectedEl) {
      var chain = collectAncestors(selectedEl);
      var idx = Number(ev.data.index);
      if (isFinite(idx) && idx >= 0 && idx < chain.length) {
        var targetAnc = chain[idx];
        var cur = selectedEl;
        var stepsUp = chain.length - 1 - idx;
        for (var s = 0; s < stepsUp && cur; s += 1) cur = cur.parentElement;
        if (cur && Number(cur.getAttribute('data-ag-line')) === targetAnc.startLine) {
          pickElement(cur);
        }
      }
    }
  });

  document.addEventListener('keydown', function(ev) {
    if (pickerEnabled && ev.key === 'Escape') {
      ev.preventDefault();
      setPickerEnabled(false);
      window.parent.postMessage({ type: 'devflow-picker-escaped' }, '*');
    }
  }, true);

  function init() {
    var svg = getSvgRoot();
    var meta = ensureSvgIntrinsic(svg);
    applyBackground(bgMode);
    applyZoom('fit');
    setPickerEnabled(true);
    window.parent.postMessage({ type: 'devflow-preview-ready', svgMeta: meta }, '*');
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();`;
}

/**
 * Annotate SVG source with 1-based line numbers, strip active/unsafe XSS vectors,
 * wrap in a zoomable interactive viewer, and compute a strict SHA-256 CSP header + meta tag.
 */
export function buildSvgPreviewDocumentWithCsp(rawSvg, { filePath = '' } = {}) {
  const annotated = annotateSvgWithLineNumbers(rawSvg);
  const safeSvg = sanitizeSvgMarkup(annotated);
  const hasSvgRoot = /<svg\b/i.test(safeSvg);
  const stageMarkup = hasSvgRoot
    ? safeSvg
    : '<div style="font:12px/1.5 system-ui,sans-serif;color:#64748b;padding:16px;">표시할 SVG 요소가 없습니다.</div>';

  const scriptBody = buildSvgPickerScriptBody(filePath);
  const scriptHash = createHash('sha256').update(scriptBody, 'utf-8').digest('base64');
  const metaCsp = `default-src 'none'; style-src 'unsafe-inline'; img-src data:; script-src 'sha256-${scriptHash}';`;
  const headerCsp = `sandbox allow-scripts; ${metaCsp}`;

  const html = `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<meta http-equiv="Content-Security-Policy" content="${metaCsp}" />
<title>SVG Preview</title>
<style>
  *, *::before, *::after { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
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
    position: fixed;
    display: none;
    pointer-events: none;
    box-sizing: border-box;
  }
  #__devflow_svg_hover__ {
    border: 1.5px dashed #3b82f6;
    background: rgba(59, 130, 246, 0.12);
    border-radius: 2px;
    z-index: 2147483644;
  }
  #__devflow_svg_select__ {
    border: 2px solid #2563eb;
    background: rgba(37, 99, 235, 0.14);
    border-radius: 2px;
    z-index: 2147483645;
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
    z-index: 2147483647;
  }
</style>
</head>
<body>
<div id="__devflow_svg_viewport__" class="bg-checker">
  <div id="__devflow_svg_stage__" class="picker-active">${stageMarkup}</div>
</div>
<div id="__devflow_svg_hover__"></div>
<div id="__devflow_svg_select__"></div>
<div id="__devflow_svg_tip__"></div>
<script data-devflow-picker="true">${scriptBody}</script>
</body>
</html>`;

  return { html, csp: headerCsp };
}

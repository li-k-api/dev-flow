export interface ElementCaptureResult {
  ok: boolean;
  dataUrl?: string;
  reason?: 'sandbox_restricted' | 'too_large' | 'timeout' | 'invalid';
}

const DEFAULT_TIMEOUT_MS = 1500;
const DEFAULT_MAX_BYTES = 256 * 1024;
const MAX_CLONE_NODES = 120;

const INLINE_SNAPSHOT_STYLE_KEYS = [
  'display',
  'position',
  'flex-direction',
  'justify-content',
  'align-items',
  'gap',
  'padding',
  'margin',
  'width',
  'height',
  'color',
  'background-color',
  'font-family',
  'font-size',
  'font-weight',
  'line-height',
  'text-align',
  'border',
  'border-radius',
  'box-sizing',
  'opacity',
];

function estimateDataUrlBytes(dataUrl: string): number {
  const comma = dataUrl.indexOf(',');
  if (comma === -1) return 0;
  return Math.floor(((dataUrl.length - comma - 1) * 3) / 4);
}

function renderSvgMarkupToPng(
  svgMarkup: string,
  width: number,
  height: number,
  {
    maxWidth,
    maxHeight,
    maxBytes,
    timeoutMs,
  }: {
    maxWidth: number;
    maxHeight: number;
    maxBytes: number;
    timeoutMs: number;
  },
): Promise<ElementCaptureResult> {
  return new Promise((resolve) => {
    if (typeof Image === 'undefined' || typeof document === 'undefined') {
      resolve({ ok: false, reason: 'sandbox_restricted' });
      return;
    }

    const scale = Math.min(1, maxWidth / Math.max(1, width), maxHeight / Math.max(1, height));
    const targetW = Math.max(24, Math.min(maxWidth, Math.round(width * scale)));
    const targetH = Math.max(24, Math.min(maxHeight, Math.round(height * scale)));

    let settled = false;
    const finish = (result: ElementCaptureResult) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      resolve(result);
    };

    const timer = window.setTimeout(() => finish({ ok: false, reason: 'timeout' }), timeoutMs);

    try {
      const img = new Image();
      img.onload = () => {
        try {
          const canvas = document.createElement('canvas');
          canvas.width = targetW;
          canvas.height = targetH;
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            finish({ ok: false, reason: 'sandbox_restricted' });
            return;
          }
          ctx.drawImage(img, 0, 0, targetW, targetH);
          const dataUrl = canvas.toDataURL('image/png');
          if (!dataUrl.startsWith('data:image/png;base64,')) {
            finish({ ok: false, reason: 'sandbox_restricted' });
            return;
          }
          if (estimateDataUrlBytes(dataUrl) > maxBytes) {
            finish({ ok: false, reason: 'too_large' });
            return;
          }
          finish({ ok: true, dataUrl });
        } catch {
          // SecurityError / tainted canvas in sandboxed environments falls back safely.
          finish({ ok: false, reason: 'sandbox_restricted' });
        }
      };
      img.onerror = () => finish({ ok: false, reason: 'sandbox_restricted' });
      img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgMarkup)}`;
    } catch {
      finish({ ok: false, reason: 'sandbox_restricted' });
    }
  });
}

/**
 * Attempt to capture a cropped PNG preview around a selected SVG element.
 * Returns `{ ok: false, reason }` without throwing if blocked by sandbox or canvas limits.
 */
export async function captureSvgElementPreview(
  svgRoot: SVGSVGElement | null,
  targetEl: Element,
  options?: {
    bg?: 'checker' | 'light' | 'dark';
    maxWidth?: number;
    maxHeight?: number;
    maxBytes?: number;
    timeoutMs?: number;
  },
): Promise<ElementCaptureResult> {
  if (!svgRoot || typeof XMLSerializer === 'undefined') {
    return { ok: false, reason: 'sandbox_restricted' };
  }
  const maxWidth = options?.maxWidth ?? 480;
  const maxHeight = options?.maxHeight ?? 320;
  const maxBytes = options?.maxBytes ?? DEFAULT_MAX_BYTES;
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  try {
    const svgRect = svgRoot.getBoundingClientRect();
    const targetRect = targetEl.getBoundingClientRect();
    if (
      svgRect.width <= 0 ||
      svgRect.height <= 0 ||
      targetRect.width <= 0 ||
      targetRect.height <= 0
    ) {
      return { ok: false, reason: 'invalid' };
    }

    const vb = svgRoot.viewBox?.baseVal;
    const vbX = vb && vb.width > 0 ? vb.x : 0;
    const vbY = vb && vb.height > 0 ? vb.y : 0;
    const vbW = vb && vb.width > 0 ? vb.width : svgRect.width;
    const vbH = vb && vb.height > 0 ? vb.height : svgRect.height;

    const scaleX = vbW / svgRect.width;
    const scaleY = vbH / svgRect.height;
    const padPx = 12;
    const cropX = vbX + (targetRect.left - svgRect.left - padPx) * scaleX;
    const cropY = vbY + (targetRect.top - svgRect.top - padPx) * scaleY;
    const cropW = Math.max(8, (targetRect.width + padPx * 2) * scaleX);
    const cropH = Math.max(8, (targetRect.height + padPx * 2) * scaleY);

    const cloned = svgRoot.cloneNode(true) as SVGSVGElement;
    cloned.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    cloned.setAttribute('viewBox', `${cropX} ${cropY} ${cropW} ${cropH}`);
    cloned.setAttribute('width', String(Math.round(targetRect.width + padPx * 2)));
    cloned.setAttribute('height', String(Math.round(targetRect.height + padPx * 2)));
    if (options?.bg === 'dark') {
      cloned.style.background = '#111827';
    } else if (options?.bg === 'light') {
      cloned.style.background = '#ffffff';
    }
    const markup = new XMLSerializer().serializeToString(cloned);
    return await renderSvgMarkupToPng(
      markup,
      Math.round(targetRect.width + padPx * 2),
      Math.round(targetRect.height + padPx * 2),
      { maxWidth, maxHeight, maxBytes, timeoutMs },
    );
  } catch {
    return { ok: false, reason: 'sandbox_restricted' };
  }
}

function inlineComputedStyles(src: Element, dst: HTMLElement) {
  try {
    const cs = window.getComputedStyle(src);
    const decls: string[] = [];
    for (const key of INLINE_SNAPSHOT_STYLE_KEYS) {
      const val = cs.getPropertyValue(key);
      if (val) decls.push(`${key}:${val}`);
    }
    if (decls.length > 0) {
      dst.setAttribute('style', decls.join(';'));
    }
  } catch {
    // Ignore getComputedStyle errors
  }
}

/**
 * Best-effort PNG capture for a Shadow DOM HTML element via SVG `<foreignObject>`.
 * Falls back cleanly to `{ ok: false, reason: 'sandbox_restricted' }` whenever blocked.
 */
export async function captureHtmlElementPreview(
  targetEl: Element,
  options?: {
    maxWidth?: number;
    maxHeight?: number;
    maxBytes?: number;
    timeoutMs?: number;
  },
): Promise<ElementCaptureResult> {
  if (typeof XMLSerializer === 'undefined') {
    return { ok: false, reason: 'sandbox_restricted' };
  }
  const maxWidth = options?.maxWidth ?? 560;
  const maxHeight = options?.maxHeight ?? 360;
  const maxBytes = options?.maxBytes ?? DEFAULT_MAX_BYTES;
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  try {
    const rect = targetEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      return { ok: false, reason: 'invalid' };
    }
    const w = Math.max(24, Math.min(maxWidth, Math.ceil(rect.width)));
    const h = Math.max(24, Math.min(maxHeight, Math.ceil(rect.height)));

    const clonedRoot = targetEl.cloneNode(true) as HTMLElement;
    const srcNodes = [targetEl, ...Array.from(targetEl.querySelectorAll('*'))];
    const dstNodes = [clonedRoot, ...Array.from(clonedRoot.querySelectorAll('*'))];
    if (srcNodes.length > MAX_CLONE_NODES) {
      return { ok: false, reason: 'sandbox_restricted' };
    }
    for (let i = 0; i < Math.min(srcNodes.length, dstNodes.length); i += 1) {
      const dst = dstNodes[i];
      if (dst instanceof HTMLElement) {
        inlineComputedStyles(srcNodes[i], dst);
      }
      dst.removeAttribute?.('data-ag-line');
      dst.removeAttribute?.('data-ag-end-line');
    }
    clonedRoot.setAttribute('xmlns', 'http://www.w3.org/1999/xhtml');
    const bodyMarkup = new XMLSerializer().serializeToString(clonedRoot);
    const svgMarkup =
      `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">` +
      `<foreignObject x="0" y="0" width="100%" height="100%">${bodyMarkup}</foreignObject>` +
      `</svg>`;
    return await renderSvgMarkupToPng(svgMarkup, w, h, {
      maxWidth,
      maxHeight,
      maxBytes,
      timeoutMs,
    });
  } catch {
    return { ok: false, reason: 'sandbox_restricted' };
  }
}

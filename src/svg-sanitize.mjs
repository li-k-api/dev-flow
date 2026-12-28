const RAW_TEXT_TAGS = new Set(['script', 'style']);

export const BLOCKED_SVG_TAGS = new Set([
  'script',
  'foreignobject',
  'iframe',
  'object',
  'embed',
  'applet',
  'audio',
  'video',
  'meta',
  'base',
  'link',
  'handler',
  'listener',
]);

export const SMIL_TAGS = new Set(['set', 'animate', 'animatetransform', 'animatemotion']);

const URI_ATTRS = new Set([
  'href',
  'xlink:href',
  'src',
  'srcset',
  'action',
  'formaction',
  'data',
  'poster',
]);

const CSS_URL_RE = /url\s*\((\s*(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')\s*|[^)]*)\)/gi;

const SAFE_RASTER_DATA_URI_RE = /^data:image\/(?:png|jpeg|jpg|gif|webp);base64,[a-z0-9+/=\s]+$/i;

function isAsciiLetter(ch) {
  return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z');
}

function isTagNameChar(ch) {
  return isAsciiLetter(ch) || (ch >= '0' && ch <= '9') || ch === '-' || ch === ':' || ch === '_';
}

function isWhitespace(ch) {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f';
}

function countNewlines(text, from, to) {
  let count = 0;
  for (let i = from; i < to; i += 1) {
    if (text[i] === '\n') count += 1;
  }
  return count;
}

function findDoctypeEnd(src, startIdx) {
  const len = src.length;
  let quote = null;
  let bracketDepth = 0;
  let i = startIdx + 2;
  while (i < len) {
    const c = src[i];
    if (quote) {
      if (c === quote) quote = null;
    } else if (c === '"' || c === "'") {
      quote = c;
    } else if (c === '[') {
      bracketDepth += 1;
    } else if (c === ']' && bracketDepth > 0) {
      bracketDepth -= 1;
    } else if (c === '>' && bracketDepth === 0) {
      return i + 1;
    }
    i += 1;
  }
  return len;
}

function findProcessingInstructionEnd(src, startIdx) {
  const closeIdx = src.indexOf('?>', startIdx + 2);
  if (closeIdx !== -1) return closeIdx + 2;
  const gtIdx = src.indexOf('>', startIdx + 2);
  return gtIdx !== -1 ? gtIdx + 1 : src.length;
}

function localTagName(tagName) {
  const lower = tagName.toLowerCase();
  const colonIdx = lower.indexOf(':');
  return colonIdx === -1 ? lower : lower.slice(colonIdx + 1);
}

/**
 * Scan raw SVG/XML in a single pass and inject `data-ag-line` and `data-ag-end-line`
 * onto every element's opening tag using accurate 1-based source line numbers.
 */
export function annotateSvgWithLineNumbers(svg) {
  if (typeof svg !== 'string' || svg.length === 0) {
    return typeof svg === 'string' ? svg : '';
  }

  const len = svg.length;
  const annotations = [];
  const openStack = [];
  let line = 1;
  let i = 0;

  while (i < len) {
    const ch = svg[i];
    if (ch !== '<') {
      if (ch === '\n') line += 1;
      i += 1;
      continue;
    }

    // XML Comment <!-- ... -->
    if (svg.startsWith('<!--', i)) {
      const closeIdx = svg.indexOf('-->', i + 4);
      const end = closeIdx === -1 ? len : closeIdx + 3;
      line += countNewlines(svg, i, end);
      i = end;
      continue;
    }

    // CDATA <![CDATA[ ... ]]>
    if (svg.startsWith('<![CDATA[', i)) {
      const closeIdx = svg.indexOf(']]>', i + 9);
      const end = closeIdx === -1 ? len : closeIdx + 3;
      line += countNewlines(svg, i, end);
      i = end;
      continue;
    }

    // Declaration / DOCTYPE (<!...>)
    if (svg[i + 1] === '!') {
      const end = findDoctypeEnd(svg, i);
      line += countNewlines(svg, i, end);
      i = end;
      continue;
    }

    // Processing instruction (<?...?>)
    if (svg[i + 1] === '?') {
      const end = findProcessingInstructionEnd(svg, i);
      line += countNewlines(svg, i, end);
      i = end;
      continue;
    }

    // Closing tag </tagName ...>
    if (svg[i + 1] === '/') {
      const closeLine = line;
      let j = i + 2;
      while (j < len && isWhitespace(svg[j])) {
        if (svg[j] === '\n') line += 1;
        j += 1;
      }
      const nameStart = j;
      if (j < len && isAsciiLetter(svg[j])) {
        j += 1;
        while (j < len && isTagNameChar(svg[j])) j += 1;
        const closeTag = svg.slice(nameStart, j).toLowerCase();
        while (j < len) {
          if (svg[j] === '\n') line += 1;
          if (svg[j] === '>') {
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
    if (i + 1 < len && isAsciiLetter(svg[i + 1])) {
      const startLine = line;
      let j = i + 1;
      while (j < len && isTagNameChar(svg[j])) j += 1;
      const tagName = svg.slice(i + 1, j).toLowerCase();

      if (j < len && !isWhitespace(svg[j]) && svg[j] !== '/' && svg[j] !== '>') {
        i += 1;
        continue;
      }

      let quote = null;
      let gtPos = -1;
      let inAttrValue = false;
      let sawEq = false;

      while (j < len) {
        const c = svg[j];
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
          if (!sawEq) inAttrValue = false;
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

      const rawTagText = svg.slice(i, gtPos + 1);
      const alreadyAnnotated = /\bdata-ag-line\s*=/.test(rawTagText);
      const prevChar = gtPos > i + 1 ? svg[gtPos - 1] : '';
      const beforeSlash = gtPos > i + 2 ? svg[gtPos - 2] : '';
      const isSelfClosingSlash =
        prevChar === '/' &&
        (!inAttrValue ||
          isWhitespace(beforeSlash) ||
          beforeSlash === '"' ||
          beforeSlash === "'" ||
          gtPos - 1 === i + 1 + tagName.length);

      const insertPos = isSelfClosingSlash ? gtPos - 1 : gtPos;

      const record = {
        insertPos,
        tagName,
        startLine,
        endLine: isSelfClosingSlash ? line : startLine,
        alreadyAnnotated,
      };
      annotations.push(record);

      if (!isSelfClosingSlash) {
        openStack.push(record);
      }

      i = j;

      // Skip raw text inside <script> and <style> so nested "<" or ">" don't corrupt tags
      const localName = localTagName(tagName);
      if (!isSelfClosingSlash && RAW_TEXT_TAGS.has(localName)) {
        const closeNeedle = `</${tagName}`;
        const lowerSvg = svg.toLowerCase();
        let searchFrom = i;
        while (searchFrom < len) {
          const found = lowerSvg.indexOf(closeNeedle, searchFrom);
          if (found === -1) {
            line += countNewlines(svg, i, len);
            i = len;
            break;
          }
          const afterName = found + closeNeedle.length;
          const nextCh = afterName < len ? svg[afterName] : '';
          if (nextCh === '>' || isWhitespace(nextCh)) {
            line += countNewlines(svg, i, found);
            const closeTagLine = line;
            let endGt = afterName;
            while (endGt < len) {
              if (svg[endGt] === '\n') line += 1;
              if (svg[endGt] === '>') {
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

  if (annotations.length === 0) return svg;

  let out = '';
  let cursor = 0;
  for (const ann of annotations) {
    out += svg.slice(cursor, ann.insertPos);
    if (!ann.alreadyAnnotated) {
      out += ` data-ag-line="${ann.startLine}" data-ag-end-line="${ann.endLine}"`;
    }
    cursor = ann.insertPos;
  }
  out += svg.slice(cursor);
  return out;
}

function decodeHtmlEntities(raw) {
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

export function isSafeSvgUri(rawValue) {
  const decoded = decodeHtmlEntities(String(rawValue ?? ''));
  // Strip control characters and whitespace when checking the URI scheme.
  let compact = '';
  for (let i = 0; i < decoded.length; i += 1) {
    const code = decoded.charCodeAt(i);
    if (code > 32 && code !== 127) {
      compact += decoded[i];
    }
  }
  if (!compact) return false;
  if (compact.startsWith('#')) return true;
  if (SAFE_RASTER_DATA_URI_RE.test(compact)) return true;
  return false;
}

/**
 * Strip CSS comments (`/* ... *\/`) while preserving quoted string literals and
 * inserting a separating space whenever removal would fuse `/` and `*`.
 */
export function stripCssComments(cssText) {
  if (!cssText) return '';
  const src = String(cssText);
  if (!src.includes('/*')) return src;

  const len = src.length;
  let out = '';
  let i = 0;

  while (i < len) {
    const ch = src[i];

    // Preserve quoted strings verbatim
    if (ch === '"' || ch === "'") {
      const quote = ch;
      let j = i + 1;
      while (j < len) {
        if (src[j] === '\\') {
          j += 2;
          continue;
        }
        if (src[j] === quote) {
          j += 1;
          break;
        }
        j += 1;
      }
      out += src.slice(i, j);
      i = j;
      continue;
    }

    // Strip /* ... */ (including unclosed trailing comments)
    if (ch === '/' && src[i + 1] === '*') {
      const closeIdx = src.indexOf('*/', i + 2);
      const nextIdx = closeIdx === -1 ? len : closeIdx + 2;
      if (out.endsWith('/') && src[nextIdx] === '*') {
        out += ' ';
      }
      i = nextIdx;
      continue;
    }

    out += ch;
    i += 1;
  }

  return out;
}

export function sanitizeCssText(cssText) {
  if (!cssText) return '';
  let out = stripCssComments(cssText);
  // Strip @import rules (both terminated, multi-line, and trailing)
  out = out.replace(/@import\b[^;{}]*(?:;|$)/gi, '');
  // Neutralize legacy scriptable CSS constructs
  out = out.replace(/expression\s*\(/gi, 'blocked(');
  out = out.replace(/-moz-binding\s*:/gi, 'blocked:');
  out = out.replace(/(?:java|vb)script\s*:/gi, 'blocked:');
  // Only allow internal fragment url(#...) references in SVG styles
  out = out.replace(CSS_URL_RE, (full, inner) => {
    const cleaned = decodeHtmlEntities(inner)
      .trim()
      .replace(/^['"]|['"]$/g, '')
      .trim();
    if (cleaned.startsWith('#')) {
      return full;
    }
    return 'none';
  });
  return out;
}

function parseTagAttributes(attrSlice) {
  const attrs = [];
  const len = attrSlice.length;
  let i = 0;

  while (i < len) {
    while (i < len && (isWhitespace(attrSlice[i]) || attrSlice[i] === '/')) i += 1;
    if (i >= len) break;

    const nameStart = i;
    while (
      i < len &&
      !isWhitespace(attrSlice[i]) &&
      attrSlice[i] !== '=' &&
      attrSlice[i] !== '/' &&
      attrSlice[i] !== '>'
    ) {
      i += 1;
    }
    const name = attrSlice.slice(nameStart, i);
    if (!name) {
      i += 1;
      continue;
    }

    while (i < len && isWhitespace(attrSlice[i])) i += 1;
    let hasValue = false;
    let value = '';
    let quote = '"';

    if (i < len && attrSlice[i] === '=') {
      hasValue = true;
      i += 1;
      while (i < len && isWhitespace(attrSlice[i])) i += 1;
      if (i < len && (attrSlice[i] === '"' || attrSlice[i] === "'")) {
        quote = attrSlice[i];
        i += 1;
        const valStart = i;
        while (i < len && attrSlice[i] !== quote) i += 1;
        value = attrSlice.slice(valStart, i);
        if (i < len && attrSlice[i] === quote) i += 1;
      } else {
        const valStart = i;
        while (i < len && !isWhitespace(attrSlice[i]) && attrSlice[i] !== '>') i += 1;
        value = attrSlice.slice(valStart, i);
      }
    }

    attrs.push({ name, hasValue, value, quote });
  }

  return attrs;
}

function escapeAttrValue(value, quote) {
  const escaped = String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return quote === "'" ? escaped.replace(/'/g, '&#39;') : escaped.replace(/"/g, '&quot;');
}

export function isDangerousSmilAttributeName(value) {
  const decoded = decodeHtmlEntities(String(value ?? '')).toLowerCase();
  let compact = '';
  for (let i = 0; i < decoded.length; i += 1) {
    const code = decoded.charCodeAt(i);
    if (code > 32 && code !== 127) {
      compact += decoded[i];
    }
  }
  if (!compact) return false;
  const colonIdx = compact.indexOf(':');
  const local = colonIdx === -1 ? compact : compact.slice(colonIdx + 1);
  return Boolean(
    local && (local.startsWith('on') || URI_ATTRS.has(compact) || URI_ATTRS.has(local)),
  );
}

function findMatchingCloseTag(src, tagName, fromIdx) {
  const len = src.length;
  const closeNeedle = `</${tagName.toLowerCase()}`;
  const openNeedle = `<${tagName.toLowerCase()}`;
  const lower = src.toLowerCase();
  let depth = 1;
  let pos = fromIdx;

  while (pos < len) {
    const nextLt = lower.indexOf('<', pos);
    if (nextLt === -1) return len;

    if (lower.startsWith('<!--', nextLt)) {
      const end = lower.indexOf('-->', nextLt + 4);
      pos = end === -1 ? len : end + 3;
      continue;
    }
    if (lower.startsWith('<![cdata[', nextLt)) {
      const end = lower.indexOf(']]>', nextLt + 9);
      pos = end === -1 ? len : end + 3;
      continue;
    }
    if (lower.startsWith(closeNeedle, nextLt)) {
      const after = nextLt + closeNeedle.length;
      const ch = after < len ? lower[after] : '';
      if (ch === '>' || isWhitespace(ch)) {
        let gt = after;
        while (gt < len && lower[gt] !== '>') gt += 1;
        const end = gt < len ? gt + 1 : len;
        depth -= 1;
        if (depth === 0) return end;
        pos = end;
        continue;
      }
    } else if (lower.startsWith(openNeedle, nextLt)) {
      const after = nextLt + openNeedle.length;
      const ch = after < len ? lower[after] : '';
      if (ch === '>' || ch === '/' || isWhitespace(ch)) {
        let quote = null;
        let gt = after;
        while (gt < len) {
          const c = src[gt];
          if (quote) {
            if (c === quote) quote = null;
          } else if (c === '"' || c === "'") {
            quote = c;
          } else if (c === '>') {
            break;
          }
          gt += 1;
        }
        const selfClose = gt > after && src[gt - 1] === '/';
        if (!selfClose) depth += 1;
        pos = gt < len ? gt + 1 : len;
        continue;
      }
    }
    pos = nextLt + 1;
  }
  return len;
}

/**
 * Strip active content, external references, and unsafe SVG/XML constructs while
 * preserving safe vector shapes, gradients, internal `#id` references, and `data-ag-line` metadata.
 */
export function sanitizeSvgMarkup(svg) {
  if (typeof svg !== 'string' || svg.length === 0) {
    return typeof svg === 'string' ? svg : '';
  }

  const len = svg.length;
  let out = '';
  let i = 0;

  while (i < len) {
    const lt = svg.indexOf('<', i);
    if (lt === -1) {
      out += svg.slice(i);
      break;
    }
    out += svg.slice(i, lt);
    i = lt;

    // Keep comments stripped so hidden payloads aren't carried, or preserve? Stripping is safer & smaller.
    if (svg.startsWith('<!--', i)) {
      const closeIdx = svg.indexOf('-->', i + 4);
      i = closeIdx === -1 ? len : closeIdx + 3;
      continue;
    }

    // Preserve CDATA text safely escaped as text content
    if (svg.startsWith('<![CDATA[', i)) {
      const closeIdx = svg.indexOf(']]>', i + 9);
      const end = closeIdx === -1 ? len : closeIdx + 3;
      const body = svg.slice(i + 9, closeIdx === -1 ? len : closeIdx);
      out += body.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      i = end;
      continue;
    }

    // Strip DOCTYPE / entity declarations
    if (svg[i + 1] === '!') {
      i = findDoctypeEnd(svg, i);
      continue;
    }

    // Strip XML declarations and <?xml-stylesheet?> processing instructions
    if (svg[i + 1] === '?') {
      i = findProcessingInstructionEnd(svg, i);
      continue;
    }

    // Closing tag </tagName>
    if (svg[i + 1] === '/') {
      let j = i + 2;
      while (j < len && isWhitespace(svg[j])) j += 1;
      const nameStart = j;
      if (j < len && isAsciiLetter(svg[j])) {
        j += 1;
        while (j < len && isTagNameChar(svg[j])) j += 1;
        const rawTag = svg.slice(nameStart, j);
        while (j < len && svg[j] !== '>') j += 1;
        const end = j < len ? j + 1 : len;
        const local = localTagName(rawTag);
        if (!BLOCKED_SVG_TAGS.has(local)) {
          out += `</${rawTag}>`;
        }
        i = end;
        continue;
      }
      i += 1;
      continue;
    }

    // Opening tag <tagName ...>
    if (i + 1 < len && isAsciiLetter(svg[i + 1])) {
      let j = i + 1;
      while (j < len && isTagNameChar(svg[j])) j += 1;
      const rawTag = svg.slice(i + 1, j);
      if (j < len && !isWhitespace(svg[j]) && svg[j] !== '/' && svg[j] !== '>') {
        out += '<';
        i += 1;
        continue;
      }

      let quote = null;
      let gtPos = -1;
      let inAttrValue = false;
      let sawEq = false;
      while (j < len) {
        const c = svg[j];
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
          if (!sawEq) inAttrValue = false;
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
        i = len;
        break;
      }

      const prevChar = gtPos > i + 1 ? svg[gtPos - 1] : '';
      const beforeSlash = gtPos > i + 2 ? svg[gtPos - 2] : '';
      const isSelfClosing =
        prevChar === '/' &&
        (!inAttrValue ||
          isWhitespace(beforeSlash) ||
          beforeSlash === '"' ||
          beforeSlash === "'" ||
          gtPos - 1 === i + 1 + rawTag.length);

      const local = localTagName(rawTag);

      // Drop blocked elements completely (including subtree)
      if (BLOCKED_SVG_TAGS.has(local)) {
        i = isSelfClosing ? j : findMatchingCloseTag(svg, rawTag, j);
        continue;
      }

      const attrSlice = svg.slice(i + 1 + rawTag.length, isSelfClosing ? gtPos - 1 : gtPos);
      const attrs = parseTagAttributes(attrSlice);

      // Drop SMIL animation tags targeting href / src / on* handlers
      if (SMIL_TAGS.has(local)) {
        const attrNameTarget = attrs.find((a) => localTagName(a.name) === 'attributename');
        if (attrNameTarget && isDangerousSmilAttributeName(attrNameTarget.value)) {
          i = isSelfClosing ? j : findMatchingCloseTag(svg, rawTag, j);
          continue;
        }
      }

      const safeAttrs = [];
      for (const attr of attrs) {
        const attrLower = attr.name.toLowerCase();
        const attrLocal = localTagName(attrLower);
        if (attrLocal.startsWith('on')) continue;

        if (URI_ATTRS.has(attrLower) || URI_ATTRS.has(attrLocal)) {
          if (!isSafeSvgUri(attr.value)) continue;
        }

        if (attrLocal === 'style' && attr.hasValue) {
          const cleanStyle = sanitizeCssText(decodeHtmlEntities(attr.value));
          safeAttrs.push(
            `${attr.name}=${attr.quote}${escapeAttrValue(cleanStyle, attr.quote)}${attr.quote}`,
          );
          continue;
        }

        if (attr.hasValue) {
          safeAttrs.push(`${attr.name}=${attr.quote}${attr.value}${attr.quote}`);
        } else {
          safeAttrs.push(attr.name);
        }
      }

      const attrText = safeAttrs.length > 0 ? ` ${safeAttrs.join(' ')}` : '';
      out += isSelfClosing ? `<${rawTag}${attrText} />` : `<${rawTag}${attrText}>`;
      i = j;

      // Sanitize <style> body without allowing CSS @import or external url()
      if (!isSelfClosing && local === 'style') {
        const closeEnd = findMatchingCloseTag(svg, rawTag, i);
        const closeOpenIdx = svg.toLowerCase().lastIndexOf('</', closeEnd);
        const rawCss = svg.slice(i, closeOpenIdx >= i ? closeOpenIdx : closeEnd);
        out += sanitizeCssText(rawCss);
        if (closeOpenIdx >= i) {
          out += `</${rawTag}>`;
        }
        i = closeEnd;
      }

      continue;
    }

    out += '<';
    i += 1;
  }

  return out;
}

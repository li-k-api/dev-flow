export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isSafeLinkUrl(url) {
  const trimmed = String(url ?? '').trim();
  if (!trimmed) return false;
  if (
    trimmed.startsWith('#') ||
    trimmed.startsWith('/') ||
    trimmed.startsWith('./') ||
    trimmed.startsWith('../')
  ) {
    return true;
  }
  const lower = trimmed.toLowerCase();
  if (lower.startsWith('http://') || lower.startsWith('https://') || lower.startsWith('mailto:')) {
    return true;
  }
  // Reject any explicit scheme like javascript:, vbscript:, data:
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
    return false;
  }
  return true;
}

function splitHrefAndTitle(rawDest) {
  const trimmed = rawDest.trim();
  const titleMatch = trimmed.match(/^(\S+)(?:\s+(?:"([^"]*)"|'([^']*)'))?$/);
  if (!titleMatch) return { url: trimmed, title: '' };
  return {
    url: titleMatch[1],
    title: titleMatch[2] ?? titleMatch[3] ?? '',
  };
}

function renderInlineMarkdown(rawText, { resolveAssetUrl } = {}) {
  const codeSpans = [];
  let text = String(rawText ?? '');

  // Protect inline code spans first
  text = text.replace(/(`+)([^`]*?)\1/g, (_m, _ticks, code) => {
    const idx = codeSpans.length;
    codeSpans.push(`<code>${escapeHtml(code.trim())}</code>`);
    return `\u0000INLINE_${idx}\u0000`;
  });

  // Escape raw HTML in non-code text
  text = escapeHtml(text);

  // Images: ![alt](src "title")
  text = text.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_m, alt, dest) => {
    const { url, title } = splitHrefAndTitle(dest.replace(/&quot;/g, '"').replace(/&#39;/g, "'"));
    const resolved =
      typeof resolveAssetUrl === 'function' && !/^(?:https?:|data:|blob:|mailto:|#)/i.test(url)
        ? resolveAssetUrl(url)
        : url;
    if (!isSafeLinkUrl(resolved)) {
      return alt;
    }
    const titleAttr = title ? ` title="${escapeHtml(title)}"` : '';
    return `<img src="${escapeHtml(resolved)}" alt="${alt}"${titleAttr} loading="lazy" />`;
  });

  // Links: [label](href "title")
  text = text.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_m, label, dest) => {
    const { url, title } = splitHrefAndTitle(dest.replace(/&quot;/g, '"').replace(/&#39;/g, "'"));
    if (!isSafeLinkUrl(url)) {
      return label;
    }
    const isExternal = /^https?:\/\//i.test(url);
    const titleAttr = title ? ` title="${escapeHtml(title)}"` : '';
    const targetAttr = isExternal ? ' target="_blank" rel="noopener noreferrer"' : '';
    return `<a href="${escapeHtml(url)}"${titleAttr}${targetAttr}>${label}</a>`;
  });

  // Strikethrough, Bold, Italic
  text = text.replace(/~~([^~]+)~~/g, '<del>$1</del>');
  text = text.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  text = text.replace(/__([^_]+)__/g, '<strong>$1</strong>');
  text = text.replace(/(?<!\*)\*([^*]+)\*(?!\*)/g, '<em>$1</em>');
  text = text.replace(/(?<!\w)_([^_]+)_(?!\w)/g, '<em>$1</em>');

  // Restore inline code spans
  // biome-ignore lint/suspicious/noControlCharactersInRegex: NUL marks placeholders that real text never contains
  text = text.replace(/\u0000INLINE_(\d+)\u0000/g, (_m, idx) => codeSpans[Number(idx)] || '');
  return text;
}

function parseTableRowCells(line) {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1);
  return trimmed.split('|').map((c) => c.trim());
}

function isTableSeparatorLine(line) {
  const trimmed = line.trim();
  if (!trimmed.includes('-')) return false;
  return /^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(trimmed);
}

function parseTableAlignments(sepLine) {
  return parseTableRowCells(sepLine).map((cell) => {
    const left = cell.startsWith(':');
    const right = cell.endsWith(':');
    if (left && right) return 'center';
    if (right) return 'right';
    return 'left';
  });
}

const CODE_COPY_BUTTON_HTML =
  '<button type="button" class="md-code-copy-btn" data-md-copy="true" aria-label="코드 복사" title="코드 복사">' +
  '<svg class="md-code-copy-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<rect width="14" height="14" x="8" y="8" rx="2" ry="2"></rect>' +
  '<path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"></path>' +
  '</svg>' +
  '<svg class="md-code-check-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M20 6 9 17l-5-5"></path>' +
  '</svg>' +
  '</button>';

function renderCodeBlockHtml(fenceLang, fenceLines) {
  const normalizedLang = String(fenceLang || '').toLowerCase();
  const codeText = escapeHtml(fenceLines.join('\n'));
  if (normalizedLang === 'mermaid') {
    return (
      `<div class="md-code-block md-diagram-block" data-md-diagram="mermaid" data-md-diagram-view="diagram">` +
      `<div class="md-code-header">` +
      `<span class="md-code-lang">mermaid</span>` +
      `<div class="md-diagram-actions">` +
      `<button type="button" class="md-diagram-toggle-btn" data-md-diagram-toggle="true" aria-label="원문 보기" title="원문 코드와 전환">원문 보기</button>` +
      `${CODE_COPY_BUTTON_HTML}` +
      `</div>` +
      `</div>` +
      `<div class="md-diagram-stage" data-md-diagram-stage="true"></div>` +
      `<div class="md-diagram-error" data-md-diagram-error="true" hidden></div>` +
      `<pre class="md-diagram-source"><code>${codeText}</code></pre>` +
      `</div>`
    );
  }
  const langHtml = fenceLang
    ? `<span class="md-code-lang">${escapeHtml(fenceLang)}</span>`
    : '<span class="md-code-lang" aria-hidden="true"></span>';
  return `<div class="md-code-block"><div class="md-code-header">${langHtml}${CODE_COPY_BUTTON_HTML}</div><pre><code>${codeText}</code></pre></div>`;
}

function renderBlocks(rawMd, opts) {
  const lines = String(rawMd ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n');
  const codeBlocks = [];
  const processedLines = [];

  // Extract fenced code blocks (``` or ~~~)
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;
  let fenceLang = '';
  let fenceLines = [];

  for (const line of lines) {
    if (!inFence) {
      const openMatch = line.match(/^\s{0,3}(`{3,}|~{3,})(.*)$/);
      if (openMatch) {
        inFence = true;
        fenceChar = openMatch[1][0];
        fenceLen = openMatch[1].length;
        fenceLang = openMatch[2].trim().split(/\s+/)[0] || '';
        fenceLines = [];
        continue;
      }
      processedLines.push(line);
    } else {
      const closeRe = new RegExp(`^\\s{0,3}${fenceChar}{${fenceLen},}\\s*$`);
      if (closeRe.test(line)) {
        const idx = codeBlocks.length;
        codeBlocks.push(renderCodeBlockHtml(fenceLang, fenceLines));
        processedLines.push(`\u0000CODEBLOCK_${idx}\u0000`);
        inFence = false;
        fenceChar = '';
        fenceLen = 0;
        fenceLang = '';
        fenceLines = [];
      } else {
        fenceLines.push(line);
      }
    }
  }

  if (inFence) {
    const idx = codeBlocks.length;
    codeBlocks.push(renderCodeBlockHtml(fenceLang, fenceLines));
    processedLines.push(`\u0000CODEBLOCK_${idx}\u0000`);
  }

  const out = [];
  let i = 0;

  while (i < processedLines.length) {
    const line = processedLines[i];

    // Blank line
    if (!line.trim()) {
      i += 1;
      continue;
    }

    // Code block placeholder
    // biome-ignore lint/suspicious/noControlCharactersInRegex: NUL marks placeholders that real text never contains
    const cbMatch = line.match(/^\u0000CODEBLOCK_(\d+)\u0000$/);
    if (cbMatch) {
      out.push(codeBlocks[Number(cbMatch[1])] || '');
      i += 1;
      continue;
    }

    // Heading
    const hMatch = line.match(/^\s{0,3}(#{1,6})\s+(.*?)(?:\s+#+\s*)?$/);
    if (hMatch) {
      const level = hMatch[1].length;
      out.push(`<h${level}>${renderInlineMarkdown(hMatch[2], opts)}</h${level}>`);
      i += 1;
      continue;
    }

    // Horizontal rule
    if (/^\s{0,3}(\*{3,}|-{3,}|_{3,})\s*$/.test(line)) {
      out.push('<hr />');
      i += 1;
      continue;
    }

    // Blockquote
    if (/^\s{0,3}>\s?/.test(line)) {
      const quoteLines = [];
      while (i < processedLines.length && /^\s{0,3}>\s?/.test(processedLines[i])) {
        quoteLines.push(processedLines[i].replace(/^\s{0,3}>\s?/, ''));
        i += 1;
      }
      out.push(`<blockquote>${renderBlocks(quoteLines.join('\n'), opts)}</blockquote>`);
      continue;
    }

    // GFM Table
    if (
      line.includes('|') &&
      i + 1 < processedLines.length &&
      isTableSeparatorLine(processedLines[i + 1])
    ) {
      const headerCells = parseTableRowCells(line);
      const alignments = parseTableAlignments(processedLines[i + 1]);
      i += 2;
      const bodyRows = [];
      while (
        i < processedLines.length &&
        processedLines[i].trim() &&
        processedLines[i].includes('|') &&
        // biome-ignore lint/suspicious/noControlCharactersInRegex: NUL marks placeholders that real text never contains
        !/^\u0000CODEBLOCK_\d+\u0000$/.test(processedLines[i])
      ) {
        bodyRows.push(parseTableRowCells(processedLines[i]));
        i += 1;
      }
      const thHtml = headerCells
        .map((cell, idx) => {
          const align = alignments[idx] || 'left';
          return `<th style="text-align:${align}">${renderInlineMarkdown(cell, opts)}</th>`;
        })
        .join('');
      const trHtml = bodyRows
        .map((row) => {
          const tds = headerCells
            .map((_h, idx) => {
              const align = alignments[idx] || 'left';
              return `<td style="text-align:${align}">${renderInlineMarkdown(row[idx] ?? '', opts)}</td>`;
            })
            .join('');
          return `<tr>${tds}</tr>`;
        })
        .join('');
      out.push(
        `<div class="md-table-wrap"><table><thead><tr>${thHtml}</tr></thead><tbody>${trHtml}</tbody></table></div>`,
      );
      continue;
    }

    // Unordered / Ordered List
    const ulMatch = line.match(/^(\s*)[-*+]\s+(.*)$/);
    const olMatch = line.match(/^(\s*)\d+[.)]\s+(.*)$/);
    if (ulMatch || olMatch) {
      const isOrdered = Boolean(olMatch);
      const tag = isOrdered ? 'ol' : 'ul';
      const itemRe = isOrdered ? /^(\s*)\d+[.)]\s+(.*)$/ : /^(\s*)[-*+]\s+(.*)$/;
      const itemsHtml = [];
      while (i < processedLines.length) {
        const cur = processedLines[i];
        const m = cur.match(itemRe);
        if (!m) break;
        const itemText = m[2];
        const taskMatch = !isOrdered && itemText.match(/^\[( |x|X)\]\s+(.*)$/);
        if (taskMatch) {
          const checked = taskMatch[1].toLowerCase() === 'x' ? ' checked' : '';
          itemsHtml.push(
            `<li class="md-task-item"><input type="checkbox" disabled${checked} /> <span>${renderInlineMarkdown(
              taskMatch[2],
              opts,
            )}</span></li>`,
          );
        } else {
          itemsHtml.push(`<li>${renderInlineMarkdown(itemText, opts)}</li>`);
        }
        i += 1;
      }
      out.push(`<${tag}>${itemsHtml.join('')}</${tag}>`);
      continue;
    }

    // Paragraph: gather contiguous non-block lines
    const paraLines = [];
    while (i < processedLines.length) {
      const cur = processedLines[i];
      if (
        !cur.trim() ||
        // biome-ignore lint/suspicious/noControlCharactersInRegex: NUL marks placeholders that real text never contains
        /^\u0000CODEBLOCK_\d+\u0000$/.test(cur) ||
        /^\s{0,3}(#{1,6})\s+/.test(cur) ||
        /^\s{0,3}(\*{3,}|-{3,}|_{3,})\s*$/.test(cur) ||
        /^\s{0,3}>\s?/.test(cur) ||
        /^(\s*)[-*+]\s+/.test(cur) ||
        /^(\s*)\d+[.)]\s+/.test(cur) ||
        (cur.includes('|') &&
          i + 1 < processedLines.length &&
          isTableSeparatorLine(processedLines[i + 1]))
      ) {
        break;
      }
      paraLines.push(cur);
      i += 1;
    }
    if (paraLines.length > 0) {
      const rendered = paraLines
        .map((pl, idx) => {
          const isLast = idx === paraLines.length - 1;
          const hardBreak = (!isLast && opts?.breaks) || /\s{2,}$/.test(pl);
          const body = renderInlineMarkdown(pl.trimEnd(), opts);
          return hardBreak ? `${body}<br />` : body;
        })
        .join(' ');
      out.push(`<p>${rendered}</p>`);
    }
  }

  return out.join('\n');
}

function unescapeLiteralNewlines(markdown) {
  const source = String(markdown ?? '');
  if (!source.includes('\\n')) return source;

  const hasRealNewlines = /\r|\n/.test(source);
  const codeSpans = [];
  // Protect fenced code blocks and inline code spans before normalizing \n
  let protectedText = source.replace(/(^|\n)(`{3,}|~{3,})[\s\S]*?\n\2[ \t]*(?=\n|$)/g, (match) => {
    const idx = codeSpans.length;
    codeSpans.push(match);
    return `\u0000UNESC_CODE_${idx}\u0000`;
  });
  protectedText = protectedText.replace(/(`+)([^`]*?)\1/g, (match) => {
    const idx = codeSpans.length;
    codeSpans.push(match);
    return `\u0000UNESC_CODE_${idx}\u0000`;
  });

  if (!hasRealNewlines) {
    protectedText = protectedText.replace(/\\n/g, '\n');
  } else {
    // Mixed real + escaped newlines: convert \n when it clearly marks blank lines or block starts
    protectedText = protectedText.replace(
      /\\n(?=\\n|#{1,6}\s|[-*+]\s|\d+[.)]\s|>\s|```|~~~|$)/g,
      '\n',
    );
  }

  return protectedText.replace(
    // biome-ignore lint/suspicious/noControlCharactersInRegex: NUL marks placeholders that real text never contains
    /\u0000UNESC_CODE_(\d+)\u0000/g,
    (_m, idx) => codeSpans[Number(idx)] || '',
  );
}

export function renderMarkdownToSafeHtml(markdown, opts = {}) {
  const input = opts.unescapeNewlines ? unescapeLiteralNewlines(markdown) : markdown;
  return renderBlocks(input, opts);
}

/**
 * Parse JSON or JSONC (supports // line comments, block comments, and trailing commas).
 */
export function parseJsonc(raw) {
  if (typeof raw !== 'string') {
    return { ok: false, error: 'JSON 내용이 비어 있습니다.' };
  }
  const src = raw;
  const out = [];
  let inString = false;
  let escaped = false;
  let i = 0;

  while (i < src.length) {
    const ch = src[i];
    const next = i + 1 < src.length ? src[i + 1] : '';

    if (inString) {
      out.push(ch);
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      i += 1;
      continue;
    }

    if (ch === '"') {
      inString = true;
      out.push(ch);
      i += 1;
      continue;
    }

    // Line comment //
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < src.length && src[i] !== '\n') i += 1;
      continue;
    }

    // Block comment /* ... */
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) {
        i += 1;
      }
      i += 2;
      continue;
    }

    // Trailing comma before } or ]
    if (ch === '}' || ch === ']') {
      for (let k = out.length - 1; k >= 0; k -= 1) {
        if (/^\s+$/.test(out[k])) continue;
        if (out[k] === ',') {
          out.splice(k, 1);
        }
        break;
      }
      out.push(ch);
      i += 1;
      continue;
    }

    out.push(ch);
    i += 1;
  }

  try {
    const value = JSON.parse(out.join(''));
    return { ok: true, value };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * RFC-4180 compliant CSV / TSV parser.
 */
export function parseDelimitedTable(raw, delimiter = ',') {
  const input = String(raw ?? '').replace(/\r\n?/g, '\n');
  if (!input.trim()) {
    return { headers: [], rows: [] };
  }

  const parsedRows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"' && cell.length === 0) {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n') {
      row.push(cell);
      parsedRows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }

  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    parsedRows.push(row);
  }

  // Drop trailing empty line if present
  while (
    parsedRows.length > 0 &&
    parsedRows[parsedRows.length - 1].length === 1 &&
    parsedRows[parsedRows.length - 1][0] === ''
  ) {
    parsedRows.pop();
  }

  if (parsedRows.length === 0) {
    return { headers: [], rows: [] };
  }

  const headers = parsedRows[0];
  const colCount = headers.length;
  const rows = parsedRows.slice(1).map((r) => {
    if (r.length === colCount) return r;
    if (r.length > colCount) return r.slice(0, colCount);
    return [...r, ...Array(colCount - r.length).fill('')];
  });

  return { headers, rows };
}

const SECRET_ENV_KEY_RE = /(?:secret|token|key|password|passwd|pwd|auth|private|credential)/i;

/**
 * Parse .env files into key/value entries while preserving line numbers and secret hints.
 */
export function parseEnvFile(raw) {
  const lines = String(raw ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n');
  const entries = [];

  for (let idx = 0; idx < lines.length; idx += 1) {
    const lineNum = idx + 1;
    const trimmed = lines[idx].trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const withoutExport = trimmed.replace(/^export\s+/, '');
    const eqIdx = withoutExport.indexOf('=');
    if (eqIdx <= 0) continue;

    const key = withoutExport.slice(0, eqIdx).trim();
    const valRaw = withoutExport.slice(eqIdx + 1).trim();
    let value = valRaw;

    if (valRaw.startsWith('"')) {
      let endIdx = -1;
      for (let j = 1; j < valRaw.length; j += 1) {
        if (valRaw[j] === '"' && valRaw[j - 1] !== '\\') {
          endIdx = j;
          break;
        }
      }
      const inner = endIdx !== -1 ? valRaw.slice(1, endIdx) : valRaw.slice(1);
      value = inner.replace(/\\n/g, '\n').replace(/\\"/g, '"').replace(/\\\\/g, '\\');
    } else if (valRaw.startsWith("'")) {
      const endIdx = valRaw.indexOf("'", 1);
      value = endIdx !== -1 ? valRaw.slice(1, endIdx) : valRaw.slice(1);
    } else {
      const commentIdx = valRaw.search(/\s+#/);
      if (commentIdx !== -1) {
        value = valRaw.slice(0, commentIdx).trimEnd();
      }
    }

    entries.push({
      key,
      value,
      line: lineNum,
      isSecret: SECRET_ENV_KEY_RE.test(key),
    });
  }

  return entries;
}

/**
 * Build a collision-free deterministic key for a JSON tree path segment.
 */
export function joinJsonMatchKey(parentKey, key, isArray) {
  return `${parentKey}/${isArray ? `[${key}]` : JSON.stringify(key)}`;
}

/**
 * Single-pass iterative DFS that computes matching JSON paths without calling
 * JSON.stringify on nested values or risking stack overflow on deep objects.
 */
export function collectJsonMatchPaths(rootValue, rawQuery) {
  const q = String(rawQuery ?? '')
    .trim()
    .toLowerCase();
  if (!q) return null;

  const visiblePaths = new Set();
  const expandPaths = new Set();
  const matchedSubtreePaths = new Set();
  let matchCount = 0;

  if (rootValue === null || typeof rootValue !== 'object') {
    if (String(rootValue).toLowerCase().includes(q)) {
      visiblePaths.add('');
      matchCount = 1;
    }
    return { visiblePaths, expandPaths, matchedSubtreePaths, matchCount };
  }

  const makeFrame = (key, value, selfMatched) => {
    const isArr = Array.isArray(value);
    const entries = isArr ? value.map((item, idx) => [String(idx), item]) : Object.entries(value);
    return { key, isArr, entries, index: 0, selfMatched, hasDescendantMatch: false };
  };

  const stack = [makeFrame('', rootValue, false)];

  while (stack.length > 0) {
    const frame = stack[stack.length - 1];
    if (frame.index < frame.entries.length) {
      const [k, v] = frame.entries[frame.index];
      frame.index += 1;
      const childKey = joinJsonMatchKey(frame.key, k, frame.isArr);
      const keyMatched = k.toLowerCase().includes(q);
      if (v !== null && typeof v === 'object') {
        stack.push(makeFrame(childKey, v, keyMatched));
      } else if (keyMatched || String(v).toLowerCase().includes(q)) {
        visiblePaths.add(childKey);
        matchCount += 1;
        frame.hasDescendantMatch = true;
      }
      continue;
    }

    stack.pop();
    if (frame.selfMatched) {
      matchCount += 1;
      matchedSubtreePaths.add(frame.key);
    }
    if (frame.hasDescendantMatch) {
      expandPaths.add(frame.key);
    }
    if (frame.selfMatched || frame.hasDescendantMatch) {
      visiblePaths.add(frame.key);
      if (stack.length > 0) {
        stack[stack.length - 1].hasDescendantMatch = true;
      }
    }
  }

  return { visiblePaths, expandPaths, matchedSubtreePaths, matchCount };
}

/**
 * Create a cached, deduplicating async asset loader with a strict total fetch budget.
 * Promises are stored synchronously before awaiting so parallel callers share one fetch.
 */
export function createCachedAssetLoader(fetcher, maxAssets = 30) {
  const cache = new Map();
  let remaining = Math.max(0, Number.isFinite(maxAssets) ? maxAssets : 0);

  return (key) => {
    if (!key) return Promise.resolve(null);
    const cached = cache.get(key);
    if (cached) return cached;
    if (remaining <= 0) {
      const empty = Promise.resolve(null);
      cache.set(key, empty);
      return empty;
    }
    remaining -= 1;
    let task;
    try {
      task = Promise.resolve(fetcher(key))
        .then((val) => (typeof val === 'string' && val ? val : null))
        .catch(() => null);
    } catch {
      task = Promise.resolve(null);
    }
    cache.set(key, task);
    return task;
  };
}

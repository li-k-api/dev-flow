import { extractIssueNumbersFromText } from './issue-links.mjs';

const ZERO_SHA = '0'.repeat(40);
const HEADER_RE = /^([0-9a-f]{40})\s+(\d+)\s+(\d+)(?:\s+(\d+))?$/i;

function epochSecondsToIso(rawSeconds) {
  const num = Number(rawSeconds);
  if (!Number.isFinite(num) || num <= 0) return '';
  try {
    return new Date(num * 1000).toISOString();
  } catch {
    return '';
  }
}

function stripMailBrackets(raw) {
  const trimmed = String(raw ?? '').trim();
  if (trimmed.startsWith('<') && trimmed.endsWith('>')) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function makeUncommittedMeta() {
  return {
    sha: ZERO_SHA,
    shortSha: 'working',
    uncommitted: true,
    authorName: '미커밋 변경',
    authorEmail: '',
    authoredAt: '',
    summary: '아직 커밋되지 않은 변경',
    issueNumbers: [],
  };
}

/**
 * Parse `git blame --porcelain` output into a deduplicated commit metadata map
 * and a dense `lineShas` array aligned to `[startLine..endLine]` (1-based inclusive).
 *
 * @param {string} raw
 * @param {{ startLine?: number }} [options]
 */
export function parseGitBlamePorcelain(raw, { startLine = 1 } = {}) {
  if (typeof raw !== 'string' || !raw) {
    return {
      commits: {},
      lineShas: [],
      startLine: Math.max(1, Number.isFinite(startLine) ? Math.trunc(startLine) : 1),
      endLine: 0,
    };
  }

  const lines = raw.replace(/\r\n?/g, '\n').split('\n');
  const commits = {};
  const shaByFinalLine = new Map();

  let currentSha = null;
  let currentFinalLine = 0;
  let minLine = Number.POSITIVE_INFINITY;
  let maxLine = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];

    // Content line terminates the current blame entry header block.
    if (line.startsWith('\t')) {
      if (currentSha && currentFinalLine > 0) {
        shaByFinalLine.set(currentFinalLine, currentSha);
        if (currentFinalLine < minLine) minLine = currentFinalLine;
        if (currentFinalLine > maxLine) maxLine = currentFinalLine;
      }
      currentSha = null;
      currentFinalLine = 0;
      continue;
    }

    if (!currentSha) {
      const match = HEADER_RE.exec(line);
      if (!match) continue;
      const sha = match[1].toLowerCase();
      const finalLine = Number(match[3]);
      currentSha = sha;
      currentFinalLine = Number.isInteger(finalLine) && finalLine > 0 ? finalLine : 0;

      if (!commits[sha]) {
        commits[sha] =
          sha === ZERO_SHA
            ? makeUncommittedMeta()
            : {
                sha,
                shortSha: sha.slice(0, 7),
                uncommitted: false,
                authorName: '',
                authorEmail: '',
                authoredAt: '',
                summary: '',
                issueNumbers: [],
              };
      }
      continue;
    }

    const meta = commits[currentSha];
    if (!meta || meta.uncommitted) continue;

    if (line.startsWith('author ')) {
      meta.authorName = line.slice('author '.length).trim();
    } else if (line.startsWith('author-mail ')) {
      meta.authorEmail = stripMailBrackets(line.slice('author-mail '.length));
    } else if (line.startsWith('author-time ')) {
      meta.authoredAt = epochSecondsToIso(line.slice('author-time '.length).trim());
    } else if (line.startsWith('summary ')) {
      const summary = line.slice('summary '.length).trim();
      meta.summary = summary;
      meta.issueNumbers = extractIssueNumbersFromText(summary);
    }
  }

  if (shaByFinalLine.size === 0 || maxLine === 0) {
    return {
      commits: {},
      lineShas: [],
      startLine: Math.max(1, Number.isFinite(startLine) ? Math.trunc(startLine) : 1),
      endLine: 0,
    };
  }

  const resolvedStart =
    Number.isFinite(minLine) && minLine > 0
      ? minLine
      : Math.max(1, Number.isFinite(startLine) ? Math.trunc(startLine) : 1);
  const resolvedEnd = maxLine;
  const lineShas = [];
  for (let ln = resolvedStart; ln <= resolvedEnd; ln += 1) {
    lineShas.push(shaByFinalLine.get(ln) ?? '');
  }

  return {
    commits,
    lineShas,
    startLine: resolvedStart,
    endLine: resolvedEnd,
  };
}

import {
  applyIssueTitlePrefix,
  DEFAULT_NEW_ISSUE_TITLE,
  detectIssueTitlePrefix,
} from './issue-template.mjs';

export const MAX_LINKS_PER_KIND = 20;
const MAX_TITLE_SNAPSHOT_LEN = 160;
const DEFAULT_MEMO_TITLE_RE = /^(?:메모\s*\d+|제목 없음)$/;
const CHECKLIST_LINE_RE = /^\s*[-*]\s*\[[ xX]\]/;

function createBadRequestError(message) {
  return Object.assign(new Error(message), { status: 400 });
}

function normalizeRepoPathValue(raw) {
  if (typeof raw !== 'string') return '';
  return raw.trim().replace(/\\/g, '/').replace(/\/+$/, '');
}

function normalizeRelativeFilePath(raw) {
  if (typeof raw !== 'string' || raw.includes('\0')) return null;
  const trimmed = raw.trim().replace(/\\/g, '/');
  if (!trimmed || trimmed.startsWith('/')) return null;
  if (/^[A-Za-z]:\//.test(trimmed)) return null;
  const parts = trimmed.split('/').filter(Boolean);
  if (parts.length === 0 || parts.includes('..') || parts.includes('.')) return null;
  return parts.join('/');
}

/**
 * Validate and normalize optional memo links (`files` and `issues`).
 * Returns `undefined` when both lists are empty so legacy `memos.json` stays clean.
 */
export function normalizeMemoLinks(rawLinks) {
  if (rawLinks === undefined || rawLinks === null) return undefined;
  if (typeof rawLinks !== 'object' || Array.isArray(rawLinks)) {
    throw createBadRequestError('Memo links must be an object');
  }

  const files = [];
  const seenFiles = new Set();
  if (rawLinks.files !== undefined) {
    if (!Array.isArray(rawLinks.files)) {
      throw createBadRequestError('Memo file links must be an array');
    }
    for (const item of rawLinks.files) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        throw createBadRequestError('Invalid memo file link entry');
      }
      const repoPath = normalizeRepoPathValue(item.repoPath);
      const path = normalizeRelativeFilePath(item.path);
      if (!repoPath || !path) {
        throw createBadRequestError('Invalid memo file link path');
      }
      const key = `${repoPath}::${path}`;
      if (seenFiles.has(key)) continue;
      seenFiles.add(key);
      files.push({ repoPath, path });
      if (files.length >= MAX_LINKS_PER_KIND) break;
    }
  }

  const issues = [];
  const seenIssues = new Set();
  if (rawLinks.issues !== undefined) {
    if (!Array.isArray(rawLinks.issues)) {
      throw createBadRequestError('Memo issue links must be an array');
    }
    for (const item of rawLinks.issues) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        throw createBadRequestError('Invalid memo issue link entry');
      }
      const num = Number(item.number);
      if (!Number.isSafeInteger(num) || num <= 0) {
        throw createBadRequestError('Invalid memo issue link number');
      }
      const repoPath = normalizeRepoPathValue(item.repoPath) || null;
      const remoteSlug =
        typeof item.remoteSlug === 'string' && item.remoteSlug.trim()
          ? item.remoteSlug.trim()
          : null;
      const titleSnapshot =
        typeof item.titleSnapshot === 'string' && item.titleSnapshot.trim()
          ? item.titleSnapshot.trim().slice(0, MAX_TITLE_SNAPSHOT_LEN)
          : null;
      const scopeKey = (remoteSlug || repoPath || '').toLowerCase();
      const key = `${scopeKey}::${num}`;
      if (seenIssues.has(key)) continue;
      seenIssues.add(key);
      const entry = { number: num };
      if (repoPath) entry.repoPath = repoPath;
      if (remoteSlug) entry.remoteSlug = remoteSlug;
      if (titleSnapshot) entry.titleSnapshot = titleSnapshot;
      issues.push(entry);
      if (issues.length >= MAX_LINKS_PER_KIND) break;
    }
  }

  if (files.length === 0 && issues.length === 0) return undefined;
  const out = {};
  if (files.length > 0) out.files = files;
  if (issues.length > 0) out.issues = issues;
  return out;
}

/**
 * Sort memos placing pinned memos first while keeping relative order within each group.
 */
export function sortMemosPinnedFirst(notes) {
  if (!Array.isArray(notes) || notes.length === 0) return [];
  const pinned = [];
  const rest = [];
  for (const note of notes) {
    if (note?.pinned === true) pinned.push(note);
    else rest.push(note);
  }
  return [...pinned, ...rest];
}

function compareMemosByPinAndTime(a, b) {
  const aPin = a?.pinned === true ? 0 : 1;
  const bPin = b?.pinned === true ? 0 : 1;
  if (aPin !== bPin) return aPin - bPin;
  return String(b?.updatedAt || '').localeCompare(String(a?.updatedAt || ''));
}

/**
 * Return memos linked to a given workspace file, pinned first then newest updated.
 */
export function findMemosForFile(notes, { repoPath, filePath } = {}) {
  if (!Array.isArray(notes) || notes.length === 0) return [];
  const targetRepo = normalizeRepoPathValue(repoPath);
  const targetPath = normalizeRelativeFilePath(filePath);
  if (!targetRepo || !targetPath) return [];
  const targetPathNfc = targetPath.normalize('NFC');

  return notes
    .filter((note) => {
      const files = note?.links?.files;
      if (!Array.isArray(files) || files.length === 0) return false;
      return files.some((link) => {
        const lr = normalizeRepoPathValue(link?.repoPath);
        const lp = normalizeRelativeFilePath(link?.path);
        if (!lr || !lp) return false;
        return lr === targetRepo && (lp === targetPath || lp.normalize('NFC') === targetPathNfc);
      });
    })
    .sort(compareMemosByPinAndTime);
}

/**
 * Return memos linked to a given GitHub issue number scoped by `remoteSlug` (preferred) or `repoPath`.
 */
export function findMemosForIssue(notes, { repoPath, remoteSlug, issueNumber } = {}) {
  if (!Array.isArray(notes) || notes.length === 0) return [];
  const targetNum = Number(issueNumber);
  if (!Number.isSafeInteger(targetNum) || targetNum <= 0) return [];
  const targetSlug =
    typeof remoteSlug === 'string' && remoteSlug.trim() ? remoteSlug.trim().toLowerCase() : '';
  const targetRepo = normalizeRepoPathValue(repoPath);

  return notes
    .filter((note) => {
      const issues = note?.links?.issues;
      if (!Array.isArray(issues) || issues.length === 0) return false;
      return issues.some((link) => {
        if (Number(link?.number) !== targetNum) return false;
        const linkSlug =
          typeof link?.remoteSlug === 'string' && link.remoteSlug.trim()
            ? link.remoteSlug.trim().toLowerCase()
            : '';
        if (targetSlug && linkSlug) return targetSlug === linkSlug;
        const linkRepo = normalizeRepoPathValue(link?.repoPath);
        if (targetRepo && linkRepo) return targetRepo === linkRepo;
        return false;
      });
    })
    .sort(compareMemosByPinAndTime);
}

function stripLeadingMarkdownDecorations(line) {
  return line
    .replace(/^\s*#{1,6}\s+/, '')
    .replace(/^\s*[-*+]\s+\[[ xX]\]\s+/, '')
    .replace(/^\s*[-*+]\s+/, '')
    .replace(/^\s*>\s+/, '')
    .trim();
}

/**
 * Convert a memo note into a prefilled IssueModal draft aligned with `rules/AGENTS.md`.
 */
export function formatMemoIssueDraft(note) {
  const rawTitle = typeof note?.title === 'string' ? note.title.trim() : '';
  const rawContent = typeof note?.content === 'string' ? note.content.replace(/\r\n?/g, '\n') : '';
  const trimmedContent = rawContent.trim();

  const contentLines = trimmedContent ? trimmedContent.split('\n') : [];
  const firstMeaningfulLine =
    contentLines.map(stripLeadingMarkdownDecorations).find((l) => l.length > 0) || '';

  let title = DEFAULT_NEW_ISSUE_TITLE;
  if (rawTitle && detectIssueTitlePrefix(rawTitle)) {
    title = rawTitle;
  } else if (rawTitle && !DEFAULT_MEMO_TITLE_RE.test(rawTitle)) {
    title = applyIssueTitlePrefix(rawTitle, '[기능]');
  } else if (firstMeaningfulLine) {
    title = applyIssueTitlePrefix(firstMeaningfulLine.slice(0, 72), '[기능]');
  }

  let body = '';
  if (trimmedContent.includes('## 왜 하나요?')) {
    body = trimmedContent;
  } else {
    const checklistLines = [];
    const proseLines = [];
    for (const line of contentLines) {
      const clean = line.trim();
      if (!clean) continue;
      if (CHECKLIST_LINE_RE.test(line)) {
        checklistLines.push(clean.replace(/^[*]\s+/, '- '));
      } else {
        const stripped = stripLeadingMarkdownDecorations(clean);
        if (stripped) proseLines.push(`- ${stripped}`);
      }
    }

    const whySection = proseLines.length > 0 ? proseLines.join('\n') : '- ';
    const doneSection = checklistLines.length > 0 ? checklistLines.join('\n') : '- [ ] ';
    body = [
      '## 왜 하나요?',
      '',
      whySection,
      '',
      '## 끝나면 뭐가 달라지나요?',
      '',
      doneSection,
      '',
      '## 주의사항',
      '',
      '- ',
    ].join('\n');
  }

  return {
    title,
    body,
    labels: [],
    sourceMemoId: typeof note?.id === 'string' && note.id ? note.id : null,
  };
}

import { execFileSync } from 'node:child_process';
import { parseGitHubSlug } from './git.mjs';
import { readJsonSafe, writeJsonAtomic } from './json-file.mjs';
import { getIssueDriveLinksPath, resolveDataDir } from './paths.mjs';

export const COMPLETED_DRIVE_PREFIX = '[완료]_';
const STORE_VERSION = 1;
const REPO_SEGMENT_RE = /^[A-Za-z0-9_.-]+$/;
const GITHUB_ISSUE_URL_RE =
  /^https?:\/\/github\.com\/([^/\s]+)\/([^/\s?#]+?)(?:\.git)?\/issues\/([1-9]\d*)(?:[/?#].*)?$/i;
const REPO_ISSUE_KEY_RE = /^([^#\s]+)#([1-9]\d*)$/;
const BARE_ISSUE_NUMBER_RE = /^#?([1-9]\d*)$/;
const CONTROL_CHAR_RE = /[\r\n\0]/;

function validateSafeTextField(rawValue, label) {
  if (typeof rawValue !== 'string') {
    throw new Error(`${label} must be a non-empty string`);
  }
  const trimmed = rawValue.trim();
  if (!trimmed) {
    throw new Error(`${label} must be a non-empty string`);
  }
  if (CONTROL_CHAR_RE.test(trimmed)) {
    throw new Error(`${label} must not contain control characters`);
  }
  return trimmed;
}

function validateRepoPair(ownerRaw, repoRaw) {
  const owner = typeof ownerRaw === 'string' ? ownerRaw.trim() : '';
  const repo = typeof repoRaw === 'string' ? repoRaw.trim().replace(/\.git$/i, '') : '';
  if (!owner || !repo) return null;
  if (owner === '.' || owner === '..' || repo === '.' || repo === '..') return null;
  if (!REPO_SEGMENT_RE.test(owner) || !REPO_SEGMENT_RE.test(repo)) return null;
  return `${owner.toLowerCase()}/${repo.toLowerCase()}`;
}

export function normalizeRepoSlug(rawRepo) {
  if (typeof rawRepo !== 'string') return null;
  const trimmed = rawRepo.trim();
  if (!trimmed) return null;

  const issueUrlMatch = trimmed.match(GITHUB_ISSUE_URL_RE);
  if (issueUrlMatch) {
    return validateRepoPair(issueUrlMatch[1], issueUrlMatch[2]);
  }

  const fromRemote = parseGitHubSlug(trimmed);
  if (fromRemote) {
    const slashIdx = fromRemote.indexOf('/');
    if (slashIdx !== -1) {
      return validateRepoPair(fromRemote.slice(0, slashIdx), fromRemote.slice(slashIdx + 1));
    }
  }

  const parts = trimmed.split('/');
  if (parts.length === 2) {
    return validateRepoPair(parts[0], parts[1]);
  }

  return null;
}

export function normalizeIssueNumber(rawIssue) {
  if (typeof rawIssue === 'number') {
    return Number.isSafeInteger(rawIssue) && rawIssue > 0 ? rawIssue : null;
  }
  if (typeof rawIssue !== 'string') return null;
  const trimmed = rawIssue.trim();
  if (!trimmed) return null;

  const bareMatch = trimmed.match(BARE_ISSUE_NUMBER_RE);
  if (bareMatch) {
    const num = Number(bareMatch[1]);
    return Number.isSafeInteger(num) && num > 0 ? num : null;
  }

  const urlMatch = trimmed.match(GITHUB_ISSUE_URL_RE);
  if (urlMatch) {
    const num = Number(urlMatch[3]);
    return Number.isSafeInteger(num) && num > 0 ? num : null;
  }

  const keyMatch = trimmed.match(REPO_ISSUE_KEY_RE);
  if (keyMatch && normalizeRepoSlug(keyMatch[1])) {
    const num = Number(keyMatch[2]);
    return Number.isSafeInteger(num) && num > 0 ? num : null;
  }

  return null;
}

export function formatIssueDriveKey(repo, issueNumber) {
  const normalizedRepo = normalizeRepoSlug(repo);
  if (!normalizedRepo) {
    throw new Error(`Invalid repository slug: ${String(repo)}`);
  }
  const normalizedNumber = normalizeIssueNumber(issueNumber);
  if (normalizedNumber === null) {
    throw new Error(`Invalid issue number: ${String(issueNumber)}`);
  }
  return `${normalizedRepo}#${normalizedNumber}`;
}

function parseEmbeddedRef(rawStr) {
  if (typeof rawStr !== 'string') return { repo: null, issueNumber: null };
  const trimmed = rawStr.trim();
  if (!trimmed) return { repo: null, issueNumber: null };

  const urlMatch = trimmed.match(GITHUB_ISSUE_URL_RE);
  if (urlMatch) {
    return {
      repo: validateRepoPair(urlMatch[1], urlMatch[2]),
      issueNumber: Number(urlMatch[3]),
    };
  }

  const keyMatch = trimmed.match(REPO_ISSUE_KEY_RE);
  if (keyMatch) {
    return {
      repo: normalizeRepoSlug(keyMatch[1]),
      issueNumber: Number(keyMatch[2]),
    };
  }

  return { repo: null, issueNumber: null };
}

export function parseIssueDriveRef(input) {
  if (typeof input === 'string') {
    const embedded = parseEmbeddedRef(input);
    if (!embedded.repo || embedded.issueNumber === null) {
      throw new Error(`Invalid issue reference: ${input}`);
    }
    return {
      key: formatIssueDriveKey(embedded.repo, embedded.issueNumber),
      repo: embedded.repo,
      issueNumber: embedded.issueNumber,
    };
  }

  if (!input || typeof input !== 'object') {
    throw new Error('Issue reference must be a string or object');
  }

  const hasExplicitRepo = typeof input.repo === 'string' && input.repo.trim().length > 0;
  const explicitRepo = hasExplicitRepo ? normalizeRepoSlug(input.repo) : null;
  if (hasExplicitRepo && !explicitRepo) {
    throw new Error(`Invalid repository slug: ${input.repo}`);
  }

  const keyParsed = parseEmbeddedRef(input.key);
  const urlParsed = parseEmbeddedRef(input.issueUrl);
  const issueParsed =
    typeof input.issueNumber === 'string'
      ? parseEmbeddedRef(input.issueNumber)
      : { repo: null, issueNumber: null };

  const embeddedRepos = [keyParsed.repo, urlParsed.repo, issueParsed.repo].filter(Boolean);
  for (const embeddedRepo of embeddedRepos) {
    if (explicitRepo && embeddedRepo !== explicitRepo) {
      throw new Error(`Repository slug mismatch: expected ${explicitRepo}, got ${embeddedRepo}`);
    }
  }
  const uniqueEmbeddedRepos = [...new Set(embeddedRepos)];
  if (uniqueEmbeddedRepos.length > 1) {
    throw new Error(`Repository slug mismatch: ${uniqueEmbeddedRepos.join(' vs ')}`);
  }

  const resolvedRepo = explicitRepo ?? uniqueEmbeddedRepos[0] ?? null;

  const candidateNumbers = [];
  const hasExplicitIssue =
    input.issueNumber !== undefined &&
    input.issueNumber !== null &&
    String(input.issueNumber).trim() !== '';
  if (hasExplicitIssue) {
    const num = normalizeIssueNumber(input.issueNumber);
    if (num === null) {
      throw new Error(`Invalid issue number: ${String(input.issueNumber)}`);
    }
    candidateNumbers.push(num);
  }
  if (keyParsed.issueNumber !== null && Number.isSafeInteger(keyParsed.issueNumber)) {
    candidateNumbers.push(keyParsed.issueNumber);
  }
  if (urlParsed.issueNumber !== null && Number.isSafeInteger(urlParsed.issueNumber)) {
    candidateNumbers.push(urlParsed.issueNumber);
  }
  const uniqueNumbers = [...new Set(candidateNumbers)];
  if (uniqueNumbers.length > 1) {
    throw new Error(`Issue number mismatch: ${uniqueNumbers.join(' vs ')}`);
  }

  const resolvedNumber = uniqueNumbers[0] ?? null;
  const key = formatIssueDriveKey(resolvedRepo, resolvedNumber);
  return {
    key,
    repo: resolvedRepo,
    issueNumber: resolvedNumber,
  };
}

export function formatCompletedDriveFileName(fileName) {
  const trimmed = validateSafeTextField(fileName, 'fileName');
  return trimmed.startsWith(COMPLETED_DRIVE_PREFIX)
    ? trimmed
    : `${COMPLETED_DRIVE_PREFIX}${trimmed}`;
}

export function resolveRepoSlugFromCwd(cwd = process.cwd(), runner = execFileSync) {
  try {
    const stdout = runner('git', ['remote', 'get-url', 'origin'], {
      cwd,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return normalizeRepoSlug(typeof stdout === 'string' ? stdout : String(stdout || ''));
  } catch {
    return null;
  }
}

function normalizeStoredEntry(rawKey, rawEntry) {
  if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) {
    return null;
  }

  let ref;
  try {
    ref = parseIssueDriveRef({
      key: typeof rawEntry.key === 'string' && rawEntry.key.trim() ? rawEntry.key : rawKey,
      repo: rawEntry.repo,
      issueNumber: rawEntry.issueNumber,
    });
  } catch {
    try {
      ref = parseIssueDriveRef(rawKey);
    } catch {
      return null;
    }
  }

  let fileId;
  let fileName;
  try {
    fileId = validateSafeTextField(rawEntry.fileId, 'fileId');
    fileName = validateSafeTextField(rawEntry.fileName, 'fileName');
  } catch {
    return null;
  }

  const completed =
    typeof rawEntry.completed === 'boolean'
      ? rawEntry.completed
      : fileName.startsWith(COMPLETED_DRIVE_PREFIX);
  const createdAt =
    typeof rawEntry.createdAt === 'string' && rawEntry.createdAt.trim()
      ? rawEntry.createdAt.trim()
      : null;
  const updatedAt =
    typeof rawEntry.updatedAt === 'string' && rawEntry.updatedAt.trim()
      ? rawEntry.updatedAt.trim()
      : createdAt;
  const completedAt =
    completed && typeof rawEntry.completedAt === 'string' && rawEntry.completedAt.trim()
      ? rawEntry.completedAt.trim()
      : completed
        ? updatedAt
        : null;

  return {
    key: ref.key,
    repo: ref.repo,
    issueNumber: ref.issueNumber,
    fileId,
    fileName,
    completed,
    completedAt,
    createdAt,
    updatedAt,
  };
}

export function loadIssueDriveLinks({ dataDir = resolveDataDir() } = {}) {
  const raw = readJsonSafe(getIssueDriveLinksPath(dataDir), null);
  const links = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { version: STORE_VERSION, links };
  }

  const sourceMap =
    raw.links && typeof raw.links === 'object' && !Array.isArray(raw.links) ? raw.links : raw;

  for (const [rawKey, rawEntry] of Object.entries(sourceMap)) {
    const entry = normalizeStoredEntry(rawKey, rawEntry);
    if (!entry) continue;
    links[entry.key] = entry;
  }

  return { version: STORE_VERSION, links };
}

export function getIssueDriveLink(ref, { dataDir = resolveDataDir() } = {}) {
  const { key } = parseIssueDriveRef(ref);
  const store = loadIssueDriveLinks({ dataDir });
  return store.links[key] ?? null;
}

export function setIssueDriveLink(
  input,
  { dataDir = resolveDataDir(), now = () => Date.now() } = {},
) {
  const { key, repo, issueNumber } = parseIssueDriveRef(input);
  const fileId = validateSafeTextField(input?.fileId, 'fileId');
  const fileName = validateSafeTextField(input?.fileName, 'fileName');

  const store = loadIssueDriveLinks({ dataDir });
  const existing = store.links[key] ?? null;
  const isoNow = new Date(now()).toISOString();
  const createdAt =
    existing && existing.fileId === fileId && existing.createdAt ? existing.createdAt : isoNow;
  const completed = fileName.startsWith(COMPLETED_DRIVE_PREFIX);
  const completedAt = completed ? existing?.completedAt || isoNow : null;

  const entry = {
    key,
    repo,
    issueNumber,
    fileId,
    fileName,
    completed,
    completedAt,
    createdAt,
    updatedAt: isoNow,
  };

  store.links[key] = entry;
  writeJsonAtomic(getIssueDriveLinksPath(dataDir), store);
  return entry;
}

export function markIssueDriveLinkCompleted(
  ref,
  { fileName, dataDir = resolveDataDir(), now = () => Date.now() } = {},
) {
  const { key } = parseIssueDriveRef(ref);
  const store = loadIssueDriveLinks({ dataDir });
  const existing = store.links[key] ?? null;
  if (!existing) return null;

  const nextFileName = formatCompletedDriveFileName(
    typeof fileName === 'string' && fileName.trim() ? fileName : existing.fileName,
  );
  const isoNow = new Date(now()).toISOString();
  const updated = {
    ...existing,
    fileName: nextFileName,
    completed: true,
    completedAt: existing.completedAt || isoNow,
    updatedAt: isoNow,
  };

  store.links[key] = updated;
  writeJsonAtomic(getIssueDriveLinksPath(dataDir), store);
  return updated;
}

export function removeIssueDriveLink(ref, { dataDir = resolveDataDir() } = {}) {
  const { key } = parseIssueDriveRef(ref);
  const store = loadIssueDriveLinks({ dataDir });
  if (!(key in store.links)) {
    return { removed: false, key, link: null };
  }

  const link = store.links[key];
  delete store.links[key];
  writeJsonAtomic(getIssueDriveLinksPath(dataDir), store);
  return { removed: true, key, link };
}

export function listIssueDriveLinks({ repo = null, dataDir = resolveDataDir() } = {}) {
  let normalizedRepo = null;
  if (repo !== null && repo !== undefined && String(repo).trim() !== '') {
    normalizedRepo = normalizeRepoSlug(repo);
    if (!normalizedRepo) {
      throw new Error(`Invalid repository slug: ${String(repo)}`);
    }
  }

  const store = loadIssueDriveLinks({ dataDir });
  return Object.values(store.links)
    .filter((entry) => !normalizedRepo || entry.repo === normalizedRepo)
    .sort((a, b) => {
      if (a.repo !== b.repo) return a.repo.localeCompare(b.repo);
      return a.issueNumber - b.issueNumber;
    });
}

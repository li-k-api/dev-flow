const STATUS_ORDER = ['M', 'A', '?', 'R', 'D', 'U'];

const STATUS_LABELS = {
  M: 'M',
  A: 'A',
  '?': 'U',
  R: 'R',
  D: 'D',
  U: '!',
};

/**
 * Summarize working-tree changed files by git status in fixed display order.
 * @param {Array<{ status?: string, staged?: boolean }> | null | undefined} changedFiles
 */
export function summarizeChangedFiles(changedFiles) {
  const list = Array.isArray(changedFiles) ? changedFiles.filter(Boolean) : [];
  if (list.length === 0) {
    return { total: 0, stagedCount: 0, counts: [] };
  }

  const byStatus = new Map();
  let stagedCount = 0;

  for (const item of list) {
    if (item.staged) {
      stagedCount += 1;
    }
    if (typeof item.status === 'string' && Object.hasOwn(STATUS_LABELS, item.status)) {
      byStatus.set(item.status, (byStatus.get(item.status) || 0) + 1);
    }
  }

  const counts = [];
  for (const status of STATUS_ORDER) {
    const count = byStatus.get(status) || 0;
    if (count > 0) {
      counts.push({
        status,
        label: STATUS_LABELS[status],
        count,
      });
    }
  }

  return {
    total: list.length,
    stagedCount,
    counts,
  };
}

/**
 * Partition search results into matching changed files and deduplicated remaining results.
 * Directories are always retained in otherResults.
 */
export function partitionSearchResults(searchResults, changedFiles, rawQuery) {
  const allResults = Array.isArray(searchResults) ? searchResults : [];
  const q = typeof rawQuery === 'string' ? rawQuery.trim().toLowerCase() : '';
  if (!q) {
    return {
      matchedChanged: [],
      otherResults: allResults,
    };
  }

  const changedList = Array.isArray(changedFiles) ? changedFiles : [];
  const matchedChanged = changedList.filter((item) => {
    if (!item || typeof item.path !== 'string') return false;
    if (item.path.toLowerCase().includes(q)) return true;
    if (typeof item.oldPath === 'string' && item.oldPath.toLowerCase().includes(q)) return true;
    return false;
  });

  const matchedPathSet = new Set(matchedChanged.map((item) => item.path));
  const otherResults = allResults.filter(
    (entry) => entry?.type === 'dir' || !matchedPathSet.has(entry?.path),
  );

  return {
    matchedChanged,
    otherResults,
  };
}

/**
 * Format the secondary line for a changed file row (rename source or parent directory).
 */
export function formatChangedSubtitle(item) {
  if (item?.status === 'R' && typeof item.oldPath === 'string' && item.oldPath.trim()) {
    return `← ${item.oldPath.trim()}`;
  }
  if (typeof item?.path !== 'string' || !item.path) {
    return '';
  }
  const idx = item.path.lastIndexOf('/');
  return idx === -1 ? '' : item.path.slice(0, idx);
}

const TEST_DIR_NAMES = new Set([
  'test',
  'tests',
  '__tests__',
  '__mocks__',
  '__snapshots__',
  'spec',
  'specs',
  'e2e',
]);

const TEST_FILE_PATTERNS = [
  /\.(test|spec)\.[^/]+$/i, // app.test.ts, button.spec.jsx
  /_(test|spec)\.[^/.]+$/i, // server_test.go, user_spec.rb
  /^test_[^/]+\.py$/i, // test_models.py
  /[a-z0-9](Test|Tests|Spec)\.(java|kt|kts|swift|cs|scala|groovy|php|m|mm)$/, // FooTest.java, BarTests.swift
  /\.snap$/i,
];

/**
 * Whether a workspace-relative path looks like a test file: it sits in a test folder
 * (tests/, __tests__/, spec/, e2e/ …) or its name follows a common test naming pattern.
 * @param {string | null | undefined} relPath
 */
export function isTestPath(relPath) {
  if (typeof relPath !== 'string' || !relPath) return false;
  const parts = relPath.replace(/\\/g, '/').split('/').filter(Boolean);
  if (parts.length === 0) return false;
  const name = parts[parts.length - 1];
  for (let i = 0; i < parts.length - 1; i += 1) {
    if (TEST_DIR_NAMES.has(parts[i].toLowerCase())) return true;
  }
  return TEST_FILE_PATTERNS.some((re) => re.test(name));
}

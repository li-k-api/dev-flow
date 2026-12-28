const ISSUE_HASH_GLOBAL_RE = /(?<![a-zA-Z0-9_/#])#([1-9]\d{0,5})(?![0-9a-fA-F])/g;
const ISSUE_HASH_SINGLE_RE = /#([1-9]\d{0,5})(?![0-9a-fA-F])/;
const ISSUE_KEYWORD_RE = /(?:^|[/_-])issues?[/_-]?([1-9]\d{0,5})(?=$|[/_-])/i;
const LEADING_ISSUE_NUM_RE = /^[a-z0-9_-]+\/([1-9]\d{0,5})(?:[-_]|$)/i;
const TRAILING_ISSUE_NUM_RE = /(?:^|[/_-])([1-9]\d{0,5})$/;
const IGNORED_BRANCHES = new Set(['HEAD', 'main', 'master', 'develop', 'dev', 'staging']);
const RELEASE_OR_VERSION_BRANCH_RE =
  /^(?:release|rel)[/_-]|^v\d+(?:\.\d+)*$|[/_-]v?\d+\.\d+(?:\.\d+)*$/i;
const DATE_SEGMENT_RE = /(?:^|[/_-])\d{4}[-_]\d{2}[-_]\d{2}(?:$|[/_-])/;
const VERSION_SUFFIX_RE = /(?:^|[/_-])v\d+$/i;

const MERGE_BRANCH_PATTERNS = [
  /Merge (?:remote-tracking )?branch ['"]([^'"]+)['"]/gi,
  /Merge pull request #\d+ from [^\s/]+\/([^\s]+)/gi,
];

function stripBranchPrefix(raw) {
  let clean = raw.trim();
  if (clean.startsWith('refs/heads/')) {
    clean = clean.slice('refs/heads/'.length);
  } else if (clean.startsWith('refs/remotes/')) {
    const rest = clean.slice('refs/remotes/'.length);
    const slashIdx = rest.indexOf('/');
    clean = slashIdx !== -1 ? rest.slice(slashIdx + 1) : rest;
  } else if (clean.startsWith('origin/')) {
    clean = clean.slice('origin/'.length);
  }
  return clean;
}

function toSafeIssueNumber(rawDigits) {
  const num = Number(rawDigits);
  return Number.isSafeInteger(num) && num > 0 ? num : null;
}

function isIgnoredBranchName(cleanBranch, branchRules) {
  if (IGNORED_BRANCHES.has(cleanBranch)) return true;
  if (!branchRules || typeof branchRules !== 'object') return false;
  const devBranch =
    typeof branchRules.devBranch === 'string' && branchRules.devBranch.trim()
      ? stripBranchPrefix(branchRules.devBranch)
      : '';
  const mainBranch =
    typeof branchRules.mainBranch === 'string' && branchRules.mainBranch.trim()
      ? stripBranchPrefix(branchRules.mainBranch)
      : '';
  return Boolean(
    (devBranch && cleanBranch === devBranch) || (mainBranch && cleanBranch === mainBranch),
  );
}

/**
 * Extract a GitHub issue number from a Git branch name (e.g. feat/meal-time-settings-54 -> 54).
 */
export function extractIssueNumberFromBranch(branchName, options = {}) {
  if (typeof branchName !== 'string' || !branchName.trim()) return null;
  const clean = stripBranchPrefix(branchName);
  if (!clean || isIgnoredBranchName(clean, options?.branchRules)) return null;
  if (RELEASE_OR_VERSION_BRANCH_RE.test(clean)) return null;

  const hashMatch = clean.match(ISSUE_HASH_SINGLE_RE);
  if (hashMatch) return toSafeIssueNumber(hashMatch[1]);

  const keywordMatch = clean.match(ISSUE_KEYWORD_RE);
  if (keywordMatch) return toSafeIssueNumber(keywordMatch[1]);

  if (DATE_SEGMENT_RE.test(clean)) return null;

  const leadingMatch = clean.match(LEADING_ISSUE_NUM_RE);
  if (leadingMatch) return toSafeIssueNumber(leadingMatch[1]);

  if (!VERSION_SUFFIX_RE.test(clean)) {
    const trailingMatch = clean.match(TRAILING_ISSUE_NUM_RE);
    if (trailingMatch) return toSafeIssueNumber(trailingMatch[1]);
  }

  return null;
}

/**
 * Extract unique issue numbers from commit subject/body text and merge-message branch names.
 */
export function extractIssueNumbersFromText(text) {
  if (typeof text !== 'string' || !text) return [];
  const seen = new Set();
  const out = [];
  const add = (num) => {
    if (num !== null && Number.isSafeInteger(num) && num > 0 && !seen.has(num)) {
      seen.add(num);
      out.push(num);
    }
  };

  for (const match of text.matchAll(ISSUE_HASH_GLOBAL_RE)) {
    add(toSafeIssueNumber(match[1]));
  }

  for (const re of MERGE_BRANCH_PATTERNS) {
    for (const match of text.matchAll(re)) {
      add(extractIssueNumberFromBranch(match[1]));
    }
  }

  return out;
}

/**
 * Split commit subject text into plain text segments and clickable #N issue reference tokens.
 */
export function tokenizeIssueReferences(text) {
  if (typeof text !== 'string' || !text) return [];
  const tokens = [];
  let lastIndex = 0;
  for (const match of text.matchAll(ISSUE_HASH_GLOBAL_RE)) {
    const start = match.index;
    const raw = match[0];
    const issueNumber = toSafeIssueNumber(match[1]);
    if (issueNumber === null) continue;
    if (start > lastIndex) {
      tokens.push({ type: 'text', value: text.slice(lastIndex, start) });
    }
    tokens.push({ type: 'issue', issueNumber, raw });
    lastIndex = start + raw.length;
  }
  if (lastIndex < text.length) {
    tokens.push({ type: 'text', value: text.slice(lastIndex) });
  }
  return tokens;
}

const RELEASE_TARGET_REFS = new Set([
  'main',
  'master',
  'origin/main',
  'origin/master',
  'dev',
  'develop',
  'origin/dev',
  'origin/develop',
]);

function buildCustomReleaseRefs(branchRules) {
  const refs = new Set();
  if (!branchRules || typeof branchRules !== 'object') return refs;
  for (const raw of [branchRules.devBranch, branchRules.mainBranch]) {
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const stripped = stripBranchPrefix(trimmed);
    refs.add(trimmed);
    if (stripped) {
      refs.add(stripped);
      refs.add(`origin/${stripped}`);
    }
  }
  return refs;
}

function isRefInSet(ref, refSet) {
  if (!ref || refSet.size === 0) return false;
  if (ref.type !== 'branch' && ref.type !== 'remote') return false;
  return refSet.has(ref.name);
}

function isMainOrHeadRef(ref) {
  return isRefInSet(ref, RELEASE_TARGET_REFS);
}

/**
 * Build an O(V+E) tag ownership and issue-commit/branch index from topological commits, tags, and branches.
 */
export function buildIssueGitIndex({
  commits = [],
  tags = [],
  branches = [],
  headSha = null,
  branchRules = null,
} = {}) {
  const commitList = Array.isArray(commits) ? commits : [];
  const tagList = Array.isArray(tags) ? tags : [];
  const branchList = Array.isArray(branches) ? branches : [];
  const commitMap = new Map();
  for (const c of commitList) {
    if (c?.sha) commitMap.set(c.sha, c);
  }

  const customReleaseRefs = buildCustomReleaseRefs(branchRules);
  const mainTips = new Set();
  if (customReleaseRefs.size > 0) {
    for (const c of commitList) {
      if ((c.refs || []).some((ref) => isRefInSet(ref, customReleaseRefs))) {
        mainTips.add(c.sha);
      }
    }
  }
  if (mainTips.size === 0) {
    for (const c of commitList) {
      if ((c.refs || []).some(isMainOrHeadRef)) {
        mainTips.add(c.sha);
      }
    }
  }
  if (mainTips.size === 0) {
    if (typeof headSha === 'string' && commitMap.has(headSha)) {
      mainTips.add(headSha);
    } else {
      for (const c of commitList) {
        if ((c.refs || []).some((ref) => ref?.isHead || ref?.type === 'head')) {
          mainTips.add(c.sha);
        }
      }
    }
  }

  const reachableFromMain = new Set();
  const mainStack = [...mainTips];
  while (mainStack.length > 0) {
    const sha = mainStack.pop();
    if (!sha || reachableFromMain.has(sha)) continue;
    const commit = commitMap.get(sha);
    if (!commit) continue;
    reachableFromMain.add(sha);
    for (const parentSha of commit.parents || []) {
      if (parentSha && !reachableFromMain.has(parentSha) && commitMap.has(parentSha)) {
        mainStack.push(parentSha);
      }
    }
  }

  // Assign each commit to the oldest tag that reaches it (so tag owns prevTag..tag).
  const commitTagMap = new Map();
  for (let i = tagList.length - 1; i >= 0; i -= 1) {
    const tag = tagList[i];
    if (!tag?.sha || !commitMap.has(tag.sha) || commitTagMap.has(tag.sha)) continue;
    const stack = [tag.sha];
    while (stack.length > 0) {
      const sha = stack.pop();
      if (!sha || commitTagMap.has(sha)) continue;
      const commit = commitMap.get(sha);
      if (!commit) continue;
      commitTagMap.set(sha, tag.name);
      for (const parentSha of commit.parents || []) {
        if (parentSha && !commitTagMap.has(parentSha) && commitMap.has(parentSha)) {
          stack.push(parentSha);
        }
      }
    }
  }

  const tagCommitCounts = new Map();
  let unreleasedCommitCount = 0;
  for (const c of commitList) {
    const tagName = commitTagMap.get(c.sha);
    if (tagName) {
      tagCommitCounts.set(tagName, (tagCommitCounts.get(tagName) || 0) + 1);
    } else if (reachableFromMain.has(c.sha)) {
      unreleasedCommitCount += 1;
    }
  }

  const issueToShas = new Map();
  const commitsBySha = {};

  for (const c of commitList) {
    const seenNums = new Set();
    const issueNumbers = [];
    const addNum = (num) => {
      if (num !== null && !seenNums.has(num)) {
        seenNums.add(num);
        issueNumbers.push(num);
      }
    };

    const textSource = c.body ? `${c.subject || ''}\n${c.body}` : c.subject || '';
    for (const num of extractIssueNumbersFromText(textSource)) {
      addNum(num);
    }
    for (const ref of c.refs || []) {
      if (ref.type === 'branch' || ref.type === 'remote') {
        addNum(extractIssueNumberFromBranch(ref.name, { branchRules }));
      }
    }

    if (issueNumbers.length === 0) continue;

    for (const num of issueNumbers) {
      let list = issueToShas.get(num);
      if (!list) {
        list = [];
        issueToShas.set(num, list);
      }
      list.push(c.sha);
    }

    commitsBySha[c.sha] = {
      sha: c.sha,
      shortSha: c.shortSha,
      parents: c.parents || [],
      refs: c.refs || [],
      authorName: c.authorName || '',
      authorEmail: c.authorEmail || '',
      authoredAt: c.authoredAt || '',
      subject: c.subject || '',
      tag: commitTagMap.get(c.sha) ?? null,
      issueNumbers,
    };
  }

  const tagIndexByName = new Map(tagList.map((t, idx) => [t.name, idx]));
  const tagDateByName = new Map(tagList.map((t) => [t.name, Date.parse(t.date || '')]));

  const issueToBranches = new Map();
  for (const b of branchList) {
    if (!b?.name) continue;
    const num = extractIssueNumberFromBranch(b.name, { branchRules });
    if (num === null) continue;
    let mapByKey = issueToBranches.get(num);
    if (!mapByKey) {
      mapByKey = new Map();
      issueToBranches.set(num, mapByKey);
    }
    const scope = b.scope === 'remote' ? 'remote' : 'local';
    const key = `${scope}:${b.name}`;
    if (!mapByKey.has(key)) {
      mapByKey.set(key, {
        name: b.name,
        scope,
        sha: b.sha || '',
        shortSha: b.shortSha || (b.sha ? b.sha.slice(0, 7) : ''),
        isHead: Boolean(b.isHead),
        upstream: b.upstream || null,
        ahead: Number.isFinite(Number(b.ahead)) ? Number(b.ahead) : 0,
        behind: Number.isFinite(Number(b.behind)) ? Number(b.behind) : 0,
        gone: Boolean(b.gone),
        committerDate: b.committerDate || '',
      });
    }
  }

  const allIssueNumbers = new Set([...issueToShas.keys(), ...issueToBranches.keys()]);

  const issues = {};
  for (const num of allIssueNumbers) {
    const rawShas = issueToShas.get(num) || [];
    const shas = [...new Set(rawShas)];
    const uniqueTagsSet = new Set();
    for (const sha of shas) {
      const t = commitTagMap.get(sha);
      if (t) uniqueTagsSet.add(t);
    }
    const uniqueTags = [...uniqueTagsSet].sort(
      (a, b) =>
        (tagIndexByName.get(a) ?? Number.MAX_SAFE_INTEGER) -
        (tagIndexByName.get(b) ?? Number.MAX_SAFE_INTEGER),
    );
    const newestTag = uniqueTags[0] ?? null;

    const unreleasedMainCommits = shas.filter(
      (sha) => !commitTagMap.has(sha) && reachableFromMain.has(sha),
    );

    let releaseTag = newestTag;
    if (!newestTag) {
      releaseTag = null;
    } else if (unreleasedMainCommits.length > 0) {
      const tagTs = tagDateByName.get(newestTag);
      const hasNewerMainCommit = unreleasedMainCommits.some((sha) => {
        const commitTs = Date.parse(commitMap.get(sha)?.authoredAt || '');
        if (Number.isNaN(tagTs) || Number.isNaN(commitTs)) return true;
        return commitTs > tagTs;
      });
      if (hasNewerMainCommit) {
        releaseTag = null;
      }
    }

    const branchMap = issueToBranches.get(num);
    const sortedBranches = branchMap
      ? [...branchMap.values()].sort((a, b) => {
          if (a.isHead !== b.isHead) return a.isHead ? -1 : 1;
          if (a.scope !== b.scope) return a.scope === 'local' ? -1 : 1;
          return String(b.committerDate || '').localeCompare(String(a.committerDate || ''));
        })
      : [];

    issues[String(num)] = {
      commitShas: shas,
      tags: uniqueTags,
      releaseTag,
      hasUnreleasedCommits: unreleasedMainCommits.length > 0,
      branches: sortedBranches,
    };
  }

  return {
    tags: tagList.map((t, idx) => ({
      name: t.name,
      sha: t.sha,
      date: t.date || '',
      message: t.message || '',
      prevTag: tagList[idx + 1]?.name ?? null,
      commitCount: tagCommitCounts.get(t.name) ?? 0,
    })),
    unreleasedCommitCount,
    issues,
    commitsBySha,
  };
}

const TIMELINE_KIND_PRIORITY = {
  release: 4,
  drive: 3,
  branch: 2,
  commit: 1,
};

/**
 * Build a newest-first unified timeline combining commits, standalone branches,
 * release tag, and linked Google Drive document for a single issue.
 */
export function buildIssueTimeline({
  link = null,
  commitsBySha = {},
  tags = [],
  driveLink = null,
} = {}) {
  const linkedBranches = Array.isArray(link?.branches) ? link.branches : [];
  const branchesBySha = new Map();
  for (const b of linkedBranches) {
    if (!b?.sha) continue;
    let list = branchesBySha.get(b.sha);
    if (!list) {
      list = [];
      branchesBySha.set(b.sha, list);
    }
    list.push(b);
  }

  const events = [];
  const emittedCommitShas = new Set();

  for (const sha of link?.commitShas || []) {
    const commit = commitsBySha?.[sha];
    if (!commit) continue;
    emittedCommitShas.add(commit.sha);
    events.push({
      kind: 'commit',
      id: `commit:${commit.sha}`,
      timestamp: commit.authoredAt || '',
      sha: commit.sha,
      shortSha: commit.shortSha,
      subject: commit.subject,
      tag: commit.tag ?? null,
      branches: branchesBySha.get(commit.sha) || [],
    });
  }

  for (const b of linkedBranches) {
    if (b?.sha && emittedCommitShas.has(b.sha)) continue;
    events.push({
      kind: 'branch',
      id: `branch:${b.scope}:${b.name}`,
      timestamp: b.committerDate || '',
      branch: b,
    });
  }

  if (link?.releaseTag) {
    const tagObj = (Array.isArray(tags) ? tags : []).find((t) => t?.name === link.releaseTag);
    events.push({
      kind: 'release',
      id: `release:${link.releaseTag}`,
      timestamp: tagObj?.date || '',
      tagName: link.releaseTag,
      prevTag: tagObj?.prevTag ?? null,
    });
  }

  if (driveLink?.fileId) {
    events.push({
      kind: 'drive',
      id: `drive:${driveLink.fileId}`,
      timestamp: driveLink.completedAt || driveLink.updatedAt || '',
      driveLink,
    });
  }

  events.sort((a, b) => {
    const aTs = Date.parse(a.timestamp || '');
    const bTs = Date.parse(b.timestamp || '');
    const aValid = !Number.isNaN(aTs);
    const bValid = !Number.isNaN(bTs);
    if (aValid && bValid && aTs !== bTs) return bTs - aTs;
    if (aValid !== bValid) return aValid ? -1 : 1;
    const pDiff = (TIMELINE_KIND_PRIORITY[b.kind] || 0) - (TIMELINE_KIND_PRIORITY[a.kind] || 0);
    if (pDiff !== 0) return pDiff;
    return a.id.localeCompare(b.id);
  });

  return events;
}

/**
 * Group GitHub issues into Open, Unreleased, per-tag release groups, and Untagged closed issues.
 */
export function groupIssuesByRelease({
  issues = [],
  gitIndex = null,
  branchIssueNumber = null,
  searchQuery = '',
} = {}) {
  const q = typeof searchQuery === 'string' ? searchQuery.trim().toLowerCase() : '';

  const matchesQuery = (issue, link) => {
    if (!q) return true;
    if (String(issue.number).includes(q)) return true;
    if ((issue.title || '').toLowerCase().includes(q)) return true;
    if ((issue.labels || []).some((l) => (l.name || '').toLowerCase().includes(q))) return true;
    if ((link?.releaseTag || '').toLowerCase().includes(q)) return true;
    if ((link?.tags || []).some((t) => t.toLowerCase().includes(q))) return true;
    return false;
  };

  const openIssues = [];
  const unreleasedIssues = [];
  const untaggedIssues = [];
  const byTag = new Map();

  for (const issue of issues || []) {
    const isClosed = String(issue.state).toUpperCase() === 'CLOSED';
    const link = gitIndex?.issues?.[String(issue.number)] ?? null;

    if (!isClosed) {
      if (matchesQuery(issue, link)) {
        openIssues.push(issue);
      }
      continue;
    }

    if (!link || !Array.isArray(link.commitShas) || link.commitShas.length === 0) {
      if (matchesQuery(issue, null)) {
        untaggedIssues.push(issue);
      }
      continue;
    }

    if (link.releaseTag === null) {
      if (link.hasUnreleasedCommits === false) {
        if (matchesQuery(issue, link)) {
          untaggedIssues.push(issue);
        }
        continue;
      }
      if (matchesQuery(issue, link) || '미배포'.includes(q) || 'unreleased'.includes(q)) {
        unreleasedIssues.push(issue);
      }
      continue;
    }

    if (matchesQuery(issue, link) || link.releaseTag.toLowerCase().includes(q)) {
      let bucket = byTag.get(link.releaseTag);
      if (!bucket) {
        bucket = [];
        byTag.set(link.releaseTag, bucket);
      }
      bucket.push(issue);
    }
  }

  if (branchIssueNumber !== null && openIssues.length > 1) {
    openIssues.sort((a, b) => {
      const aMatch = a.number === branchIssueNumber ? 0 : 1;
      const bMatch = b.number === branchIssueNumber ? 0 : 1;
      return aMatch - bMatch;
    });
  }

  const allTagGroups = (gitIndex?.tags || []).map((tag) => ({
    tag,
    issues: byTag.get(tag.name) || [],
  }));

  const tagGroups = q
    ? allTagGroups.filter(
        (group) => group.issues.length > 0 || group.tag.name.toLowerCase().includes(q),
      )
    : allTagGroups;

  return {
    openIssues,
    unreleasedIssues,
    tagGroups,
    untaggedIssues,
  };
}

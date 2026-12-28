const MAX_ISSUE_EVENTS = 50;

/**
 * In-memory revision tracker & gitWatcher lease manager for lightweight MCP App sync polling.
 */
export function createSyncState({ gitWatcher = null, leaseTtlMs = 60_000, now = Date.now } = {}) {
  let globalGitRev = 0;
  let globalIssuesRev = 0;
  let prunedUpToRev = 0;

  /** @type {Map<string, { rev: number, refsRev: number, workingTreeRev: number, subRepoRevs: Map<string, number> }>} */
  const gitByRepo = new Map();
  /** @type {Map<string, number>} */
  const maxIssueRevByRepo = new Map();
  /** @type {Map<string, number>} */
  const maxIssueRevBySlug = new Map();
  let maxGlobalIssueRev = 0;
  /** @type {Array<{ rev: number, repoPath: string | null, remoteSlug: string | null, issueNumber: number | null }>} */
  const issueEvents = [];

  /** @type {Map<string, unknown>} */
  const knownGitByRepo = new Map();

  /** @type {Map<string, { targets: Set<string>, timer: ReturnType<typeof setTimeout> | null, multiRepo: boolean }>} */
  const leases = new Map();

  function recordGitInfo(repoPath, gitInfo) {
    if (!repoPath || !gitInfo || typeof gitInfo !== 'object') return;
    knownGitByRepo.set(repoPath, gitInfo);
  }

  function getKnownGitInfo(repoPath) {
    return repoPath ? (knownGitByRepo.get(repoPath) ?? null) : null;
  }

  function applyGitBump(repoPath, { refsChanged, workingTreeChanged, changedSubRepoPath = null }) {
    globalGitRev += 1;
    let entry = gitByRepo.get(repoPath);
    if (!entry) {
      entry = { rev: 0, refsRev: 0, workingTreeRev: 0, subRepoRevs: new Map() };
      gitByRepo.set(repoPath, entry);
    }
    entry.rev = globalGitRev;
    if (refsChanged) entry.refsRev = globalGitRev;
    if (workingTreeChanged) entry.workingTreeRev = globalGitRev;
    if (changedSubRepoPath) entry.subRepoRevs.set(changedSubRepoPath, globalGitRev);
  }

  function bumpGit(
    repoPath,
    { refsChanged = false, workingTreeChanged = true, changedSubRepoPath = null } = {},
  ) {
    if (!repoPath) return;
    const flags = {
      refsChanged: Boolean(refsChanged),
      workingTreeChanged: Boolean(workingTreeChanged),
    };
    applyGitBump(repoPath, { ...flags, changedSubRepoPath });

    // Propagate sub-repo changes to any leased multi-repo parent watching that sub-repo.
    if (!changedSubRepoPath) {
      for (const [parentPath, lease] of leases.entries()) {
        if (parentPath !== repoPath && lease.multiRepo && lease.targets.has(repoPath)) {
          applyGitBump(parentPath, { ...flags, changedSubRepoPath: repoPath });
        }
      }
    }
  }

  function bumpIssues({ repoPath = null, remoteSlug = null, issueNumber = null } = {}) {
    globalIssuesRev += 1;
    const repo = typeof repoPath === 'string' && repoPath ? repoPath : null;
    const slug = typeof remoteSlug === 'string' && remoteSlug ? remoteSlug : null;
    const num = Number.isInteger(issueNumber) && issueNumber > 0 ? issueNumber : null;

    if (repo) maxIssueRevByRepo.set(repo, globalIssuesRev);
    if (slug) maxIssueRevBySlug.set(slug, globalIssuesRev);
    if (!repo && !slug) maxGlobalIssueRev = globalIssuesRev;

    issueEvents.push({ rev: globalIssuesRev, repoPath: repo, remoteSlug: slug, issueNumber: num });
    if (issueEvents.length > MAX_ISSUE_EVENTS) {
      const dropped = issueEvents.shift();
      if (dropped && dropped.rev > prunedUpToRev) {
        prunedUpToRev = dropped.rev;
      }
    }
  }

  function getSnapshot({
    repoPath = null,
    gitRepoPath = null,
    remoteSlug = null,
    sinceGitRev = null,
    sinceIssuesRev = null,
  } = {}) {
    const gitEntry = repoPath ? (gitByRepo.get(repoPath) ?? null) : null;
    const gitRev = gitEntry?.rev ?? 0;
    let gitChange = null;
    if (gitEntry) {
      const baseline = sinceGitRev ?? 0;
      const refsChanged =
        sinceGitRev !== null ? gitEntry.refsRev > baseline : gitEntry.refsRev === gitEntry.rev;
      const workingTreeChanged =
        sinceGitRev !== null
          ? gitEntry.workingTreeRev > baseline
          : gitEntry.workingTreeRev === gitEntry.rev;
      const changedSubs = [];
      for (const [subPath, subRev] of gitEntry.subRepoRevs.entries()) {
        if (sinceGitRev !== null ? subRev > baseline : subRev === gitEntry.rev) {
          changedSubs.push(subPath);
        }
      }
      gitChange = {
        refsChanged,
        workingTreeChanged,
        changedSubRepoPath: changedSubs.length === 1 ? changedSubs[0] : null,
      };
    }

    const issuesRev = Math.max(
      maxGlobalIssueRev,
      repoPath ? (maxIssueRevByRepo.get(repoPath) ?? 0) : 0,
      gitRepoPath ? (maxIssueRevByRepo.get(gitRepoPath) ?? 0) : 0,
      remoteSlug ? (maxIssueRevBySlug.get(remoteSlug) ?? 0) : 0,
    );

    const matchingEvents = issueEvents.filter(
      (ev) =>
        (!ev.repoPath && !ev.remoteSlug) ||
        (repoPath && ev.repoPath === repoPath) ||
        (gitRepoPath && ev.repoPath === gitRepoPath) ||
        (remoteSlug && ev.remoteSlug === remoteSlug),
    );
    const issueBaseline = sinceIssuesRev ?? 0;
    const deltaEvents =
      sinceIssuesRev !== null
        ? matchingEvents.filter((ev) => ev.rev > issueBaseline)
        : matchingEvents.filter((ev) => ev.rev === issuesRev);

    let issueNumber = null;
    if (
      (sinceIssuesRev === null || issueBaseline >= prunedUpToRev) &&
      deltaEvents.length > 0 &&
      deltaEvents.every((ev) => ev.issueNumber !== null)
    ) {
      const uniqueNums = new Set(deltaEvents.map((ev) => ev.issueNumber));
      if (uniqueNums.size === 1) {
        issueNumber = [...uniqueNums][0];
      }
    }

    const latestEvent = deltaEvents.at(-1) ?? matchingEvents.at(-1) ?? null;

    return {
      gitRev,
      gitChange,
      issuesRev,
      issuesInvalidated:
        issuesRev > 0
          ? {
              issueNumber,
              remoteSlug: latestEvent?.remoteSlug ?? remoteSlug ?? null,
            }
          : null,
      at: now(),
    };
  }

  function releaseLease(rootPath) {
    const lease = leases.get(rootPath);
    if (!lease) return;
    if (lease.timer) {
      clearTimeout(lease.timer);
      lease.timer = null;
    }
    for (const target of lease.targets) {
      gitWatcher?.release(target);
    }
    lease.targets.clear();
    leases.delete(rootPath);
  }

  function touchWatchLease(repoPath, gitInfo) {
    if (gitInfo) recordGitInfo(repoPath, gitInfo);
    if (!gitWatcher || !repoPath) return;

    const info = gitInfo ?? getKnownGitInfo(repoPath);
    const watchTargets =
      info?.isGitRepo && info?.repoPath
        ? [info.repoPath]
        : info?.isMultiRepo && Array.isArray(info.subRepos)
          ? Array.from(new Set(info.subRepos.map((r) => r.repoPath).filter(Boolean)))
          : [];

    if (watchTargets.length === 0) {
      releaseLease(repoPath);
      return;
    }

    const nextTargets = new Set(watchTargets);
    let lease = leases.get(repoPath);
    if (!lease) {
      lease = {
        targets: new Set(),
        timer: null,
        multiRepo: Boolean(info?.isMultiRepo),
      };
      leases.set(repoPath, lease);
    } else {
      lease.multiRepo = Boolean(info?.isMultiRepo);
    }

    for (const existing of [...lease.targets]) {
      if (!nextTargets.has(existing)) {
        gitWatcher.release(existing);
        lease.targets.delete(existing);
      }
    }
    for (const target of nextTargets) {
      if (!lease.targets.has(target)) {
        lease.targets.add(target);
        void gitWatcher.acquire(target);
      }
    }

    if (lease.timer) clearTimeout(lease.timer);
    lease.timer = setTimeout(() => {
      releaseLease(repoPath);
    }, leaseTtlMs);
    lease.timer.unref?.();
  }

  function getMultiRepoParentsFor(subRepoPath) {
    const parents = [];
    for (const [parentPath, lease] of leases.entries()) {
      if (lease.multiRepo && parentPath !== subRepoPath && lease.targets.has(subRepoPath)) {
        parents.push(parentPath);
      }
    }
    return parents;
  }

  function forgetRepo(repoPath) {
    if (!repoPath) return;
    releaseLease(repoPath);
    knownGitByRepo.delete(repoPath);
    gitByRepo.delete(repoPath);
  }

  function close() {
    for (const rootPath of [...leases.keys()]) {
      releaseLease(rootPath);
    }
  }

  return {
    recordGitInfo,
    getKnownGitInfo,
    bumpGit,
    bumpIssues,
    getSnapshot,
    touchWatchLease,
    releaseLease,
    forgetRepo,
    getMultiRepoParentsFor,
    close,
  };
}

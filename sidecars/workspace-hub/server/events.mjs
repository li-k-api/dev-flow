/** Revision and cache invalidation hub for open panels (polled via `/api/sync`). */
export function createEventHub({
  resolveRepoContext,
  invalidateGitContextCache,
  syncState = null,
}) {
  function broadcastEvent(eventName, payload) {
    if (eventName === 'issues-invalidated' || eventName === 'issues') {
      syncState?.bumpIssues({
        repoPath: payload?.repoPath ?? null,
        remoteSlug: payload?.remoteSlug ?? null,
        issueNumber: payload?.issueNumber ?? null,
      });
    }
  }

  async function broadcastRepoState(repoPath) {
    invalidateGitContextCache({ refsChanged: true });
    const { git: gitInfo } = await resolveRepoContext(repoPath);
    const resolvedPath = gitInfo.repoPath ?? repoPath;
    syncState?.recordGitInfo(resolvedPath, gitInfo);
    syncState?.bumpGit(resolvedPath, { refsChanged: true, workingTreeChanged: true });
  }

  async function broadcastGitChanged({
    repoPath: changedRepoPath,
    refsChanged,
    workingTreeChanged,
  }) {
    invalidateGitContextCache({ refsChanged: Boolean(refsChanged) });
    const { git: gitInfo } = await resolveRepoContext(changedRepoPath);
    const resolvedChangedPath = gitInfo.repoPath ?? changedRepoPath;
    syncState?.recordGitInfo(resolvedChangedPath, gitInfo);
    syncState?.bumpGit(resolvedChangedPath, { refsChanged, workingTreeChanged });

    const parentPaths = new Set(syncState?.getMultiRepoParentsFor(changedRepoPath) ?? []);
    for (const parentPath of parentPaths) {
      try {
        const { git: parentGit } = await resolveRepoContext(parentPath);
        syncState?.recordGitInfo(parentPath, parentGit);
      } catch {
        // Ignore parent refresh failure during rapid watcher events
      }
    }
  }

  return { broadcastEvent, broadcastRepoState, broadcastGitChanged };
}

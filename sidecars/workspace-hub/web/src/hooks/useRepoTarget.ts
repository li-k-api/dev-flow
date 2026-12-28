import { useCallback, useRef, useState } from 'react';
import { apiFetch } from '@/lib/sidecar';
import type { GitInfo, SubRepoInfo } from '@/types';

function pickDefaultSubRepo(
  subRepos: SubRepoInfo[],
  rememberedPath?: string | null,
): string | null {
  if (!Array.isArray(subRepos) || subRepos.length === 0) return null;
  if (rememberedPath && subRepos.some((r) => r.repoPath === rememberedPath)) return rememberedPath;
  const dirtyRepo = subRepos.find((r) => (r.dirtyCount ?? 0) > 0);
  if (dirtyRepo) return dirtyRepo.repoPath;
  const remoteRepo = subRepos.find((r) => Boolean(r.remoteSlug));
  if (remoteRepo) return remoteRepo.repoPath;
  return subRepos[0].repoPath;
}

function toEffectiveGitInfo(subRepo: SubRepoInfo): GitInfo {
  return {
    isGitRepo: true,
    repoPath: subRepo.repoPath,
    branch: subRepo.branch ?? null,
    headSha: subRepo.headSha ?? null,
    shortSha: subRepo.shortSha ?? null,
    isMerge: subRepo.isMerge ?? false,
    dirtyCount: subRepo.dirtyCount ?? 0,
    remoteUrl: subRepo.remoteUrl ?? null,
    remoteSlug: subRepo.remoteSlug ?? null,
  };
}

function hasSubRepos(info: GitInfo | null): info is GitInfo & { subRepos: SubRepoInfo[] } {
  return Boolean(info?.isMultiRepo && Array.isArray(info.subRepos) && info.subRepos.length > 0);
}

/**
 * Which folder the panel shows (the workspace root) and which git repo the Issue and Graph
 * tabs follow: the root itself, or the selected sub-repo when the root holds several repos.
 *
 * The refs mirror the state for async callbacks (sync, fetches) that must see the latest
 * values without re-subscribing.
 */
export function useRepoTarget() {
  const [repoPath, setRepoPathState] = useState<string | null>(null);
  const [git, setGitState] = useState<GitInfo | null>(null);
  const [selectedSubRepoPath, setSelectedSubRepoPathState] = useState<string | null>(null);

  const repoPathRef = useRef<string | null>(null);
  const gitRef = useRef<GitInfo | null>(null);
  const selectedSubRepoPathRef = useRef<string | null>(null);
  const activeGitTargetPathRef = useRef<string | null>(null);
  const effectiveGitRef = useRef<GitInfo | null>(null);
  // Sub-repo last chosen per workspace, so switching back restores it.
  const rememberedSubRepoRef = useRef<Map<string, string>>(new Map());

  const isMultiRepo = hasSubRepos(git);
  const subRepos = isMultiRepo ? git.subRepos : [];
  const activeSubRepo = isMultiRepo
    ? (subRepos.find((r) => r.repoPath === selectedSubRepoPath) ?? subRepos[0] ?? null)
    : null;
  const activeGitTargetPath = isMultiRepo ? (activeSubRepo?.repoPath ?? null) : repoPath;
  const effectiveGit = activeSubRepo ? toEffectiveGitInfo(activeSubRepo) : git;
  activeGitTargetPathRef.current = activeGitTargetPath;
  effectiveGitRef.current = effectiveGit;

  const setGit = useCallback((next: GitInfo | null) => {
    gitRef.current = next;
    setGitState(next);
  }, []);

  const setSelectedSubRepo = useCallback((next: string | null) => {
    selectedSubRepoPathRef.current = next;
    setSelectedSubRepoPathState(next);
  }, []);

  /** Point the git target at `subPath` within `info` (or at the root when null). */
  const pointTargetAt = useCallback(
    (info: GitInfo | null, subPath: string | null, rootPath: string | null) => {
      const sub =
        subPath && hasSubRepos(info) ? info.subRepos.find((r) => r.repoPath === subPath) : null;
      if (hasSubRepos(info)) {
        activeGitTargetPathRef.current = subPath;
        effectiveGitRef.current = sub ? toEffectiveGitInfo(sub) : info;
      } else {
        activeGitTargetPathRef.current = info?.repoPath || rootPath;
        effectiveGitRef.current = info;
      }
    },
    [],
  );

  /** A workspace finished opening. */
  const openWorkspace = useCallback(
    (resolvedPath: string | null, info: GitInfo | null) => {
      setGit(info);
      repoPathRef.current = resolvedPath;
      setRepoPathState(resolvedPath);
      const subPath =
        hasSubRepos(info) && resolvedPath
          ? pickDefaultSubRepo(info.subRepos, rememberedSubRepoRef.current.get(resolvedPath))
          : null;
      if (subPath && resolvedPath) rememberedSubRepoRef.current.set(resolvedPath, subPath);
      setSelectedSubRepo(subPath);
      pointTargetAt(info, subPath, resolvedPath);
    },
    [pointTargetAt, setGit, setSelectedSubRepo],
  );

  /** Fresh git facts for the open workspace; returns the git target they resolve to. */
  const applyGitUpdate = useCallback(
    (info: GitInfo, rootPath: string | null): string | null => {
      setGit(info);
      if (hasSubRepos(info)) {
        const currentValid = info.subRepos.some(
          (r) => r.repoPath === selectedSubRepoPathRef.current,
        );
        const subPath = currentValid
          ? selectedSubRepoPathRef.current
          : pickDefaultSubRepo(
              info.subRepos,
              rootPath ? rememberedSubRepoRef.current.get(rootPath) : null,
            );
        if (subPath !== selectedSubRepoPathRef.current) setSelectedSubRepo(subPath);
        pointTargetAt(info, subPath, rootPath);
      } else {
        if (selectedSubRepoPathRef.current !== null) setSelectedSubRepo(null);
        pointTargetAt(info, null, rootPath);
      }
      return activeGitTargetPathRef.current;
    },
    [pointTargetAt, setGit, setSelectedSubRepo],
  );

  /** The user picked another sub-repo; returns it. */
  const selectSubRepo = useCallback(
    (subPath: string): SubRepoInfo | null => {
      const root = repoPathRef.current;
      if (root) rememberedSubRepoRef.current.set(root, subPath);
      setSelectedSubRepo(subPath);
      pointTargetAt(gitRef.current, subPath, root);
      return hasSubRepos(gitRef.current)
        ? (gitRef.current.subRepos.find((r) => r.repoPath === subPath) ?? null)
        : null;
    },
    [pointTargetAt, setSelectedSubRepo],
  );

  /** No workspace is open any more. */
  const clearWorkspace = useCallback(() => {
    repoPathRef.current = null;
    setRepoPathState(null);
    setSelectedSubRepo(null);
    activeGitTargetPathRef.current = null;
    effectiveGitRef.current = null;
    setGit(null);
  }, [setGit, setSelectedSubRepo]);

  /** Ask the server for the workspace's git facts again. */
  const refreshState = useCallback(
    async (targetRepo: string | null) => {
      if (!targetRepo) return null;
      const data = await apiFetch<{ git: GitInfo }>(
        `/api/state?repoPath=${encodeURIComponent(targetRepo)}`,
      );
      setGit(data.git);
      return data.git;
    },
    [setGit],
  );

  return {
    repoPath,
    git,
    subRepos,
    activeSubRepo,
    activeGitTargetPath,
    effectiveGit,
    repoPathRef,
    gitRef,
    activeGitTargetPathRef,
    effectiveGitRef,
    openWorkspace,
    applyGitUpdate,
    selectSubRepo,
    clearWorkspace,
    refreshState,
  };
}

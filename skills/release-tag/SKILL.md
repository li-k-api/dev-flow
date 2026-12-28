---
name: release-tag
description: >-
  Create a 3-part SemVer (`*.*.*`) annotated Git release tag on `main` so
  Dev Flow groups unreleased commits and closed issues under that release. Use
  when the user asks to tag a release or deployment (e.g. "release-tag",
  "배포 태그 만들어줘", "릴리즈 태깅해줘").
---

# Release Tag Workflow

Group unreleased commits and linked issues on `main` under a 3-part SemVer (`*.*.*`) annotated Git tag so Dev Flow displays per-release issue history.

## Steps

### 1. Inspect `main` & Unreleased Commits

1. Check repository state:
   - Run `git status --porcelain` and `git branch --show-current`.
   - If the working tree has uncommitted changes, stop and inform the user before tagging.
   - Verify `main` exists (`git rev-parse --verify main`). If `main` does not exist, stop and ask the user which branch holds releases.
2. Check `dev` for unmerged commits (if `dev` exists):
   - Run `git rev-parse -q --verify refs/heads/dev`.
   - If `dev` exists, inspect `git log main..dev --oneline`.
   - If `main..dev` has unmerged commits:
     - Inform the user first with a summary of the unmerged `main..dev` commits (and any referenced `#<number>` issues) and ask whether to merge `dev` into `main` before creating the release tag.
     - Do **not** merge automatically without user confirmation.
     - If the user confirms merging: switch to `main` (`git checkout main`) and run `git merge dev`. If a merge conflict occurs, do **not** force-resolve silently—stop and report the conflicting files to the user.
     - If the user declines merging: stop if they want to hold off, or switch to `main` (`git checkout main`) and continue only if they explicitly ask to tag `main` as-is without `dev`.
3. If not currently on `main` (and not already handled by the `dev` merge above):
   - Check whether the current branch has unmerged commits (`git log main..HEAD --oneline`), ask the user before switching (`git checkout main`), or stop if the current branch has unmerged commits intended for the release.
4. Find the latest existing tag on `main` (if any):
   - Run `git describe --tags --abbrev=0 main` (or `git tag --merged main --sort=-v:refname --sort=-creatordate`).
5. Collect unreleased commits and referenced issues:
   - If a previous tag `<prevTag>` exists, inspect `git log <prevTag>..main --oneline`.
   - If no tag exists yet, inspect `git log main --oneline`.
   - If there are zero commits since `<prevTag>`, inform the user that there is nothing new to tag and stop.
   - Extract `#<number>` issue references from commit subjects/bodies (and fetch issue titles with `gh issue list --state all --limit 50 --json number,title,state` if `gh` is connected) to prepare a clear summary of what will be included in this release.

### 2. Determine the `*.*.*` Version

1. Determine the tag prefix convention from existing tags (use `v` if existing tags start with `v` or if no tags exist yet, or keep bare `*.*.*` if the repo already uses bare `*.*.*`).
2. **If the user provided a version** (e.g., `0.2.0` or `v0.2.0`):
   - Validate that the version matches 3-part SemVer (`^\d+\.\d+\.\d+$`, with optional `v` prefix). If invalid, ask the user for a valid `*.*.*` version.
   - Apply the repo's prefix convention unless the user explicitly specified otherwise.
3. **If the user did NOT provide a version**:
   - Summarize the unreleased commits and linked issues for the user.
   - Propose an appropriate next `*.*.*` version based on the changes since `<prevTag>` (or `v0.1.0` for an initial tag):
     - Breaking/major change → bump major (`X+1.0.0`)
     - New feature (`feat` / `[기능]`) → bump minor (`X.Y+1.0`)
     - Fixes/improvements/chores only (`fix`, `chore`, `refactor`, `[버그]`, `[개선]`) → bump patch (`X.Y.Z+1`)
   - Ask the user to confirm the suggested version or enter a different `*.*.*` version before creating the tag.
4. Check for tag collisions (`git rev-parse -q --verify "refs/tags/<tag>"`). If the tag already exists, stop and ask the user for another version.

### 3. Create the Annotated Tag

1. Draft a concise Korean tag message summarizing the release and linked issues (e.g., `릴리즈 <tag>: <핵심 변경 요약>` with `- #<number> <제목>` lines in the tag body when applicable).
2. Create an **annotated** tag on `main` (so Dev Flow records the tag date and release message accurately):
   - `git tag -a <tag> -m "<subject>" -m "<body>" main` (or single `-m` if concise).
3. **Remote push confirmation**:
   - Do **not** run `git push origin <tag>` automatically unless the user explicitly asked to push.
   - Ask whether to push the new tag to `origin` (noting that pushing a tag may trigger CI/CD workflows).

### 4. Verify & Report

1. Confirm the tag was created on `main`:
   - `git tag -n1 <tag>`
   - `git log -1 --decorate <tag>`
2. Report the created tag name, target commit SHA, whether it was pushed to remote, and the list of commits/issues grouped into this release.
3. Note that Dev Flow automatically refreshes its Issue and Graph tabs after `git` commands complete.

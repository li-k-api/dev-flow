const GENERATED_OR_LOCK_BASENAMES = new Set([
  'package-lock.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'bun.lockb',
  'bun.lock',
  'cargo.lock',
  'go.sum',
  'poetry.lock',
  'pipfile.lock',
  'composer.lock',
  'gemfile.lock',
]);

const GENERATED_OR_LOCK_PATTERNS = [/\.min\.(js|css|mjs|cjs)$/i, /\.map$/i];

/**
 * Return true for lockfiles, minified assets, source maps, and compiled MCP bundles
 * whose raw diffs should be omitted to avoid flooding chat context.
 */
export function isGeneratedOrLockPath(relPath) {
  if (typeof relPath !== 'string' || !relPath.trim()) return false;
  const norm = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const lower = norm.toLowerCase();
  if (lower.startsWith('mcp-server/dist/')) return true;
  const base = lower.split('/').pop() || '';
  if (GENERATED_OR_LOCK_BASENAMES.has(base)) return true;
  return GENERATED_OR_LOCK_PATTERNS.some((re) => re.test(base));
}

function truncateUtf8ByLine(text, maxBytes) {
  if (typeof text !== 'string' || !text) {
    return { text: '', truncated: false };
  }
  if (Buffer.byteLength(text, 'utf-8') <= maxBytes) {
    return { text, truncated: false };
  }
  const lines = text.split('\n');
  const out = [];
  let bytes = 0;
  for (const line of lines) {
    const lineBytes = Buffer.byteLength(line, 'utf-8') + (out.length > 0 ? 1 : 0);
    if (bytes + lineBytes > maxBytes) {
      break;
    }
    out.push(line);
    bytes += lineBytes;
  }
  if (out.length === 0) {
    // Single huge line: slice safely without breaking surrogate pairs by trimming buffer
    const buf = Buffer.from(text, 'utf-8');
    let sliced = buf.subarray(0, maxBytes).toString('utf-8');
    if (sliced.endsWith('\uFFFD')) sliced = sliced.slice(0, -1);
    return { text: `${sliced}\n... (파일 diff가 길어 잘림)`, truncated: true };
  }
  return { text: `${out.join('\n')}\n... (파일 diff가 길어 잘림)`, truncated: true };
}

/**
 * Keep every file in summary metadata while omitting generated/binary diffs and
 * bounding per-file and total UTF-8 diff byte budgets.
 */
export function truncateDiffBundle(
  fileEntries,
  { maxFileBytes = 6000, maxTotalBytes = 32000 } = {},
) {
  const entries = Array.isArray(fileEntries) ? fileEntries : [];
  const files = [];
  const diffChunks = [];
  const omittedDiffFiles = [];
  let includedDiffCount = 0;
  let totalBytes = 0;
  let truncated = false;
  let totalAdditions = 0;
  let totalDeletions = 0;

  for (const entry of entries) {
    if (!entry?.path) continue;
    const additions = typeof entry.additions === 'number' ? entry.additions : null;
    const deletions = typeof entry.deletions === 'number' ? entry.deletions : null;
    if (additions !== null) totalAdditions += additions;
    if (deletions !== null) totalDeletions += deletions;

    let skippedReason = entry.skippedReason || null;
    let fileTruncated = false;

    if (!skippedReason) {
      if (entry.isBinary) {
        skippedReason = '바이너리 파일 diff 생략';
      } else if (isGeneratedOrLockPath(entry.path)) {
        skippedReason = '자동 생성/락파일 diff 생략';
      }
    }

    const rawDiff = typeof entry.diff === 'string' ? entry.diff.trimEnd() : '';
    if (skippedReason) {
      omittedDiffFiles.push({ path: entry.path, reason: skippedReason });
    } else if (rawDiff) {
      if (totalBytes >= maxTotalBytes) {
        skippedReason = '전체 크기 제한으로 diff 생략';
        truncated = true;
        omittedDiffFiles.push({ path: entry.path, reason: skippedReason });
      } else {
        const remaining = maxTotalBytes - totalBytes;
        const budget = Math.min(maxFileBytes, remaining);
        const clipped = truncateUtf8ByLine(rawDiff, budget);
        if (clipped.truncated) {
          fileTruncated = true;
          truncated = true;
        }
        const chunkBytes = Buffer.byteLength(clipped.text, 'utf-8');
        if (chunkBytes > 0) {
          diffChunks.push(clipped.text);
          totalBytes += chunkBytes + 2;
          includedDiffCount += 1;
        }
      }
    }

    files.push({
      path: entry.path,
      oldPath: entry.oldPath ?? null,
      status: entry.status || 'M',
      staged: Boolean(entry.staged),
      unstaged: Boolean(entry.unstaged),
      additions,
      deletions,
      isBinary: Boolean(entry.isBinary),
      skippedReason,
      truncated: fileTruncated,
    });
  }

  return {
    files,
    diffText: diffChunks.join('\n\n'),
    includedDiffCount,
    omittedDiffFiles,
    truncated,
    totalAdditions,
    totalDeletions,
  };
}

function formatScopeLabel(resolvedMode, baseRef) {
  if (resolvedMode === 'staged') return 'Staged 변경';
  if (resolvedMode === 'branch')
    return baseRef ? `브랜치 전체 변경 (${baseRef} 기준)` : '브랜치 전체 변경';
  return '작업 트리 전체 변경';
}

function formatStatPart(file) {
  if (file.isBinary) return 'binary';
  const parts = [];
  if (typeof file.additions === 'number') parts.push(`+${file.additions}`);
  if (typeof file.deletions === 'number') parts.push(`-${file.deletions}`);
  return parts.length > 0 ? parts.join(' ') : '-';
}

/**
 * Render a concise Markdown summary header for diff-based AI prompts.
 */
export function formatDiffBundleSummary(bundle) {
  const files = Array.isArray(bundle?.files) ? bundle.files : [];
  const lines = [
    `- 브랜치: \`${bundle?.branch || '(알 수 없음)'}\``,
    `- 범위: ${formatScopeLabel(bundle?.resolvedMode || bundle?.mode, bundle?.baseRef)}`,
  ];
  if (bundle?.branchIssueNumber) {
    lines.push(`- 연결 이슈: #${bundle.branchIssueNumber}`);
  }
  lines.push(
    `- 변경 파일: ${files.length}개 (+${bundle?.totalAdditions ?? 0} / -${bundle?.totalDeletions ?? 0})`,
  );
  if (bundle?.truncated) {
    lines.push('- 참고: 일부 대용량 diff는 컨텍스트 보호를 위해 축약되었습니다.');
  }

  if (files.length > 0) {
    lines.push('', '### 변경 파일 요약');
    for (const f of files) {
      const displayPath = f.oldPath ? `${f.oldPath} → ${f.path}` : f.path;
      const suffix = f.skippedReason ? ` (${f.skippedReason})` : f.truncated ? ' (일부 생략)' : '';
      lines.push(`- [${f.status}] \`${displayPath}\` (${formatStatPart(f)})${suffix}`);
    }
  }

  return lines.join('\n');
}

/**
 * Build a Korean Conventional Commit message draft prompt matching `rules/AGENTS.md`.
 */
export function buildCommitDraftPrompt(bundle) {
  const issueSuffix = bundle?.branchIssueNumber ? ` (#${bundle.branchIssueNumber})` : '';
  const sections = [
    '아래 변경 사항을 바탕으로 저장소 커밋 메시지 규칙에 맞는 **커밋 메시지 초안**을 작성해 주세요.',
    '',
    '### 커밋 메시지 규칙',
    `- 형식: \`<type>: <한국어 한 줄 요약>${issueSuffix}\``,
    '- `<type>`은 영문 Conventional Commits 타입(`feat`, `fix`, `refactor`, `perf`, `chore`, `docs`, `test` 등)을 사용합니다.',
    '- 제목 요약은 자연스러운 **한국어**로 간결하게 작성합니다.',
    bundle?.branchIssueNumber
      ? `- 현재 브랜치가 이슈 #${bundle.branchIssueNumber}에 연결되어 있으므로 제목 끝에 \`(#${bundle.branchIssueNumber})\`를 포함합니다.`
      : '- 관련 이슈 번호가 명확하지 않으면 생략합니다.',
    '- 여러 독립적인 변경이 있으면 간결한 본문 불릿을 덧붙이고, 단일 변경이면 제목 한 줄만 제안하세요.',
    '',
    formatDiffBundleSummary(bundle),
  ];

  if (bundle?.diffText?.trim()) {
    sections.push('', '### 변경 Diff', '```diff', bundle.diffText.trimEnd(), '```');
  }

  return sections.join('\n');
}

/**
 * Build a concise solo-developer AI code review prompt from a diff bundle.
 */
export function buildDiffReviewPrompt(bundle) {
  const sections = [
    '아래 변경 사항을 1인 개발 기준으로 간결하게 **코드 리뷰**해 주세요.',
    '',
    '### 중점 점검 항목',
    '1. 버그 가능성 및 엣지 케이스',
    '2. 에러 처리 및 보안 위험',
    '3. 기존 동작 회귀(regression) 위험',
    '4. 단순화·가독성 개선 포인트',
    '5. 누락된 테스트 케이스',
    '',
    '중요도 순으로 핵심만 정리하고, 문제가 없는 항목은 생략해도 됩니다.',
    '',
    formatDiffBundleSummary(bundle),
  ];

  if (bundle?.diffText?.trim()) {
    sections.push('', '### 변경 Diff', '```diff', bundle.diffText.trimEnd(), '```');
  }

  return sections.join('\n');
}

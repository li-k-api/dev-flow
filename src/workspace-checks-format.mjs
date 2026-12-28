export const CHECK_CATEGORIES = Object.freeze(['test', 'typecheck', 'lint', 'build']);

export const CHECK_CATEGORY_LABELS = Object.freeze({
  test: '테스트',
  typecheck: '타입',
  lint: '린트',
  build: '빌드',
});

// biome-ignore lint/suspicious/noControlCharactersInRegex: ANSI escape stripping intentionally matches ESC/CSI control codes
const ANSI_ESCAPE_RE = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g;
const FAILURE_LINE_RE =
  /(error|failed|fail\b|exception|assert|syntaxerror|typeerror|referenceerror|cannot find|not found|✖|×|ts\d{4}:)/i;

/**
 * Remove ANSI color/cursor escape sequences from command output.
 */
export function stripAnsi(text) {
  if (typeof text !== 'string' || !text) return '';
  return text.replace(ANSI_ESCAPE_RE, '');
}

/**
 * Format elapsed/duration milliseconds into a concise human-readable string (e.g. "420ms", "1.8s", "1m 12s").
 */
export function formatDurationMs(durationMs) {
  if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs < 0) {
    return '';
  }
  if (durationMs < 1000) return `${Math.round(durationMs)}ms`;
  const secs = durationMs / 1000;
  if (secs < 60) return `${secs.toFixed(1)}s`;
  const mins = Math.floor(secs / 60);
  const rem = Math.round(secs % 60);
  return `${mins}m ${rem}s`;
}

function byteLengthUtf8(str) {
  return new TextEncoder().encode(str).byteLength;
}

function sliceTailUtf8(text, maxBytes) {
  if (byteLengthUtf8(text) <= maxBytes) return text;
  const lines = text.split('\n');
  const out = [];
  let bytes = 0;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const lineBytes = byteLengthUtf8(lines[i]) + (out.length > 0 ? 1 : 0);
    if (bytes + lineBytes > maxBytes) break;
    out.push(lines[i]);
    bytes += lineBytes;
  }
  if (out.length === 0) {
    const rough = text.slice(-Math.max(128, Math.floor(maxBytes / 2)));
    return `…\n${rough}`;
  }
  out.reverse();
  return `… (앞부분 생략)\n${out.join('\n')}`;
}

/**
 * Extract a concise failure log excerpt (ANSI stripped, UTF-8 byte-bounded).
 * Prefers lines surrounding error/failure markers, otherwise keeps the tail.
 */
export function extractFailureExcerpt(output, maxBytes = 8192) {
  const clean = stripAnsi(output).trim();
  if (!clean) return '';
  if (byteLengthUtf8(clean) <= maxBytes) return clean;

  const lines = clean.split('\n');
  let firstErrorIdx = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (FAILURE_LINE_RE.test(lines[i])) {
      firstErrorIdx = i;
      break;
    }
  }
  if (firstErrorIdx >= 0) {
    const start = Math.max(0, firstErrorIdx - 3);
    const focused = lines.slice(start).join('\n');
    if (byteLengthUtf8(focused) <= maxBytes) {
      return start > 0 ? `… (앞부분 생략)\n${focused}` : focused;
    }
  }
  return sliceTailUtf8(clean, maxBytes);
}

/**
 * Produce a concise one-line status summary for a check run.
 */
export function summarizeCheckRun(output, status, exitCode) {
  if (status === 'passed') return '통과';
  if (status === 'cancelled') return '중지됨';
  if (status === 'timed_out') return '시간 초과로 중지됨';
  if (status === 'running') return '실행 중…';
  if (status === 'failed') {
    const clean = stripAnsi(output).trim();
    if (clean) {
      const lines = clean
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);
      const match = [...lines].reverse().find((l) => FAILURE_LINE_RE.test(l)) || lines.at(-1);
      if (match) {
        const clipped = match.length > 100 ? `${match.slice(0, 97)}…` : match;
        return clipped;
      }
    }
    return exitCode !== null && exitCode !== undefined ? `실패 (exit ${exitCode})` : '실패';
  }
  return '';
}

/**
 * Build a Korean repair prompt for sending a failed/timed-out check log to chat.
 */
export function buildCheckFailurePrompt(run, { repoPath = null, branch = null } = {}) {
  const categoryLabel = CHECK_CATEGORY_LABELS[run?.category] || '점검';
  const statusLabel = run?.status === 'timed_out' ? '시간 초과' : '실패';
  const excerpt = extractFailureExcerpt(run?.output || '', 8192);
  const lines = [
    `워크스페이스 품질 점검(${categoryLabel}: \`${run?.label || run?.checkId || 'check'}\`)이 **${statusLabel}**했습니다. 오류 로그를 확인하고 원인을 분석·수정해 주세요.`,
    '',
    `- 명령: \`${run?.commandPreview || run?.label || ''}\``,
  ];
  if (repoPath) lines.push(`- 워크스페이스: \`${repoPath}\``);
  if (branch) lines.push(`- 브랜치: \`${branch}\``);
  if (typeof run?.exitCode === 'number') lines.push(`- 종료 코드: ${run.exitCode}`);
  if (typeof run?.durationMs === 'number') {
    lines.push(`- 소요 시간: ${formatDurationMs(run.durationMs)}`);
  }
  if (run?.outputTruncated) {
    lines.push('- 참고: 출력이 길어 핵심 구간만 발췌되었습니다.');
  }
  if (excerpt) {
    lines.push('', '### 오류 로그', '```text', excerpt, '```');
  } else {
    lines.push('', '(수집된 출력 로그가 없습니다.)');
  }
  return lines.join('\n');
}

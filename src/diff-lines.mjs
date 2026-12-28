/**
 * Turn a unified diff (e.g. `git diff HEAD -- file`) into per-line change markers
 * for the new version of the file, like an editor's change gutter.
 *
 * - added:         lines that exist only in the new file
 * - modified:      new lines that replaced old ones (a block with both removals and additions)
 * - deletedBefore: line numbers that have removed lines directly above them; a value of
 *                  (last line + 1) means lines were removed at the end of the file
 *
 * Hunk lengths from the @@ header decide where a hunk ends, so removed lines that
 * happen to start with "--" are never mistaken for file headers.
 *
 * @param {string | null | undefined} diffText
 * @returns {{ added: number[], modified: number[], deletedBefore: number[] }}
 */
export function parseChangedLines(diffText) {
  const result = { added: [], modified: [], deletedBefore: [] };
  if (typeof diffText !== 'string' || !diffText) return result;

  const HUNK_RE = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;
  const lines = diffText.split(/\r?\n/);

  let oldLeft = 0;
  let newLeft = 0;
  let newLine = 0;
  let pendingRemoved = 0;
  let pendingAdded = [];

  const flush = () => {
    if (pendingAdded.length > 0) {
      const target = pendingRemoved > 0 ? result.modified : result.added;
      target.push(...pendingAdded);
    } else if (pendingRemoved > 0) {
      result.deletedBefore.push(newLine);
    }
    pendingRemoved = 0;
    pendingAdded = [];
  };

  for (const line of lines) {
    if (oldLeft <= 0 && newLeft <= 0) {
      const m = HUNK_RE.exec(line);
      if (m) {
        oldLeft = m[1] === undefined ? 1 : Number(m[1]);
        newLeft = m[3] === undefined ? 1 : Number(m[3]);
        // For an empty new range git reports the line *before* the gap; the next line is +1.
        newLine = newLeft === 0 ? Number(m[2]) + 1 : Number(m[2]);
      }
      continue;
    }

    if (line.startsWith('\\')) continue; // "\ No newline at end of file"

    const tag = line[0];
    if (tag === '-') {
      if (pendingAdded.length > 0) flush();
      pendingRemoved += 1;
      oldLeft -= 1;
    } else if (tag === '+') {
      pendingAdded.push(newLine);
      newLine += 1;
      newLeft -= 1;
    } else {
      // Context line (a leading space, or an empty line some tools emit for blank context).
      flush();
      newLine += 1;
      oldLeft -= 1;
      newLeft -= 1;
    }

    if (oldLeft <= 0 && newLeft <= 0) flush();
  }
  flush();

  return result;
}

/**
 * Locate the diff line index that owns `activeIndex` using binary search over
 * monotonically increasing per-line match offsets. Returns -1 if not found.
 *
 * @param {Array<{ ranges: { length: number }, offset: number }>} lineEntries
 * @param {number} activeIndex
 * @returns {number}
 */
export function findActiveDiffLineIndex(lineEntries, activeIndex) {
  if (
    !Array.isArray(lineEntries) ||
    lineEntries.length === 0 ||
    typeof activeIndex !== 'number' ||
    !Number.isFinite(activeIndex) ||
    activeIndex < 0
  ) {
    return -1;
  }

  let lo = 0;
  let hi = lineEntries.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const entry = lineEntries[mid];
    const start = entry.offset;
    const end = start + entry.ranges.length;
    if (activeIndex < start) {
      hi = mid - 1;
    } else if (activeIndex >= end) {
      lo = mid + 1;
    } else {
      return mid;
    }
  }
  return -1;
}

export interface ChangedLines {
  /** Lines that exist only in the new file. */
  added: number[];
  /** New lines that replaced old ones. */
  modified: number[];
  /** Lines with removed lines directly above them (last line + 1 = removed at the end). */
  deletedBefore: number[];
}

export interface DiffFindLineEntry {
  ranges: { length: number };
  offset: number;
}

export function parseChangedLines(diffText: string | null | undefined): ChangedLines;
export function findActiveDiffLineIndex(
  lineEntries: DiffFindLineEntry[],
  activeIndex: number,
): number;

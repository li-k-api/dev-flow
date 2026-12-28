export interface MarkdownRenderOptions {
  resolveAssetUrl?: (url: string) => string;
  breaks?: boolean;
  unescapeNewlines?: boolean;
}

export interface JsoncParseResult {
  ok: boolean;
  value?: unknown;
  error?: string;
}

export interface DelimitedTableResult {
  headers: string[];
  rows: string[][];
}

export interface EnvEntry {
  key: string;
  value: string;
  line: number;
  isSecret: boolean;
}

export interface JsonMatchResult {
  visiblePaths: Set<string>;
  expandPaths: Set<string>;
  matchedSubtreePaths: Set<string>;
  matchCount: number;
}

export function escapeHtml(str: string): string;
export function renderMarkdownToSafeHtml(markdown: string, opts?: MarkdownRenderOptions): string;
export function parseJsonc(raw: string): JsoncParseResult;
export function parseDelimitedTable(raw: string, delimiter?: string): DelimitedTableResult;
export function parseEnvFile(raw: string): EnvEntry[];
export function joinJsonMatchKey(parentKey: string, key: string, isArray: boolean): string;
export function collectJsonMatchPaths(rootValue: unknown, rawQuery: string): JsonMatchResult | null;
export function createCachedAssetLoader(
  fetcher: (key: string) => Promise<string | null | undefined>,
  maxAssets?: number,
): (key: string) => Promise<string | null>;

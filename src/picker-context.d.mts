export const HTML_COMPUTED_STYLE_KEYS: string[];
export const SVG_COMPUTED_STYLE_KEYS: string[];

export interface PickedElementPromptComponent {
  kind?: 'html' | 'svg';
  filePath: string;
  startLine: number;
  endLine: number;
  tagName: string;
  id?: string | null;
  classes?: string[];
  selector: string;
  textPreview?: string;
  computedStyles?: Record<string, string>;
  boundingBox?: { width: number; height: number };
}

export interface PickedElementPromptEntry {
  component: PickedElementPromptComponent;
  note?: string;
}

export function filterConciseComputedStyles(
  rawStyles: Record<string, unknown> | null | undefined,
  kind?: 'html' | 'svg',
): Record<string, string>;

export function formatPickedElementPrompt(
  entry: PickedElementPromptEntry,
  options?: { rootPath?: string; captureUri?: string | null },
): string;

export function formatPickedElementsBundlePrompt(
  entries: PickedElementPromptEntry[],
  options?: {
    rootPath?: string;
    sharedNote?: string;
    captureUris?: Array<string | null | undefined>;
  },
): string;

export interface HtmlPreviewOptions {
  filePath?: string;
  baseHref?: string;
}

export interface SanitizeHtmlCssOptions {
  keepRelativeUrls?: boolean;
}

export interface PreviewAnchorLikeEvent {
  type?: string;
  target: EventTarget | null;
  preventDefault?: () => void;
  stopPropagation?: () => void;
}

export interface PreviewAnchorInteractionOptions {
  eventType?: 'click' | 'auxclick';
  pickerEnabled?: boolean;
  onScrollToId?: (id: string) => void;
}

export const BLOCKED_HTML_PREVIEW_TAGS: Set<string>;
export const HTML_PREVIEW_URI_ATTRS: Set<string>;

export function annotateHtmlWithLineNumbers(html: string): string;
export function buildHtmlPreviewDocument(html: string, opts?: HtmlPreviewOptions): string;
export function sanitizeAndScopeHtmlCss(cssText: string, opts?: SanitizeHtmlCssOptions): string;
export function isUnsafeHtmlPreviewUri(rawValue: string): boolean;
export function isBlockedHtmlPreviewElement(
  tagName: string,
  attributes?: Iterable<{ name: string; value: string }>,
): boolean;
export function handlePreviewAnchorInteraction(
  ev: PreviewAnchorLikeEvent,
  container: Element | null,
  options?: PreviewAnchorInteractionOptions,
): boolean;

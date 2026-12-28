export const BLOCKED_SVG_TAGS: Set<string>;
export const SMIL_TAGS: Set<string>;
export function annotateSvgWithLineNumbers(svg: string): string;
export function isDangerousSmilAttributeName(value: string): boolean;
export function isSafeSvgUri(rawValue: string): boolean;
export function stripCssComments(cssText: string): string;
export function sanitizeCssText(cssText: string): string;
export function sanitizeSvgMarkup(svg: string): string;

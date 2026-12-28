export type IssueTitlePrefix = '[기능]' | '[개선]' | '[버그]';

export interface IssueTypeOption {
  tag: IssueTitlePrefix;
  label: string;
}

export const ISSUE_TYPE_OPTIONS: IssueTypeOption[];
export const DEFAULT_NEW_ISSUE_TITLE: string;
export const DEFAULT_NEW_ISSUE_BODY: string;

export function detectIssueTitlePrefix(title: string): IssueTitlePrefix | null;
export function applyIssueTitlePrefix(title: string, prefixTag: IssueTitlePrefix): string;
export function hasMeaningfulIssueTitle(title: string): boolean;
export function parseLabelsCsv(text: string): string[];
export function toggleLabelInList(currentLabels: string[], labelName: string): string[];

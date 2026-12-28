export type WorkspaceDefaultTab = 'files' | 'issues' | 'git-graph' | 'memo';
export type WorkspaceChangeScope = 'working' | 'pr';
export type WorkspaceAiDeliveryMode = 'chat' | 'attach' | 'new-chat';

export interface BranchRules {
  devBranch: string | null;
  mainBranch: string | null;
}

export interface WorkspacePreset {
  defaultTab: WorkspaceDefaultTab;
  changeScope: WorkspaceChangeScope;
  hideTests: boolean;
  aiDeliveryMode: WorkspaceAiDeliveryMode;
  devBranch: string | null;
  mainBranch: string | null;
}

export interface WorkspacePresetRecord {
  repoPath: string;
  exists: boolean;
  isCustomized: boolean;
  preset: WorkspacePreset;
  updatedAt: string | null;
}

export const VALID_DEFAULT_TABS: readonly WorkspaceDefaultTab[];
export const VALID_CHANGE_SCOPES: readonly WorkspaceChangeScope[];
export const VALID_AI_DELIVERY_MODES: readonly WorkspaceAiDeliveryMode[];
export const DEFAULT_WORKSPACE_PRESET: Readonly<WorkspacePreset>;

export function normalizeBranchRuleName(raw: unknown): string | null;
export function validateWorkspacePresetPatch(input: unknown): Partial<WorkspacePreset>;
export function getWorkspacePreset(
  repoPath: string,
  options?: { dataDir?: string },
): WorkspacePresetRecord;
export function saveWorkspacePreset(
  repoPath: string,
  rawPatch: Partial<WorkspacePreset>,
  options?: { dataDir?: string },
): WorkspacePresetRecord;
export function resetWorkspacePreset(
  repoPath: string,
  options?: { dataDir?: string },
): WorkspacePresetRecord;
export function resolveEffectiveBranchRules(
  repoPath: string,
  options?: { dataDir?: string },
): BranchRules;
export function getBranchRulesCacheKey(branchRules?: Partial<BranchRules> | null): string;

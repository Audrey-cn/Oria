export type ContextAssetKind = 'skill' | 'mcp' | 'plugin';
export type ContextAssetTier = 'active' | 'cooling' | 'archived';

export interface ContextHygieneAssetRecord {
  id: string;
  name: string;
  kind: ContextAssetKind;
  tier: ContextAssetTier;
  summary: string;
  estimatedTokens: number;
  useCount: number;
  lastUsedAt: number | null;
  confidence: 'high' | 'medium' | 'low';
  isCore?: boolean;
}

export type ContextCoolingAsset = Pick<
  ContextHygieneAssetRecord,
  'id' | 'name' | 'kind' | 'summary'
>;

export type ContextHygieneHealth = 'healthy' | 'attention' | 'high';

export interface ContextHygieneSummary {
  totalLoaded: number;
  countsByKind: Record<ContextAssetKind, number>;
  countsByTier: Record<ContextAssetTier, number>;
  estimatedPromptTokens: number;
  tokenBudgetBaseline: number;
  tokenSharePercent: number;
  health: ContextHygieneHealth;
  reminderDue: boolean;
  reminderReason: 'token_share' | 'interval' | null;
  coolingIndexCount: number;
  assets: ContextHygieneAssetRecord[];
  candidates: ContextHygieneAssetRecord[];
}

export interface ContextHygienePlanAction {
  assetId: string;
  kind: ContextAssetKind;
  targetTier: ContextAssetTier;
  reason?: string;
}

export interface ContextHygieneApplyResult {
  appliedCount: number;
  activeCount: number;
  coolingCount: number;
  archivedCount: number;
  updatedAt: number;
  coolingIndexPath: string;
}

export interface ContextHygieneSummaryInput {
  /** Complete catalog snapshot, including assets currently cooling or archived. */
  assets: readonly ContextHygieneAssetRecord[];
  tokenBudgetBaseline?: number;
  reminderEnabled?: boolean;
  snoozedUntil?: number | null;
  lastReviewedAt?: number | null;
  now?: number;
}

export interface ContextHygieneApplyRequest {
  /** Reviewed catalog snapshot; actions reference identities in this snapshot. */
  assets: readonly ContextHygieneAssetRecord[];
  actions: readonly ContextHygienePlanAction[];
}

export type ContextHygieneIpcResult<T> = { ok: true; result: T } | { ok: false; error: string };

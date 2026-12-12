import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { z } from 'zod';
import type {
  ContextAssetKind,
  ContextCoolingAsset,
  ContextHygieneApplyResult,
  ContextHygieneAssetRecord,
  ContextHygienePlanAction,
  ContextHygieneSummary,
  ContextHygieneSummaryInput,
} from './hygiene-types';

export type * from './hygiene-types';

const MONTH = 30 * 86_400_000;
const timestamp = z.number().finite().nonnegative();
const identity = z
  .string()
  .min(1)
  .max(512)
  .refine((value) => value.trim().length > 0);
const kindSchema = z.enum(['skill', 'mcp', 'plugin']);
const tierSchema = z.enum(['active', 'cooling', 'archived']);
const assetSchema = z.object({
  id: identity,
  name: z.string().min(1).max(512),
  kind: kindSchema,
  tier: tierSchema,
  summary: z.string(),
  estimatedTokens: z.number().finite().nonnegative(),
  useCount: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  lastUsedAt: timestamp.nullable(),
  confidence: z.enum(['high', 'medium', 'low']),
  isCore: z.boolean().optional(),
});
const summarySchema = z.object({
  assets: z.array(assetSchema),
  tokenBudgetBaseline: z.number().finite().positive().default(128_000),
  reminderEnabled: z.boolean().default(true),
  snoozedUntil: timestamp.nullable().default(null),
  lastReviewedAt: timestamp.nullable().default(null),
  now: timestamp,
});
const actionSchema = z.object({
  assetId: identity,
  kind: kindSchema,
  targetTier: tierSchema,
  reason: z.string().max(4000).optional(),
});
const stateSchema = z.object({
  tier: tierSchema,
  useCount: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  lastUsedAt: timestamp.nullable(),
  updatedAt: timestamp,
});
const indexSchema = z.array(assetSchema.pick({ id: true, name: true, kind: true, summary: true }));
const poolSchema = z.object({
  version: z.literal(1),
  assets: z.record(z.string(), stateSchema),
  // Committed thin metadata lets recovery restore entries removed by an interrupted index write.
  coolingIndex: indexSchema.default([]),
});
type Pool = z.infer<typeof poolSchema>;

function key(id: string, kind: ContextAssetKind): string {
  // Names can overlap across kinds and contain punctuation without colliding.
  return JSON.stringify([kind, id]);
}

function catalog(assets: readonly ContextHygieneAssetRecord[]): ContextHygieneAssetRecord[] {
  const result = z.array(assetSchema).parse(assets);
  const seen = new Set<string>();
  for (const asset of result) {
    const id = key(asset.id, asset.kind);
    if (seen.has(id)) throw new Error(`Duplicate context asset: ${asset.kind}/${asset.id}`);
    seen.add(id);
  }
  return result;
}

/** Pure telemetry: full active estimates, ~15 tokens per cooling directory entry, zero for archives. */
export function computeContextHygieneSummary(
  input: ContextHygieneSummaryInput
): ContextHygieneSummary {
  const options = summarySchema.parse({ ...input, now: input.now ?? Date.now() });
  const assets = catalog(options.assets);
  const countsByKind = { skill: 0, mcp: 0, plugin: 0 };
  const countsByTier = { active: 0, cooling: 0, archived: 0 };
  let estimatedPromptTokens = 0;
  for (const asset of assets) {
    countsByTier[asset.tier] += 1;
    if (asset.tier === 'active') {
      countsByKind[asset.kind] += 1;
      estimatedPromptTokens += asset.estimatedTokens;
    } else if (asset.tier === 'cooling') estimatedPromptTokens += 15;
  }
  const tokenSharePercent = (estimatedPromptTokens / options.tokenBudgetBaseline) * 100;
  let reminderReason: ContextHygieneSummary['reminderReason'] = null;
  if (
    options.reminderEnabled &&
    (options.snoozedUntil === null || options.now >= options.snoozedUntil)
  ) {
    if (tokenSharePercent >= 18) reminderReason = 'token_share';
    else if (
      countsByTier.active >= 8 &&
      (options.lastReviewedAt === null || options.now - options.lastReviewedAt >= MONTH)
    ) {
      reminderReason = 'interval';
    }
  }
  // High confidence is protected; heat means at least three uses and one in the last month.
  const candidates = assets
    .filter(
      (asset) =>
        asset.tier === 'active' &&
        !asset.isCore &&
        asset.confidence !== 'high' &&
        !(
          asset.useCount >= 3 &&
          asset.lastUsedAt !== null &&
          options.now - asset.lastUsedAt < MONTH
        )
    )
    .sort(
      (a, b) =>
        a.useCount - b.useCount ||
        (a.lastUsedAt ?? -1) - (b.lastUsedAt ?? -1) ||
        b.estimatedTokens - a.estimatedTokens ||
        key(a.id, a.kind).localeCompare(key(b.id, b.kind))
    );
  return {
    totalLoaded: countsByTier.active,
    countsByKind,
    countsByTier,
    estimatedPromptTokens,
    tokenBudgetBaseline: options.tokenBudgetBaseline,
    tokenSharePercent,
    health: tokenSharePercent >= 20 ? 'high' : tokenSharePercent >= 12 ? 'attention' : 'healthy',
    reminderDue: reminderReason !== null,
    reminderReason,
    coolingIndexCount: countsByTier.cooling,
    assets,
    candidates,
  };
}

export interface ContextHygieneServiceOptions {
  /** Production supplies Electron app.getPath('userData'); tests supply a private temporary directory. */
  baseDir: string;
  assets?: () => readonly ContextHygieneAssetRecord[];
  now?: () => number;
}

/** Owns only tier/usage metadata and a derived directory; never edits asset source files. */
export class ContextHygieneService {
  private readonly poolPath: string;
  readonly coolingIndexPath: string;

  constructor(private readonly options: ContextHygieneServiceOptions) {
    this.poolPath = path.join(options.baseDir, 'context-hygiene-pool.json');
    this.coolingIndexPath = path.join(options.baseDir, 'cooling-pool-index.json');
  }

  getCoolingPool(): ContextCoolingAsset[] {
    return this.readPool().coolingIndex;
  }

  computeContextHygieneSummary(
    input: Partial<ContextHygieneSummaryInput> = {}
  ): ContextHygieneSummary {
    const assets = catalog(input.assets ?? this.options.assets?.() ?? []);
    const pool = this.readPool();
    const merged = this.merge(assets, pool);
    const summary = computeContextHygieneSummary({
      ...input,
      assets: merged,
      now: input.now ?? this.now(),
    });
    const seeded = this.seedCatalog(assets, pool, this.now());
    const index = this.buildIndex(assets, pool);
    // The pool is authoritative. Repair an index interrupted between the two renames on next read.
    if (seeded || JSON.stringify(pool.coolingIndex) !== JSON.stringify(index))
      this.publish(pool, index);
    else this.writeAtomic(this.coolingIndexPath, JSON.stringify(index));
    return summary;
  }

  applyContextHygienePlan(
    actions: readonly ContextHygienePlanAction[],
    inventory: readonly ContextHygieneAssetRecord[] = this.options.assets?.() ?? []
  ): ContextHygieneApplyResult {
    const assets = catalog(inventory);
    const parsed = z.array(actionSchema).max(10_000).parse(actions);
    const byId = new Map(assets.map((asset) => [key(asset.id, asset.kind), asset]));
    const seen = new Set<string>();
    // All validation precedes writes, including validation of later actions in a batch.
    for (const action of parsed) {
      const id = key(action.assetId, action.kind);
      if (!byId.has(id)) throw new Error(`Unknown context asset: ${action.kind}/${action.assetId}`);
      if (seen.has(id))
        throw new Error(`Duplicate hygiene action: ${action.kind}/${action.assetId}`);
      seen.add(id);
    }
    const pool = this.readPool();
    const updatedAt = this.now();
    this.seedCatalog(assets, pool, updatedAt);
    for (const action of parsed) {
      const id = key(action.assetId, action.kind);
      const asset = byId.get(id)!;
      const previous = pool.assets[id] ?? asset;
      pool.assets[id] = {
        tier: action.targetTier,
        useCount: previous.useCount,
        lastUsedAt: previous.lastUsedAt,
        updatedAt,
      };
    }
    this.publish(pool, this.buildIndex(assets, pool));
    const counts = { active: 0, cooling: 0, archived: 0 };
    for (const state of Object.values(pool.assets)) counts[state.tier] += 1;
    return {
      appliedCount: parsed.length,
      activeCount: counts.active,
      coolingCount: counts.cooling,
      archivedCount: counts.archived,
      updatedAt,
      coolingIndexPath: this.coolingIndexPath,
    };
  }

  recordContextAssetUse(assetId: string, kind: ContextAssetKind): void {
    identity.parse(assetId);
    kindSchema.parse(kind);
    const assets = catalog(this.options.assets?.() ?? []);
    const pool = this.readPool();
    const now = this.now();
    this.seedCatalog(assets, pool, now);
    const id = key(assetId, kind);
    const previous = pool.assets[id] ?? assets.find((asset) => key(asset.id, asset.kind) === id);
    if (!previous) throw new Error(`Unknown context asset: ${kind}/${assetId}`);
    if (previous.useCount >= Number.MAX_SAFE_INTEGER)
      throw new Error('Context asset use count overflow');
    pool.assets[id] = {
      tier: previous.tier,
      useCount: previous.useCount + 1,
      lastUsedAt: now,
      updatedAt: now,
    };
    this.publish(pool, this.buildIndex(assets, pool));
  }

  private now(): number {
    return timestamp.parse(this.options.now?.() ?? Date.now());
  }

  private readPool(): Pool {
    try {
      return poolSchema.parse(JSON.parse(fs.readFileSync(this.poolPath, 'utf8')));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT')
        return { version: 1, assets: {}, coolingIndex: [] };
      throw error;
    }
  }

  private merge(assets: ContextHygieneAssetRecord[], pool: Pool): ContextHygieneAssetRecord[] {
    return assets.map((asset) => ({ ...asset, ...pool.assets[key(asset.id, asset.kind)] }));
  }

  private seedCatalog(assets: ContextHygieneAssetRecord[], pool: Pool, now: number): boolean {
    let changed = false;
    for (const asset of assets) {
      const id = key(asset.id, asset.kind);
      if (pool.assets[id]) continue;
      pool.assets[id] = {
        tier: asset.tier,
        useCount: asset.useCount,
        lastUsedAt: asset.lastUsedAt,
        updatedAt: now,
      };
      changed = true;
    }
    return changed;
  }

  private buildIndex(assets: ContextHygieneAssetRecord[], pool: Pool): ContextCoolingAsset[] {
    const entries = new Map<string, ContextCoolingAsset>();
    for (const entry of pool.coolingIndex) {
      if (pool.assets[key(entry.id, entry.kind)]?.tier === 'cooling')
        entries.set(key(entry.id, entry.kind), entry);
    }
    try {
      // Preserve unchanged cooled assets when a reviewed snapshot omits them.
      for (const entry of indexSchema.parse(
        JSON.parse(fs.readFileSync(this.coolingIndexPath, 'utf8'))
      )) {
        const id = key(entry.id, entry.kind);
        if (pool.assets[id]?.tier === 'cooling' && !entries.has(id)) entries.set(id, entry);
      }
    } catch (error) {
      if (
        (error as NodeJS.ErrnoException).code !== 'ENOENT' &&
        !(error instanceof SyntaxError) &&
        !(error instanceof z.ZodError)
      )
        throw error;
    }
    for (const asset of this.merge(assets, pool)) {
      const id = key(asset.id, asset.kind);
      if (asset.tier !== 'cooling') entries.delete(id);
      else
        entries.set(id, {
          id: asset.id,
          name: asset.name,
          kind: asset.kind,
          summary: asset.summary.replace(/\s+/g, ' ').trim().slice(0, 60),
        });
    }
    for (const [id, state] of Object.entries(pool.assets)) {
      if (state.tier === 'cooling' && !entries.has(id)) {
        throw new Error('Complete asset inventory required to rebuild cooling index');
      }
    }
    return [...entries.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, entry]) => entry);
  }

  private publish(pool: Pool, index: ContextCoolingAsset[]): void {
    // Commit the authoritative pool last. A failed pool publication restores the previous index.
    let previousIndex: string | undefined;
    try {
      previousIndex = fs.readFileSync(this.coolingIndexPath, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    this.writeAtomic(this.coolingIndexPath, JSON.stringify(index));
    try {
      this.writeAtomic(this.poolPath, JSON.stringify({ ...pool, coolingIndex: index }));
    } catch (error) {
      if (previousIndex === undefined) fs.rmSync(this.coolingIndexPath, { force: true });
      else this.writeAtomic(this.coolingIndexPath, previousIndex);
      throw error;
    }
  }

  private writeAtomic(file: string, content: string): void {
    fs.mkdirSync(this.options.baseDir, { recursive: true, mode: 0o700 });
    const temporary = `${file}.${randomUUID()}.tmp`;
    try {
      fs.writeFileSync(temporary, content, { flag: 'wx', mode: 0o600 });
      fs.renameSync(temporary, file);
    } finally {
      fs.rmSync(temporary, { force: true });
    }
  }
}

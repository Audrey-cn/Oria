import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  computeContextHygieneSummary,
  ContextHygieneService,
  type ContextHygieneAssetRecord,
} from '../../electron/modules/context-engine/hygiene-service';

const DAY = 86_400_000;
const NOW = 1_795_910_400_000;
const directories: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of directories.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function asset(patch: Partial<ContextHygieneAssetRecord> = {}): ContextHygieneAssetRecord {
  return {
    id: 'one',
    name: 'One',
    kind: 'skill',
    tier: 'active',
    summary: 'A short description',
    estimatedTokens: 1000,
    useCount: 0,
    lastUsedAt: null,
    confidence: 'low',
    ...patch,
  };
}

function service(assets: ContextHygieneAssetRecord[]) {
  const baseDir = fs.mkdtempSync(join(tmpdir(), 'newcc-hygiene-'));
  directories.push(baseDir);
  return {
    baseDir,
    pool: new ContextHygieneService({ baseDir, assets: () => assets, now: () => NOW }),
  };
}

describe('computeContextHygieneSummary', () => {
  it.each([
    [11_999, 'healthy'],
    [12_000, 'attention'],
    [19_999, 'attention'],
    [20_000, 'high'],
  ] as const)('classifies %i tokens against a 100k budget as %s', (tokens, health) => {
    const result = computeContextHygieneSummary({
      assets: [asset({ estimatedTokens: tokens })],
      tokenBudgetBaseline: 100_000,
      now: NOW,
    });
    expect(result.health).toBe(health);
    expect(result.tokenSharePercent).toBeCloseTo(tokens / 1000);
  });

  it('counts only active payloads and thin cooling entries in prompt cost', () => {
    const assets = [
      asset(),
      asset({ id: 'cooled', kind: 'mcp', tier: 'cooling', estimatedTokens: 9000 }),
      asset({ id: 'old', kind: 'plugin', tier: 'archived', estimatedTokens: 30_000 }),
    ];
    const summary = computeContextHygieneSummary({ assets, now: NOW });
    expect(summary).toMatchObject({
      totalLoaded: 1,
      countsByKind: { skill: 1, mcp: 0, plugin: 0 },
      countsByTier: { active: 1, cooling: 1, archived: 1 },
      coolingIndexCount: 1,
      estimatedPromptTokens: 1015,
      tokenBudgetBaseline: 128_000,
    });
    expect(assets[1].tier).toBe('cooling');
  });

  it('prioritizes token pressure over interval reminders and observes exact boundaries', () => {
    expect(
      computeContextHygieneSummary({
        assets: [asset({ estimatedTokens: 18_000 })],
        tokenBudgetBaseline: 100_000,
        now: NOW,
      })
    ).toMatchObject({ reminderDue: true, reminderReason: 'token_share' });
    const assets = Array.from({ length: 8 }, (_, index) => asset({ id: String(index) }));
    expect(computeContextHygieneSummary({ assets, now: NOW })).toMatchObject({
      reminderDue: true,
      reminderReason: 'interval',
    });
    expect(
      computeContextHygieneSummary({ assets, now: NOW, lastReviewedAt: NOW - 30 * DAY })
    ).toMatchObject({ reminderDue: true, reminderReason: 'interval' });
    expect(
      computeContextHygieneSummary({ assets, now: NOW, lastReviewedAt: NOW - 30 * DAY + 1 })
    ).toMatchObject({ reminderDue: false, reminderReason: null });
    expect(computeContextHygieneSummary({ assets: assets.slice(1), now: NOW })).toMatchObject({
      reminderDue: false,
      reminderReason: null,
    });
  });

  it.each([15, 30])(
    'suppresses reminders for a %i day snooze, expiring at its timestamp',
    (days) => {
      const input = {
        assets: [asset({ estimatedTokens: 25_600 })],
        now: NOW,
        snoozedUntil: NOW + days * DAY,
      };
      expect(computeContextHygieneSummary(input)).toMatchObject({
        reminderDue: false,
        reminderReason: null,
      });
      expect(computeContextHygieneSummary({ ...input, now: input.snoozedUntil })).toMatchObject({
        reminderDue: true,
        reminderReason: 'token_share',
      });
      expect(
        computeContextHygieneSummary({ ...input, now: input.snoozedUntil, reminderEnabled: false })
      ).toMatchObject({ reminderDue: false, reminderReason: null });
    }
  );

  it('skips core, high-confidence and frequently recently used assets, then ranks cold costly assets', () => {
    const result = computeContextHygieneSummary({
      now: NOW,
      assets: [
        asset({ id: 'core', isCore: true }),
        asset({ id: 'trusted', confidence: 'high' }),
        asset({ id: 'hot', useCount: 3, lastUsedAt: NOW - DAY }),
        asset({ id: 'used', useCount: 1, lastUsedAt: NOW - 90 * DAY }),
        asset({ id: 'small', estimatedTokens: 100 }),
        asset({ id: 'big', estimatedTokens: 10_000 }),
        asset({ id: 'recent', lastUsedAt: NOW - DAY }),
        asset({ id: 'cooled', tier: 'cooling' }),
        asset({ id: 'archived', tier: 'archived' }),
      ],
    });
    expect(result.candidates.map(({ id }) => id)).toEqual(['big', 'small', 'recent', 'used']);
  });

  it('rejects invalid budgets, token estimates and duplicate identities', () => {
    expect(() =>
      computeContextHygieneSummary({ assets: [asset()], tokenBudgetBaseline: 0 })
    ).toThrow();
    expect(() =>
      computeContextHygieneSummary({ assets: [asset({ estimatedTokens: NaN })] })
    ).toThrow();
    expect(() => computeContextHygieneSummary({ assets: [asset(), asset()] })).toThrow();
  });
});

describe('ContextHygieneService', () => {
  it('persists active → cooling → archived → active and writes only a thin cooling directory', () => {
    const assets = [
      asset({ summary: 'Useful '.repeat(1000) }),
      asset({ id: 'core', kind: 'plugin', isCore: true }),
    ];
    const { baseDir, pool } = service(assets);
    expect(
      pool.applyContextHygienePlan([{ assetId: 'one', kind: 'skill', targetTier: 'cooling' }])
    ).toEqual({
      appliedCount: 1,
      activeCount: 1,
      coolingCount: 1,
      archivedCount: 0,
      updatedAt: NOW,
      coolingIndexPath: join(baseDir, 'cooling-pool-index.json'),
    });
    const index = JSON.parse(fs.readFileSync(join(baseDir, 'cooling-pool-index.json'), 'utf8'));
    expect(index).toEqual([{ id: 'one', name: 'One', kind: 'skill', summary: expect.any(String) }]);
    expect(index[0].summary.length).toBeLessThanOrEqual(60);
    expect(pool.computeContextHygieneSummary().estimatedPromptTokens).toBe(1015);
    const reloaded = new ContextHygieneService({ baseDir, assets: () => assets, now: () => NOW });
    expect(reloaded.computeContextHygieneSummary().assets[0].tier).toBe('cooling');
    reloaded.applyContextHygienePlan([{ assetId: 'one', kind: 'skill', targetTier: 'archived' }]);
    expect(JSON.parse(fs.readFileSync(join(baseDir, 'cooling-pool-index.json'), 'utf8'))).toEqual(
      []
    );
    expect(reloaded.computeContextHygieneSummary()).toMatchObject({
      totalLoaded: 1,
      estimatedPromptTokens: 1000,
    });
    reloaded.applyContextHygienePlan([{ assetId: 'one', kind: 'skill', targetTier: 'active' }]);
    expect(reloaded.computeContextHygieneSummary().countsByTier).toEqual({
      active: 2,
      cooling: 0,
      archived: 0,
    });
  });

  it('validates the entire plan before any file changes', () => {
    const { baseDir, pool } = service([asset()]);
    pool.applyContextHygienePlan([{ assetId: 'one', kind: 'skill', targetTier: 'cooling' }]);
    const before = fs.readFileSync(join(baseDir, 'context-hygiene-pool.json'), 'utf8');
    for (const invalid of [
      { assetId: 'missing', kind: 'skill', targetTier: 'archived' },
      { assetId: 'one', kind: 'mcp', targetTier: 'archived' },
      { assetId: 'one', kind: 'skill', targetTier: 'invalid' },
    ]) {
      expect(() =>
        pool.applyContextHygienePlan([
          { assetId: 'one', kind: 'skill', targetTier: 'active' },
          invalid,
        ] as never)
      ).toThrow();
      expect(fs.readFileSync(join(baseDir, 'context-hygiene-pool.json'), 'utf8')).toBe(before);
    }
    expect(() =>
      pool.applyContextHygienePlan([
        { assetId: 'one', kind: 'skill', targetTier: 'active' },
        { assetId: 'one', kind: 'skill', targetTier: 'archived' },
      ])
    ).toThrow();
  });

  it('keeps same-ID assets of different kinds separate and records usage without changing tiers', () => {
    const assets = [asset(), asset({ kind: 'mcp' })];
    const { baseDir, pool } = service(assets);
    pool.applyContextHygienePlan([{ assetId: 'one', kind: 'mcp', targetTier: 'cooling' }]);
    pool.recordContextAssetUse('one', 'mcp');
    pool.recordContextAssetUse('one', 'mcp');
    const reloaded = new ContextHygieneService({ baseDir, assets: () => assets, now: () => NOW });
    expect(reloaded.computeContextHygieneSummary().assets).toMatchObject([
      { kind: 'skill', tier: 'active', useCount: 0, lastUsedAt: null },
      { kind: 'mcp', tier: 'cooling', useCount: 2, lastUsedAt: NOW },
    ]);
    expect(() => pool.recordContextAssetUse('unknown', 'skill')).toThrow();
  });

  it('rolls back both files if the canonical pool cannot be published', () => {
    const { baseDir, pool } = service([asset()]);
    pool.applyContextHygienePlan([{ assetId: 'one', kind: 'skill', targetTier: 'cooling' }]);
    const paths = ['context-hygiene-pool.json', 'cooling-pool-index.json'].map((file) =>
      join(baseDir, file)
    );
    const before = paths.map((file) => fs.readFileSync(file, 'utf8'));
    const rename = fs.renameSync;
    vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (to === paths[0]) throw new Error('disk full');
      return rename(from, to);
    });
    expect(() =>
      pool.applyContextHygienePlan([{ assetId: 'one', kind: 'skill', targetTier: 'archived' }])
    ).toThrow('disk full');
    expect(paths.map((file) => fs.readFileSync(file, 'utf8'))).toEqual(before);
    expect(fs.readdirSync(baseDir).sort()).toEqual([
      'context-hygiene-pool.json',
      'cooling-pool-index.json',
    ]);
  });

  it('does not silently replace malformed persisted state', () => {
    const { baseDir, pool } = service([asset()]);
    fs.writeFileSync(join(baseDir, 'context-hygiene-pool.json'), '{broken');
    expect(() =>
      pool.applyContextHygienePlan([{ assetId: 'one', kind: 'skill', targetTier: 'cooling' }])
    ).toThrow();
    expect(fs.readFileSync(join(baseDir, 'context-hygiene-pool.json'), 'utf8')).toBe('{broken');
  });

  it('preserves unrelated cooling entries when applying a partial reviewed inventory', () => {
    const assets = [asset({ id: 'a' }), asset({ id: 'b', kind: 'mcp' })];
    const { baseDir, pool } = service(assets);
    pool.applyContextHygienePlan([{ assetId: 'a', kind: 'skill', targetTier: 'cooling' }]);
    expect(
      pool.applyContextHygienePlan(
        [{ assetId: 'b', kind: 'mcp', targetTier: 'cooling' }],
        [assets[1]]
      )
    ).toMatchObject({ activeCount: 0, coolingCount: 2 });
    const index = JSON.parse(fs.readFileSync(join(baseDir, 'cooling-pool-index.json'), 'utf8'));
    expect(index.map((entry: { id: string }) => entry.id).sort()).toEqual(['a', 'b']);
    new ContextHygieneService({ baseDir, now: () => NOW }).recordContextAssetUse('a', 'skill');
    expect(pool.computeContextHygieneSummary().assets[0]).toMatchObject({
      tier: 'cooling',
      useCount: 1,
    });
  });

  it('preserves initial cooling tiers and usage supplied by the catalog across partial follow-up plans', () => {
    const assets = [asset({ id: 'a', tier: 'cooling', useCount: 4 }), asset({ id: 'b' })];
    const { baseDir, pool } = service(assets);
    pool.applyContextHygienePlan([{ assetId: 'b', kind: 'skill', targetTier: 'archived' }]);
    pool.applyContextHygienePlan(
      [{ assetId: 'b', kind: 'skill', targetTier: 'active' }],
      [assets[1]]
    );
    const index = JSON.parse(fs.readFileSync(join(baseDir, 'cooling-pool-index.json'), 'utf8'));
    expect(index.map((entry: { id: string }) => entry.id)).toEqual(['a']);
    pool.recordContextAssetUse('a', 'skill');
    expect(pool.computeContextHygieneSummary().assets[0]).toMatchObject({
      tier: 'cooling',
      useCount: 5,
    });
  });

  it('repairs a stale, missing or corrupt cooling index from canonical pool state on summary reads', () => {
    const assets = [asset(), asset({ id: 'old', tier: 'archived' })];
    const { baseDir, pool } = service(assets);
    pool.applyContextHygienePlan([{ assetId: 'one', kind: 'skill', targetTier: 'cooling' }]);
    const indexPath = join(baseDir, 'cooling-pool-index.json');
    for (const content of ['[]', '{broken', null]) {
      if (content === null) fs.rmSync(indexPath);
      else fs.writeFileSync(indexPath, content);
      expect(pool.computeContextHygieneSummary().coolingIndexCount).toBe(1);
      expect(JSON.parse(fs.readFileSync(indexPath, 'utf8'))).toEqual([
        { id: 'one', name: 'One', kind: 'skill', summary: 'A short description' },
      ]);
    }
  });

  it('recovers removed index metadata after a crash before pool commit without a new inventory', () => {
    const { baseDir, pool } = service([asset()]);
    pool.applyContextHygienePlan([{ assetId: 'one', kind: 'skill', targetTier: 'cooling' }]);
    const poolPath = join(baseDir, 'context-hygiene-pool.json');
    const committed = fs.readFileSync(poolPath, 'utf8');
    pool.applyContextHygienePlan([{ assetId: 'one', kind: 'skill', targetTier: 'archived' }]);
    // Simulate only the first rename having happened: new index, previous committed pool.
    fs.writeFileSync(poolPath, committed);
    new ContextHygieneService({ baseDir, now: () => NOW }).recordContextAssetUse('one', 'skill');
    expect(JSON.parse(fs.readFileSync(join(baseDir, 'cooling-pool-index.json'), 'utf8'))).toEqual([
      { id: 'one', name: 'One', kind: 'skill', summary: 'A short description' },
    ]);
    expect(pool.computeContextHygieneSummary().assets[0]).toMatchObject({
      tier: 'cooling',
      useCount: 1,
    });
  });

  it('keeps refreshed cooling descriptions after subsequent usage without a catalog', () => {
    const assets = [asset({ name: 'Old name', summary: 'Old description' })];
    const { baseDir, pool } = service(assets);
    pool.applyContextHygienePlan([{ assetId: 'one', kind: 'skill', targetTier: 'cooling' }]);
    assets[0] = { ...assets[0], name: 'New name', summary: 'New description' };
    pool.computeContextHygieneSummary();
    new ContextHygieneService({ baseDir, now: () => NOW }).recordContextAssetUse('one', 'skill');
    expect(JSON.parse(fs.readFileSync(join(baseDir, 'cooling-pool-index.json'), 'utf8'))).toEqual([
      { id: 'one', name: 'New name', kind: 'skill', summary: 'New description' },
    ]);
  });
});

import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RoutingPolicyStore } from '../../electron/modules/cli-agent-bot/routing-policy';
import { runDreamConsolidation } from '../../electron/modules/memory/dream';
import {
  getRsiReview,
  listRsiProposals,
  resolveRsiProposal,
  refreshDreamRsiProposals,
  saveRsiProposals,
  synthesizeDreamRsiProposals,
  updateRsiProposalStatus,
} from '../../electron/modules/rsi/dream-evolve';
import { evaluateRoutingFitness, rsiProposalId } from '../../electron/modules/rsi/routing-advisor';
import {
  pruneRsiOutcomes,
  readRsiArchiveEntries,
  readRsiOutcomes,
  recordRsiArchiveEntry,
  recordRsiOutcome,
  type RsiArchiveEntry,
  type RsiOutcome,
} from '../../electron/modules/rsi/telemetry-archive';

import {
  readRsiRpeSignals,
  recordRsiRpeSignal,
  synthesizeRpeRsiProposals,
} from '../../electron/modules/rsi/rpe-evolve';
import {
  hashRsiRoutineId,
  readRsiRoutineSignals,
  recordRsiRoutineSignal,
  synthesizeRoutineRsiProposals,
} from '../../electron/modules/rsi/routine-evolve';

const { getPath } = vi.hoisted(() => ({ getPath: vi.fn() }));
vi.mock('electron', () => ({ app: { getPath } }));

const primary = 'cli:codex-cli';
const alternative = 'api:openrouter/vendor/fast-model';
const policy = { routingEnabled: true, slots: { coding: { target: primary } } } as const;
const disabledPolicy = { ...policy, routingEnabled: false };
const timestamp = '2026-12-04T00:00:00.000Z';
const memoryIndexSummary = { noteCount: 1, tokenEstimate: 20 };

function outcome(overrides: Partial<RsiOutcome> = {}): RsiOutcome {
  return {
    slot: 'coding',
    target: primary,
    latencyMs: 100,
    succeeded: true,
    retried: false,
    userRegenerated: false,
    timestamp,
    ...overrides,
  };
}

function outcomes(count: number, overrides?: Partial<RsiOutcome>): RsiOutcome[] {
  return Array.from({ length: count }, () => outcome(overrides));
}

let vaultDir: string;
let userData: string;
beforeEach(async () => {
  vaultDir = await mkdtemp(join(tmpdir(), 'oria-rsi-'));
  userData = join(vaultDir, 'user-data');
  getPath.mockReturnValue(userData);
});
afterEach(async () => rm(vaultDir, { recursive: true, force: true }));

describe('RSI telemetry archive', () => {
  it('records only outcome fields and serializes concurrent writes', async () => {
    expect(await readRsiOutcomes(vaultDir)).toEqual([]);
    const first = outcome();
    const second = outcome({ target: alternative });
    const untrusted = { ...first, prompt: 'Private draft', email: 'someone@example.com' };
    await recordRsiOutcome(vaultDir, untrusted);
    await Promise.all([recordRsiOutcome(vaultDir, second), recordRsiOutcome(vaultDir, second)]);
    await expect(
      recordRsiOutcome(vaultDir, outcome({ target: 'api:openrouter/someone@example.com' }))
    ).rejects.toThrow();
    expect(await readRsiOutcomes(vaultDir)).toEqual([first, second, second]);
    expect(await readFile(join(vaultDir, 'rsi-outcomes.jsonl'), 'utf8')).toBe(
      [first, second, second].map((row) => `${JSON.stringify(row)}\n`).join('')
    );
  });

  it('reads, prunes and records within the last 500 valid entries', async () => {
    const file = join(vaultDir, 'rsi-outcomes.jsonl');
    const oversized = Array.from({ length: 503 }, (_, i) => outcome({ latencyMs: i }));
    await writeFile(file, oversized.map((row) => JSON.stringify(row)).join('\n') + '\n{broken');
    expect(await readRsiOutcomes(vaultDir)).toEqual(oversized.slice(3));
    await pruneRsiOutcomes(vaultDir);
    expect((await readFile(file, 'utf8')).trimEnd().split('\n')).toHaveLength(500);
    const newest = outcome({ latencyMs: 503 });
    await recordRsiOutcome(vaultDir, newest);
    expect(await readRsiOutcomes(vaultDir)).toEqual([...oversized.slice(4), newest]);
    expect((await readFile(file, 'utf8')).trimEnd().split('\n')).toHaveLength(500);
  });

  it('persists linked stepping stones separately from routing outcomes', async () => {
    const first: RsiArchiveEntry = {
      id: randomUUID(),
      proposalId: rsiProposalId('routing-tune', 'coding', primary, alternative),
      result: 'improved',
      samples: 10,
      timestamp,
    };
    const next = { ...first, id: randomUUID(), parentId: first.id, result: 'regressed' } as const;
    await recordRsiArchiveEntry(vaultDir, first);
    await recordRsiArchiveEntry(vaultDir, next);
    expect(await readRsiArchiveEntries(vaultDir)).toEqual([first, next]);
    expect(await readRsiOutcomes(vaultDir)).toEqual([]);
  });
});

describe('Routing-RSI', () => {
  it('scores success, retries, regenerations and median latency per slot and target', () => {
    const { metrics, proposals } = evaluateRoutingFitness(
      [
        ...outcomes(4),
        outcome({ latencyMs: 80, succeeded: false, retried: true, userRegenerated: true }),
        ...[50, 60, 70, 80, 80, 800].map((latencyMs) =>
          outcome({ target: alternative, latencyMs })
        ),
        ...outcomes(6, { slot: 'docs', target: alternative }),
      ],
      policy
    );
    expect(metrics).toHaveLength(3);
    expect(proposals).toEqual([
      expect.objectContaining({
        kind: 'routing-tune',
        slot: 'coding',
        currentTarget: primary,
        recommendedTarget: alternative,
        verifierGate: 'empirical-routing-metrics',
        status: 'pending',
        evidence: {
          current: {
            ...{ slot: 'coding', target: primary, samples: 5 },
            successRate: 0.8,
            retryRate: 0.2,
            regenerationRate: 0.2,
            medianLatencyMs: 100,
          },
          recommended: {
            ...{ slot: 'coding', target: alternative, samples: 6 },
            successRate: 1,
            retryRate: 0,
            regenerationRate: 0,
            medianLatencyMs: 75,
          },
        },
      }),
    ]);
  });

  it('requires five observations on each side by default', () => {
    const incumbent = outcomes(5);
    const challenger = outcomes(5, { target: alternative, latencyMs: 65 });
    expect(
      evaluateRoutingFitness([...incumbent, ...challenger.slice(1)], policy).proposals
    ).toEqual([]);
    expect(
      evaluateRoutingFitness([...incumbent.slice(1), ...challenger], policy).proposals
    ).toEqual([]);
    expect(evaluateRoutingFitness([...incumbent, ...challenger], policy).proposals).toHaveLength(1);
    expect(evaluateRoutingFitness([...incumbent, ...challenger], disabledPolicy).proposals).toEqual(
      []
    );
  });

  it('rejects latency-only wins when reliability regresses or the speedup is below 35%', () => {
    for (const change of [
      { retried: true },
      { userRegenerated: true },
      { succeeded: false },
      { latencyMs: 66 },
    ]) {
      const challenger = outcomes(5, { target: alternative, latencyMs: 65, ...change });
      expect(evaluateRoutingFitness([...outcomes(5), ...challenger], policy).proposals).toEqual([]);
    }
  });

  it('uses a 12 percentage-point success improvement as an independent threshold', () => {
    const incumbent = [...outcomes(22), ...outcomes(3, { succeeded: false })];
    const challenger = outcomes(25, { target: alternative, latencyMs: 120 });
    expect(evaluateRoutingFitness([...incumbent, ...challenger], policy).proposals).toHaveLength(1);
    challenger[0].succeeded = false;
    expect(evaluateRoutingFitness([...incumbent, ...challenger], policy).proposals).toEqual([]);
  });
});

describe('Dream-RSI', () => {
  const history = [
    ...outcomes(2),
    ...outcomes(3, { succeeded: false, retried: true }),
    ...outcomes(5, { target: alternative, latencyMs: 65 }),
  ];

  it('leaves the vault alone when there are no outcomes to evaluate', async () => {
    await refreshDreamRsiProposals(vaultDir, memoryIndexSummary);
    await expect(readFile(join(vaultDir, 'rsi-proposals.json'), 'utf8')).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('synthesizes deterministic proposals and deduplicates pending and decided records', async () => {
    const input = { outcomes: history, memoryIndexSummary, currentPolicy: policy };
    const proposals = synthesizeDreamRsiProposals({ ...input, existingProposals: [] });
    expect(proposals.map(({ kind }) => kind)).toEqual([
      'routing-tune',
      'workflow-rule',
      'skill-patch',
    ]);
    expect(
      synthesizeDreamRsiProposals({
        ...input,
        outcomes: [...history].reverse(),
        existingProposals: [],
      })
    ).toEqual(proposals);
    expect(await listRsiProposals(vaultDir)).toEqual([]);
    await saveRsiProposals(vaultDir, proposals);
    const [routing, workflow] = proposals;
    const store = new RoutingPolicyStore(userData);
    store.save({ ...store.get(), ...policy, slots: { ...store.get().slots, ...policy.slots } });
    const policyPath = join(userData, 'routing-policy.json');
    const before = await readFile(policyPath, 'utf8');
    expect(await updateRsiProposalStatus(vaultDir, routing.id, 'accept')).toEqual({ ok: true });
    expect(await updateRsiProposalStatus(vaultDir, workflow.id, 'dismiss')).toEqual({ ok: true });
    expect(await updateRsiProposalStatus(vaultDir, workflow.id, 'dismiss')).toEqual({ ok: true });
    expect(await updateRsiProposalStatus(vaultDir, routing.id, 'dismiss')).toEqual({ ok: false });
    expect(await updateRsiProposalStatus(vaultDir, 'missing', 'accept')).toEqual({ ok: false });
    await saveRsiProposals(vaultDir, proposals);
    const saved = await listRsiProposals(vaultDir);
    expect(saved.map(({ status }) => status)).toEqual(['accepted', 'dismissed', 'pending']);
    expect(synthesizeDreamRsiProposals({ ...input, existingProposals: saved })).toEqual([]);
    expect(await readFile(policyPath, 'utf8')).toBe(before);
  });

  it('refreshes the sidecar from Dream with the active routing policy and contains sidecar errors', async () => {
    const store = new RoutingPolicyStore(userData);
    const settings = store.get();
    settings.routingEnabled = true;
    store.save({ ...settings, slots: { ...settings.slots, coding: { target: primary } } });
    await Promise.all(history.map((entry) => recordRsiOutcome(vaultDir, entry)));

    expect(await runDreamConsolidation(vaultDir)).toMatchObject({ ok: true });
    await vi.waitFor(async () => {
      expect(await listRsiProposals(vaultDir)).toHaveLength(3);
    });

    const file = join(vaultDir, 'rsi-proposals.json');
    await writeFile(file, '{invalid');
    expect(await runDreamConsolidation(vaultDir)).toMatchObject({ ok: true });
    await expect(listRsiProposals(vaultDir)).rejects.toThrow();
    expect(await readFile(file, 'utf8')).toBe('{invalid');
  });
});

describe('Bounded RSI review loop', () => {
  async function prepareRoutingReview() {
    const store = new RoutingPolicyStore(userData);
    const settings = store.get();
    store.save({
      ...settings,
      routingEnabled: true,
      slots: {
        ...settings.slots,
        coding: { target: primary, fallback: 'oria-default' },
      },
    });
    const [proposal] = evaluateRoutingFitness(
      [...outcomes(5), ...outcomes(5, { target: alternative, latencyMs: 65 })],
      store.get()
    ).proposals;
    await saveRsiProposals(vaultDir, [proposal]);
    return { store, proposal };
  }

  it('serializes concurrent accepts and restores only the reviewed slot on rollback', async () => {
    const { store, proposal } = await prepareRoutingReview();
    const before = store.get();
    const accept = () => resolveRsiProposal(vaultDir, store, proposal.id, 'accept');
    expect(await Promise.all([accept(), accept()])).toEqual([{ ok: true }, { ok: true }]);
    expect(store.get().slots.coding).toEqual({
      engine: 'oria-core',
      model: alternative,
      fallback: { engine: 'oria-core', model: 'default' },
    });
    expect(await getRsiReview(vaultDir, store)).toMatchObject({
      proposals: [{ ...proposal, status: 'accepted', previousTarget: primary }],
      archiveCount: 1,
    });
    expect(await resolveRsiProposal(vaultDir, store, proposal.id, 'rollback')).toEqual({
      ok: true,
    });
    expect(store.get()).toEqual(before);
    expect(await listRsiProposals(vaultDir)).toEqual([proposal]);
    const [accepted, rolledBack] = await readRsiArchiveEntries(vaultDir);
    expect(accepted).toMatchObject({ action: 'accept' });
    expect(rolledBack).toMatchObject({ action: 'rollback', parentId: accepted.id });
  });

  it('rejects a stale accept or rollback without overwriting a manual target', async () => {
    const { store, proposal } = await prepareRoutingReview();
    store.replaceSlotTarget('coding', primary, 'oria-default', true);
    expect(await resolveRsiProposal(vaultDir, store, proposal.id, 'accept')).toEqual({ ok: false });
    store.replaceSlotTarget('coding', 'oria-default', primary, true);
    expect(await resolveRsiProposal(vaultDir, store, proposal.id, 'accept')).toEqual({ ok: true });
    store.replaceSlotTarget('coding', alternative, 'cli:claude-code', true);
    expect(await resolveRsiProposal(vaultDir, store, proposal.id, 'rollback')).toEqual({
      ok: false,
    });
    expect(store.get().slots.coding).toMatchObject({ engine: 'claude-code', model: 'default' });
    expect(await resolveRsiProposal(vaultDir, store, proposal.id, 'dismiss')).toEqual({
      ok: false,
    });
  });

  it('recovers a committed routing write and appends the review only once', async () => {
    const { store, proposal } = await prepareRoutingReview();
    const archive = {
      id: randomUUID(),
      proposalId: proposal.id,
      action: 'accept',
      samples: 5,
      timestamp,
    };
    const after = { ...proposal, status: 'accepted', previousTarget: primary };
    await writeFile(
      join(vaultDir, 'rsi-review-transaction.json'),
      JSON.stringify({
        before: proposal,
        after,
        archive,
      })
    );
    store.replaceSlotTarget('coding', primary, alternative, true);
    const expected = { proposals: [after], archiveCount: 1, archive: [archive] };
    expect(await getRsiReview(vaultDir, store)).toEqual(expected);
    expect(await getRsiReview(vaultDir, store)).toEqual(expected);
    expect(await readRsiArchiveEntries(vaultDir)).toEqual([archive]);
  });

  it('keeps the proposal pending and archive empty when the routing write fails', async () => {
    const { store, proposal } = await prepareRoutingReview();
    const failed = vi.spyOn(store, 'replaceSlotTarget').mockImplementationOnce(() => {
      throw new Error('Policy write failed');
    });
    await expect(resolveRsiProposal(vaultDir, store, proposal.id, 'accept')).rejects.toThrow();
    expect(store.get().slots.coding).toMatchObject({ engine: 'codex-cli', model: 'default' });
    expect(await getRsiReview(vaultDir, store)).toEqual({
      proposals: [proposal],
      archiveCount: 0,
      archive: [],
    });
    failed.mockRestore();
    expect(await resolveRsiProposal(vaultDir, store, proposal.id, 'dismiss')).toEqual({ ok: true });
    expect(await getRsiReview(vaultDir, store)).toEqual({
      proposals: [{ ...proposal, status: 'dismissed' }],
      archiveCount: 0,
      archive: [],
    });
  });

  it('writes allowlisted signals and synthesizes proposals even without routing outcomes', async () => {
    const rpe = {
      toolCategory: 'spreadsheet',
      succeeded: false,
      failureKind: 'missing-input',
      timestamp,
      prompt: 'private prompt',
      code: 'private code',
    } as const;
    await Promise.all(Array.from({ length: 3 }, () => recordRsiRpeSignal(vaultDir, rpe)));
    const routineId = '/secret/customer/routine';
    for (let i = 0; i < 5; i++) {
      const run = {
        routineId,
        durationMs: 123,
        succeeded: true,
        userAdopted: i === 0,
        timestamp: new Date(Date.parse(timestamp) + i).toISOString(),
        path: '/secret/path',
      };
      await recordRsiRoutineSignal(vaultDir, run);
    }
    expect((await readRsiRpeSignals(vaultDir))[0]).toEqual({
      toolCategory: 'spreadsheet',
      succeeded: false,
      failureKind: 'missing-input',
      timestamp,
    });
    expect((await readRsiRoutineSignals(vaultDir))[0]).toEqual({
      routineId: hashRsiRoutineId(routineId),
      durationMs: 123,
      succeeded: true,
      userAdopted: true,
      timestamp,
    });
    expect(await readFile(join(vaultDir, 'rsi-routine-signals.jsonl'), 'utf8')).not.toContain(
      '/secret'
    );
    expect(await readFile(join(vaultDir, 'rsi-rpe-signals.jsonl'), 'utf8')).not.toContain(
      'private'
    );
    await runDreamConsolidation(vaultDir);
    expect(await listRsiProposals(vaultDir)).toMatchObject([
      { kind: 'workflow-rule', evidence: { occurrences: 3 } },
      { kind: 'routine-tune', evidence: { samples: 5, adoptionRate: 0.2 } },
    ]);
    const saved = await listRsiProposals(vaultDir);
    await refreshDreamRsiProposals(vaultDir, memoryIndexSummary);
    expect(await listRsiProposals(vaultDir)).toEqual(saved);
  });

  it('counts a repeated verifier failure across allowed tool categories', () => {
    const signals = (['file', 'spreadsheet', 'shell'] as const).map((toolCategory) => ({
      toolCategory,
      failureKind: 'verification-failed' as const,
      succeeded: false,
      timestamp,
    }));
    expect(synthesizeRpeRsiProposals(signals.slice(0, 2))).toEqual([]);
    expect(synthesizeRpeRsiProposals(signals)).toMatchObject([
      { kind: 'workflow-rule', evidence: { toolCategory: 'multiple', occurrences: 3 } },
    ]);
  });

  it('requires five runs and uses strict adoption and inclusive failure thresholds', () => {
    const signals = Array.from({ length: 8 }, (_, i) => ({
      routineId: hashRsiRoutineId('daily'),
      durationMs: 100,
      succeeded: i < 2,
      userAdopted: i < 2,
      timestamp: new Date(Date.parse(timestamp) + i).toISOString(),
    }));
    expect(synthesizeRoutineRsiProposals(signals.slice(0, 4))).toEqual([]);
    expect(synthesizeRoutineRsiProposals(signals.slice(0, 5))).toMatchObject([
      { recommendation: 'review-failures', evidence: { failureRate: 0.6 } },
    ]);
    expect(
      synthesizeRoutineRsiProposals(signals.map((signal) => ({ ...signal, succeeded: true })))
    ).toEqual([]);
  });
});

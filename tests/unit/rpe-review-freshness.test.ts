import { randomUUID } from 'node:crypto';
import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RoutingPolicyStore } from '../../electron/modules/cli-agent-bot/routing-policy';
import * as vault from '../../electron/modules/memory/vault';
import {
  getRsiReview,
  listRsiProposals,
  refreshDreamRsiProposals,
  resolveRsiProposal,
  saveRsiProposals,
  updateRsiProposalStatus,
} from '../../electron/modules/rsi/dream-evolve';
import { recordRsiRpeSignal } from '../../electron/modules/rsi/rpe-evolve';
import {
  experienceScope,
  learnFormat,
  learnRecipe,
  synthesizeReuse,
  withdrawExperience,
} from '../../electron/modules/rsi/rpe-experience';
import {
  applyRsiVaultReview,
  journalRsiVaultReview,
  readAcceptedWorkflowRules,
  readRsiVaultReview,
} from '../../electron/modules/rsi/vault-review';

const getPath = vi.hoisted(() => vi.fn());
vi.mock('electron', () => ({ app: { getPath, getAppPath: getPath, isPackaged: false } }));

let root: string;
let directory: string;
let store: RoutingPolicyStore;
const scope = experienceScope('default', '/workspace');
const observation = (id: string, keys = ['job']) =>
  learnRecipe({
    scope,
    header: ['job', 'runner'],
    operationId: id,
    runId: id,
    keys,
    keep: 'first',
    version: '1'.repeat(64),
  })!;
const refresh = () => refreshDreamRsiProposals(directory, { noteCount: 0, tokenEstimate: 0 });
const policy = (memoryEnabled: boolean) =>
  writeFile(join(root, 'store.json'), JSON.stringify({ settings: { memoryEnabled } }));

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'oria-review-freshness-'));
  directory = join(root, 'vault');
  getPath.mockReturnValue(root);
  vi.stubEnv('ORIA_ENGINE_HOME', '');
  store = new RoutingPolicyStore(root);
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

async function prepare() {
  const rows = ['1', '2', '3'].map((id) => observation(id));
  for (const row of rows) await recordRsiRpeSignal(directory, row);
  await refresh();
  const [proposal] = synthesizeReuse(rows);
  expect(await listRsiProposals(directory)).toEqual([proposal]);
  return { rows, proposal };
}

describe('Dream reuse review freshness', () => {
  it.each(['correction', 'withdrawal'] as const)(
    'refuses approval after a %s without rescanning',
    async (change) => {
      const { rows, proposal } = await prepare();
      await recordRsiRpeSignal(
        directory,
        change === 'correction'
          ? observation('4', ['runner'])
          : withdrawExperience(rows, scope, '3', '3')!
      );
      expect(await resolveRsiProposal(directory, store, proposal.id, 'accept')).toEqual({
        ok: false,
      });
      expect(await updateRsiProposalStatus(directory, proposal.id, 'accept')).toEqual({
        ok: false,
      });
      expect(await readRsiVaultReview(directory)).toBeNull();
      expect(await readAcceptedWorkflowRules(directory)).toEqual([]);
      expect(await getRsiReview(directory, store)).toMatchObject({
        proposals: [proposal],
        archive: [],
      });
      expect(await resolveRsiProposal(directory, store, proposal.id, 'dismiss')).toEqual({
        ok: true,
      });
    }
  );

  it('requires all verified parameters and consistent counts, even for the same proposal ID', async () => {
    const { proposal } = await prepare();
    if (!('keys' in proposal.evidence)) throw new Error('Expected a CSV rule.');
    const evidence = proposal.evidence;
    for (const change of [
      { scope: 'a'.repeat(64) },
      { series: 'b'.repeat(64) },
      { keys: ['runner'] },
      { keep: 'last' as const },
      { samples: 4, occurrences: 4 },
      { occurrences: 4 },
    ]) {
      await saveRsiProposals(directory, [{ ...proposal, evidence: { ...evidence, ...change } }]);
      expect(await resolveRsiProposal(directory, store, proposal.id, 'accept')).toEqual({
        ok: false,
      });
    }
    expect(await readAcceptedWorkflowRules(directory)).toEqual([]);
  });

  it('checks the exact JSON style and invalidates the prior series after a style change', async () => {
    const format = (id: string, style = 'pretty') =>
      learnFormat({
        scope,
        operationId: id,
        runId: id,
        schema: '2'.repeat(64),
        version: '1'.repeat(64),
        style,
      })!;
    const rows = ['1', '2', '3'].map((id) => format(id));
    for (const row of rows) await recordRsiRpeSignal(directory, row);
    const [proposal] = synthesizeReuse(rows);
    if (!('style' in proposal.evidence)) throw new Error('Expected a JSON rule.');
    await saveRsiProposals(directory, [
      { ...proposal, evidence: { ...proposal.evidence, style: 'minify' } },
    ]);
    const accept = () => resolveRsiProposal(directory, store, proposal.id, 'accept');
    expect(await accept()).toEqual({ ok: false });
    await refresh();
    expect(await accept()).toEqual({ ok: true });
    expect(await resolveRsiProposal(directory, store, proposal.id, 'rollback')).toEqual({
      ok: true,
    });
    await recordRsiRpeSignal(directory, format('4', 'minify'));
    expect(await accept()).toEqual({ ok: false });
  });

  it('accepts more examples of the same series and still allows rollback and dismissal after opt-out', async () => {
    const { proposal } = await prepare();
    await recordRsiRpeSignal(directory, observation('4'));
    expect(await resolveRsiProposal(directory, store, proposal.id, 'accept')).toEqual({ ok: true });
    await policy(false);
    await refresh();
    expect(await readAcceptedWorkflowRules(directory)).toMatchObject([{ id: proposal.id }]);
    expect(await resolveRsiProposal(directory, store, proposal.id, 'rollback')).toEqual({
      ok: true,
    });
    expect(await readAcceptedWorkflowRules(directory)).toEqual([]);
    expect(await resolveRsiProposal(directory, store, proposal.id, 'accept')).toEqual({
      ok: false,
    });
    expect(await resolveRsiProposal(directory, store, proposal.id, 'dismiss')).toEqual({
      ok: true,
    });
    expect(await getRsiReview(directory, store)).toMatchObject({
      archive: [{ action: 'accept' }, { action: 'rollback' }],
    });
  });

  it('skips opted-out history and retires pending rules when enabled history is empty', async () => {
    const { proposal } = await prepare();
    const file = join(directory, 'rsi-rpe-signals.jsonl');
    await policy(false);
    await rm(file);
    await mkdir(file);
    await refresh();
    expect(await resolveRsiProposal(directory, store, proposal.id, 'accept')).toEqual({
      ok: false,
    });
    expect(await listRsiProposals(directory)).toEqual([proposal]);
    await rm(file, { recursive: true });
    await policy(true);
    await refresh();
    expect(await listRsiProposals(directory)).toEqual([]);
  });

  it('keeps reviewed and unscoped rules when all observations are gone', async () => {
    const { proposal } = await prepare();
    expect(await resolveRsiProposal(directory, store, proposal.id, 'accept')).toEqual({ ok: true });
    const failure = {
      toolCategory: 'file',
      failureKind: 'conflict',
      succeeded: false,
      timestamp: new Date().toISOString(),
    } as const;
    for (let i = 0; i < 3; i++) {
      await recordRsiRpeSignal(directory, failure);
      await recordRsiRpeSignal(directory, { ...failure, scope });
    }
    await refresh();
    const [accepted, legacy, scoped] = await listRsiProposals(directory);
    expect(accepted.status).toBe('accepted');
    expect(legacy.evidence).not.toHaveProperty('scope');
    expect(scoped.evidence).toMatchObject({ scope });
    await rm(join(directory, 'rsi-rpe-signals.jsonl'));
    await refresh();
    expect(await listRsiProposals(directory)).toEqual([accepted, legacy]);
  });

  it('reads observations after the preceding vault writer completes', async () => {
    await prepare();
    let queued: Promise<void>;
    await vault.withVault(directory, async (locked) => {
      const lock = vi.spyOn(vault, 'withVault');
      queued = refresh();
      await vi.waitFor(() => expect(lock).toHaveBeenCalled());
      await appendFile(
        join(locked, 'rsi-rpe-signals.jsonl'),
        JSON.stringify(observation('4', ['runner'])) + '\n'
      );
    });
    await queued!;
    expect(await listRsiProposals(directory)).toEqual([]);
  });

  it.each([
    { committed: false, change: 'none', accepted: true },
    { committed: false, change: 'correction', accepted: false },
    { committed: true, change: 'correction', accepted: true },
    { committed: false, change: 'opt-out', accepted: false },
    { committed: true, change: 'opt-out', accepted: true },
  ])(
    'recovers approval after $change (committed=$committed)',
    async ({ committed, change, accepted }) => {
      const { proposal } = await prepare();
      const archive = {
        id: randomUUID(),
        proposalId: proposal.id,
        action: 'accept' as const,
        samples: 3,
        timestamp: new Date().toISOString(),
      };
      await vault.withVault(directory, async (locked) => {
        await journalRsiVaultReview(locked, { proposal, archive });
        if (committed) await applyRsiVaultReview(locked, { proposal, archive });
      });
      if (change === 'correction')
        await recordRsiRpeSignal(directory, observation('4', ['runner']));
      if (change === 'opt-out') await policy(false);
      const review = await getRsiReview(directory, store);
      expect(review.proposals[0].status).toBe(accepted ? 'accepted' : 'pending');
      expect(review.archive).toEqual(accepted ? [archive] : []);
      expect(await readAcceptedWorkflowRules(directory)).toHaveLength(accepted ? 1 : 0);
      expect(await readRsiVaultReview(directory)).toBeNull();
    }
  );
});

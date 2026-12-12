import { selectionToRoutingTarget } from '../../shared/cli-routing';
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type {
  CliRoutingSelection,
  CliRoutingSlot,
  RsiProposalAction,
} from '../../../src/types/electron-api-features';
import { auxiliaryTasksByRoutingSlot } from '../../shared/cli-routing';
import {
  memoryIndexSummarySchema,
  rsiProposalSchema,
  type RsiProposal,
  type RsiMemoryIndexSummary,
} from '../../shared/rsi';
import { RoutingPolicyStore } from '../cli-agent-bot/routing-policy';
import { readVaultSidecar, withVault, writeAtomic } from '../memory/vault';
import { rpeLearningEnabled } from '../rpe-workflow/learning-policy';
import type { ProposalLedgerService } from '../proposal-ledger/service';
import {
  DEFAULT_MIN_ROUTING_SAMPLES,
  evaluateRoutingFitness,
  routingTuneProposalSchema,
  rsiProposalId,
  type RsiRoutingPolicy,
} from './routing-advisor';
import {
  readRsiArchiveEntries,
  readRsiOutcomes,
  recordRsiReviewLocked,
  rsiReviewArchiveEntrySchema,
  rsiTargetSchema,
  RSI_OUTCOME_LIMIT,
  type RsiOutcome,
} from './telemetry-archive';

import { synthesizeReuse } from './rpe-experience';
import { readRsiRpeSignals, synthesizeRpeRsiProposals } from './rpe-evolve';
import { readRsiRoutineSignals, synthesizeRoutineRsiProposals } from './routine-evolve';
import {
  applyRsiVaultReview,
  canAcceptRsiProposal,
  canRecoverRsiVaultReview,
  finishRsiVaultReview,
  journalRsiVaultReview,
  readRsiVaultReview,
  recordRsiSkillPatch,
  type VaultReview,
} from './vault-review';

const REVIEW_FILENAME = 'rsi-review-transaction.json';
const PROPOSALS_FILENAME = 'rsi-proposals.json';
const MIN_REPEATED_OUTCOMES = 3;
const defaultPolicy: RsiRoutingPolicy = { routingEnabled: false, slots: {} };

const proposalsSchema = z.array(rsiProposalSchema);
const routingReviewSchema = z.object({
  before: routingTuneProposalSchema,
  after: routingTuneProposalSchema,
  archive: rsiReviewArchiveEntrySchema,
  syncAuxiliaryModels: z.boolean().optional(),
});

type RoutingReview = z.infer<typeof routingReviewSchema>;

export interface RsiReviewEffects {
  ledger?: Pick<ProposalLedgerService, 'recordProposal'>;
  syncAuxiliaryModels?: (slot: CliRoutingSlot, selection: CliRoutingSelection) => Promise<void>;
}

export type { RsiProposal, RsiMemoryIndexSummary };

export function synthesizeDreamRsiProposals({
  outcomes,
  memoryIndexSummary,
  existingProposals,
  currentPolicy = defaultPolicy,
}: {
  outcomes: readonly RsiOutcome[];
  memoryIndexSummary: RsiMemoryIndexSummary;
  existingProposals: readonly RsiProposal[];
  currentPolicy?: RsiRoutingPolicy;
}): RsiProposal[] {
  const recent = outcomes.slice(-RSI_OUTCOME_LIMIT);
  const indexSummary = memoryIndexSummarySchema.parse(memoryIndexSummary);
  const { metrics, proposals: routingProposals } = evaluateRoutingFitness(recent, currentPolicy);
  const candidates: RsiProposal[] = [...routingProposals];
  const bySlot = new Map<CliRoutingSlot, { samples: number; failures: number }>();
  for (const { slot, succeeded } of recent) {
    const counts = bySlot.get(slot) ?? { samples: 0, failures: 0 };
    counts.samples++;
    if (!succeeded) counts.failures++;
    bySlot.set(slot, counts);
  }
  for (const slot of [...bySlot.keys()].sort()) {
    const { samples, failures } = bySlot.get(slot)!;
    if (samples >= DEFAULT_MIN_ROUTING_SAMPLES && failures >= MIN_REPEATED_OUTCOMES) {
      candidates.push({
        id: rsiProposalId('workflow-rule', slot),
        kind: 'workflow-rule',
        slot,
        rationale: `${failures} of ${samples} ${slot} outcomes failed. Review a rule to check the route result before continuing dependent steps.`,
        evidence: { samples, occurrences: failures, memoryIndexSummary: indexSummary },
        verifierGate: 'workflow-review',
        status: 'pending',
      });
    }
  }
  for (const { slot, target, samples, retryRate } of metrics) {
    const retries = Math.round(samples * retryRate);
    if (samples < DEFAULT_MIN_ROUTING_SAMPLES || retries < MIN_REPEATED_OUTCOMES) continue;
    candidates.push({
      id: rsiProposalId('skill-patch', slot, target),
      kind: 'skill-patch',
      slot,
      target,
      rationale: `${retries} of ${samples} ${slot} outcomes on ${target} retried. Review adding an input and prerequisite check before the first attempt.`,
      evidence: { samples, occurrences: retries, memoryIndexSummary: indexSummary },
      verifierGate: 'skill-review',
      status: 'pending',
    });
  }
  const knownIds = new Set(existingProposals.map(({ id }) => id));
  return candidates.filter(({ id }) => !knownIds.has(id));
}

async function readProposals(directory: string): Promise<RsiProposal[] | null> {
  const raw = await readVaultSidecar(path.join(directory, PROPOSALS_FILENAME));
  return raw === null ? null : proposalsSchema.parse(JSON.parse(raw));
}

function writeProposals(
  directory: string,
  proposals: readonly RsiProposal[],
  signal?: AbortSignal
) {
  return writeAtomic(
    path.join(directory, PROPOSALS_FILENAME),
    `${JSON.stringify(proposals, null, 2)}\n`,
    signal ? async () => signal.throwIfAborted() : undefined
  );
}

export async function listRsiProposals(vaultDir: string): Promise<RsiProposal[]> {
  return withVault(vaultDir, async (directory) => (await readProposals(directory)) ?? []);
}

/** Insert or refresh proposals by ID while preserving recorded review decisions. */
export async function saveRsiProposals(
  vaultDir: string,
  proposals: readonly RsiProposal[]
): Promise<void> {
  const incoming = proposalsSchema.parse(proposals);
  await withVault(vaultDir, async (directory) => {
    const existing = await readProposals(directory);
    const merged = new Map((existing ?? []).map((proposal) => [proposal.id, proposal]));
    for (const proposal of incoming) {
      const previous = merged.get(proposal.id);
      if (!previous || previous.status === 'pending') merged.set(proposal.id, proposal);
    }
    await writeProposals(directory, [...merged.values()]);
  });
}

export async function updateRsiProposalStatus(
  vaultDir: string,
  id: string,
  action: 'accept' | 'dismiss'
): Promise<{ ok: boolean }> {
  const status =
    z.enum(['accept', 'dismiss']).parse(action) === 'accept' ? 'accepted' : 'dismissed';
  return withVault(vaultDir, async (directory) => {
    const proposals = (await readProposals(directory)) ?? [];
    const proposal = proposals.find((entry) => entry.id === id);
    if (!proposal) return { ok: false };
    if (proposal.status === status) return { ok: true };
    if (proposal.status !== 'pending') return { ok: false };
    if (action === 'accept' && !(await canAcceptRsiProposal(directory, proposal)))
      return { ok: false };
    proposal.status = status;
    await writeProposals(directory, proposals);
    return { ok: true };
  });
}

/** Finish a journaled review if the atomic policy write went through. */
async function recoverRoutingReview(
  directory: string,
  store: RoutingPolicyStore,
  effects: RsiReviewEffects,
  policyCommitted = false
): Promise<boolean> {
  const file = path.join(directory, REVIEW_FILENAME);
  const raw = await readVaultSidecar(file);
  if (raw === null) return true;
  const { before, after, archive, syncAuxiliaryModels } = routingReviewSchema.parse(
    JSON.parse(raw)
  );
  const proposals = (await readProposals(directory)) ?? [];
  const index = proposals.findIndex(({ id }) => id === before.id);
  const target = archive.action === 'accept' ? after.recommendedTarget : before.previousTarget;
  if (index < 0 || before.id !== after.id || archive.proposalId !== before.id) {
    throw new Error('Invalid RSI routing review.');
  }
  const selection = store.get().slots[before.slot];
  const selectionMatches = selectionToRoutingTarget(selection) === target;
  // A completed proposal write also proves the policy commit, even if settings changed since.
  if (policyCommitted || proposals[index].status === after.status || selectionMatches) {
    if (syncAuxiliaryModels && selectionMatches) {
      // Leave the transaction recoverable if the runtime is unavailable or a sync fails.
      if (!effects.syncAuxiliaryModels) return false;
      await effects.syncAuxiliaryModels(before.slot, selection);
    }
    await recordRsiReviewLocked(directory, archive);
    proposals[index] = after;
    await writeProposals(directory, proposals);
  }
  await rm(file);
  return true;
}

async function recoverVaultReview(
  directory: string,
  effects: RsiReviewEffects,
  inFlight?: VaultReview
): Promise<void> {
  const review = inFlight ?? (await readRsiVaultReview(directory));
  if (!review) return;
  const proposals = (await readProposals(directory)) ?? [];
  const proposal = proposals.find(({ id }) => id === review.proposal.id);
  if (!proposal || proposal.kind !== review.proposal.kind)
    throw new Error('Invalid RSI vault review.');
  if (!inFlight && !(await canRecoverRsiVaultReview(directory, review, proposal))) {
    await finishRsiVaultReview(directory);
    return;
  }
  await applyRsiVaultReview(directory, review);
  if (review.proposal.kind === 'skill-patch') {
    const ledger =
      effects.ledger ??
      (await import('../proposal-ledger/production')).createProductionProposalLedgerService();
    await recordRsiSkillPatch(review.proposal, ledger);
  }
  await recordRsiReviewLocked(directory, review.archive);
  proposal.status = review.archive.action === 'accept' ? 'accepted' : 'pending';
  await writeProposals(directory, proposals);
  await finishRsiVaultReview(directory);
}

async function reviewArchiveEntry(
  directory: string,
  proposalId: string,
  action: 'accept' | 'rollback',
  samples: number
): Promise<RoutingReview['archive']> {
  const archive = await readRsiArchiveEntries(directory);
  const parent = archive.reverse().find((entry) => entry.proposalId === proposalId);
  return {
    id: randomUUID(),
    ...(parent ? { parentId: parent.id } : {}),
    proposalId,
    action,
    samples: Math.min(RSI_OUTCOME_LIMIT, samples),
    timestamp: new Date().toISOString(),
  };
}

export async function getRsiReview(
  vaultDir: string,
  store: RoutingPolicyStore,
  effects: RsiReviewEffects = {}
) {
  return withVault(vaultDir, async (directory) => {
    await recoverRoutingReview(directory, store, effects);
    await recoverVaultReview(directory, effects);
    const [proposals, archive] = await Promise.all([
      readProposals(directory),
      readRsiArchiveEntries(directory),
    ]);
    return { proposals: proposals ?? [], archiveCount: archive.length, archive };
  });
}

export async function resolveRsiProposal(
  vaultDir: string,
  store: RoutingPolicyStore,
  id: string,
  action: RsiProposalAction,
  effects: RsiReviewEffects = {}
): Promise<{ ok: boolean }> {
  return withVault(vaultDir, async (directory) => {
    if (!(await recoverRoutingReview(directory, store, effects))) return { ok: false };
    await recoverVaultReview(directory, effects);
    const proposals = (await readProposals(directory)) ?? [];
    const before = proposals.find((entry) => entry.id === id);
    if (!before) return { ok: false };
    if (action === 'rollback' && before.kind === 'skill-patch') return { ok: false };

    const status = { accept: 'accepted', dismiss: 'dismissed', rollback: 'pending' }[
      action
    ] as RsiProposal['status'];
    if (before.status === status) return { ok: true };
    if (before.status !== (action === 'rollback' ? 'accepted' : 'pending')) return { ok: false };

    if (action === 'dismiss') {
      before.status = status;
      await writeProposals(directory, proposals);
      return { ok: true };
    }

    if (before.kind !== 'routing-tune') {
      if (action === 'accept' && !(await canAcceptRsiProposal(directory, before)))
        return { ok: false };
      const archive = await reviewArchiveEntry(directory, id, action, before.evidence.samples);
      const review = { proposal: before, archive };
      await journalRsiVaultReview(directory, review);
      await recoverVaultReview(directory, effects, review);
      return { ok: true };
    }

    const policy = store.get();
    const currentTarget = selectionToRoutingTarget(policy.slots[before.slot]);
    const expectedTarget =
      action === 'accept'
        ? policy.routingEnabled
          ? before.currentTarget
          : currentTarget
        : before.recommendedTarget;
    if (currentTarget !== expectedTarget) return { ok: false };
    if (action === 'accept' && !policy.routingEnabled && before.currentTarget !== 'oria-default') {
      return { ok: false };
    }
    const previousTarget = rsiTargetSchema.safeParse(currentTarget);
    const target = action === 'accept' ? before.recommendedTarget : before.previousTarget;
    if (!target || target === currentTarget || !previousTarget.success) return { ok: false };

    const after = {
      ...before,
      status,
      previousTarget: action === 'accept' ? previousTarget.data : undefined,
    };
    const review: RoutingReview = {
      before,
      after,
      archive: await reviewArchiveEntry(directory, id, action, before.evidence.recommended.samples),
      syncAuxiliaryModels: Boolean(
        effects.syncAuxiliaryModels && auxiliaryTasksByRoutingSlot[before.slot]
      ),
    };
    const file = path.join(directory, REVIEW_FILENAME);
    await writeAtomic(file, JSON.stringify(review) + '\n');
    try {
      store.replaceSlotTarget(before.slot, currentTarget, target, policy.routingEnabled);
    } catch (error) {
      await rm(file);
      throw error;
    }
    await recoverRoutingReview(directory, store, effects, true);
    return { ok: true };
  });
}

function isPendingScopedRule(proposal: RsiProposal) {
  return (
    proposal.kind === 'workflow-rule' &&
    proposal.status === 'pending' &&
    'scope' in proposal.evidence &&
    Boolean(proposal.evidence.scope)
  );
}

export async function refreshDreamRsiProposals(
  vaultDir: string,
  memoryIndexSummary: RsiMemoryIndexSummary,
  signal?: AbortSignal,
  effects: RsiReviewEffects = {}
): Promise<void> {
  signal?.throwIfAborted();
  await withVault(vaultDir, async (directory) => {
    signal?.throwIfAborted();
    const [outcomes, rpe, routines] = await Promise.all([
      readRsiOutcomes(directory),
      rpeLearningEnabled().then((allowed) => (allowed ? readRsiRpeSignals(directory) : null)),
      readRsiRoutineSignals(directory),
    ]);
    signal?.throwIfAborted();
    // Opting out freezes stored rules. Enabled but empty history retires pending ones.
    if (
      !outcomes.length &&
      !rpe?.length &&
      !routines.length &&
      (!rpe || !(await readProposals(directory))?.some(isPendingScopedRule))
    )
      return;
    const { app } = await import('electron');
    const store = app ? new RoutingPolicyStore(app.getPath('userData')) : undefined;
    if (store && !(await recoverRoutingReview(directory, store, effects))) return;
    await recoverVaultReview(directory, effects);
    const existingProposals = (await readProposals(directory)) ?? [];
    const derived =
      rpe && (await rpeLearningEnabled())
        ? [...synthesizeReuse(rpe), ...synthesizeRpeRsiProposals(rpe)]
        : null;
    const refreshed = existingProposals.flatMap((p): RsiProposal[] => {
      if (!derived || !isPendingScopedRule(p)) return [p];
      const current = derived.find((item) => item.id === p.id);
      return current ? [current] : [];
    });
    const knownIds = new Set(refreshed.map(({ id }) => id));
    const additions = [
      ...synthesizeDreamRsiProposals({
        outcomes,
        memoryIndexSummary,
        existingProposals,
        currentPolicy: store?.get() ?? defaultPolicy,
      }),
      ...(derived ?? []),
      ...synthesizeRoutineRsiProposals(routines),
    ].filter(({ id }) => !knownIds.has(id));
    if (additions.length || JSON.stringify(refreshed) !== JSON.stringify(existingProposals)) {
      await writeProposals(directory, [...refreshed, ...additions], signal);
    }
  });
}

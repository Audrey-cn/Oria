import { mkdir, realpath, rm } from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { stringify } from 'yaml';
import { z } from 'zod';
import {
  RSI_SKILL_PROPOSAL_SESSION_ID,
  rsiReviewArchiveEntrySchema,
  rsiSkillPatchProposalSchema,
  rsiWorkflowRuleProposalSchema,
  routineTuneProposalSchema,
  type RsiProposal,
} from '../../shared/rsi';
import type { CliRoutingSlot } from '../../../src/types/electron-api-features';
import { readVaultSidecar, writeAtomic } from '../memory/vault';
import type { ProposalLedgerService } from '../proposal-ledger/service';
import { rpeLearningEnabled } from '../rpe-workflow/learning-policy';
import { readRsiRpeSignals } from './rpe-evolve';
import { synthesizeReuse } from './rpe-experience';

const REVIEW_FILENAME = 'rsi-vault-review-transaction.json';
const RULES_FILENAME = 'accepted-workflow-rules.json';
const ROUTINE_TUNING_FILENAME = 'accepted-routine-tuning.json';
const SKILL_INBOX = 'rsi-skill-patch-inbox';
const acceptanceSchema = z.object({
  status: z.literal('accepted'),
  archiveId: z.uuid(),
  acceptedAt: z.iso.datetime({ offset: true }),
});
const acceptedRulesSchema = z.array(rsiWorkflowRuleProposalSchema.and(acceptanceSchema));
const acceptedRoutineTuningSchema = z.array(routineTuneProposalSchema.and(acceptanceSchema));
const vaultReviewSchema = z
  .object({
    proposal: z.union([
      rsiWorkflowRuleProposalSchema,
      rsiSkillPatchProposalSchema,
      routineTuneProposalSchema,
    ]),
    archive: rsiReviewArchiveEntrySchema,
  })
  .refine(
    ({ proposal, archive }) =>
      proposal.id === archive.proposalId &&
      (archive.action === 'accept' || proposal.kind !== 'skill-patch')
  );
export type VaultReview = z.infer<typeof vaultReviewSchema>;

export async function readAcceptedWorkflowRules(vaultDir: string) {
  const raw = await readVaultSidecar(path.join(vaultDir, RULES_FILENAME));
  return raw === null ? [] : acceptedRulesSchema.parse(JSON.parse(raw));
}

/** Caller holds the vault lock. A scan is only a snapshot, never an approval. */
export async function canAcceptRsiProposal(directory: string, proposal: RsiProposal) {
  if (proposal.kind !== 'workflow-rule' || !('series' in proposal.evidence)) return true;
  if (!(await rpeLearningEnabled())) return false;
  const current = synthesizeReuse(await readRsiRpeSignals(directory)).find(
    (candidate) => candidate.id === proposal.id
  );
  if (!current) return false;
  // Additional identical deliveries may raise the count, but the full series,
  // scope and every reviewed parameter must still match.
  const { samples, occurrences } = proposal.evidence;
  return (
    samples === occurrences &&
    samples <= current.evidence.samples &&
    isDeepStrictEqual(proposal.evidence, { ...current.evidence, samples, occurrences })
  );
}

export async function canRecoverRsiVaultReview(
  directory: string,
  { proposal, archive }: VaultReview,
  stored: RsiProposal
) {
  if (
    archive.action !== 'accept' ||
    proposal.kind !== 'workflow-rule' ||
    !('series' in proposal.evidence)
  )
    return true;
  // Once the rule was committed, finish its audit even after a later correction
  // or opt-out. A journal alone cannot authorize a stale approval on restart.
  const rules = await readAcceptedWorkflowRules(directory);
  if (
    rules.some(
      (rule) =>
        rule.archiveId === archive.id &&
        rule.id === proposal.id &&
        isDeepStrictEqual(rule.evidence, proposal.evidence)
    )
  )
    return true;
  return (
    stored.status === 'pending' &&
    isDeepStrictEqual(stored, proposal) &&
    canAcceptRsiProposal(directory, proposal)
  );
}

export async function readAcceptedSlotWorkflowRules(vaultDir: string, slot: CliRoutingSlot) {
  return (await readAcceptedWorkflowRules(vaultDir)).filter(
    (rule) => 'slot' in rule && rule.slot === slot && !('failureKind' in rule.evidence)
  );
}

export async function readAcceptedRoutineTuning(vaultDir: string) {
  const raw = await readVaultSidecar(path.join(vaultDir, ROUTINE_TUNING_FILENAME));
  return raw === null ? [] : acceptedRoutineTuningSchema.parse(JSON.parse(raw));
}

export async function readRsiVaultReview(directory: string): Promise<VaultReview | null> {
  const raw = await readVaultSidecar(path.join(directory, REVIEW_FILENAME));
  return raw === null ? null : vaultReviewSchema.parse(JSON.parse(raw));
}

export function journalRsiVaultReview(directory: string, review: VaultReview): Promise<void> {
  return writeAtomic(
    path.join(directory, REVIEW_FILENAME),
    JSON.stringify(vaultReviewSchema.parse(review)) + '\n'
  );
}

export function finishRsiVaultReview(directory: string): Promise<void> {
  return rm(path.join(directory, REVIEW_FILENAME));
}

/** Apply the idempotent vault side effect before recording the corresponding review. */
export async function applyRsiVaultReview(directory: string, { proposal, archive }: VaultReview) {
  const acceptance = {
    status: 'accepted' as const,
    archiveId: archive.id,
    acceptedAt: archive.timestamp,
  };
  if (proposal.kind === 'routine-tune') {
    const records = await readAcceptedRoutineTuning(directory);
    const updated = records.filter(({ id }) => id !== proposal.id);
    if (archive.action === 'accept') updated.push({ ...proposal, ...acceptance });
    await writeAtomic(
      path.join(directory, ROUTINE_TUNING_FILENAME),
      JSON.stringify(updated, null, 2) + '\n'
    );
    return;
  }

  if (proposal.kind === 'workflow-rule') {
    const rules = await readAcceptedWorkflowRules(directory);
    const updated = rules.filter(({ id }) => id !== proposal.id);
    if (archive.action === 'accept') {
      updated.push({ ...proposal, ...acceptance });
    }
    await writeAtomic(
      path.join(directory, RULES_FILENAME),
      JSON.stringify(updated, null, 2) + '\n'
    );
    return;
  }

  const inbox = path.join(directory, SKILL_INBOX);
  await mkdir(inbox, { recursive: true, mode: 0o700 });
  if ((await realpath(inbox)) !== inbox) throw new Error('Invalid RSI skill patch inbox.');
  const draft = path.join(inbox, `${proposal.id}.md`);
  if ((await readVaultSidecar(draft)) !== null) return;
  const metadata = stringify({
    id: proposal.id,
    title: `RSI skill patch draft for ${proposal.slot}`,
    category: 'workflow',
    source: 'rsi',
    status: 'draft',
    created_at: archive.timestamp,
    updated_at: archive.timestamp,
    archive_id: archive.id,
  });
  await writeAtomic(
    draft,
    [
      '---',
      metadata.trimEnd(),
      '---',
      '',
      proposal.rationale,
      '',
      `- Route \`${proposal.target}\``,
      `- ${proposal.evidence.occurrences} retries in ${proposal.evidence.samples} attempts`,
      `- Verifier gate \`${proposal.verifierGate}\``,
      '',
      'Review the draft before changing any installed skill.',
      '',
    ].join('\n')
  );
}

/** Stable source and content let review recovery upsert the same ledger item. */
export async function recordRsiSkillPatch(
  proposal: z.infer<typeof rsiSkillPatchProposalSchema>,
  ledger: Pick<ProposalLedgerService, 'recordProposal'>
): Promise<void> {
  const title = `RSI skill patch for ${proposal.slot}`;
  await ledger.recordProposal({
    kind: 'skill',
    scope: 'user',
    sessionId: RSI_SKILL_PROPOSAL_SESSION_ID,
    stepId: proposal.id,
    name: `${title} ${proposal.id}`,
    title,
    format: 'markdown',
    reason: 'RSI identified repeated retries on this route.',
    content: [
      '## Preflight',
      '',
      'Before the first attempt, check that all required inputs are present and that prerequisites are available.',
      'If a prerequisite is missing, identify it before proceeding to dependent steps.',
      '',
      '## Review evidence',
      '',
      proposal.rationale,
      '',
      `- Route: \`${proposal.target}\``,
      `- Retries: ${proposal.evidence.occurrences} of ${proposal.evidence.samples} attempts`,
    ].join('\n'),
  });
}

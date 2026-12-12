import { randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { botTaskProfile } from '../bot-task-runner/adapter-utils';
import type { BotTaskRecord, BotTaskRpeSession } from '../bot-task-ledger/types';
import type { RpeDurableLinkage } from './store';
import { isRpeHostIdentifier, type RpeHostCliRunnerPort } from './runner';

type Facts = Record<string, unknown>;
type Claim = NonNullable<RpeDurableLinkage['botClaim']>;
interface Dependencies {
  runner: RpeHostCliRunnerPort;
  dbPath: string;
  links: Map<string, RpeDurableLinkage>;
  persist(): void;
  mainKey(ownerId: number, creating: boolean): string;
  sources(taskId: string, session: BotTaskRpeSession): Promise<Facts[] | undefined>;
  learningScope(session: BotTaskRpeSession): Promise<string | undefined>;
  project(
    ownerId: number,
    payload: Facts,
    claim: Claim,
    workspace: string,
    existing: boolean,
    scope?: string,
    profile?: string
  ): void;
}

const hostOwner = (key: string) => 'newcc-owner-' + key;

function validateTarget(
  source: RpeDurableLinkage,
  sourceFacts: Facts,
  claim: Claim,
  payload: Facts
) {
  const context = payload.host_context as Facts | undefined;
  const lineage = context?.handoff_lineage as Facts | undefined;
  if (
    !isRpeHostIdentifier(payload.operation_id) ||
    payload.operation_id === source.operationId ||
    (claim.operationId && payload.operation_id !== claim.operationId) ||
    payload.owner !== hostOwner(claim.ownerKey) ||
    context?.owner !== payload.owner ||
    context?.session_id !== claim.sessionId ||
    context?.workspace !== source.workspace ||
    lineage?.handoff_from_owner !== hostOwner(source.ownerKey) ||
    lineage.handoff_from_operation_id !== source.operationId ||
    lineage.handoff_from_session_id !== source.sessionId ||
    lineage.source_proposal_id !== sourceFacts.proposal_id ||
    lineage.prior_confirmation_invalidated !== true ||
    !isRpeHostIdentifier(payload.proposal_id) ||
    payload.proposal_id === sourceFacts.proposal_id ||
    !isRpeHostIdentifier(payload.digest) ||
    payload.digest === sourceFacts.digest ||
    !Number.isSafeInteger(payload.generation) ||
    (payload.generation as number) < 1 ||
    payload.status === 'forbidden' ||
    payload.status === 'unknown'
  )
    throw new Error('Invalid RPE handoff lineage.');
  return payload.operation_id;
}

// A crashed CLI can lose its response after the Host committed. Only discover
// an ID in this pre-reserved session, then authenticate the whole result via show.
// Never repeat a handoff on an uncertain reservation.
async function recoverId(dbPath: string, source: RpeDurableLinkage, claim: Claim) {
  const sqliteModule = 'node:sqlite';
  const { DatabaseSync } = (await import(
    /* @vite-ignore */ sqliteModule
  )) as typeof import('node:sqlite');
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const rows = db
      .prepare(
        `SELECT operation_id FROM rpe_operations
      WHERE owner = ? AND json_extract(host_context, '$.session_id') = ?
      AND json_extract(host_context, '$.workspace') = ?
      AND json_extract(host_context, '$.handoff_lineage.handoff_from_owner') = ?
      AND json_extract(host_context, '$.handoff_lineage.handoff_from_operation_id') = ?
      LIMIT 2`
      )
      .all(
        hostOwner(claim.ownerKey),
        claim.sessionId,
        source.workspace,
        hostOwner(source.ownerKey),
        source.operationId
      );
    if (rows.length !== 1 || !isRpeHostIdentifier(rows[0]?.operation_id))
      throw new Error('No unique RPE handoff receipt. Recheck the existing request.');
    return rows[0].operation_id;
  } finally {
    db.close();
  }
}

export function createBotClaims(deps: Dependencies) {
  const busy = new Set<string>();

  async function readTarget(source: RpeDurableLinkage, sourceFacts: Facts, claim: Claim) {
    const id = claim.operationId ?? (await recoverId(deps.dbPath, source, claim));
    const payload = await deps.runner.runHostCommand([
      'show',
      id,
      '--owner',
      hostOwner(claim.ownerKey),
      '--db',
      deps.dbPath,
    ]);
    if (validateTarget(source, sourceFacts, claim, payload) !== id)
      throw new Error('RPE handoff operation changed.');
    return payload;
  }

  async function claimBotProposal(ownerId: number, task: BotTaskRecord, operationId: string) {
    const session = task.delivery?.oracleCheck?.session;
    if (
      !session ||
      task.backend !== 'oriaCore' ||
      task.status !== 'completed' ||
      !isRpeHostIdentifier(operationId) ||
      task.sessionId !== session.sessionId ||
      session.profile !== botTaskProfile(task) ||
      !isRpeHostIdentifier(session.sessionId)
    )
      throw new Error('Invalid Bot task or RPE session.');
    if (busy.has(operationId)) throw new Error('RPE handoff already in progress.');
    busy.add(operationId);
    try {
      const ownerKey = deps.mainKey(ownerId, false);
      const cwd = task.cwd ?? task.metadata?.cwd;
      if (
        cwd !== undefined &&
        (typeof cwd !== 'string' || (await realpath(cwd)) !== session.workspace)
      )
        throw new Error('The Bot task workspace has changed.');
      const receipts = task.delivery?.oracleCheck?.receipts ?? [task.delivery?.oracleReceipt];
      const receipt = receipts.find(
        (item) => (item?.sourceOperationId ?? item?.operationId) === operationId
      );
      if (!receipt) throw new Error('Unknown Bot operation.');
      const sourceFacts = (await deps.sources(task.id, session))?.find(
        (item) => item.operation_id === operationId
      );
      const source = deps.links.get(operationId);
      if (
        !source ||
        !sourceFacts ||
        sourceFacts.status !== 'awaiting_confirmation' ||
        !Number.isSafeInteger(sourceFacts.generation) ||
        (sourceFacts.generation as number) < 1 ||
        sourceFacts.confirmation_id != null ||
        sourceFacts.run_id != null ||
        sourceFacts.run != null ||
        !isRpeHostIdentifier(sourceFacts.proposal_id) ||
        !isRpeHostIdentifier(sourceFacts.digest) ||
        (!receipt.sourceOperationId &&
          (receipt.status !== sourceFacts.status ||
            (receipt.generation !== undefined && receipt.generation !== sourceFacts.generation) ||
            receipt.proposalId !== sourceFacts.proposal_id ||
            receipt.digest !== sourceFacts.digest))
      )
        throw new Error('Bot proposal is unavailable or changed. Check the latest receipt.');

      const previous = source.botClaim;
      if (
        (receipt.sourceOperationId && previous?.operationId !== receipt.operationId) ||
        ownerKey !== deps.mainKey(ownerId, !previous) ||
        (previous && (previous.ownerKey !== ownerKey || previous.taskId !== task.id))
      )
        throw new Error('Bot handoff belongs to another window.');
      const claim = previous ?? { taskId: task.id, ownerKey, sessionId: randomUUID() };
      if (!previous) {
        source.botClaim = claim;
        try {
          deps.persist();
        } catch (error) {
          delete source.botClaim;
          throw error;
        }
      }
      const payload = previous
        ? await readTarget(source, sourceFacts, claim)
        : await deps.runner.runHostCommand(
            [
              'handoff',
              operationId,
              '--source-owner',
              hostOwner(source.ownerKey),
              '--target-context',
              '-',
              '--db',
              deps.dbPath,
            ],
            {
              stdinJson: {
                owner: hostOwner(ownerKey),
                session_id: claim.sessionId,
                workspace: source.workspace,
              },
            }
          );
      const target = validateTarget(source, sourceFacts, claim, payload);
      const existing = !!claim.operationId;
      if (
        !existing &&
        (deps.links.has(target) ||
          ![
            'awaiting_confirmation',
            'needs_context',
            'unsupported',
            'missing',
            'conflict',
          ].includes(String(payload.status)) ||
          payload.confirmation_id != null ||
          payload.run_id != null ||
          payload.run != null ||
          payload.artifact != null)
      )
        throw new Error('Expected a fresh unconfirmed RPE proposal.');
      const scope = existing ? undefined : await deps.learningScope(session).catch(() => undefined);
      if (deps.mainKey(ownerId, false) !== ownerKey) throw new Error('Bot handoff window changed.');
      // The child linkage and its parent's reference are committed together.
      claim.operationId = target;
      deps.project(
        ownerId,
        payload,
        claim,
        source.workspace,
        existing,
        scope,
        session.profile ?? 'default'
      );
      return { operationId: target, sessionId: claim.sessionId };
    } finally {
      busy.delete(operationId);
    }
  }
  return { claimBotProposal, readTarget };
}

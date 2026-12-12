import type {
  BotTaskOracleReceipt,
  BotTaskRecord,
  BotTaskRpeSession,
  BotTaskOracleCheck,
} from '../bot-task-ledger/types';
import type { RpeWorkflowService } from '../rpe-workflow/service';

export interface BotTaskOracleVerifier {
  verify(
    task: BotTaskRecord,
    session?: BotTaskRpeSession
  ): Promise<BotTaskOracleReceipt | BotTaskOracleReceipt[] | undefined>;
}

export interface BotTaskOracleVerifierOptions {
  getWorkflow?: () => Pick<RpeWorkflowService, 'readBotOperations'>;
  now?: () => number;
  onWarning?: (error: unknown) => void;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function nullableText(value: unknown): value is string | null | undefined {
  return value === undefined || value === null || typeof value === 'string';
}

function receiptFromHost(value: unknown, verifiedAt: number): BotTaskOracleReceipt | undefined {
  const payload = record(value);
  if (
    !payload ||
    typeof payload.operation_id !== 'string' ||
    !payload.operation_id.trim() ||
    typeof payload.status !== 'string' ||
    !payload.status.trim() ||
    ['forbidden', 'unknown'].includes(payload.status) ||
    !Number.isFinite(verifiedAt)
  )
    return undefined;

  const proposal = record(payload.proposal);
  const run = record(payload.run);
  if (
    (payload.proposal != null && !proposal) ||
    (payload.run != null && !run) ||
    ![
      payload.proposal_id,
      payload.digest,
      payload.run_id,
      payload.summary,
      proposal?.proposal_id,
      proposal?.proposal_sha256,
      proposal?.summary,
      run?.run_id,
    ].every(nullableText)
  )
    return undefined;

  const summary = proposal?.summary ?? payload.summary;
  const artifact = payload.artifact ?? run?.artifact;
  const hasArtifact = payload.artifact !== undefined || run?.artifact !== undefined;
  if (payload.status === 'succeeded') {
    const proof = record(run?.verification);
    const output = record(artifact);
    if (
      !run?.run_id ||
      run.status !== 'succeeded' ||
      (payload.run_id != null && run.run_id !== payload.run_id) ||
      proof?.passed !== true ||
      output?.published !== true ||
      typeof output.path !== 'string' ||
      !output.path.trim() ||
      typeof output.sha256 !== 'string' ||
      !/^[a-f0-9]{64}$/i.test(output.sha256) ||
      proof.output_sha256 !== output.sha256
    )
      return undefined;
  }
  return {
    operationId: payload.operation_id,
    ...(payload.status === 'awaiting_confirmation' && Number.isSafeInteger(payload.generation)
      ? { generation: payload.generation as number }
      : {}),
    ...(typeof payload.claimed_from_operation_id === 'string' && {
      sourceOperationId: payload.claimed_from_operation_id,
    }),
    proposalId: (payload.proposal_id ?? proposal?.proposal_id ?? null) as string | null,
    digest: (payload.digest ?? proposal?.proposal_sha256 ?? null) as string | null,
    runId: (payload.run_id ?? run?.run_id ?? null) as string | null,
    status: payload.status,
    verifiedAt,
    ...(typeof summary === 'string' ? { summary } : {}),
    // Match the ledger's JSON contract before handing this back to delivery.
    ...(hasArtifact ? { artifact: JSON.parse(JSON.stringify(artifact ?? null)) as unknown } : {}),
  };
}

/** Read-only Oracle inspection; unavailable Host/Electron never prevents delivery. */
export function createBotTaskOracleVerifier(
  options: BotTaskOracleVerifierOptions = {}
): BotTaskOracleVerifier {
  const now = options.now ?? Date.now;
  return {
    async verify(task, session) {
      if (!session || task.backend !== 'oriaCore' || session.sessionId !== task.sessionId)
        return undefined;
      try {
        const workflow =
          options.getWorkflow?.() ??
          (await import('../rpe-workflow/default-service')).getRpeWorkflowService();
        const payloads = await workflow.readBotOperations(task.id, session);
        if (!payloads) return undefined;
        const receipts: BotTaskOracleReceipt[] = [];
        for (const payload of payloads) {
          const receipt = receiptFromHost(payload, now());
          if (!receipt) return undefined;
          receipts.push(receipt);
        }
        return receipts;
      } catch (error) {
        try {
          options.onWarning?.(error);
        } catch {
          /* Logging cannot fail task delivery. */
        }
        return undefined;
      }
    },
  };
}

const retryDelays = [2_000, 10_000, 60_000, 300_000, 3_600_000];
const pending = new Set([
  'received',
  'running',
  'drafting',
  'awaiting_confirmation',
  'confirmed',
  'cancel_pending',
]);
const failures = new Set(['failed', 'conflict', 'rejected']);

/** Preserve all operation receipts, and make the single-card projection conservative. */
export function oracleOutcome(
  task: BotTaskRecord,
  session: BotTaskRpeSession | undefined,
  result: BotTaskOracleReceipt | BotTaskOracleReceipt[] | undefined,
  now: number
) {
  const receipts = Array.isArray(result) ? result : result ? [result] : [];
  const oracleReceipt =
    receipts.find((item) => failures.has(item.status)) ??
    receipts.find((item) => item.status !== 'succeeded') ??
    receipts[0];
  const attempts = (task.delivery?.oracleCheck?.attempts ?? 0) + 1;
  const retryDelay = retryDelays[attempts - 1];
  const requested = task.metadata?.requireOracleReceipt === true || !!task.metadata?.rpeOperationId;
  const missing =
    !oracleReceipt && (requested || !!session?.operationHints.length || (!!session && !result));
  const waitingForUser = (status: string) =>
    status === 'awaiting_confirmation' || status === 'confirmed';
  const retry =
    !!session &&
    retryDelay !== undefined &&
    (missing ||
      receipts.some((receipt) => pending.has(receipt.status) && !waitingForUser(receipt.status)));
  const oracleCheck: BotTaskOracleCheck = {
    attempts,
    state:
      retry || receipts.some((item) => waitingForUser(item.status))
        ? 'pending'
        : oracleReceipt && !pending.has(oracleReceipt.status)
          ? 'checked'
          : missing || oracleReceipt
            ? 'unavailable'
            : 'not_applicable',
    ...(session && (missing || receipts.length > 0) && { session }),
    ...(receipts.length > 1 && { receipts }),
    ...(retry && { nextRetryAt: now + retryDelay }),
  };
  return { oracleReceipt, oracleCheck };
}

import { ipcMain } from 'electron';
import { z } from 'zod';
import { ch } from '../../shared/ipc-channels';
import { isMainWindowSender } from '../window-registry';
import { channel, sha } from './component-catalog';
import { getRpeComponents, getRpeWorkflowService } from './default-service';
import type { RpeWorkflowService } from './service';
import { isRpeHostIdentifier } from './runner';

const identifierSchema = z
  .string()
  .min(1)
  .max(512)
  .refine((value) => value.trim().length > 0 && !value.includes('\0'));
const pathSchema = z
  .string()
  .min(1)
  .max(16_384)
  .refine((value) => value.trim().length > 0 && !value.includes('\0'));
const generationSchema = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const emptySchema = z.object({}).strict();
const enabledSchema = z.object({ enabled: z.boolean() }).strict();
const operationSchema = z.object({ operationId: identifierSchema }).strict();
const confirmSchema = z
  .object({ operationId: identifierSchema, digest: identifierSchema, generation: generationSchema })
  .strict();
const cancelSchema = z
  .object({
    operationId: identifierSchema,
    expectedGeneration: generationSchema,
    reviewBinding: z
      .object({
        sessionId: identifierSchema,
        reviewId: identifierSchema,
        proposalId: identifierSchema,
        digest: identifierSchema,
        confirmationId: identifierSchema.nullable(),
      })
      .strict(),
    reason: z
      .string()
      .max(4096)
      .refine((value) => !value.includes('\0'))
      .optional(),
  })
  .strict();

const hostIdentifierSchema = z.string().refine(isRpeHostIdentifier, 'Invalid RPE operation ID.');
const executeSchema = z.object({ operationId: hostIdentifierSchema }).strict();
const handoffSchema = executeSchema.extend({ targetOwner: generationSchema }).strict();
const hashSchema = z.string().regex(/^[0-9a-f]{64}$/);
const ruleSharingSchema = executeSchema
  .extend({ revision: hashSchema, recipientToken: hashSchema.nullable() })
  .strict();

/** Annotations are data only, with bounded size and nesting before host ingress. */
function isBoundedJson(value: unknown): boolean {
  const pending: Array<{ value: unknown; depth: number }> = [{ value, depth: 0 }];
  const forbiddenKeys = new Set([
    'owner',
    'ownerId',
    'dbPath',
    'cliPath',
    'trustedAction',
    'capability',
  ]);
  let nodes = 0;
  while (pending.length > 0) {
    const current = pending.pop();
    if (!current || ++nodes > 2048 || current.depth > 8) return false;
    const item = current.value;
    if (item === null || typeof item === 'boolean') continue;
    if (typeof item === 'number') {
      if (!Number.isFinite(item)) return false;
      continue;
    }
    if (typeof item === 'string') {
      if (item.length > 8192 || item.includes('\0')) return false;
      continue;
    }
    if (typeof item !== 'object') return false;
    if (Array.isArray(item)) {
      if (item.length > 128) return false;
      for (const child of item) pending.push({ value: child, depth: current.depth + 1 });
      continue;
    }
    if (Object.getPrototypeOf(item) !== Object.prototype && Object.getPrototypeOf(item) !== null)
      return false;
    const entries = Object.entries(item);
    if (entries.length > 64) return false;
    for (const [key, child] of entries) {
      if (key.length > 512 || key.includes('\0') || forbiddenKeys.has(key)) return false;
      pending.push({ value: child, depth: current.depth + 1 });
    }
  }
  return true;
}

const annotationsSchema = z
  .array(z.unknown().refine(isBoundedJson, 'Invalid RPE annotation.'))
  .max(128);
const workbookExecutionSchema = z
  .object({
    input_path: pathSchema.optional(),
    output_path: pathSchema,
    mode: z.enum(['rows', 'sheets', 'formulas']),
    sheet: z
      .string()
      .min(1)
      .max(512)
      .refine((value) => !value.includes('\0'))
      .optional(),
  })
  .strict();

const draftSchema = z
  .object({
    capability: z
      .string()
      .regex(/^[a-z][a-z0-9_.-]{2,63}$/)
      .refine((value) => value !== 'shell.exec'),
    constraints: annotationsSchema,
    execution: z
      .object({
        input_path: pathSchema.optional(),
        output_path: pathSchema.optional(),
      })
      .passthrough(),
    requirements: annotationsSchema,
    unresolved: annotationsSchema,
  })
  .strict();

const startSchema = z
  .object({
    raw: z
      .string()
      .min(1)
      .max(1_000_000)
      .refine((value) => !value.includes('\0')),
    sessionId: identifierSchema,
    workspace: pathSchema,
    draft: draftSchema.optional(),
    fromOperationId: hostIdentifierSchema.optional(),
  })
  .strict()
  .refine(({ draft, fromOperationId }) => {
    if (!draft) return true;
    if (draft.capability !== 'xlsx.inspect') return isBoundedJson(draft.execution);
    return (
      (fromOperationId !== undefined || draft.execution.input_path !== undefined) &&
      workbookExecutionSchema.safeParse(draft.execution).success
    );
  }, 'Invalid RPE contract execution options.');

const componentAction = z.union([
  z.strictObject({
    type: z.enum(['state', 'daily', 'check', 'dismiss', 'restore', 'rollback', 'import']),
  }),
  z.strictObject({ type: z.literal('install'), sha256: sha }),
  z.strictObject({ type: z.literal('channel'), channel }),
  z.strictObject({ type: z.enum(['autoCheck', 'pin']), value: z.boolean() }),
]);

function ownerFor(event: Electron.IpcMainInvokeEvent): number {
  const sender = event?.sender;
  if (
    !sender ||
    !Number.isSafeInteger(sender.id) ||
    sender.id <= 0 ||
    typeof sender.isDestroyed !== 'function' ||
    sender.isDestroyed()
  ) {
    throw new Error('RPE window access denied.');
  }
  return sender.id;
}

function noArguments(args: unknown[]): void {
  if (args.length !== 0) throw new Error('Invalid RPE request arguments.');
  emptySchema.parse({});
}

function noExtraArguments(args: unknown[]): void {
  if (args.length !== 0) throw new Error('Invalid RPE request arguments.');
}

export function registerRpeWorkflowIpc(service?: RpeWorkflowService): void {
  const getService = () => service ?? getRpeWorkflowService();
  ipcMain.handle(ch('rpe-workflow:get-status'), (event, ...args: unknown[]) => {
    const owner = ownerFor(event);
    noArguments(args);
    return getService().getStatus(owner);
  });
  ipcMain.handle(ch('rpe-workflow:set-enabled'), (event, raw: unknown, ...extra: unknown[]) => {
    const owner = ownerFor(event);
    noExtraArguments(extra);
    const input = enabledSchema.parse(raw);
    return getService().setEnabled(owner, input.enabled);
  });
  ipcMain.handle(ch('rpe-workflow:list'), (event, ...args: unknown[]) => {
    const owner = ownerFor(event);
    noArguments(args);
    return getService().listTasks(owner);
  });
  ipcMain.handle(ch('rpe-workflow:start'), (event, raw: unknown, ...extra: unknown[]) => {
    const owner = ownerFor(event);
    noExtraArguments(extra);
    const input = startSchema.parse(raw);
    return getService().startTask(owner, input);
  });
  ipcMain.handle(ch('rpe-workflow:show'), (event, raw: unknown, ...extra: unknown[]) => {
    const owner = ownerFor(event);
    noExtraArguments(extra);
    const input = operationSchema.parse(raw);
    return getService().showTask(owner, input);
  });
  ipcMain.handle(ch('rpe-workflow:confirm'), (event, raw: unknown, ...extra: unknown[]) => {
    const owner = ownerFor(event);
    noExtraArguments(extra);
    const input = confirmSchema.parse(raw);
    return getService().confirmTask(owner, input);
  });
  ipcMain.handle(ch('rpe-workflow:cancel'), (event, raw: unknown, ...extra: unknown[]) => {
    const owner = ownerFor(event);
    noExtraArguments(extra);
    const input = cancelSchema.parse(raw);
    return getService().cancelTask(owner, input);
  });
  ipcMain.handle(ch('rpe-workflow:reconcile'), (event, raw: unknown, ...extra: unknown[]) => {
    const owner = ownerFor(event);
    noExtraArguments(extra);
    const input = operationSchema.parse(raw);
    return getService().reconcileTask(owner, input);
  });
  ipcMain.handle(ch('rpe-workflow:execute'), (event, raw: unknown, ...extra: unknown[]) => {
    const owner = ownerFor(event);
    noExtraArguments(extra);
    const { operationId } = executeSchema.parse(raw);
    return getService().executeOperation(owner, operationId);
  });
  ipcMain.handle(ch('rpe-workflow:handoff'), (event, raw: unknown, ...extra: unknown[]) => {
    const owner = ownerFor(event);
    noExtraArguments(extra);
    const { operationId, targetOwner } = handoffSchema.parse(raw);
    return getService().handoffOperation(owner, operationId, targetOwner);
  });
  ipcMain.handle(
    ch('rpe-workflow:precheck-attachment'),
    (event, raw: unknown, ...extra: unknown[]) => {
      const owner = ownerFor(event);
      noExtraArguments(extra);
      const { operationId, removedInUi } = executeSchema
        .extend({ removedInUi: z.boolean() })
        .parse(raw);
      return getService().precheckAttachment(owner, operationId, removedInUi);
    }
  );
  ipcMain.handle(ch('rpe-workflow:list-reviews'), (event, raw: unknown, ...extra: unknown[]) => {
    const owner = ownerFor(event);
    noExtraArguments(extra);
    const { sessionId } = z.object({ sessionId: identifierSchema }).strict().parse(raw);
    return getService().listReviews(owner, sessionId);
  });
  ipcMain.handle(
    ch('rpe-workflow:claim-bot-proposal'),
    async (event, raw: unknown, ...extra: unknown[]) => {
      const owner = ownerFor(event);
      noExtraArguments(extra);
      const { taskId, operationId } = executeSchema
        .extend({ taskId: identifierSchema })
        .strict()
        .parse(raw);
      const { getBotTaskForReview } = await import('../bot-task-ledger/ipc');
      const task = await getBotTaskForReview(event, taskId);
      return getService().claimBotProposal(owner, task, operationId);
    }
  );
  ipcMain.handle(
    ch('rpe-workflow:check-bot-receipt'),
    async (event, raw: unknown, ...extra: unknown[]) => {
      ownerFor(event);
      noExtraArguments(extra);
      const { taskId } = z.object({ taskId: identifierSchema }).strict().parse(raw);
      const { checkBotReceipt } = await import('../bot-task-ledger/ipc');
      return checkBotReceipt(event, taskId);
    }
  );
  ipcMain.handle(ch('rpe-workflow:withdraw-rule'), (event, raw: unknown, ...extra: unknown[]) => {
    const owner = ownerFor(event);
    noExtraArguments(extra);
    const { operationId } = executeSchema.parse(raw);
    return getService().withdrawRule(owner, operationId);
  });
  ipcMain.handle(
    ch('rpe-workflow:get-rule-sharing'),
    (event, raw: unknown, ...extra: unknown[]) => {
      const owner = ownerFor(event);
      noExtraArguments(extra);
      const { operationId } = executeSchema.parse(raw);
      return getService().getRuleSharing(owner, operationId);
    }
  );
  ipcMain.handle(
    ch('rpe-workflow:set-rule-sharing'),
    (event, raw: unknown, ...extra: unknown[]) => {
      const owner = ownerFor(event);
      noExtraArguments(extra);
      const input = ruleSharingSchema.parse(raw);
      return getService().setRuleSharing(owner, input);
    }
  );
  ipcMain.handle(ch('rpe-workflow:component'), (event, raw: unknown, ...extra: unknown[]) => {
    if (!isMainWindowSender(event)) throw new Error('Main window access required.');
    noExtraArguments(extra);
    return getRpeComponents().dispatch(componentAction.parse(raw));
  });
}

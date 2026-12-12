import type {
  AgentTool,
  AgentToolContext,
  BackgroundTaskExit,
  BackgroundTaskRuntimeHandle,
  LaunchBackgroundTaskResult,
  LaunchBackgroundTaskSpec,
} from '@oria/agent-core';

import {
  commandExecutorService,
  trustedCommandStdinFromContext,
  type CommandExecution,
  type CommandExecutionCallbacks,
  type TrustedCommandStdin,
} from '../../command-executor';
import {
  authorizedExecutionClaimsFromContext,
  commandExecutionFingerprint,
  verifiedExecutionReceiptFromContext,
  type AuthorizedExecutionClaims,
  type VerifiedExecutionReceipt,
} from '../../execution-policy';
import {
  normalizeCommandInput,
  renderCommandForExecution,
  type StructuredCommandInput,
} from '../../../shared/command-input';

export interface CommandExecutorPort {
  executeCommand(
    command: string,
    cwd: string,
    env?: Record<string, string>,
    callbacks?: CommandExecutionCallbacks,
    receipt?: VerifiedExecutionReceipt,
    authorizationClaims?: AuthorizedExecutionClaims,
    authorizationEffect?: { toolName: string; workspaceRoot?: string },
    trustedStdin?: TrustedCommandStdin
  ): Promise<CommandExecution>;
  deriveCommandReceipts?(
    parentReceipt: VerifiedExecutionReceipt | undefined,
    input: unknown,
    commands: readonly string[],
    cwd: string,
    toolName?: string,
    authorizationClaims?: AuthorizedExecutionClaims
  ): VerifiedExecutionReceipt[] | undefined;
  cancelCommand(id: string): boolean;
  /** Write interactive stdin to a running execution; false when the child stdin is closed. */
  sendInput?(executionId: string, input: string): boolean;
}

/** Minimal launcher seam so run_commands does not depend on the full tool-builder port. */
export interface BackgroundTaskLauncherPort {
  launch?(spec: LaunchBackgroundTaskSpec): Promise<LaunchBackgroundTaskResult>;
}

const MIN_BACKGROUND_WAIT_MS = 500;
const MAX_BACKGROUND_WAIT_MS = 10_000;

function readBackgroundOptions(input: unknown): {
  waitMsBeforeAsync?: number;
  isDaemon: boolean;
  notificationTimeoutSeconds?: number;
} {
  const record = input && typeof input === 'object' ? (input as Record<string, unknown>) : {};
  const rawWait = record.waitMsBeforeAsync;
  const rawNotify = record.notificationTimeoutSeconds;
  return {
    waitMsBeforeAsync:
      typeof rawWait === 'number' && Number.isFinite(rawWait)
        ? Math.min(MAX_BACKGROUND_WAIT_MS, Math.max(MIN_BACKGROUND_WAIT_MS, Math.floor(rawWait)))
        : undefined,
    isDaemon: record.isDaemon === true,
    notificationTimeoutSeconds:
      typeof rawNotify === 'number' && Number.isFinite(rawNotify) && rawNotify > 0
        ? Math.floor(rawNotify)
        : undefined,
  };
}

function renderCommand(input: StructuredCommandInput): string {
  return renderCommandForExecution(input);
}

function truncateOutput(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  const marker = '\n[... characters omitted from command output ...]\n';
  const available = Math.max(2, maxChars - marker.length);
  const head = Math.ceil(available * 0.7);
  return `${value.slice(0, head)}${marker}${value.slice(value.length - (available - head))}`;
}

function cancelledExecution(
  command: string,
  cwd: string,
  message: string,
  executionState: NonNullable<CommandExecution['executionState']> = 'not_started'
): CommandExecution {
  const now = Date.now();
  return {
    id: '',
    command,
    cwd,
    status: message.includes('timed out') ? 'failed' : 'cancelled',
    exitCode: null,
    stdout: '',
    stderr: message,
    startedAt: now,
    completedAt: now,
    pid: null,
    executionState,
  };
}

function terminationMessage(reason: 'abort' | 'timeout', timeoutMs: number): string {
  return reason === 'timeout' ? `Command timed out after ${timeoutMs}ms.` : 'Command cancelled.';
}

async function executeWithCancellation(
  executor: CommandExecutorPort,
  command: string,
  cwd: string,
  context: AgentToolContext,
  timeoutMs: number,
  terminationGraceMs: number,
  receiptOverride?: VerifiedExecutionReceipt,
  claimsOverride?: AuthorizedExecutionClaims,
  trustedStdin?: TrustedCommandStdin
): Promise<CommandExecution> {
  if (context.signal?.aborted) return cancelledExecution(command, cwd, 'Command cancelled.');

  let executionId: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let terminationTimer: ReturnType<typeof setTimeout> | undefined;
  let terminationReason: 'abort' | 'timeout' | undefined;
  let cancellationRequested = false;
  let resolveTermination: ((reason: 'abort' | 'timeout') => void) | undefined;
  const cancelActive = () => {
    if (!executionId || cancellationRequested) return;
    cancellationRequested = true;
    executor.cancelCommand(executionId);
  };
  const terminationPromise = new Promise<'abort' | 'timeout'>((resolve) => {
    resolveTermination = resolve;
  });
  const onAbort = () => {
    if (terminationReason) return;
    terminationReason = 'abort';
    cancelActive();
    resolveTermination?.('abort');
  };
  context.signal?.addEventListener('abort', onAbort, { once: true });

  const executionPromise = executor.executeCommand(
    command,
    cwd,
    undefined,
    {
      onStart: (event) => {
        executionId = event.executionId;
        if (terminationReason || context.signal?.aborted) cancelActive();
      },
    },
    receiptOverride ?? verifiedExecutionReceiptFromContext(context),
    claimsOverride ?? authorizedExecutionClaimsFromContext(context),
    { toolName: 'run_commands', workspaceRoot: cwd },
    trustedStdin
  );
  timer = setTimeout(() => {
    if (terminationReason) return;
    terminationReason = 'timeout';
    cancelActive();
    resolveTermination?.('timeout');
  }, timeoutMs);

  try {
    const first = await Promise.race([
      executionPromise.then((execution) => ({ kind: 'execution' as const, execution })),
      terminationPromise.then((reason) => ({ kind: 'termination' as const, reason })),
    ]);
    if (first.kind === 'execution') return first.execution;

    cancelActive();
    const stopped = await Promise.race([
      executionPromise.then((execution) => ({ kind: 'execution' as const, execution })),
      new Promise<{ kind: 'unconfirmed' }>((resolve) => {
        terminationTimer = setTimeout(() => resolve({ kind: 'unconfirmed' }), terminationGraceMs);
      }),
    ]);
    const message = terminationMessage(first.reason, timeoutMs);
    if (stopped.kind === 'unconfirmed') {
      return cancelledExecution(command, cwd, message, 'termination_unconfirmed');
    }
    return cancelledExecution(command, cwd, message, 'confirmed_stopped');
  } finally {
    if (timer) clearTimeout(timer);
    if (terminationTimer) clearTimeout(terminationTimer);
    context.signal?.removeEventListener('abort', onAbort);
  }
}

async function runInBackground(
  executor: CommandExecutorPort,
  command: string,
  cwd: string,
  context: AgentToolContext,
  receipt: VerifiedExecutionReceipt | undefined,
  claims: AuthorizedExecutionClaims | undefined,
  trustedStdin: TrustedCommandStdin | undefined,
  handle: BackgroundTaskRuntimeHandle
): Promise<BackgroundTaskExit> {
  let executionId: string | undefined;
  let streamed = false;
  const cancel = () => {
    if (executionId) executor.cancelCommand(executionId);
  };
  const sendInput = (input: string): void => {
    if (!executionId) throw new Error('Background command has not started yet.');
    if (!executor.sendInput?.(executionId, input)) {
      throw new Error('Background command stdin is closed.');
    }
  };
  const onAbort = () => cancel();
  context.signal?.addEventListener('abort', onAbort, { once: true });
  handle.setControls({
    kill: cancel,
    ...(executor.sendInput ? { sendInput } : {}),
  });
  try {
    const execution = await executor.executeCommand(
      command,
      cwd,
      undefined,
      {
        onStart: (event) => {
          executionId = event.executionId;
          if (context.signal?.aborted) cancel();
        },
        onOutput: (event) => {
          streamed = true;
          handle.appendLog(event.data);
        },
      },
      receipt,
      claims,
      { toolName: 'run_commands', workspaceRoot: cwd },
      trustedStdin
    );
    return {
      exitCode: execution.exitCode ?? (execution.status === 'completed' ? 0 : 1),
      // Streamed output is already in the task log; only fall back when it was not.
      ...(streamed ? {} : { output: `${execution.stdout}${execution.stderr}` }),
      ...(execution.status === 'failed' && execution.stderr ? { error: execution.stderr } : {}),
    };
  } finally {
    context.signal?.removeEventListener('abort', onAbort);
  }
}

export function buildRunCommandTool(
  root: string,
  options: {
    commandExecutor?: CommandExecutorPort;
    timeoutMs?: number;
    terminationGraceMs?: number;
    maxOutputChars?: number;
    backgroundTasks?: BackgroundTaskLauncherPort;
  } = {}
): AgentTool {
  const executor = options.commandExecutor ?? commandExecutorService;
  const timeoutMs = options.timeoutMs ?? 30_000;
  const terminationGraceMs = options.terminationGraceMs ?? 3_500;
  const maxOutputChars = options.maxOutputChars ?? 32_000;
  return {
    name: 'run_commands',
    description:
      'Run one or more complete non-interactive shell commands from the workspace root. Independent commands run concurrently.',
    inputSchema: {
      type: 'object',
      properties: {
        commands: {
          type: 'array',
          items: {
            anyOf: [
              { type: 'string' },
              {
                type: 'object',
                properties: {
                  command: { type: 'string' },
                  args: { type: 'array', items: { type: 'string' } },
                },
                required: ['command'],
              },
            ],
          },
        },
        waitMsBeforeAsync: {
          type: 'number',
          minimum: 500,
          maximum: 10_000,
          description:
            'Wait this long for the command before promoting it to a background task (500–10000ms).',
        },
        isDaemon: {
          type: 'boolean',
          description:
            'Run as an indefinite support process (dev server, watcher) in the background.',
        },
        notificationTimeoutSeconds: {
          type: 'number',
          minimum: 1,
          description:
            'When promoted to the background, send a still-running reminder after this many seconds.',
        },
      },
      required: ['commands'],
    },
    timeoutMs: timeoutMs * 2,
    retryable: false,
    maxRetries: 0,
    execute: async (input: unknown, context: AgentToolContext) => {
      const commands = normalizeCommandInput(input);
      if (commands.length === 0) {
        return [cancelledExecution('', root, 'No valid commands provided.')];
      }
      const renderedCommands = commands.map(renderCommand);
      const parentReceipt = verifiedExecutionReceiptFromContext(context);
      const parentClaims = authorizedExecutionClaimsFromContext(context);
      const trustedStdin = trustedCommandStdinFromContext(context);
      if (trustedStdin && renderedCommands.length !== 1) {
        return renderedCommands.map((command) =>
          cancelledExecution(command, root, 'Trusted command stdin requires exactly one command.')
        );
      }
      const childReceipts = parentReceipt
        ? executor.deriveCommandReceipts?.(
            parentReceipt,
            input,
            renderedCommands,
            root,
            'run_commands',
            parentClaims
          )
        : undefined;
      if (parentReceipt && (!childReceipts || childReceipts.length !== renderedCommands.length)) {
        return renderedCommands.map((command) =>
          cancelledExecution(command, root, 'Authorized execution is required.')
        );
      }
      const childClaims = parentClaims
        ? renderedCommands.map((command) => ({
            ...parentClaims,
            requestFingerprint: commandExecutionFingerprint(
              'run_commands',
              command,
              root,
              undefined,
              root
            ),
          }))
        : undefined;
      const launcher = options.backgroundTasks;
      const { waitMsBeforeAsync, isDaemon, notificationTimeoutSeconds } =
        readBackgroundOptions(input);
      if (launcher?.launch && (waitMsBeforeAsync !== undefined || isDaemon)) {
        return Promise.all(
          renderedCommands.map((command, index) =>
            launcher.launch!({
              label: `run_command: ${command.length > 80 ? `${command.slice(0, 77)}...` : command}`,
              waitMsBeforeAsync,
              isDaemon,
              notificationTimeoutSeconds,
              notifyAgentId: context.agentId,
              runner: (handle) =>
                runInBackground(
                  executor,
                  command,
                  root,
                  context,
                  childReceipts?.[index],
                  childReceipts ? childClaims?.[index] : undefined,
                  index === 0 ? trustedStdin : undefined,
                  handle
                ),
            })
          )
        );
      }
      return Promise.all(
        renderedCommands.map(async (command, index) => {
          const execution = await executeWithCancellation(
            executor,
            command,
            root,
            context,
            timeoutMs,
            terminationGraceMs,
            childReceipts?.[index],
            childReceipts ? childClaims?.[index] : undefined,
            index === 0 ? trustedStdin : undefined
          );
          return {
            ...execution,
            stdout: truncateOutput(execution.stdout, maxOutputChars),
            stderr: truncateOutput(execution.stderr, maxOutputChars),
          };
        })
      );
    },
  };
}

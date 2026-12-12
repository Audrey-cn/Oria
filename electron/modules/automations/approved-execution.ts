import { ToolRegistryHost } from '../../core/adapters/tool-registry-host';
import { buildWorkspaceContract } from '../../shared/contracts/workspace-contract-builder';
import type { AutomationRunSource } from './types';
import type { PermissionTarget } from '../execution-policy';
import { RESTRICTED_NODE_STDIN_COMMAND, type TrustedCommandStdin } from '../command-executor';

export interface ApprovedAutomationCommandResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  error?: string;
  needsAuthorization?: boolean;
  authorizationReason?: string;
}

function parseCommandResult(output: string): ApprovedAutomationCommandResult {
  try {
    const parsed = JSON.parse(output) as unknown;
    const first = Array.isArray(parsed) ? parsed[0] : parsed;
    if (first && typeof first === 'object') {
      const value = first as Record<string, unknown>;
      return {
        stdout: typeof value.stdout === 'string' ? value.stdout : '',
        stderr: typeof value.stderr === 'string' ? value.stderr : '',
        exitCode: typeof value.exitCode === 'number' ? value.exitCode : null,
        ...(typeof value.error === 'string' ? { error: value.error } : {}),
      };
    }
  } catch {
    // The ToolHost intentionally formats structured command results for model readability.
  }
  const lines = output.trimEnd().split('\n');
  const exitMatch = lines.at(-1)?.match(/^exit code: (-?\d+)$/i);
  if (exitMatch) {
    const body = lines
      .slice(lines[0]?.startsWith('$ ') ? 1 : 0, -1)
      .join('\n')
      .trimEnd();
    return {
      stdout: body,
      stderr: '',
      exitCode: Number(exitMatch[1]),
    };
  }
  return { stdout: '', stderr: '', exitCode: null, error: output };
}

/** Execute a manual automation command through the same run-scoped approval path as Agent tools. */
export async function executeApprovedAutomationCommand(
  command: string,
  context: {
    sessionId: string;
    workspaceRoot: string;
    projectId?: string;
    automationId?: string;
    runId?: string;
    permissionTargets?: PermissionTarget[];
    trustedCommandStdin?: TrustedCommandStdin;
  },
  source: AutomationRunSource = 'manual'
): Promise<ApprovedAutomationCommandResult> {
  if (source !== 'manual' && (!context.projectId || !context.automationId || !context.runId)) {
    return {
      stdout: '',
      stderr: '',
      exitCode: null,
      error: 'Unattended execution requires a scoped authorization token.',
    };
  }
  if (
    source !== 'manual' &&
    (command !== RESTRICTED_NODE_STDIN_COMMAND || !context.trustedCommandStdin)
  ) {
    return {
      stdout: '',
      stderr: '',
      exitCode: null,
      error: 'Unattended shell execution requires restricted main-owned stdin.',
    };
  }
  const host = new ToolRegistryHost({
    workspaceContract: buildWorkspaceContract(context.workspaceRoot, 'guided'),
    allowedTools: ['run_commands'],
    ...(context.trustedCommandStdin ? { trustedCommandStdin: context.trustedCommandStdin } : {}),
    ...(source === 'manual'
      ? {}
      : {
          permissionOwner: {
            source: 'automation' as const,
            projectId: context.projectId!,
            automationId: context.automationId!,
            runId: context.runId!,
            additionalTargets: [
              {
                kind: 'resource' as const,
                value: `automation:${context.automationId}`,
                normalizedValue: `automation:${context.automationId}`,
                access: 'execute' as const,
              },
              ...(context.permissionTargets ?? []),
            ],
          },
        }),
  });
  const signal = new AbortController().signal;
  const toolContext = {
    sessionId: context.sessionId,
    cwd: context.workspaceRoot,
    agentId: source === 'manual' ? 'automation-manual' : 'automation-unattended',
    runId: context.runId ?? `automation-manual:${context.sessionId}`,
    iteration: 0,
    signal,
  };
  await host.listTools(toolContext);
  const result = await host.execute(
    {
      toolCallId: `automation-command:${context.runId ?? context.sessionId}`,
      toolName: 'run_commands',
      input: { commands: [command] },
    },
    toolContext
  );
  if (result.isError) {
    const detail = result.metadata?.approval?.detail?.trim();
    return {
      stdout: '',
      stderr: '',
      exitCode: null,
      error: result.output,
      ...(detail?.startsWith('needs-authorization:')
        ? {
            needsAuthorization: true,
            authorizationReason: detail.slice('needs-authorization:'.length),
          }
        : {}),
    };
  }
  return parseCommandResult(result.output);
}

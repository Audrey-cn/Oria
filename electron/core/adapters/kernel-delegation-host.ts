import { randomUUID } from 'node:crypto';
import type {
  DelegationHost,
  DelegationAgentInfo,
  DelegationRequest,
  DelegationResult,
  DelegationRunOptions,
} from '@oria/agent-core';
import type { AgentKernelAdapter } from '../../modules/agent-bridge/kernel/types';
import {
  issueTrustedSubagentBoundary,
  readTrustedSubagentBoundary,
  type TrustedSubagentSurfaceFacts,
} from '../../modules/execution-policy';

/**
 * DelegationHost adapter — runs owned child adapters as bounded, result-only
 * sub-agents.
 *
 * It reuses the existing AgentKernelAdapter machinery but in a deliberately
 * degraded mode: start the run, drain (and discard) its event stream, and return
 * only the final result text. No streaming to the UI, no tool-gateway coupling —
 * the native loop is the only orchestrator; these are leaves it can call.
 */
export interface KernelDelegationHostOptions {
  defaultTimeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 120_000;

export class KernelDelegationHost implements DelegationHost {
  constructor(
    private readonly agents: Map<string, AgentKernelAdapter>,
    private readonly options: KernelDelegationHostOptions = {}
  ) {}

  async listAgents(): Promise<DelegationAgentInfo[]> {
    return [...this.agents.values()].map((adapter) => ({
      id: adapter.id,
      displayName: adapter.displayName,
      description: adapter.description,
    }));
  }

  async run(request: DelegationRequest, options?: DelegationRunOptions): Promise<DelegationResult> {
    const adapter = this.agents.get(request.agentId);
    if (!adapter) {
      return { status: 'failed', text: '', error: `Unknown delegation agent: ${request.agentId}` };
    }

    const runId = `delegate-${request.agentId}-${randomUUID()}`;
    const sessionId = request.sessionId ?? runId;
    const timeoutMs = options?.timeoutMs ?? this.options.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS;
    const permissionBoundary = request.capabilities?.permissionBoundary;
    if (request.capabilities && !permissionBoundary) {
      return {
        status: 'failed',
        text: '',
        error: 'Delegation permission boundary is unavailable.',
      };
    }
    let trustedPermissionBoundary: TrustedSubagentSurfaceFacts | undefined;
    if (permissionBoundary) {
      trustedPermissionBoundary = issueTrustedSubagentBoundary({
        rootSessionId: permissionBoundary.rootSessionId,
        rootRunId: permissionBoundary.rootRunId,
        childSessionId: sessionId,
        childRunId: runId,
        active: permissionBoundary.active,
        allowedSurfaces: [...permissionBoundary.allowedSurfaces],
      });
      if (!readTrustedSubagentBoundary(trustedPermissionBoundary)) {
        return {
          status: 'failed',
          text: '',
          error: 'Delegation permission boundary is no longer active.',
        };
      }
    }

    let handle;
    try {
      handle = await adapter.start({
        runId,
        sessionId,
        message: request.prompt,
        projectContext: request.cwd
          ? { name: request.description || request.agentId, rootPath: request.cwd }
          : undefined,
        availableTools: request.capabilities ? [...request.capabilities.allowedTools] : undefined,
        workspaceContract: request.capabilities
          ? {
              projectRoot: request.capabilities.workspaceRoot,
              instructionsFile: 'AGENTS.md',
              readablePaths: [...request.capabilities.readablePaths],
              writablePaths: [...request.capabilities.writablePaths],
              blockedPaths: [...request.capabilities.blockedPaths],
              allowedTools: [...request.capabilities.allowedTools],
              memoryPolicy: 'disabled',
              writePolicy: 'diff-review',
            }
          : undefined,
        metadata:
          request.contextId || request.ownerId || request.parentId || permissionBoundary
            ? {
                ...(request.contextId ? { contextId: request.contextId } : {}),
                ...(request.ownerId ? { ownerId: request.ownerId } : {}),
                ...(request.parentId ? { parentId: request.parentId } : {}),
                ...(trustedPermissionBoundary
                  ? {
                      permissionBoundary: trustedPermissionBoundary,
                    }
                  : {}),
              }
            : undefined,
      });
    } catch (error) {
      return { status: 'failed', text: '', error: toMessage(error) };
    }

    // Result-only for OUTPUT, but we still drain the event stream (so the
    // adapter's queue never back-pressures) and accumulate token usage from it —
    // delegated spend would otherwise be silently thrown away.
    let inputTokens = 0;
    let outputTokens = 0;
    const drain = (async () => {
      try {
        for await (const event of handle.events) {
          if (event.type === 'usage') {
            inputTokens += event.inputTokens ?? 0;
            outputTokens += event.outputTokens ?? 0;
          }
        }
      } catch {
        /* stream errors surface via the result promise */
      }
    })();

    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<DelegationResult>((resolve) => {
      timer = setTimeout(() => {
        void adapter.cancel(runId).catch(() => undefined);
        resolve({
          status: 'timeout',
          text: '',
          error: `Delegation to "${request.agentId}" timed out after ${timeoutMs}ms.`,
        });
      }, timeoutMs);
    });

    const races: Array<Promise<DelegationResult>> = [
      handle.result.then((result): DelegationResult => ({
        status:
          result.status === 'complete'
            ? 'completed'
            : result.status === 'cancelled'
              ? 'cancelled'
              : 'failed',
        text: result.text ?? '',
        error: result.error,
      })),
      timeout,
    ];

    let abortListener: (() => void) | undefined;
    if (options?.signal) {
      races.push(
        new Promise<DelegationResult>((resolve) => {
          abortListener = (): void => {
            void adapter.cancel(runId).catch(() => undefined);
            resolve({ status: 'cancelled', text: '', error: 'Delegation aborted.' });
          };
          if (options.signal!.aborted) abortListener();
          else options.signal!.addEventListener('abort', abortListener, { once: true });
        })
      );
    }

    try {
      const outcome = await Promise.race(races);
      // On success, let the stream flush any trailing usage before we read it.
      if (outcome.status === 'completed') {
        await Promise.race([drain, new Promise((r) => setTimeout(r, 200))]);
      }
      const usage = inputTokens > 0 || outputTokens > 0 ? { inputTokens, outputTokens } : undefined;
      return usage ? { ...outcome, usage } : outcome;
    } finally {
      if (timer) clearTimeout(timer);
      if (abortListener) options?.signal?.removeEventListener('abort', abortListener);
      void drain;
    }
  }
}

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

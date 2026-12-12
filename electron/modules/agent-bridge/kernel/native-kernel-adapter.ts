import type {
  AgentKernelAdapter,
  AgentKernelCapabilities,
  AgentKernelEvent,
  AgentKernelInput,
  AgentKernelResumeRequest,
  AgentKernelRunHandle,
  AgentKernelStartRequest,
} from './types';
import type { StartTurnRequest, SteeringQueue } from '@oria/agent-core';
import { GoalResumeCoordinator, evaluateGoal } from '@oria/agent-core';
import type { GoalEvaluation } from '@oria/agent-core';
import { createNativeCore } from '../../../core/composition/create-native-core';
import { NewCcModelClient } from '../../../core/adapters/newcc-model-client';
import { runtimeEventToKernelEvents } from '../../../core/mapping/runtime-event-to-kernel-event';
import { classifyTaskExecutionProfile } from '../tool-policy';
import {
  buildResearchCorrectionTurn,
  decideResearchCompletion,
  type ResearchValidationSnapshot,
} from './research-completion-policy';
import { readTrustedSubagentBoundary } from '../../execution-policy';
import { readSubagentApprovalPresentationOwner } from '../sub-agent/approval-presentation-owner';
import { getProductionMailboxBus } from '../../../core/composition/production-mailbox';

function buildGoalPrefix(objective: string): string {
  return objective ? `Goal: ${objective}\n\n` : '';
}

export const NATIVE_KERNEL_ID = 'newcc-native';

export function buildGoalResumeTurn(
  startTurn: StartTurnRequest,
  continuationIndex = 1,
  objective?: string,
  feedback?: string
): StartTurnRequest {
  const { userMessageId: _originalUserMessageId, ...rest } = startTurn;
  let userMessage: string;
  if (feedback) {
    userMessage = `Continue working toward this goal: ${objective ?? 'complete the task'}\n\nEvaluator feedback from previous turn: ${feedback}`;
  } else if (objective) {
    userMessage = `Continue working toward this goal until it is complete: ${objective}`;
  } else {
    userMessage = 'Continue working toward the goal until it is complete.';
  }
  return {
    ...rest,
    turnId: `${startTurn.turnId}:resume:${continuationIndex}`,
    userMessage,
  };
}

export async function recordEvaluatorUsageForGoal<TGoal>(
  goalStore: {
    recordUsage(
      threadId: string,
      inputTokens: number,
      outputTokens: number,
      elapsedMs: number
    ): Promise<TGoal>;
  },
  threadId: string,
  usage: { inputTokens: number; outputTokens: number },
  elapsedMs: number
): Promise<TGoal> {
  return goalStore.recordUsage(threadId, usage.inputTokens, usage.outputTokens, elapsedMs);
}

function createAsyncQueue<T>() {
  const items: T[] = [];
  const waiters: Array<(value: IteratorResult<T>) => void> = [];
  let done = false;

  const iterator: AsyncIterable<T> = {
    [Symbol.asyncIterator]() {
      return {
        next(): Promise<IteratorResult<T>> {
          if (items.length > 0) {
            return Promise.resolve({ value: items.shift() as T, done: false });
          }
          if (done) {
            return Promise.resolve({ value: undefined as never, done: true });
          }
          return new Promise((resolve) => waiters.push(resolve));
        },
      };
    },
  };

  return {
    iterator,
    push(item: T) {
      if (done) return;
      const waiter = waiters.shift();
      if (waiter) {
        waiter({ value: item, done: false });
        return;
      }
      items.push(item);
    },
    close() {
      done = true;
      for (const waiter of waiters.splice(0)) {
        waiter({ value: undefined as never, done: true });
      }
    },
  };
}

interface NativeUsageTotals {
  inputTokens: number;
  totalPromptTokens?: number;
  outputTokens: number;
  totalTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  steps: number;
}

export function accumulateNativeUsage(
  total: NativeUsageTotals,
  usage: NativeUsageTotals
): NativeUsageTotals {
  const promptTotal = (sample: NativeUsageTotals) =>
    sample.totalPromptTokens ||
    sample.inputTokens + sample.cacheReadTokens + sample.cacheWriteTokens;
  return {
    inputTokens: total.inputTokens + usage.inputTokens,
    ...(total.totalPromptTokens || usage.totalPromptTokens
      ? { totalPromptTokens: promptTotal(total) + promptTotal(usage) }
      : {}),
    outputTokens: total.outputTokens + usage.outputTokens,
    totalTokens: total.totalTokens + usage.totalTokens,
    cacheReadTokens: total.cacheReadTokens + usage.cacheReadTokens,
    cacheWriteTokens: total.cacheWriteTokens + usage.cacheWriteTokens,
    steps: total.steps + usage.steps,
  };
}

/**
 * NativeKernelAdapter — registers Oria's owned agent-core loop as a first-class
 * in-process kernel (`newcc-native`) and the sole registered product kernel. It assembles a
 * fresh core per run via the composition root, subscribes to the core EventBus,
 * and maps RuntimeEvent → AgentKernelEvent so the existing event pipeline +
 * stream coalescer carry it to the renderer unchanged.
 */
export class NativeKernelAdapter implements AgentKernelAdapter {
  readonly id = NATIVE_KERNEL_ID;
  readonly displayName = 'Oria Native';
  readonly description = 'Oria owned agent loop (agent-core).';
  readonly connectionKind = 'sdk' as const;

  private readonly activeRuns = new Map<
    string,
    { controller: AbortController; unsubscribe?: () => void; steeringQueue: SteeringQueue }
  >();

  async listCapabilities(): Promise<AgentKernelCapabilities> {
    return {
      streaming: true,
      structuredToolUse: true,
      nativeApproval: false,
      diff: false,
      terminal: false,
      browser: false,
      mcp: false,
      plan: false,
      resume: true,
      subAgent: false,
      usage: true,
      artifacts: false,
      memoryProposals: true,
      skillProposals: true,
    };
  }

  async start(request: AgentKernelStartRequest): Promise<AgentKernelRunHandle> {
    const queue = createAsyncQueue<AgentKernelEvent>();
    const controller = new AbortController();
    const threadId = request.sessionId;
    const requestMode = ['chat', 'code', 'side-chat', 'plan'].includes(
      String(request.metadata?.mode)
    )
      ? (request.metadata?.mode as 'chat' | 'code' | 'side-chat' | 'plan')
      : undefined;
    const baseToolPolicyRequest = { message: request.message, mode: requestMode };
    const executionProfile =
      request.taskExecutionProfile ?? classifyTaskExecutionProfile(baseToolPolicyRequest);
    const toolPolicyRequest = {
      ...baseToolPolicyRequest,
      taskExecutionProfile: executionProfile,
    };
    const rawPermissionOwner = request.metadata?.automationPermissionOwner;
    const subagentBoundary = readTrustedSubagentBoundary(request.metadata?.permissionBoundary);
    const subagentPresentationOwner = readSubagentApprovalPresentationOwner(
      request.metadata?.subagentApprovalPresentationOwner
    );
    const permissionOwner =
      subagentBoundary &&
      subagentBoundary.childSessionId === request.sessionId &&
      subagentBoundary.childRunId === request.runId
        ? {
            source: 'subagent' as const,
            runId: subagentBoundary.rootRunId,
            presentationSessionId: subagentBoundary.rootSessionId,
            surfaceFacts: { subagent: subagentBoundary },
            cancellationOwner: {
              kind: 'subagent' as const,
              sessionId: request.sessionId,
              runId: request.runId,
            },
          }
        : subagentPresentationOwner &&
            subagentPresentationOwner.childSessionId === request.sessionId &&
            subagentPresentationOwner.childRunId === request.runId
          ? {
              source: 'subagent' as const,
              runId: request.runId,
              presentationSessionId: subagentPresentationOwner.presentationSessionId,
              cancellationOwner: {
                kind: 'subagent' as const,
                sessionId: request.sessionId,
                runId: request.runId,
              },
            }
          : rawPermissionOwner &&
              typeof rawPermissionOwner === 'object' &&
              !Array.isArray(rawPermissionOwner) &&
              typeof (rawPermissionOwner as Record<string, unknown>).projectId === 'string' &&
              typeof (rawPermissionOwner as Record<string, unknown>).automationId === 'string' &&
              typeof (rawPermissionOwner as Record<string, unknown>).runId === 'string'
            ? {
                source: 'automation' as const,
                projectId: (rawPermissionOwner as Record<string, string>).projectId,
                automationId: (rawPermissionOwner as Record<string, string>).automationId,
                runId: (rawPermissionOwner as Record<string, string>).runId,
                additionalTargets: [
                  {
                    kind: 'resource' as const,
                    value: `automation:${(rawPermissionOwner as Record<string, string>).automationId}`,
                    normalizedValue: `automation:${(rawPermissionOwner as Record<string, string>).automationId}`,
                    access: 'execute' as const,
                  },
                ],
              }
            : undefined;
    const researchDepth = executionProfile.researchDepth;
    const researchReceiptIds = new Set<string>();
    let researchValidation: ResearchValidationSnapshot | undefined;

    const core = createNativeCore({
      runtimeModelConfig: request.runtimeModelConfig,
      fallbackModelConfigs: request.fallbackModelConfigs,
      maxSteps: executionProfile.budget.maxSteps,
      synthesisReserveSteps: executionProfile.budget.synthesisReserve,
      taskExecutionProfile: executionProfile,
      allowedTools: request.availableTools,
      workspaceContract: request.workspaceContract,
      toolPolicyRequest,
      permissionOwner,
      mailbox: getProductionMailboxBus(),
      agentId: request.sessionId,
    });
    await core.threadStore.ensure({
      id: threadId,
      title: request.projectContext?.name,
      workspaceRoot: request.projectContext?.rootPath,
    });

    const unsubscribe = core.eventBus.subscribe(threadId, (event) => {
      if (event.type === 'tool_call.finished' && !event.isError) {
        try {
          const output = JSON.parse(event.output) as Record<string, unknown>;
          if (event.toolName === 'validate_research_evidence') {
            researchValidation = {
              ready: output.ready === true,
              issues: Array.isArray(output.issues)
                ? output.issues.filter((issue): issue is string => typeof issue === 'string')
                : [],
            };
          }
          const receipts = Array.isArray(output.evidenceReceipts) ? output.evidenceReceipts : [];
          for (const raw of receipts) {
            if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
            const receipt = raw as Record<string, unknown>;
            if (typeof receipt.sourceId === 'string' && receipt.discoveryOnly !== true) {
              researchReceiptIds.add(receipt.sourceId);
            }
          }
        } catch {
          // Non-JSON tool output cannot contribute to the host evidence gate.
        }
      }
      for (const mapped of runtimeEventToKernelEvents(event)) {
        // Suppress per-turn 'complete'; a single terminal complete is emitted
        // after any goal-resume continuation turns finish.
        if (mapped.type === 'complete') continue;
        queue.push(
          mapped.type === 'usage' && request.runtimeModelConfig?.contextWindowTokens
            ? {
                ...mapped,
                modelContextWindow: request.runtimeModelConfig.contextWindowTokens,
              }
            : mapped
        );
      }
    });
    const runState = { controller, unsubscribe, steeringQueue: core.steeringQueue };
    this.activeRuns.set(request.runId, runState);

    const goal = await core.goalStore.get(threadId);
    const prefix = buildGoalPrefix(goal?.objective ?? '');
    const startTurn = {
      threadId,
      turnId: request.runId,
      userMessage: prefix + request.message,
      images: request.inputImages?.length ? request.inputImages : undefined,
      files: request.inputFiles?.length ? request.inputFiles : undefined,
      userMessageId:
        typeof request.metadata?.userMessageId === 'string'
          ? request.metadata.userMessageId
          : undefined,
      assistantMessageId:
        typeof request.metadata?.assistantMessageId === 'string'
          ? request.metadata.assistantMessageId
          : undefined,
      systemPrompt: request.renderedContext,
      cwd: request.projectContext?.rootPath,
    };

    const result = (async (): Promise<{
      status: 'complete' | 'limited' | 'cancelled' | 'error';
      text?: string;
      stopReason?: string;
      error?: string;
      metadata?: Record<string, unknown>;
    }> => {
      try {
        let runningGoal = goal;
        const coordinator =
          runningGoal?.status === 'active' ? new GoalResumeCoordinator() : undefined;
        // Evaluator model — use evaluatorModelId if configured, otherwise same as main model.
        const evaluatorConfig =
          request.evaluatorModelId && request.runtimeModelConfig
            ? { ...request.runtimeModelConfig, modelId: request.evaluatorModelId }
            : request.runtimeModelConfig;
        const evaluatorModel = runningGoal ? new NewCcModelClient(evaluatorConfig) : null;
        let continuationIndex = 0;
        let researchCorrectiveAttempts = 0;
        let researchOutcomeStatus: 'satisfied' | 'partial' | undefined;
        let turnStartedAt = Date.now();
        let evaluation: GoalEvaluation | undefined;
        let turn = await core.loop.runTurn(startTurn, controller.signal, core.steeringQueue);
        let totalUsage: NativeUsageTotals = {
          inputTokens: 0,
          outputTokens: 0,
          totalTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          steps: 0,
        };
        while (true) {
          // Never reuse a previous verdict after a continuation or research correction.
          evaluation = undefined;
          if (turn.usage) {
            totalUsage = accumulateNativeUsage(totalUsage, turn.usage);
          }
          if (controller.signal.aborted) break;
          if (runningGoal && turn.usage) {
            runningGoal = await core.goalStore.recordUsage(
              threadId,
              turn.usage.inputTokens,
              turn.usage.outputTokens,
              Date.now() - turnStartedAt
            );
          }

          // A terminal interruption may have a readable prefix but no final
          // answer. Do not bill an evaluator or let it restart the failed action.
          if (
            runningGoal?.status === 'active' &&
            (turn.incomplete ||
              turn.stopReason === 'error' ||
              turn.stopReason === 'aborted' ||
              turn.stopReason === 'max_tokens')
          ) {
            evaluation = { status: 'unknown', reason: 'The agent did not finish its response.' };
            break;
          }
          if (evaluatorModel && runningGoal?.objective && runningGoal.status === 'active') {
            const evaluatorStartedAt = Date.now();
            const evaluatorUsage = { inputTokens: 0, outputTokens: 0 };
            evaluation = await evaluateGoal(
              evaluatorModel,
              runningGoal.objective,
              turn.text ?? '',
              controller.signal,
              (usage) => {
                const inputTokens = usage.inputTokens ?? 0;
                const outputTokens = usage.outputTokens ?? 0;
                evaluatorUsage.inputTokens += inputTokens;
                evaluatorUsage.outputTokens += outputTokens;
                totalUsage = accumulateNativeUsage(totalUsage, {
                  inputTokens,
                  outputTokens,
                  totalTokens: inputTokens + outputTokens,
                  totalPromptTokens: usage.totalPromptTokens,
                  cacheReadTokens: usage.cacheReadTokens ?? 0,
                  cacheWriteTokens: usage.cacheWriteTokens ?? 0,
                  steps: 1,
                });
              }
            );
            const updatedGoal = await recordEvaluatorUsageForGoal(
              core.goalStore,
              threadId,
              evaluatorUsage,
              Date.now() - evaluatorStartedAt
            );
            if (updatedGoal) runningGoal = updatedGoal;
            // Emit evaluation result so the renderer can display feedback.
            queue.push({
              type: 'usage',
              inputTokens: turn.usage?.inputTokens,
              outputTokens: turn.usage?.outputTokens,
              cacheReadTokens: turn.usage?.cacheReadTokens,
              cacheWriteTokens: turn.usage?.cacheWriteTokens,
              modelContextWindow: request.runtimeModelConfig?.contextWindowTokens,
              // Piggyback goal evaluation data on the usage event.
              ...(evaluation
                ? {
                    goalEvaluation: {
                      met: evaluation.met,
                      reason: evaluation.reason,
                      nextStep: evaluation.nextStep,
                      status: evaluation.status,
                      attempt: continuationIndex,
                    },
                  }
                : {}),
            } as AgentKernelEvent);
          }

          if (
            researchDepth &&
            !turn.incomplete &&
            turn.status === 'completed' &&
            turn.stopReason === 'stop'
          ) {
            const researchDecision = decideResearchCompletion({
              depth: researchDepth,
              receiptCount: researchReceiptIds.size,
              validation: researchValidation,
              correctiveAttempts: researchCorrectiveAttempts,
              maxCorrectiveAttempts: executionProfile.budget.maxCorrectiveTurns,
            });
            researchOutcomeStatus = researchDecision.outcomeStatus;
            if (researchDecision.action === 'correct') {
              researchCorrectiveAttempts += 1;
              turnStartedAt = Date.now();
              turn = await core.loop.runTurn(
                buildResearchCorrectionTurn(startTurn, researchDepth, researchDecision.reason),
                controller.signal,
                core.steeringQueue
              );
              continue;
            }
          }

          if (!coordinator || runningGoal?.status !== 'active') break;
          const decision = coordinator.evaluate({
            stopReason: turn.stopReason,
            producedOutput: Boolean(turn.text) || Boolean(turn.usage?.steps),
            evaluation,
          });
          if (!decision.resume) break;
          continuationIndex += 1;
          turnStartedAt = Date.now();
          turn = await core.loop.runTurn(
            buildGoalResumeTurn(
              startTurn,
              continuationIndex,
              runningGoal?.objective,
              decision.feedback
            ),
            controller.signal,
            core.steeringQueue
          );
        }
        // Mark goal complete if the evaluator confirmed it, or if the agent
        // stopped naturally and no evaluator was used (legacy behavior).
        if (runningGoal && runningGoal.status === 'active') {
          const evaluatorConfirmed = evaluation?.status === 'met' || evaluation?.met === true;
          const naturalStop =
            turn.stopReason === 'stop' &&
            !turn.incomplete &&
            !evaluation &&
            !controller.signal.aborted;
          if (evaluatorConfirmed || naturalStop) {
            runningGoal = await core.goalStore.set(threadId, { status: 'complete' });
          } else if (evaluation?.status === 'unknown') {
            runningGoal = await core.goalStore.set(threadId, { status: 'paused' });
          }
        }
        const budgetLimited = turn.stopReason === 'max_steps' || turn.stopReason === 'max_tokens';
        if (turn.status === 'completed' || (budgetLimited && turn.text)) {
          queue.push({ type: 'complete', text: turn.text, stopReason: turn.stopReason });
        }
        queue.close();
        const resultStatus =
          turn.status === 'aborted'
            ? 'cancelled'
            : budgetLimited
              ? 'limited'
              : turn.status === 'failed'
                ? 'error'
                : 'complete';
        const executionStatus =
          resultStatus === 'cancelled'
            ? 'interrupted'
            : resultStatus === 'error'
              ? 'failed'
              : 'completed';
        const outcomeStatus =
          turn.incomplete || resultStatus === 'cancelled'
            ? turn.text
              ? 'partial'
              : 'not_evaluated'
            : resultStatus === 'limited'
              ? 'budget_limited'
              : resultStatus === 'error'
                ? turn.text
                  ? 'partial'
                  : 'not_evaluated'
                : (researchOutcomeStatus ?? 'not_evaluated');
        return {
          status: resultStatus,
          text: turn.text,
          stopReason: turn.stopReason,
          error: turn.error,
          metadata: {
            executionStatus,
            outcomeStatus,
            taskExecutionProfile: executionProfile,
            ...(researchDepth
              ? {
                  research: {
                    depth: researchDepth,
                    receiptCount: researchReceiptIds.size,
                    validationReady: researchValidation?.ready ?? false,
                    correctiveAttempts: researchCorrectiveAttempts,
                    issues: researchValidation?.issues ?? [],
                  },
                }
              : {}),
            ...(totalUsage.steps > 0 ? { usage: totalUsage } : {}),
            ...(turn.assistantMessageId ? { assistantMessageId: turn.assistantMessageId } : {}),
          },
        };
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        queue.push({ type: 'error', message });
        queue.close();
        return { status: 'error', error: message };
      } finally {
        unsubscribe();
        this.activeRuns.delete(request.runId);
      }
    })();

    return { runId: request.runId, events: queue.iterator, result };
  }

  async sendInput(runId: string, input: AgentKernelInput): Promise<void> {
    if (input.type === 'cancel') {
      await this.cancel(runId);
      return;
    }
    // Mid-run user steering: queue it; the loop folds it in before the next step.
    if (input.type === 'message' || input.type === 'steer' || input.type === 'append') {
      this.activeRuns.get(runId)?.steeringQueue.push(input.content);
    }
  }

  async cancel(runId: string): Promise<void> {
    const run = this.activeRuns.get(runId);
    if (!run) return;
    run.controller.abort();
    run.unsubscribe?.();
  }

  async resume(runId: string, request?: AgentKernelResumeRequest): Promise<AgentKernelRunHandle> {
    if (!request?.startRequest) {
      throw new Error('NativeKernelAdapter.resume requires a saved start request to replay.');
    }
    return this.start({ ...request.startRequest, runId });
  }

  async dispose(): Promise<void> {
    for (const run of this.activeRuns.values()) {
      run.controller.abort();
      run.unsubscribe?.();
    }
    this.activeRuns.clear();
  }
}

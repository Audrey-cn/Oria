/**
 * AgentLoop — Oria's owned think→tool→observe engine (M1).
 *
 * Core modelStep skeleton:
 *   load history → list tools → build request → stream model → (tool calls?
 *   execute → observe → loop) → stop | max steps.
 *
 * Since M2/M3 the loop also wires: context compaction, token economy,
 * prompt cache (immutable prefix + volatility detection), tool-storm-breaker,
 * history healing, tool-call repair, goal-resume, and steering. Provider
 * specifics live entirely in the ModelClient adapter; this file is pure and
 * provider-agnostic.
 */

import type { TurnItem } from '../contracts/items';
import type { RuntimeEvent, StopReason } from '../contracts/events';
import type { StartTurnRequest, TurnResult } from '../contracts/turns';
import type { ModelClient, CoreModelMessage, CoreModelRequest } from '../ports/model-client';
import type { ToolHost, ToolHostResult } from '../ports/tool-host';
import type { SessionStore } from '../ports/session-store';
import type { ThreadStore } from '../ports/thread-store';
import type { EventBus } from '../ports/event-bus';
import type { Clock } from '../ports/clock';
import type { IdGenerator } from '../ports/id-generator';
import type { Logger } from '../ports/logger';
import { noopLogger } from '../ports/logger';
import type { SkillProvider } from '../ports/skill-provider';
import { renderSkillInstruction } from '../ports/skill-provider';
import { InflightTracker } from './inflight-tracker';
import { ToolStormBreaker } from './tool-storm-breaker';
import {
  DEFAULT_MAX_TOOL_CONCURRENCY,
  mapWithBoundedConcurrency,
  partitionToolCallsIntoBatches,
} from './tool-concurrency';
import { repairToolInputWithSchema, type JsonSchemaLike } from './tool-call-repair';
import {
  resolveModelCapabilityProfile,
  type ApiWireFormat,
  type DeclaredModelCapabilities,
} from './model-capability-profile';
import { selectProgressiveToolsWithJudge } from './progressive-tool-selector';
import {
  applyHistoryHygiene,
  reduceRejectedHistory,
  type HistoryHygieneOptions,
} from './request-history-hygiene';
import {
  shouldCompact,
  compactMessages,
  CompactionHistory,
  type CompactionOptions,
} from './context-compactor';
import type { Summarizer } from '../ports/summarizer';
import { HeuristicSystemOneJudge, type SystemOneJudgePort } from '../ports/system-one-judge';
import type { AgentMailboxBus } from '../delegation/agent-mailbox';
import { SteeringQueue } from './steering-queue';
import { HookEngine } from './hook-engine';
import { computePromptPrefix } from './immutable-prefix';
import { detectPrefixVolatility } from './prefix-volatility';
import { estimateRequestOverheadTokens } from './context-estimator';
import { RuntimeEventRecorder } from './runtime-event-recorder';
import { healHistory } from './history-healing';
import { redactSecrets } from '../safety/secret-redaction';
import { UsageAccumulator } from './usage-accumulator';

export const DEFAULT_MAX_STEPS = 16;

const FINALIZATION_BUDGET_INSTRUCTION =
  'Finalization budget: no tool calls remain. Synthesize the best supported final answer now from the evidence already collected. If evidence is incomplete, state the partial conclusion and the specific limitation. Return plain natural language only; never emit XML, DSML, tool_calls, invoke tags, JSON tool calls, or another tool request.';

function looksLikeToolProtocolText(value: string): boolean {
  if (/<[^>]*(?:dsml|tool[_-]?calls?|invoke)\b/iu.test(value)) return true;
  if (/['"](?:tool[_-]?calls?|function[_-]?call)['"]\s*:/iu.test(value)) return true;
  return /['"]name['"]\s*:\s*['"][^'"]+['"]/iu.test(value) && /['"]arguments['"]\s*:/iu.test(value);
}

const DEFAULT_SYSTEM_PROMPT =
  "You are Oria's native agent. Use the available tools to inspect the " +
  'workspace and answer the user. Call a tool when you need information; ' +
  'respond directly when you have enough.';

export interface AgentLoopDeps {
  model: ModelClient;
  toolHost: ToolHost;
  sessionStore: SessionStore;
  threadStore: ThreadStore;
  eventBus: EventBus;
  clock: Clock;
  ids: IdGenerator;
  /** Optional structured logger (defaults to a no-op). */
  logger?: Logger;
  /** Hard cap on model steps per turn (loop-runaway backstop). */
  maxSteps?: number;
  /** Model steps reserved for a tool-free terminal synthesis. */
  synthesisReserveSteps?: number;
  defaultSystemPrompt?: string;
  /** ToolStormBreaker window size. */
  stormWindowSize?: number;
  /** Identical-call count within the window that trips the storm breaker. */
  stormRepeatThreshold?: number;
  /** Per-turn cap on suppressed storm calls before the turn is force-stopped. */
  maxStormSuppressions?: number;
  /** Tool-result history-hygiene tuning (recent-kept / older-digested). */
  historyHygiene?: HistoryHygieneOptions;
  /** Optional summarizer; when present, long history is compacted before send. */
  summarizer?: Summarizer;
  /** Context-compaction tuning. */
  compaction?: CompactionOptions;
  /** Optional lifecycle hooks (turn start/end, before/after tool). */
  hooks?: HookEngine;
  /** Optional skill provider; matched skills are injected into the system prompt. */
  skillProvider?: SkillProvider;
  /** Optional API wire format for 3-layer model-agnostic capability resolution. */
  wireFormat?: ApiWireFormat | string;
  /** Optional explicit provider capabilities overriding wire-format baselines. */
  declaredCapabilities?: DeclaredModelCapabilities;
  /** Enable progressive tool-schema disclosure when tool count exceeds profile budget (default true). */
  progressiveToolSelection?: boolean;
  /** Max concurrent read-only tool calls per parallel batch (default 4, set 1 to force serial). */
  maxToolConcurrency?: number;
  /** Byte budget for injected skill bodies. */
  skillBudgetBytes?: number;
  /** Mailbox bus this loop drains before every model turn (inter-agent messages). */
  mailbox?: AgentMailboxBus;
  /** Identity used to address this loop in the mailbox. */
  agentId?: string;
  /** Zero-latency fast-judgment port (defaults to the local heuristic judge). */
  systemOneJudge?: SystemOneJudgePort;
}

/**
 * Rebuild model messages from the item log, coalescing a run of
 * assistant_text + tool_call into one assistant message and consecutive
 * tool_result items into one tool message — the structure providers expect for
 * correct tool_use ↔ tool_result pairing.
 */
export function itemsToMessages(items: readonly TurnItem[]): CoreModelMessage[] {
  const messages: CoreModelMessage[] = [];
  let i = 0;
  while (i < items.length) {
    const item = items[i];
    if (item.type === 'user_message') {
      const message: CoreModelMessage = { role: 'user', text: item.text };
      if (item.images && item.images.length > 0) message.images = item.images;
      if (item.files && item.files.length > 0) message.files = item.files;
      messages.push(message);
      i += 1;
      continue;
    }
    if (item.type === 'error') {
      i += 1;
      continue;
    }
    if (item.type === 'assistant_text' || item.type === 'tool_call') {
      let text = '';
      let reasoning = '';
      const toolCalls: NonNullable<CoreModelMessage['toolCalls']> = [];
      while (i < items.length) {
        const it = items[i];
        if (it.type === 'assistant_text') {
          text += it.text;
          if (it.reasoning) reasoning += it.reasoning;
        } else if (it.type === 'tool_call') {
          toolCalls.push({ toolCallId: it.toolCallId, toolName: it.toolName, input: it.input });
        } else {
          break;
        }
        i += 1;
      }
      const message: CoreModelMessage = { role: 'assistant' };
      if (text) message.text = text;
      if (reasoning) message.reasoning = reasoning;
      if (toolCalls.length > 0) message.toolCalls = toolCalls;
      messages.push(message);
      continue;
    }
    const toolResults: NonNullable<CoreModelMessage['toolResults']> = [];
    while (i < items.length && items[i].type === 'tool_result') {
      const it = items[i] as Extract<TurnItem, { type: 'tool_result' }>;
      toolResults.push({
        toolCallId: it.toolCallId,
        toolName: it.toolName,
        output: it.output,
        isError: it.isError,
        images: it.images,
      });
      i += 1;
    }
    messages.push({ role: 'tool', toolResults });
    continue;
  }
  return messages;
}

export class AgentLoop {
  /** Fast, non-generative judgment port for callers/subsystems (never waits on the model). */
  readonly systemOneJudge: SystemOneJudgePort;

  constructor(private readonly deps: AgentLoopDeps) {
    this.systemOneJudge = deps.systemOneJudge ?? new HeuristicSystemOneJudge();
  }

  async runTurn(
    request: StartTurnRequest,
    signal?: AbortSignal,
    steering?: SteeringQueue
  ): Promise<TurnResult> {
    const { threadId, turnId } = request;
    const maxSteps = this.deps.maxSteps ?? DEFAULT_MAX_STEPS;
    const synthesisReserveSteps = Math.min(
      Math.max(this.deps.synthesisReserveSteps ?? 1, 0),
      Math.max(maxSteps - 1, 0)
    );
    const finalizationStartsAt = maxSteps - synthesisReserveSteps + 1;
    const systemPrompt =
      request.systemPrompt ?? this.deps.defaultSystemPrompt ?? DEFAULT_SYSTEM_PROMPT;
    const logger = this.deps.logger ?? noopLogger;
    const inflight = new InflightTracker();
    const breaker = new ToolStormBreaker({
      windowSize: this.deps.stormWindowSize,
      repeatThreshold: this.deps.stormRepeatThreshold,
    });
    const maxStormSuppressions = this.deps.maxStormSuppressions ?? 6;
    let stormSuppressions = 0;
    let finalizationProtocolRetries = 0;
    let recoveringAnswer = false;
    let reducedContext = false;
    let retryRoute: number | undefined;
    const hooks = this.deps.hooks;
    const hookCtx = { threadId, turnId };
    const usage = new UsageAccumulator();

    // Stamp (seq+time) → persist → publish, ordered; drained before the turn
    // returns so the persisted backlog can never lag the live stream.
    const recorder = new RuntimeEventRecorder(
      async (events) => {
        if (this.deps.sessionStore.appendEvents) {
          await this.deps.sessionStore.appendEvents(threadId, events);
          return;
        }
        for (const event of events) {
          await this.deps.sessionStore.appendEvent(threadId, event);
        }
      },
      (event) => this.deps.eventBus.publish(threadId, event),
      this.deps.clock,
      turnId,
      (error, count) => {
        logger.warn('runtime event persistence failed; live events still published', {
          threadId,
          turnId,
          count,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    );
    const emit = (event: RuntimeEvent): void => recorder.emit(event);
    let items: TurnItem[] = [];
    const pushItem = async (item: TurnItem, persist = true): Promise<void> => {
      items.push(item);
      if (persist) await this.deps.sessionStore.appendItem(threadId, item);
    };
    let finalText = '';
    let assistantMessageId: string | undefined;
    let stopReason: StopReason = 'stop';
    let terminalError: string | undefined;
    let incompleteAnswer = false;
    let finalized = false;
    const finalizeTurn = async (
      terminalReason: StopReason,
      errorMessage?: string
    ): Promise<void> => {
      if (finalized) return;
      finalized = true;
      for (const open of inflight.drainOpenTools()) {
        emit({
          type: 'tool_call.finished',
          toolCallId: open.toolCallId,
          toolName: open.toolName,
          output: '(interrupted)',
          isError: true,
        });
      }
      if (errorMessage) emit({ type: 'error', message: errorMessage });
      emit({ type: 'turn.completed', turnId, text: finalText, stopReason: terminalReason });
      if (hooks) {
        try {
          await hooks.turnEnd({ ...hookCtx, stopReason: terminalReason });
        } catch (error) {
          logger.warn('turn-end hook failed after terminal state was chosen', {
            threadId,
            turnId,
            stopReason: terminalReason,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
      try {
        await recorder.drain();
      } catch (error) {
        logger.warn('runtime event drain failed after terminal state was chosen', {
          threadId,
          turnId,
          stopReason: terminalReason,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    };

    emit({ type: 'turn.start', turnId });
    try {
      const loaded = await this.deps.sessionStore.loadItems(threadId);
      const healed = healHistory(loaded, (scope) => this.deps.ids.next(scope));
      items = healed.items;
      if (healed.report.dropped > 0 || healed.report.repaired > 0 || healed.report.unpaired > 0) {
        logger.info('history healed', {
          threadId,
          turnId,
          kept: healed.report.kept,
          repaired: healed.report.repaired,
          dropped: healed.report.dropped,
          unpaired: healed.report.unpaired,
        });
      }

      logger.info('native turn start', { threadId, turnId, priorItems: items.length });
      if (hooks) await hooks.turnStart(hookCtx);

      const userMessageId = request.userMessageId ?? this.deps.ids.next('item');
      const userImages = request.images?.length ? request.images : undefined;
      const userFiles = request.files?.length ? request.files : undefined;
      const existingUserMessageIndex = items.findIndex(
        (item) => item.type === 'user_message' && item.id === userMessageId
      );
      if (existingUserMessageIndex >= 0) {
        const existing = items[existingUserMessageIndex];
        if (existing.type === 'user_message' && (userImages || userFiles)) {
          items[existingUserMessageIndex] = {
            ...existing,
            ...(userImages ? { images: userImages } : {}),
            ...(userFiles ? { files: userFiles } : {}),
          };
        }
      } else {
        await pushItem({
          type: 'user_message',
          id: userMessageId,
          text: request.userMessage,
          ...(userImages ? { images: userImages } : {}),
          ...(userFiles ? { files: userFiles } : {}),
        });
      }

      const baseToolContext = {
        cwd: request.cwd,
        sessionId: threadId,
        conversationId: threadId,
        runId: turnId,
        agentId: this.deps.agentId ?? 'newcc-native',
        signal,
      };
      const tools = await this.deps.toolHost.listTools(baseToolContext);
      const toolSchemaMap = new Map<string, JsonSchemaLike>();
      for (const tool of tools) {
        toolSchemaMap.set(tool.name, tool.inputSchema);
      }
      // Inject skills whose triggers match this turn's user message, budget-capped.
      let effectiveSystemPrompt = systemPrompt;
      if (this.deps.skillProvider) {
        try {
          const matched = await this.deps.skillProvider.getMatchedSkills(
            request.userMessage,
            request.cwd
          );
          const rendered = renderSkillInstruction(matched, this.deps.skillBudgetBytes);
          if (rendered.text) {
            effectiveSystemPrompt = systemPrompt + rendered.text;
            logger.info('skills injected', {
              threadId,
              turnId,
              included: rendered.included,
              dropped: rendered.dropped,
            });
          }
        } catch (error) {
          logger.warn('skill injection failed, continuing without skills', {
            threadId,
            turnId,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }

      const prefix = computePromptPrefix(effectiveSystemPrompt, tools);
      logger.info('prompt prefix', {
        threadId,
        turnId,
        digest: prefix.digest,
        tools: prefix.toolCount,
      });
      // Warn if the cacheable prefix embeds volatile tokens (UUID/timestamp/JWT/
      // hash) that silently break prompt-cache hits across turns.
      const volatility = detectPrefixVolatility(effectiveSystemPrompt, tools);
      if (volatility.volatile) {
        logger.warn('prompt prefix is cache-volatile', {
          threadId,
          turnId,
          kinds: volatility.findings.map((f) => f.kind),
          count: volatility.findings.length,
        });
      }

      const compactionHistory = new CompactionHistory();
      // Fold the fixed request overhead (system prompt + tool schemas) into the
      // compaction budget so the token trigger reflects how full the window is.
      const compaction: CompactionOptions = {
        ...this.deps.compaction,
        fixedOverheadTokens: estimateRequestOverheadTokens(effectiveSystemPrompt, tools),
      };
      let workingMessages: CoreModelMessage[] | undefined;
      let workingItemCursor = 0;
      let repairCount = 0;
      let malformedErrorCount = 0;
      let lastAdaptedProfileSignature: string | undefined;
      const usedToolNames = new Set<string>();

      for (let step = 1; step <= maxSteps; step += 1) {
        if (signal?.aborted) {
          stopReason = 'aborted';
          break;
        }

        // Deliver queued inter-agent mail as steering before this model step.
        if (this.deps.mailbox && this.deps.agentId) {
          for (const mail of this.deps.mailbox.drain(this.deps.agentId)) {
            await pushItem({
              type: 'user_message',
              id: this.deps.ids.next('item'),
              text: `[Agent message from ${mail.from}]\n${mail.content}`,
            });
            logger.info('mailbox message injected', {
              threadId,
              turnId,
              messageId: mail.id,
              from: mail.from,
            });
          }
        }

        // Fold in any mid-turn user steering before this model step.
        for (const steerText of steering?.drain() ?? []) {
          await pushItem({
            type: 'user_message',
            id: this.deps.ids.next('item'),
            text: steerText,
          });
          logger.info('steering injected', { threadId, turnId });
        }

        const appendedMessages = itemsToMessages(items.slice(workingItemCursor));
        workingMessages = workingMessages
          ? [...workingMessages, ...appendedMessages]
          : appendedMessages;
        workingItemCursor = items.length;
        let reqMessages = workingMessages;
        // Compact long history into a summary (only when a summarizer is wired).
        // A summarizer failure must not break the turn — degrade to uncompacted.
        if (this.deps.summarizer && shouldCompact(reqMessages, compaction)) {
          try {
            const compacted = await compactMessages(reqMessages, this.deps.summarizer, compaction);
            reqMessages = compacted.messages;
            workingMessages = compacted.messages;
            workingItemCursor = items.length;
            if (compacted.marker) {
              compactionHistory.record(compacted.marker);
              logger.info('history compacted', {
                threadId,
                turnId,
                trigger: compacted.marker.trigger,
                messages: reqMessages.length,
                tokensBefore: compacted.marker.tokensBefore,
                tokensAfter: compacted.marker.tokensAfter,
                tokensSaved: compacted.marker.tokensSaved,
                summaryDigest: compacted.marker.summaryDigest,
                compactionCount: compactionHistory.count(),
              });
            }
          } catch (error) {
            logger.warn('compaction failed, continuing uncompacted', {
              threadId,
              turnId,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        }
        // Bound cumulative tool-result context: recent results kept (capped),
        // older ones collapsed to digests.
        reqMessages = applyHistoryHygiene(reqMessages, this.deps.historyHygiene);
        const isFinalizationStep =
          recoveringAnswer || (synthesisReserveSteps > 0 && step >= finalizationStartsAt);
        const capProfile = resolveModelCapabilityProfile({
          wireFormat: this.deps.wireFormat,
          declared: this.deps.declaredCapabilities,
          runtimeFeedback: { repairCount, malformedErrorCount },
        });
        const adaptedSignature = `${capProfile.wireFormat}|${capProfile.toolCallingTier}|${capProfile.maxRecommendedTools}|${capProfile.supportsParallelToolCalls}`;
        if (
          capProfile.adaptedByRuntimeFeedback &&
          (repairCount > 0 || malformedErrorCount > 0) &&
          adaptedSignature !== lastAdaptedProfileSignature
        ) {
          lastAdaptedProfileSignature = adaptedSignature;
          emit({
            type: 'harness.profile.adapted',
            wireFormat: capProfile.wireFormat,
            toolCallingTier: capProfile.toolCallingTier,
            maxRecommendedTools: capProfile.maxRecommendedTools,
            supportsParallelToolCalls: capProfile.supportsParallelToolCalls,
            repairCount,
            malformedErrorCount,
          });
        }
        let stepTools = tools;
        if (
          !isFinalizationStep &&
          this.deps.progressiveToolSelection !== false &&
          tools.length > capProfile.maxRecommendedTools
        ) {
          const selection = await selectProgressiveToolsWithJudge({
            allTools: tools,
            profile: capProfile,
            userMessage: request.userMessage,
            pinnedToolNames: [...usedToolNames],
            judge: this.systemOneJudge,
          });
          stepTools = selection.selectedTools;
          logger.debug('progressive tool selection applied', {
            threadId,
            turnId,
            step,
            selected: selection.selectedTools.length,
            dropped: selection.droppedToolNames.length,
            estimatedSchemaTokensSaved: selection.estimatedSchemaTokensSaved,
            adaptedByRuntimeFeedback: capProfile.adaptedByRuntimeFeedback,
          });
        }
        const modelRequest: CoreModelRequest = {
          systemPrompt: isFinalizationStep
            ? `${effectiveSystemPrompt}\n\n${FINALIZATION_BUDGET_INSTRUCTION}`
            : effectiveSystemPrompt,
          messages: reqMessages,
          tools: isFinalizationStep ? [] : stepTools,
          ...(recoveringAnswer && { preferShortReasoning: true as const }),
          ...(retryRoute !== undefined && { retryRoute }),
          signal,
        };
        retryRoute = undefined;

        inflight.beginModel();
        const modelCallId = this.deps.ids.next('model-call');
        emit({ type: 'model_call.started', modelCallId, attempt: step });
        let assistantText = '';
        let assistantReasoning = '';
        let reasoningStarted = false;
        const pendingCalls: Array<{
          toolCallId: string;
          toolName: string;
          input: Record<string, unknown>;
        }> = [];
        let modelStop: string | undefined;
        let modelError: string | undefined;
        let invalidToolBatch = false;
        let incomplete = false;
        let reasoningLoop = false;
        let retryAnswer = false;
        let rejectedContext = false;
        let reportedReasoning = false;
        let responseRoute: number | undefined;

        let modelCallOutcome: 'success' | 'error' | 'aborted' = 'error';
        try {
          for await (const chunk of this.deps.model.stream(modelRequest)) {
            if (chunk.type === 'text_delta') {
              assistantText += chunk.text;
              if (!isFinalizationStep) emit({ type: 'assistant.delta', text: chunk.text });
            } else if (chunk.type === 'reasoning_delta') {
              if (!reasoningStarted && chunk.text) {
                reasoningStarted = true;
                if (!isFinalizationStep) emit({ type: 'assistant.reasoning.start' });
              }
              assistantReasoning += chunk.text;
              if (chunk.text && !isFinalizationStep) {
                emit({ type: 'assistant.reasoning.delta', text: chunk.text });
              }
            } else if (chunk.type === 'tool_call') {
              // Only complete argument objects can participate in a batch.
              const repaired = repairToolInputWithSchema(
                chunk.input,
                toolSchemaMap.get(chunk.toolName)
              );
              if (
                !repaired.input ||
                !chunk.toolName.trim() ||
                modelStop !== undefined ||
                !chunk.toolCallId.trim() ||
                pendingCalls.some((call) => call.toolCallId === chunk.toolCallId) ||
                (!isFinalizationStep && !stepTools.some((tool) => tool.name === chunk.toolName))
              ) {
                invalidToolBatch = true;
                malformedErrorCount += 1;
                continue;
              }
              if (repaired.repaired) {
                repairCount += 1;
                logger.debug('tool call input repaired', {
                  threadId,
                  turnId,
                  toolName: chunk.toolName,
                  fixes: repaired.fixes,
                });
              }
              usedToolNames.add(chunk.toolName);
              pendingCalls.push({
                toolCallId: chunk.toolCallId,
                toolName: chunk.toolName,
                input: repaired.input,
              });
            } else if (chunk.type === 'usage') {
              reportedReasoning ||= (chunk.reasoningTokens ?? 0) > 0;
              usage.add({
                inputTokens: chunk.inputTokens,
                totalPromptTokens: chunk.totalPromptTokens,
                outputTokens: chunk.outputTokens,
                cacheReadTokens: chunk.cacheReadTokens,
                cacheWriteTokens: chunk.cacheWriteTokens,
              });
              emit({
                type: 'usage',
                inputTokens: chunk.inputTokens,
                outputTokens: chunk.outputTokens,
                cacheReadTokens: chunk.cacheReadTokens,
                cacheWriteTokens: chunk.cacheWriteTokens,
              });
            } else {
              if (modelStop !== undefined) {
                invalidToolBatch = true;
                continue;
              }
              modelStop = chunk.stopReason;
              modelError = chunk.error;
              incomplete = !!chunk.incomplete;
              reasoningLoop = !!chunk.reasoningLoop;
              rejectedContext = !!chunk.contextOverflow;
              responseRoute = chunk.retryRoute;
            }
          }
          // Nothing is executable until the full stream has committed a tool
          // stop. Discard the entire batch before saving any visible text.
          if (signal?.aborted) modelStop = 'aborted';
          if (modelStop === undefined) {
            incomplete = true;
            modelStop = assistantText.trim() ? 'stop' : 'error';
            if (modelStop === 'error') modelError = 'Model stream ended without a final response.';
          }
          // An invalid or already started tool batch cannot be recovered by
          // reissuing the same step, even if the server calls it an overflow.
          rejectedContext &&=
            modelStop === 'error' &&
            !assistantText &&
            !assistantReasoning &&
            !reportedReasoning &&
            !pendingCalls.length &&
            !invalidToolBatch &&
            !incomplete;
          // A blank response after reasoning is recoverable exactly once within
          // the existing step budget. Never replay unfinished tools or a visible
          // prefix. Use the prior history, not the discarded scratchpad.
          if (
            !assistantText.trim() &&
            !pendingCalls.length &&
            !invalidToolBatch &&
            (modelStop === 'stop' ||
              modelStop === 'max_tokens' ||
              (modelStop === 'error' && reasoningLoop))
          ) {
            retryAnswer =
              !incomplete &&
              !recoveringAnswer &&
              step < maxSteps &&
              (reasoningLoop ||
                (!modelError &&
                  (reportedReasoning ||
                    !!assistantReasoning.trim() ||
                    modelStop === 'max_tokens')));
            if (!retryAnswer && modelStop === 'stop') {
              modelStop = 'error';
              modelError ??= 'Model returned no final answer.';
            }
          }
          if (modelStop === 'tool_calls' && !pendingCalls.length) invalidToolBatch = true;
          if (modelStop !== 'tool_calls' || invalidToolBatch || modelError || incomplete) {
            if (
              (invalidToolBatch || pendingCalls.length > 0 || modelStop === 'tool_calls') &&
              modelStop !== 'error' &&
              modelStop !== 'aborted' &&
              modelStop !== 'max_tokens'
            ) {
              modelStop = 'error';
              modelError ??= 'Model returned an incomplete tool call batch.';
            }
            pendingCalls.length = 0;
          }
          modelCallOutcome =
            modelStop === 'aborted' ? 'aborted' : modelStop === 'error' ? 'error' : 'success';
        } catch (error) {
          // A provider may throw after publishing text, e.g. on an invalid
          // tool name. The terminal turn still owns that visible prefix.
          if (!isFinalizationStep && assistantText) finalText = assistantText;
          throw error;
        } finally {
          if (signal?.aborted && modelCallOutcome === 'error') modelCallOutcome = 'aborted';
          inflight.endModel();
          emit({
            type: 'model_call.completed',
            modelCallId,
            attempt: step,
            outcome: modelCallOutcome,
          });
        }

        if (assistantReasoning && !isFinalizationStep) {
          emit({ type: 'assistant.reasoning.complete', text: assistantReasoning });
        }

        if (rejectedContext && !reducedContext && !recoveringAnswer && step < maxSteps) {
          const reduced = reduceRejectedHistory(reqMessages);
          if (reduced) {
            workingMessages = reduced;
            reducedContext = true;
            retryRoute = responseRoute;
            logger.info('reduced history after provider input rejection', {
              threadId,
              turnId,
              step,
            });
            continue;
          }
        }
        if (retryAnswer) {
          recoveringAnswer = true;
          retryRoute = responseRoute;
          continue;
        }
        if (!pendingCalls.length && !assistantText.trim()) {
          assistantText = '';
          assistantReasoning = '';
        }
        const rejectedFinalizationProtocol =
          isFinalizationStep && looksLikeToolProtocolText(assistantText);
        if (isFinalizationStep && !rejectedFinalizationProtocol) {
          if (assistantReasoning) {
            emit({ type: 'assistant.reasoning.start' });
            emit({ type: 'assistant.reasoning.delta', text: assistantReasoning });
            emit({ type: 'assistant.reasoning.complete', text: assistantReasoning });
          }
          if (assistantText) emit({ type: 'assistant.delta', text: assistantText });
        }
        if (assistantText || assistantReasoning) {
          const itemId =
            pendingCalls.length === 0 && request.assistantMessageId
              ? request.assistantMessageId
              : this.deps.ids.next('item');
          await pushItem(
            {
              type: 'assistant_text',
              id: itemId,
              text: assistantText,
              reasoning: assistantReasoning || undefined,
            },
            // The bridge applies the final response policy and owns persistence
            // for the caller-supplied canonical assistant ID. Keeping the raw
            // model text in memory lets this turn continue without racing a
            // conflicting database write.
            pendingCalls.length === 0 &&
              !rejectedFinalizationProtocol &&
              itemId !== request.assistantMessageId
          );
          if (!rejectedFinalizationProtocol && pendingCalls.length === 0) {
            assistantMessageId = itemId;
          }
          if (assistantText && !rejectedFinalizationProtocol) {
            emit({ type: 'assistant.complete', text: assistantText });
            if (pendingCalls.length === 0) finalText = assistantText;
          }
        }

        if (modelStop === 'error') {
          const message = modelError ?? 'Model error';
          terminalError = message;
          await pushItem({ type: 'error', id: this.deps.ids.next('item'), message });
          emit({ type: 'error', message });
          stopReason = 'error';
          break;
        }

        if (modelStop === 'max_tokens' || modelStop === 'aborted') {
          stopReason = modelStop;
          break;
        }

        if (rejectedFinalizationProtocol) {
          logger.warn('tool protocol text rejected in finalization budget', {
            threadId,
            turnId,
            step,
          });
          if (!recoveringAnswer && finalizationProtocolRetries < 1 && step < maxSteps) {
            finalizationProtocolRetries += 1;
            await pushItem(
              {
                type: 'user_message',
                id: this.deps.ids.next('item'),
                text: 'The previous finalization output was rejected because it contained tool-call protocol. Do not request or describe another tool. Return the final answer now as plain natural language using only the evidence already present.',
              },
              false
            );
            continue;
          }
          stopReason = 'max_steps';
          break;
        }

        if (pendingCalls.length === 0) {
          incompleteAnswer = incomplete;
          stopReason = 'stop';
          break;
        }

        if (isFinalizationStep) {
          logger.warn('tool call suppressed in finalization budget', {
            threadId,
            turnId,
            pendingCalls: pendingCalls.length,
          });
          stopReason = 'max_steps';
          break;
        }

        // Execute consecutive read-only tool calls concurrently (RW-Lock batching)
        // while keeping write/mutation tools as strict serial barriers, and persist
        // all tool_call / tool_result records in exact original call order.
        const maxToolConcurrency = capProfile.supportsParallelToolCalls
          ? (this.deps.maxToolConcurrency ?? DEFAULT_MAX_TOOL_CONCURRENCY)
          : 1;
        const batches = partitionToolCallsIntoBatches(pendingCalls);
        // Zero-latency pre-flight risk tag; advisory only, never blocks execution.
        const classifyBatchRisk = async (
          calls: typeof pendingCalls
        ): Promise<'read_only' | 'mutating' | undefined> => {
          try {
            const judgment = await this.systemOneJudge.noul(
              calls.map((call) => `${call.toolName} ${JSON.stringify(call.input)}`).join('\n'),
              'Is this tool call batch read-only and low risk (no file mutation, no external side effects)?',
              { timeoutMs: 150 }
            );
            return judgment.answer ? 'read_only' : 'mutating';
          } catch {
            return undefined;
          }
        };

        const executeSingleToolCall = async (call: (typeof pendingCalls)[number]) => {
          let output: string;
          let isError: boolean | undefined;
          let images: Extract<TurnItem, { type: 'tool_result' }>['images'];
          let metadata: ToolHostResult['metadata'];
          const hookDecision = hooks
            ? await hooks.beforeTool({ toolName: call.toolName, input: call.input }, hookCtx)
            : {};
          signal?.throwIfAborted();
          if (hookDecision.block) {
            output = `[hook] Tool "${call.toolName}" was blocked${hookDecision.reason ? `: ${hookDecision.reason}` : ''}.`;
            isError = true;
            logger.warn('tool blocked by hook', { threadId, turnId, toolName: call.toolName });
          } else {
            const storm = breaker.inspect(call.toolName, call.input);
            if (storm.tripped) {
              stormSuppressions += 1;
              output =
                `[storm-breaker] The identical call to "${call.toolName}" was issued ` +
                `${storm.count} times in a short window and was suppressed to prevent a ` +
                `runaway loop. Change your approach or stop.`;
              isError = true;
              logger.warn('tool storm suppressed', {
                threadId,
                turnId,
                toolName: call.toolName,
                repeats: storm.count,
                suppressions: stormSuppressions,
              });
            } else {
              try {
                const result = await this.deps.toolHost.execute(
                  { toolCallId: call.toolCallId, toolName: call.toolName, input: call.input },
                  {
                    ...baseToolContext,
                    iteration: step,
                    toolCallId: call.toolCallId,
                  }
                );
                // Tool output can echo credentials (env dumps, auth headers, CLIs);
                // scrub before it enters session history or the next model turn.
                output = redactSecrets(result.output);
                isError = result.isError;
                images = result.images;
                metadata = result.metadata;
              } catch (error) {
                output = redactSecrets(
                  `Tool execution error: ${error instanceof Error ? error.message : String(error)}`
                );
                isError = true;
              }
              logger.debug('tool executed', {
                threadId,
                turnId,
                toolName: call.toolName,
                isError: Boolean(isError),
              });
            }
          }

          if (hooks) {
            const appended = await hooks.afterTool(
              { toolName: call.toolName, input: call.input, output, isError },
              hookCtx
            );
            if (appended) output = `${output}\n\n${appended}`;
          }

          return { call, output, isError, images, metadata };
        };

        for (const batch of batches) {
          const batchRisk = await classifyBatchRisk(batch.calls);
          signal?.throwIfAborted();
          for (const call of batch.calls) {
            await pushItem({
              type: 'tool_call',
              id: this.deps.ids.next('item'),
              toolCallId: call.toolCallId,
              toolName: call.toolName,
              input: call.input,
            });
            emit({
              type: 'tool_call.started',
              toolCallId: call.toolCallId,
              toolName: call.toolName,
              input: call.input,
            });
            inflight.beginTool(call.toolCallId, call.toolName);
          }

          const batchConcurrency = batch.mode === 'parallel' ? maxToolConcurrency : 1;
          const settled = await mapWithBoundedConcurrency(
            batch.calls,
            batchConcurrency,
            executeSingleToolCall
          );

          for (const { call, output, isError, images, metadata } of settled) {
            await pushItem({
              type: 'tool_result',
              id: this.deps.ids.next('item'),
              toolCallId: call.toolCallId,
              toolName: call.toolName,
              output,
              isError,
              images,
            });
            emit({
              type: 'tool_call.finished',
              toolCallId: call.toolCallId,
              toolName: call.toolName,
              output,
              isError,
              ...(metadata || batchRisk
                ? {
                    metadata: {
                      ...metadata,
                      ...(batchRisk ? { systemOneRisk: batchRisk } : {}),
                    },
                  }
                : {}),
            });
            inflight.endTool(call.toolCallId);
          }
        }

        if (stormSuppressions >= maxStormSuppressions) {
          logger.warn('turn force-stopped by storm breaker', {
            threadId,
            turnId,
            suppressions: stormSuppressions,
          });
          stopReason = 'tool_storm';
          break;
        }

        if (step === maxSteps) {
          stopReason = 'max_steps';
          break;
        }
      }

      const status: TurnResult['status'] =
        stopReason === 'stop' ? 'completed' : stopReason === 'aborted' ? 'aborted' : 'failed';
      const usageTotals = usage.totals();
      logger.info('native turn complete', {
        threadId,
        turnId,
        status,
        stopReason,
        stormTrips: breaker.tripCount,
        inputTokens: usageTotals.inputTokens,
        outputTokens: usageTotals.outputTokens,
        cacheReadTokens: usageTotals.cacheReadTokens,
        cacheWriteTokens: usageTotals.cacheWriteTokens,
      });
      await finalizeTurn(stopReason);
      return {
        turnId,
        status,
        text: finalText,
        stopReason,
        ...(terminalError ? { error: terminalError } : {}),
        ...(incompleteAnswer && { incomplete: true as const }),
        usage: usageTotals,
        assistantMessageId,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const terminalReason: StopReason = signal?.aborted ? 'aborted' : 'error';
      await finalizeTurn(terminalReason, terminalReason === 'error' ? message : undefined);
      return {
        turnId,
        status: terminalReason === 'aborted' ? 'aborted' : 'failed',
        text: finalText,
        stopReason: terminalReason,
        ...(terminalReason === 'error' ? { error: message } : {}),
        usage: usage.totals(),
        assistantMessageId,
      };
    }
  }
}

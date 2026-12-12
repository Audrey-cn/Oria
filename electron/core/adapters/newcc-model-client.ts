import { readOriaEnv } from '../../shared/oria-env';
import type {
  ModelClient,
  CoreModelRequest,
  CoreModelMessage,
  ModelStreamChunk,
  ModelStopReason,
  ModelProviderRequest,
  ModelProviderMessage,
  ModelProviderMessagePart,
  ModelProviderFinishReason,
  ModelProviderUsage,
} from '@oria/agent-core';
import type { RuntimeModelConfig } from '../../modules/model-settings/types';
import { createHash, randomUUID } from 'node:crypto';
import { llmDebugRecorder } from '../llm-debug';
import { cacheTelemetry } from '../cache-telemetry';
import { coerceToolArgsText } from '@oria/agent-core';

const NEWCC_ANTHROPIC_PROVIDERS = new Set(['anthropic', 'anthropic-compatible', 'claude']);
const PROVIDER_TOOL_NAME_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const PROJECTED_TOOL_NAME_PREFIX = 'newccw_';
type TransportModel = ReturnType<
  typeof import('../../modules/agent-bridge/newcc-model').createNewCcAgentModel
>;

interface ToolAccumulator {
  internalId: string;
  name?: string;
  text: string;
  initialInput?: unknown;
}

interface ToolNameProjection {
  toWire(logicalName: string): string;
  toLogical(wireName: string): string;
  appendWireName(previous: string | undefined, delta: string): string;
}

function projectToolName(logicalName: string): string {
  if (!logicalName) throw new Error('Model tool name must not be empty.');
  if (
    PROVIDER_TOOL_NAME_PATTERN.test(logicalName) &&
    !logicalName.startsWith(PROJECTED_TOOL_NAME_PREFIX)
  ) {
    return logicalName;
  }
  const stem =
    logicalName
      .replace(/[^A-Za-z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 24) || 'tool';
  const digest = createHash('sha256').update(logicalName, 'utf8').digest('hex').slice(0, 16);
  return `${PROJECTED_TOOL_NAME_PREFIX}${stem}_${digest}`;
}

function createToolNameProjection(request: CoreModelRequest): ToolNameProjection {
  const definedNames = request.tools.map((tool) => tool.name);
  if (new Set(definedNames).size !== definedNames.length) {
    throw new Error('Model tool definitions contain duplicate logical names.');
  }

  const logicalNames = new Set(definedNames);
  for (const message of request.messages) {
    for (const call of message.toolCalls ?? []) logicalNames.add(call.toolName);
    for (const result of message.toolResults ?? []) logicalNames.add(result.toolName);
  }

  const logicalToWire = new Map<string, string>();
  const allWireToLogical = new Map<string, string>();
  const currentWireToLogical = new Map<string, string>();
  const currentLogicalNames = new Set(definedNames);
  for (const logicalName of logicalNames) {
    const wireName = projectToolName(logicalName);
    const existing = allWireToLogical.get(wireName);
    if (existing && existing !== logicalName) {
      throw new Error(
        `Model tool-name projection collision between "${existing}" and "${logicalName}".`
      );
    }
    logicalToWire.set(logicalName, wireName);
    allWireToLogical.set(wireName, logicalName);
    if (currentLogicalNames.has(logicalName)) currentWireToLogical.set(wireName, logicalName);
  }
  const currentWireNames = [...currentWireToLogical.keys()];

  return {
    toWire(logicalName) {
      const wireName = logicalToWire.get(logicalName);
      if (!wireName) throw new Error(`Unknown logical model tool name: ${logicalName}`);
      return wireName;
    },
    toLogical(wireName) {
      const logicalName = currentWireToLogical.get(wireName);
      if (!logicalName) throw new Error(`Model returned an unknown tool name: ${wireName}`);
      return logicalName;
    },
    appendWireName(previous, delta) {
      if (!previous) {
        if (currentWireNames.some((name) => name.startsWith(delta))) return delta;
        throw new Error(`Model returned an unknown tool-name prefix: ${delta}`);
      }
      if (delta === previous) return previous;
      if (currentWireToLogical.has(previous)) {
        throw new Error(`Model cannot change a resolved tool name from ${previous} to ${delta}.`);
      }
      const candidates = [previous + delta, delta]
        .filter((candidate, index, all) => all.indexOf(candidate) === index)
        .filter((candidate) => currentWireNames.some((name) => name.startsWith(candidate)))
        .sort((left, right) => right.length - left.length);
      if (candidates.length === 0) {
        throw new Error(`Model returned an invalid tool-name continuation: ${delta}`);
      }
      if (candidates[1]?.length === candidates[0].length) {
        throw new Error(`Model returned an ambiguous tool-name continuation: ${delta}`);
      }
      return candidates[0];
    },
  };
}

/**
 * ModelClient adapter — bridges the core's provider-agnostic ModelClient port to
 * New CC's owned multi-vendor transport (`createNewCcAgentModel`). Resolves the
 * provider's wire format (anthropic | openai-compatible) from the provider
 * catalog and dispatches accordingly, so the core stays vendor-neutral.
 * Accumulates `tool-call-delta` fragments into whole tool calls.
 */
export class NewCcModelClient implements ModelClient {
  private readonly configs: Array<RuntimeModelConfig | undefined>;
  private readonly models: Array<Promise<TransportModel>> = [];

  constructor(runtimeModelConfig?: RuntimeModelConfig, fallbackConfigs: RuntimeModelConfig[] = []) {
    this.configs = [runtimeModelConfig, ...fallbackConfigs];
  }

  private ensureModel(index: number): Promise<TransportModel> {
    return (this.models[index] ??= this.buildModel(this.configs[index]));
  }

  private async buildModel(runtimeModelConfig?: RuntimeModelConfig): Promise<TransportModel> {
    const transport = readOriaEnv('MODEL_TRANSPORT')?.trim().toLowerCase();
    if (transport && transport !== 'oria' && transport !== 'newcc') {
      throw new Error('Unsupported Oria model transport. Set ORIA_MODEL_TRANSPORT=oria.');
    }
    const {
      createNewCcAgentModel,
      normalizeWireModelId,
      resolveToolMode,
      toolModeOverrideFromEnv,
    } = await import('../../modules/agent-bridge/newcc-model');
    const { getProvider } = await import('../../modules/provider-catalog');
    const config = runtimeModelConfig ?? {
      providerId: 'anthropic',
      modelId: 'claude-opus-4-8',
    };
    const spec = getProvider(config.providerId);
    const isAnthropic =
      spec?.wireFormat === 'anthropic' || NEWCC_ANTHROPIC_PROVIDERS.has(config.providerId);
    const wireModelId = normalizeWireModelId(config.modelId);
    return createNewCcAgentModel(
      {
        providerId: config.providerId,
        modelId: wireModelId,
        apiKey: config.apiKey,
        baseUrl: config.baseUrl || spec?.baseUrl,
        chatCompletionPath: config.chatCompletionPath,
        temperature: config.temperature,
        maxTokens: config.maxTokens,
        preferMaxCompletionTokens: config.modelCapabilities?.maxCompletionTokens,
        wireFormat: isAnthropic ? 'anthropic' : 'openai',
        headers: config.headers,
        toolMode: resolveToolMode({
          providerId: config.providerId,
          modelId: wireModelId,
          override: toolModeOverrideFromEnv(readOriaEnv('MODEL_TOOL_MODE')),
          capabilityNativeTools: config.modelCapabilities?.nativeToolCalling,
        }),
      },
      {}
    );
  }

  async *stream(request: CoreModelRequest): AsyncIterable<ModelStreamChunk> {
    const toolNames = createToolNameProjection(request);
    const modelRequest: ModelProviderRequest = {
      systemPrompt: request.systemPrompt,
      ...(request.preferShortReasoning && { options: { preferShortReasoning: true } }),
      messages: coreMessagesToProviderMessages(request.messages, toolNames.toWire),
      tools: request.tools.map((tool) => ({
        name: toolNames.toWire(tool.name),
        description: tool.description,
        inputSchema: tool.inputSchema,
      })),
      signal: request.signal,
    };

    // A recovery request belongs to the exact provider that emitted the signal.
    // Do not re-probe failed primaries or send the reduced history to a new route.
    const route = request.retryRoute;
    if (
      route !== undefined &&
      (!Number.isInteger(route) || route < 0 || route >= this.configs.length)
    ) {
      yield { type: 'completed', stopReason: 'error', error: 'Unknown model recovery route.' };
      return;
    }
    for (const [index, config] of this.configs.entries()) {
      if (route !== undefined && route !== index) continue;
      const model = await this.ensureModel(index);
      if (request.signal?.aborted) {
        yield { type: 'completed', stopReason: 'aborted' };
        return;
      }
      const canFailOver = route === undefined && index + 1 < this.configs.length;
      const shouldFailOver = yield* this.streamModel(
        model,
        modelRequest,
        toolNames,
        config?.modelId,
        canFailOver,
        index
      );
      if (!shouldFailOver) return;
    }
  }

  private async *streamModel(
    model: TransportModel,
    request: ModelProviderRequest,
    toolNames: ToolNameProjection,
    modelId: string | undefined,
    canFailOver: boolean,
    routeIndex: number
  ): AsyncGenerator<ModelStreamChunk, boolean> {
    const debugId = llmDebugRecorder.record({
      model: modelId,
      systemPrompt: request.systemPrompt,
      messageCount: request.messages.length,
      toolCount: request.tools.length,
    });
    let responseText = '';
    let inputTokens: number | undefined;
    let outputTokens: number | undefined;
    const internalToolCallIdPrefix = `call_${randomUUID()}`;

    // Accumulate fragmented tool-call deltas, keyed by index/id, flush at finish.
    const toolAcc = new Map<string, ToolAccumulator>();
    const pendingUsage: ModelProviderUsage[] = [];
    let nextInternalToolCallIndex = 0;
    let sawFinish = false;
    let sawDelta = false;

    try {
      for await (const event of model.stream(request)) {
        const shouldFailOver =
          canFailOver &&
          !sawDelta &&
          !sawFinish &&
          event.type === 'finish' &&
          event.retryable &&
          !request.signal?.aborted;
        if (shouldFailOver) {
          llmDebugRecorder.complete(debugId, {
            text: responseText,
            stopReason: 'error',
            inputTokens,
            outputTokens,
            error: event.error,
          });
          return true;
        }
        if (event.type === 'usage') {
          inputTokens = event.usage.inputTokens;
          outputTokens = event.usage.outputTokens;
          if (canFailOver && !sawDelta && !sawFinish) pendingUsage.push(event.usage);
          else yield recordUsage(event.usage);
          continue;
        }
        for (const usage of pendingUsage.splice(0)) yield recordUsage(usage);
        if (event.type !== 'finish') sawDelta = true;
        if (event.type === 'text-delta') {
          if (event.text) {
            responseText += event.text;
            yield { type: 'text_delta', text: event.text };
          }
        } else if (event.type === 'reasoning-delta') {
          if (event.text) yield { type: 'reasoning_delta', text: event.text };
        } else if (event.type === 'tool-call-delta') {
          const key = String(event.index ?? event.toolCallId ?? toolAcc.size);
          // Provider ids are response-local correlation keys, not process-global
          // approval identities. Allocate the host id once per accumulator so
          // fragmented deltas stay linked without colliding across requests.
          const acc: ToolAccumulator = toolAcc.get(key) ?? {
            internalId: `${internalToolCallIdPrefix}_${nextInternalToolCallIndex++}`,
            text: '',
          };
          if (event.toolName) acc.name = toolNames.appendWireName(acc.name, event.toolName);
          if (typeof event.inputText === 'string') acc.text += event.inputText;
          // Anthropic starts with an input object (often {}) before streaming
          // the actual arguments. Never prepend that placeholder to the JSON.
          if (event.input !== undefined) acc.initialInput = event.input;
          toolAcc.set(key, acc);
        } else if (event.type === 'finish') {
          sawFinish = true;
          let stopReason: ModelStopReason = request.signal?.aborted
            ? 'aborted'
            : mapFinishReason(event.reason);
          let error = event.error;
          const toolCalls =
            stopReason === 'tool_calls' && !error
              ? takeToolCalls(toolAcc, toolNames.toLogical)
              : [];
          if (stopReason === 'tool_calls' && !toolCalls?.length) {
            stopReason = 'error';
            error ??= 'Model returned an incomplete tool call batch.';
          }
          llmDebugRecorder.complete(debugId, {
            text: responseText,
            stopReason,
            inputTokens,
            outputTokens,
            error,
          });
          if (toolCalls) yield* toolCalls;
          const incomplete =
            event.inferredStop || (toolAcc.size > 0 && stopReason !== 'tool_calls');
          yield {
            type: 'completed',
            stopReason,
            error,
            ...(incomplete && { incomplete: true as const }),
            ...(event.reasoningLoop && { reasoningLoop: true as const }),
            ...(event.contextOverflow && !sawDelta && { contextOverflow: true as const }),
            ...(this.configs.length > 1 && !responseText.trim() && { retryRoute: routeIndex }),
          };
        }
      }
      if (!sawFinish) {
        for (const usage of pendingUsage) yield recordUsage(usage);
        const stopReason = request.signal?.aborted
          ? 'aborted'
          : toolAcc.size > 0
            ? 'error'
            : 'stop';
        const error =
          stopReason === 'error' ? 'Model stream ended before the tool call finish.' : undefined;
        llmDebugRecorder.complete(debugId, {
          text: responseText,
          stopReason,
          inputTokens,
          outputTokens,
          error,
        });
        yield { type: 'completed', stopReason, error, incomplete: true };
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      llmDebugRecorder.complete(debugId, {
        text: responseText,
        stopReason: 'error',
        inputTokens,
        outputTokens,
        error: message,
      });
      throw error;
    }
    return false;
  }
}

function recordUsage(usage: ModelProviderUsage): ModelStreamChunk {
  cacheTelemetry.record(usage);
  return {
    type: 'usage',
    inputTokens: usage.inputTokens,
    totalPromptTokens: usage.totalPromptTokens,
    outputTokens: usage.outputTokens,
    ...(usage.reasoningTokenCount && { reasoningTokens: usage.reasoningTokenCount }),
    cacheReadTokens: usage.cacheReadTokens,
    cacheWriteTokens: usage.cacheWriteTokens,
  };
}

function takeToolCalls(
  toolAcc: Map<string, ToolAccumulator>,
  toLogicalToolName: (wireName: string) => string
): ModelStreamChunk[] | undefined {
  const toolCalls: ModelStreamChunk[] = [];
  for (const acc of toolAcc.values()) {
    // Validate every member before publishing the first call.
    if (!acc.name) return undefined;
    const input = coerceToolArgsText(acc.text || JSON.stringify(acc.initialInput) || '');
    if (!input) return undefined;
    toolCalls.push({
      type: 'tool_call',
      toolCallId: acc.internalId,
      toolName: toLogicalToolName(acc.name),
      input,
    });
  }
  toolAcc.clear();
  return toolCalls;
}

function mapFinishReason(reason: ModelProviderFinishReason): ModelStopReason {
  switch (reason) {
    case 'tool-calls':
      return 'tool_calls';
    case 'max-tokens':
      return 'max_tokens';
    case 'aborted':
      return 'aborted';
    case 'error':
      return 'error';
    default:
      return 'stop';
  }
}

export function coreMessagesToProviderMessages(
  messages: readonly CoreModelMessage[],
  toWireToolName: (logicalName: string) => string = (name) => name
): ModelProviderMessage[] {
  return messages.map((message, index) => {
    const content: ModelProviderMessagePart[] = [];
    if (message.reasoning) content.push({ type: 'reasoning', text: message.reasoning });
    if (message.text) content.push({ type: 'text', text: message.text });
    for (const image of message.images ?? []) {
      content.push({
        type: 'image',
        image: image.image,
        mediaType: image.mediaType,
      });
    }
    for (const file of message.files ?? []) {
      content.push({
        type: 'file',
        data: file.data,
        mediaType: file.mediaType,
        filename: file.filename,
      });
    }
    for (const call of message.toolCalls ?? []) {
      content.push({
        type: 'tool-call',
        toolCallId: call.toolCallId,
        toolName: toWireToolName(call.toolName),
        input: call.input,
      });
    }
    for (const result of message.toolResults ?? []) {
      content.push({
        type: 'tool-result',
        toolCallId: result.toolCallId,
        toolName: toWireToolName(result.toolName),
        output: result.output,
        isError: result.isError,
        ...(result.images?.length
          ? { images: result.images.map((image) => ({ type: 'image' as const, ...image })) }
          : {}),
      });
    }
    return {
      id: `msg_${index}`,
      role: message.role,
      content,
      createdAt: Date.now(),
    };
  });
}

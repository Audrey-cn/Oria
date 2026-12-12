/**
 * model-capability-profile — 3-layer model-agnostic capability resolution.
 *
 * Instead of maintaining brittle model-name allowlists that break on every new
 * release, custom proxy, Ollama/vLLM endpoint, or router, capabilities are
 * resolved in three clean layers:
 *   1. API wire format baseline (`openai-chat-completions`, `openai-responses`,
 *      `anthropic-messages`, `google-gemini`, `unknown`)
 *   2. Explicit provider/catalog declared capabilities (`DeclaredModelCapabilities`)
 *   3. Runtime adaptive feedback (`RuntimeRepairFeedback` from H1 tool-call-repair):
 *      if any model struggles with tool-call formatting during a session, the
 *      harness automatically downshifts to `assisted` and trims tool budget.
 */

import { resolveModelContextProfile } from './model-context-profile';

export type ApiWireFormat =
  | 'openai-chat-completions'
  | 'openai-responses'
  | 'anthropic-messages'
  | 'google-gemini'
  | 'unknown';

export type ToolCallingReliabilityTier = 'strict' | 'standard' | 'assisted';

export interface DeclaredModelCapabilities {
  contextWindowTokens?: number;
  supportsVision?: boolean;
  supportsParallelToolCalls?: boolean;
  toolCallingTier?: ToolCallingReliabilityTier;
  preferredEditTool?: 'edit_file' | 'apply_patch';
  maxRecommendedTools?: number;
}

export interface RuntimeRepairFeedback {
  /** Number of tool-call-repair interventions triggered so far in this session. */
  repairCount: number;
  /** Number of tool calls that still failed due to malformed arguments. */
  malformedErrorCount?: number;
}

export interface ModelCapabilityProfile {
  wireFormat: ApiWireFormat;
  contextWindowTokens: number;
  compactAtMessages: number;
  compactAtTokens: number;
  supportsVision: boolean;
  supportsParallelToolCalls: boolean;
  toolCallingTier: ToolCallingReliabilityTier;
  preferredEditTool: 'edit_file' | 'apply_patch';
  maxRecommendedTools: number;
  adaptedByRuntimeFeedback: boolean;
}

interface WireFormatBaseline {
  contextWindowTokens: number;
  supportsVision: boolean;
  supportsParallelToolCalls: boolean;
  toolCallingTier: ToolCallingReliabilityTier;
  preferredEditTool: 'edit_file' | 'apply_patch';
  maxRecommendedTools: number;
}

const WIRE_FORMAT_BASELINES: Record<ApiWireFormat, WireFormatBaseline> = {
  'openai-responses': {
    contextWindowTokens: 128_000,
    supportsVision: true,
    supportsParallelToolCalls: true,
    toolCallingTier: 'strict',
    preferredEditTool: 'edit_file',
    maxRecommendedTools: 28,
  },
  'anthropic-messages': {
    contextWindowTokens: 200_000,
    supportsVision: true,
    supportsParallelToolCalls: true,
    toolCallingTier: 'strict',
    preferredEditTool: 'edit_file',
    maxRecommendedTools: 28,
  },
  'google-gemini': {
    contextWindowTokens: 1_000_000,
    supportsVision: true,
    supportsParallelToolCalls: true,
    toolCallingTier: 'strict',
    preferredEditTool: 'edit_file',
    maxRecommendedTools: 28,
  },
  'openai-chat-completions': {
    // Broadest compatibility tier (OpenRouter, vLLM, Ollama, LiteLLM, Volcengine Ark, proxies).
    // Defaults to conservative tool budget & edit_file unless provider explicitly declares higher.
    contextWindowTokens: 128_000,
    supportsVision: false,
    supportsParallelToolCalls: true,
    toolCallingTier: 'standard',
    preferredEditTool: 'edit_file',
    maxRecommendedTools: 18,
  },
  unknown: {
    contextWindowTokens: 32_000,
    supportsVision: false,
    supportsParallelToolCalls: false,
    toolCallingTier: 'assisted',
    preferredEditTool: 'edit_file',
    maxRecommendedTools: 16,
  },
};

const ASSISTED_TOOL_BUDGET_CAP = 16;
const RUNTIME_REPAIR_DOWNSHIFT_THRESHOLD = 2;

export function normalizeApiWireFormat(raw?: string): ApiWireFormat {
  const value = (raw ?? '').trim().toLowerCase();
  if (!value) return 'unknown';
  if (value === 'openai-responses' || value === 'responses') return 'openai-responses';
  if (
    value === 'openai-chat-completions' ||
    value === 'openai-compatible' ||
    value === 'openai' ||
    value === 'chat-completions'
  ) {
    return 'openai-chat-completions';
  }
  if (value === 'anthropic-messages' || value === 'anthropic') return 'anthropic-messages';
  if (value === 'google-gemini' || value === 'gemini' || value === 'google') return 'google-gemini';
  return 'unknown';
}

export function resolveModelCapabilityProfile(options: {
  wireFormat?: ApiWireFormat | string;
  declared?: DeclaredModelCapabilities;
  runtimeFeedback?: RuntimeRepairFeedback;
}): ModelCapabilityProfile {
  const wireFormat = normalizeApiWireFormat(options.wireFormat);
  const base = WIRE_FORMAT_BASELINES[wireFormat];
  const declared = options.declared;

  const contextWindowTokens =
    declared?.contextWindowTokens && declared.contextWindowTokens >= 1_024
      ? Math.floor(declared.contextWindowTokens)
      : base.contextWindowTokens;

  const ctx = resolveModelContextProfile(undefined, contextWindowTokens);

  let toolCallingTier: ToolCallingReliabilityTier =
    declared?.toolCallingTier ?? base.toolCallingTier;
  let preferredEditTool: 'edit_file' | 'apply_patch' =
    declared?.preferredEditTool ?? base.preferredEditTool;
  let maxRecommendedTools = Math.max(
    6,
    Math.floor(declared?.maxRecommendedTools ?? base.maxRecommendedTools)
  );
  let supportsParallelToolCalls =
    declared?.supportsParallelToolCalls ?? base.supportsParallelToolCalls;
  let adaptedByRuntimeFeedback = false;

  const repairCount = options.runtimeFeedback?.repairCount ?? 0;
  const malformedErrors = options.runtimeFeedback?.malformedErrorCount ?? 0;
  if (repairCount >= RUNTIME_REPAIR_DOWNSHIFT_THRESHOLD || malformedErrors >= 1) {
    toolCallingTier = 'assisted';
    preferredEditTool = 'edit_file';
    maxRecommendedTools = Math.min(maxRecommendedTools, ASSISTED_TOOL_BUDGET_CAP);
    if (malformedErrors >= 2) {
      supportsParallelToolCalls = false;
    }
    adaptedByRuntimeFeedback = true;
  }

  return {
    wireFormat,
    contextWindowTokens: ctx.contextWindowTokens,
    compactAtMessages: ctx.compactAtMessages,
    compactAtTokens: ctx.compactAtTokens,
    supportsVision: declared?.supportsVision ?? base.supportsVision,
    supportsParallelToolCalls,
    toolCallingTier,
    preferredEditTool,
    maxRecommendedTools,
    adaptedByRuntimeFeedback,
  };
}

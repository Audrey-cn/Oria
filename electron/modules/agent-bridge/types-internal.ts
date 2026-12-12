/**
 * Internal types for AgentBridgeService — not part of the public API.
 * Public types live in ./types.ts.
 */

import type {
  ModelContextSource,
  ModelPreferences,
  ProviderModelCapabilities,
} from '../model-settings';

// ── Config ────────────────────────────────────────────────────────────────

export interface AgentBridgeConfig {
  providerId: string;
  modelId: string;
  apiKey?: string;
  baseUrl?: string;
  chatCompletionPath?: string;
  temperature?: number;
  maxTokens?: number;
  contextWindowTokens?: number;
  contextWindowSource?: ModelContextSource;
  modelCapabilities?: ProviderModelCapabilities;
  headers?: Record<string, string>;
  modelOptions?: Record<string, unknown>;
}

/** Main-process-only permission identity for a scheduled Agent run. */
export interface AutomationPermissionOwner {
  projectId: string;
  automationId: string;
  runId: string;
}

// ── Agent runtime shape ────────────────────────────────────────────────────

export interface ChatCompletionResponseLike {
  choices?: Array<{
    message?: {
      content?: string | Array<{ type?: string; text?: string }>;
    };
    text?: string;
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
  };
}

export interface AgentLike {
  subscribe: (cb: (event: unknown) => void) => () => void;
  run: (message: string) => Promise<AgentRunResultLike>;
}

export interface AgentRunResultLike {
  text?: string;
  outputText?: string;
  finishReason?: string;
  stopReason?: string;
  metadata?: Record<string, unknown>;
  messages?: Array<{
    role?: string;
    content?: string | Array<{ type?: string; text?: string; thinking?: string }>;
  }>;
}

export type AgentConstructor = new (config: {
  providerId: string;
  modelId: string;
  apiKey?: string;
  baseUrl?: string;
  headers?: Record<string, string>;
  modelOptions?: Record<string, unknown>;
  tools: unknown[];
  requestToolApproval: (request: {
    sessionId?: string;
    toolName: string;
    input: unknown;
  }) => Promise<{ approved: boolean }>;
}) => AgentLike;

export interface AgentRuntimeModule {
  Agent: AgentConstructor;
}

// ── Agent event stream ─────────────────────────────────────────────────────

export type AgentEvent =
  | {
      type: 'content_start';
      contentType: 'text' | 'reasoning' | 'tool';
      text?: string;
      accumulated?: string;
      toolName?: string;
      input?: unknown;
    }
  | {
      type: 'content_end';
      contentType: 'text' | 'reasoning' | 'tool';
      text?: string;
      toolName?: string;
      output?: unknown;
      error?: string;
    }
  | { type: 'done'; text?: string }
  | { type: 'notice'; message?: string }
  | { type: 'error'; error?: Error | { message?: string } }
  | { type: 'assistant-text-delta'; text?: string }
  | { type: 'tool-started'; toolCall: { toolName: string; input: unknown } }
  | {
      type: 'tool-finished';
      toolCall: { toolName: string; input: unknown };
      message?: { content?: string };
    };

// ── Re-export preferences for convenience ──────────────────────────────────

export type { ModelPreferences, ProviderModelCapabilities };

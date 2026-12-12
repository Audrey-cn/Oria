import { describe, expect, it, vi } from 'vitest';

const captured = vi.hoisted(() => ({ deps: [] as Array<Record<string, unknown>> }));

vi.mock('@electron/core/adapters', () => ({
  SystemClock: class {},
  UuidIdGenerator: class {},
  InMemoryEventBus: class {},
  ToolRegistryHost: class {},
  DbSessionStore: class {},
  DbThreadStore: class {},
  DbGoalStore: class {},
  NewCcModelClient: class {},
  ModuleLogger: class {},
  ModelSummarizer: class {},
  SkillProviderAdapter: class {},
}));

vi.mock('@oria/agent-core', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    AgentLoop: class {
      constructor(deps: unknown) {
        captured.deps.push(deps as Record<string, unknown>);
      }
    },
  };
});

import {
  createNativeCore,
  deriveDeclaredCapabilities,
  resolveApiWireFormat,
} from '@electron/core/composition/create-native-core';

describe('createNativeCore model-agnostic capability wiring', () => {
  it('passes resolved wireFormat and declared capabilities to AgentLoop', () => {
    createNativeCore({
      runtimeModelConfig: {
        providerId: 'anthropic',
        modelId: 'any-model',
        contextWindowTokens: 200_000,
        contextWindowSource: 'provider-metadata',
        modelCapabilities: { nativeToolCalling: true },
      },
    });

    expect(captured.deps.at(-1)).toMatchObject({
      wireFormat: 'anthropic-messages',
      declaredCapabilities: {
        contextWindowTokens: 200_000,
        toolCallingTier: 'strict',
      },
    });
  });

  it('infers custom gateway wire formats from the endpoint path, not the model name', () => {
    expect(
      resolveApiWireFormat({
        providerId: 'custom-gateway',
        modelId: 'anything',
        chatCompletionPath: '/v1/responses',
      })
    ).toBe('openai-responses');
    expect(
      resolveApiWireFormat({
        providerId: 'custom-gateway',
        modelId: 'anything',
        chatCompletionPath: '/v1/messages',
      })
    ).toBe('anthropic-messages');
    expect(
      resolveApiWireFormat({
        providerId: 'custom-gateway',
        modelId: 'anything',
        baseUrl: 'https://example.test/v1beta/models/foo:generateContent',
      })
    ).toBe('google-gemini');
    expect(
      resolveApiWireFormat({
        providerId: 'custom-gateway',
        modelId: 'anything',
        chatCompletionPath: '/v1/chat/completions',
      })
    ).toBe('openai-chat-completions');
  });

  it('downshifts declared capabilities when the model config disables native tool calling', () => {
    expect(
      deriveDeclaredCapabilities({
        providerId: 'custom-gateway',
        modelId: 'anything',
        contextWindowTokens: 64_000,
        contextWindowSource: 'manual-override',
        modelCapabilities: { nativeToolCalling: false },
      })
    ).toEqual({
      contextWindowTokens: 64_000,
      toolCallingTier: 'assisted',
      supportsParallelToolCalls: false,
    });
  });

  it('ignores fallback context windows so the wire-format baseline applies', () => {
    expect(
      deriveDeclaredCapabilities({
        providerId: 'custom-gateway',
        modelId: 'anything',
        contextWindowTokens: 32_000,
        contextWindowSource: 'fallback',
      })
    ).toEqual({});
  });
});

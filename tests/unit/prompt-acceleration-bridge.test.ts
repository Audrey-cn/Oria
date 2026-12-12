import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import {
  createUnavailableRunOrchestratorPorts,
  RunOrchestrator,
} from '@electron/modules/agent-bridge/run-orchestrator';
import { parseOpenAiStreamData } from '@electron/modules/agent-bridge/newcc-model/openai-translate';
import { UsageAccumulator } from '@oria/agent-core';
import { PromptCacheProofBadge } from '../../src/modules/chat-shell/components/PromptCacheProofBadge';

vi.mock('@electron/modules/agent-bridge/kernel/kernel-config-store', () => ({
  readKernelSettings: () => ({}),
  writeKernelSettings: vi.fn(),
}));

it('emits completed provider usage in the assistant response and renders it with the badge', async () => {
  const sendToRenderer = vi.fn();
  const record = vi.fn();
  const unavailable = createUnavailableRunOrchestratorPorts();
  const orchestrator = new RunOrchestrator(
    {
      getConfig: () => null,
      sendToRenderer,
      sendRunEvent: vi.fn(),
      flushRunEventCoalescer: vi.fn(),
      emitPatchUpdate: vi.fn(),
      sendChangeSummary: vi.fn(async () => undefined),
    },
    {
      ports: {
        ...unavailable,
        contextEngine: {
          buildContextPack: async () => ({
            version: 1,
            sessionId: 'usage-test',
            createdAt: '2026-01-01T00:00:00.000Z',
            items: [],
            budget: {
              budgetTokens: 1000,
              estimatedTokens: 0,
              remainingTokens: 1000,
              usageRatio: 0,
              warningThreshold: 0.8,
              compactThreshold: 0.9,
              pressure: 'normal',
              itemCount: 0,
              truncatedItemCount: 0,
              byKind: {},
              byBucket: {},
            },
            summary: 'Empty context',
          }),
          renderContextPack: () => '',
        },
        database: { createMessage: async () => undefined },
        usageTracker: { record },
        toolRegistry: {
          ...unavailable.toolRegistry,
          setActiveSessionId: vi.fn(),
          getActiveSessionId: () => 'usage-test',
          setActiveWorkspaceContract: vi.fn(),
        },
        commandExecutor: { setActiveWorkspaceContract: vi.fn(), cancelCommand: () => false },
        subAgents: {
          ...unavailable.subAgents,
          setParentSessionId: vi.fn(),
          getParentSessionId: () => 'usage-test',
        },
        releaseCuaDriverRunSession: async () => undefined,
      },
    }
  );
  const [event] = parseOpenAiStreamData(
    '{"usage":{"prompt_tokens":1000,"completion_tokens":12,"prompt_tokens_details":{"cached_tokens":800}}}'
  );
  if (event?.type !== 'usage') throw new Error('Expected provider usage');
  const accumulator = new UsageAccumulator();
  accumulator.add(event.usage);
  const usage = accumulator.totals();
  vi.spyOn(orchestrator.kernelManager.nativeKernel, 'start').mockImplementation(
    async ({ runId }) => ({
      runId,
      events: (async function* () {
        yield { type: 'message:complete', content: 'Completed.' } as const;
      })(),
      result: Promise.resolve({ status: 'complete', text: 'Completed.', metadata: { usage } }),
    })
  );

  const response = await orchestrator.sendMessage({
    sessionId: 'usage-test',
    message: 'Summarize this.',
    runtimeModelConfig: { providerId: 'test', modelId: 'test-model' },
  });
  const metadata = {
    usage: {
      inputTokens: 1000,
      totalPromptTokens: 1000,
      outputTokens: 12,
      cacheReadTokens: 800,
      cacheWriteTokens: 0,
      cacheReadInputTokens: 800,
      cacheCreationInputTokens: 0,
    },
  };
  expect(response).toMatchObject({ content: 'Completed.', metadata });
  expect(sendToRenderer).toHaveBeenCalledWith(
    'agent:finish',
    expect.objectContaining({ sessionId: 'usage-test', metadata })
  );
  expect(record).toHaveBeenCalledWith(
    expect.objectContaining({ inputTokens: 1000, cacheReadTokens: 800, status: 'success' })
  );
  expect(
    renderToStaticMarkup(createElement(PromptCacheProofBadge, { usage: response, language: 'en' }))
  ).toContain('Cache 80%');
});

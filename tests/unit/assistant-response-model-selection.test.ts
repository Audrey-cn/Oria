import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SendAgentMessageInput } from '../../src/modules/desktop-bridge/types';

const mocks = vi.hoisted(() => ({
  sendAgentMessage: vi.fn(),
}));

vi.mock('../../src/modules/desktop-bridge', () => ({
  sendAgentMessage: mocks.sendAgentMessage,
}));

import { buildAssistantResponse } from '../../src/modules/chat-shell/services/assistantResponse';

describe('buildAssistantResponse model selection', () => {
  beforeEach(() => {
    mocks.sendAgentMessage.mockReset();
    mocks.sendAgentMessage.mockResolvedValue({
      id: 'agent-1',
      role: 'assistant',
      content: 'ok',
      createdAt: '2026-05-31T00:00:00.000Z',
      source: 'newcc-native',
    });
  });

  it('forwards the current composer provider and model to the agent run', async () => {
    await buildAssistantResponse({
      sessionId: 'session-1',
      prompt: 'hello',
      promptForPlan: 'hello',
      activeMode: 'act',
      runtimeContext: {
        modelProvider: 'openai',
        modelName: 'gpt-4o',
      },
    });

    expect(mocks.sendAgentMessage).toHaveBeenCalledTimes(1);
    expect(mocks.sendAgentMessage.mock.calls[0][0] as SendAgentMessageInput).toMatchObject({
      modelProvider: 'openai',
      modelName: 'gpt-4o',
    });
  });
});

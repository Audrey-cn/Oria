import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  sendAgentMessage: vi.fn(),
}));

vi.mock('../../src/modules/desktop-bridge', () => ({
  sendAgentMessage: mocks.sendAgentMessage,
}));

import { buildAssistantResponse } from '../../src/modules/chat-shell/services/assistantResponse';

describe('buildAssistantResponse advisory routing', () => {
  beforeEach(() => {
    mocks.sendAgentMessage.mockReset();
    mocks.sendAgentMessage.mockResolvedValue({
      id: 'agent-1',
      role: 'assistant',
      content: 'ok',
      createdAt: '2026-07-22T00:00:00.000Z',
      source: 'newcc-native',
    });
  });

  it('passes a cleaned message and typed advisory hint to sendAgentMessage', async () => {
    await buildAssistantResponse({
      sessionId: 'session-1',
      prompt: 'inspect the race',
      promptForPlan: 'inspect the race',
      activeMode: 'chat',
      runtimeContext: {
        displayInputOverride: '@Codex inspect the race',
        advisory: {
          agentId: 'codex',
          mode: 'read-only-advisory',
          source: 'user-mention',
        },
      },
    });

    expect(mocks.sendAgentMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        message: 'inspect the race',
        originalUserMessage: '@Codex inspect the race',
        advisory: {
          agentId: 'codex',
          mode: 'read-only-advisory',
          source: 'user-mention',
        },
      })
    );
  });

  it('passes canonical user and assistant message ids through the desktop bridge', async () => {
    const response = await buildAssistantResponse({
      sessionId: 'session-1',
      prompt: 'inspect the workspace',
      promptForPlan: 'inspect the workspace',
      activeMode: 'chat',
      messageIds: { user: 'user-1', assistant: 'assistant-1' },
    });

    expect(mocks.sendAgentMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        messageIds: { user: 'user-1', assistant: 'assistant-1' },
      })
    );
    expect(response.id).toBe('agent-1');
  });

  it('keeps the preallocated assistant id on local fallback paths', async () => {
    const response = await buildAssistantResponse({
      sessionId: 'session-1',
      prompt: 'inspect the workspace',
      promptForPlan: 'inspect the workspace',
      activeMode: 'chat',
      guard: { canUseAgent: false, reason: 'not configured' },
      messageIds: { user: 'user-1', assistant: 'assistant-1' },
    });

    expect(response.id).toBe('assistant-1');
    expect(mocks.sendAgentMessage).not.toHaveBeenCalled();
  });

  it('does not replace bridge-persisted plan text when only plan metadata needs fallback', async () => {
    mocks.sendAgentMessage.mockResolvedValueOnce({
      id: 'assistant-1',
      role: 'assistant',
      content: 'A concise response without a parseable checklist.',
      createdAt: '2026-07-22T00:00:00.000Z',
      source: 'newcc-native',
    });

    const response = await buildAssistantResponse({
      sessionId: 'session-1',
      prompt: 'plan the work',
      promptForPlan: 'plan the work',
      activeMode: 'plan',
      messageIds: { user: 'user-1', assistant: 'assistant-1' },
    });

    expect(response).toMatchObject({
      id: 'assistant-1',
      content: 'A concise response without a parseable checklist.',
      planSteps: expect.arrayContaining([
        expect.objectContaining({ description: expect.any(String) }),
      ]),
    });
  });

  it('keeps the original user request separate from the internal plan prompt', async () => {
    await buildAssistantResponse({
      sessionId: 'session-1',
      prompt: 'plan the network tool repair',
      promptForPlan: 'plan the network tool repair',
      activeMode: 'plan',
    });

    expect(mocks.sendAgentMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        originalUserMessage: 'plan the network tool repair',
        message: expect.stringContaining('Do not call tools'),
      })
    );
  });
});

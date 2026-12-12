import { describe, expect, it, vi } from 'vitest';
import {
  buildGoalResumeTurn,
  NativeKernelAdapter,
  recordEvaluatorUsageForGoal,
} from '@electron/modules/agent-bridge/kernel/native-kernel-adapter';

describe('native kernel goal resume', () => {
  it('does not reuse the original user id for the synthetic continuation prompt', () => {
    expect(
      buildGoalResumeTurn({
        threadId: 'thread-1',
        turnId: 'run-1',
        userMessage: 'Original request',
        userMessageId: 'user-original',
        assistantMessageId: 'assistant-canonical',
        systemPrompt: 'system',
      })
    ).toEqual({
      threadId: 'thread-1',
      turnId: 'run-1:resume:1',
      userMessage: 'Continue working toward the goal until it is complete.',
      assistantMessageId: 'assistant-canonical',
      systemPrompt: 'system',
    });
  });

  it('truthfully advertises review-visible memory and skill proposals', async () => {
    await expect(new NativeKernelAdapter().listCapabilities()).resolves.toMatchObject({
      memoryProposals: true,
      skillProposals: true,
    });
  });

  it('charges evaluator tokens to the active goal budget', async () => {
    const recordUsage = vi.fn(async () => ({ status: 'active' }));

    await recordEvaluatorUsageForGoal(
      { recordUsage },
      'thread-1',
      { inputTokens: 41, outputTokens: 7 },
      25
    );

    expect(recordUsage).toHaveBeenCalledWith('thread-1', 41, 7, 25);
  });
});

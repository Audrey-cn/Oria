import { describe, expect, it } from 'vitest';
import { accumulateNativeUsage } from '@electron/modules/agent-bridge/kernel/native-kernel-adapter';

describe('native kernel usage accumulation', () => {
  it('adds each provider usage sample exactly once', () => {
    const total = accumulateNativeUsage(
      {
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        steps: 0,
      },
      {
        inputTokens: 10,
        outputTokens: 2,
        totalTokens: 12,
        cacheReadTokens: 4,
        cacheWriteTokens: 1,
        steps: 1,
      }
    );

    expect(total).toEqual({
      inputTokens: 10,
      outputTokens: 2,
      totalTokens: 12,
      cacheReadTokens: 4,
      cacheWriteTokens: 1,
      steps: 1,
    });
  });
});

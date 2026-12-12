import { describe, it, expect } from 'vitest';
import { readRunUsage } from '@electron/modules/agent-bridge/usage-capture';

describe('usage-capture', () => {
  it('reads usage from the completed run metadata', () => {
    expect(
      readRunUsage({
        usage: {
          inputTokens: 150,
          outputTokens: 30,
          cacheReadTokens: 120,
          cacheWriteTokens: 5,
        },
      })
    ).toEqual({
      inputTokens: 150,
      outputTokens: 30,
      cacheReadTokens: 120,
      cacheWriteTokens: 5,
    });
  });

  it('keeps overlapping run metadata isolated', () => {
    const parentUsage = readRunUsage({ usage: { inputTokens: 100, outputTokens: 20 } });
    const subAgentUsage = readRunUsage({ usage: { inputTokens: 7, outputTokens: 3 } });

    expect(parentUsage).toMatchObject({ inputTokens: 100, outputTokens: 20 });
    expect(subAgentUsage).toMatchObject({ inputTokens: 7, outputTokens: 3 });
  });

  it('normalizes missing and invalid fields to zero', () => {
    expect(readRunUsage({ usage: { inputTokens: -1, cacheReadTokens: 7 } })).toEqual({
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 7,
      cacheWriteTokens: 0,
    });
  });
});

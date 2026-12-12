import { describe, expect, it } from 'vitest';
import * as kernelModule from '@electron/modules/agent-bridge/kernel';
import type { AgentKernelEvent } from '@electron/modules/agent-bridge/kernel';

describe('kernel step id resolver', () => {
  it('keeps one reasoning lifecycle together and separates the next lifecycle', () => {
    const create = (
      kernelModule as unknown as {
        createKernelStepIdResolver?: (options: {
          getStableStepId: (key: string, prefix: string) => string;
          nextStepId: (prefix: string) => string;
        }) => (event: AgentKernelEvent) => string;
      }
    ).createKernelStepIdResolver;
    expect(typeof create).toBe('function');
    if (!create) return;
    let sequence = 0;
    const resolve = create({
      getStableStepId: (key, prefix) => `${prefix}:${key}`,
      nextStepId: (prefix) => `${prefix}:${++sequence}`,
    });

    const firstStart = resolve({ type: 'reasoning:start' });
    expect(resolve({ type: 'reasoning:delta', content: 'a' })).toBe(firstStart);
    expect(resolve({ type: 'reasoning:complete', content: 'a' })).toBe(firstStart);
    expect(resolve({ type: 'reasoning:start' })).not.toBe(firstStart);
  });
});

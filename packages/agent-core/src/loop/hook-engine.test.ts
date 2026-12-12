import { describe, it, expect } from 'vitest';
import { HookEngine } from './hook-engine';

const ctx = { threadId: 't', turnId: 'r' };

describe('HookEngine', () => {
  it('runs turn-start / turn-end across all registered hooks', async () => {
    const engine = new HookEngine();
    const calls: string[] = [];
    engine.register({
      onTurnStart: () => void calls.push('a:start'),
      onTurnEnd: () => void calls.push('a:end'),
    });
    engine.register({ onTurnStart: () => void calls.push('b:start') });

    await engine.turnStart(ctx);
    await engine.turnEnd({ ...ctx, stopReason: 'stop' });

    expect(calls).toEqual(['a:start', 'b:start', 'a:end']);
  });

  it('before-tool returns the first blocking decision', async () => {
    const engine = new HookEngine();
    engine.register({ onBeforeTool: () => undefined });
    engine.register({
      onBeforeTool: (e) => (e.toolName === 'rm' ? { block: true, reason: 'dangerous' } : {}),
    });

    const allow = await engine.beforeTool({ toolName: 'read', input: {} }, ctx);
    const block = await engine.beforeTool({ toolName: 'rm', input: {} }, ctx);

    expect(allow.block).toBeFalsy();
    expect(block).toEqual({ block: true, reason: 'dangerous' });
  });

  it('unregister removes a hook', async () => {
    const engine = new HookEngine();
    const seen: string[] = [];
    const off = engine.register({ onTurnStart: () => void seen.push('x') });
    off();
    await engine.turnStart(ctx);
    expect(seen).toEqual([]);
  });
});

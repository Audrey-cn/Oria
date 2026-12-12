import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as persistence from '../../src/modules/bot-shell/model/botRuntimePersistence';
import { emptyBotInteractiveRuntime } from '../../src/modules/bot-shell/model/botInteractiveCards';

const thread = { running: false, activeToolIds: [] as string[], draft: '' };
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-28T00:00:00Z'));
});
afterEach(() => {
  persistence.resetBotRuntimePersistence();
  vi.useRealTimers();
});

describe('Bot renderer runtime cache reclamation', () => {
  it('retains at most 200 settled sessions while preserving running sessions', () => {
    persistence.persistBotRuntimeThread('active', { ...thread, running: true });
    for (let index = 0; index < 230; index++)
      persistence.persistBotRuntimeThread(`settled-${index}`, thread);
    const snapshot = persistence.readBotRuntimePersistence();
    expect(Object.keys(snapshot)).toHaveLength(201);
    expect(snapshot.active.thread.running).toBe(true);
    expect(snapshot['settled-0']).toBeUndefined();
    expect(snapshot['settled-229']).toBeDefined();
  });

  it('expires settled entries after 24h without dropping pending prompts or running delegations', () => {
    persistence.persistBotRuntimeThread('old', thread);
    persistence.persistBotRuntimeInteractive('prompt', {
      ...emptyBotInteractiveRuntime(),
      pendingPrompt: {
        kind: 'clarify',
        sessionId: 'prompt',
        requestId: 'q',
        payload: { question: 'Continue?' },
      },
    });
    persistence.persistDetachedBotRuntimeEvent({
      ownerId: 1,
      receivedAt: Date.now(),
      session_id: 'delegation',
      type: 'subagent.start',
      payload: { subagent_id: 'child' },
    });
    vi.advanceTimersByTime(24 * 60 * 60 * 1000 + 1);
    const snapshot = persistence.readBotRuntimePersistence();
    expect(snapshot.old).toBeUndefined();
    expect(snapshot.prompt.interactiveState.pendingPrompt).not.toBeNull();
    expect(snapshot.delegation.interactiveState.tasks[0].value.status).toBe('running');
  });

  it('forgets sessions and profiles with their concurrent tool labels', () => {
    persistence.persistBotRuntimeThread('a', thread, 'work');
    persistence.persistBotRuntimeThread('b', thread, 'work');
    persistence.persistBotRuntimeThread('other', thread, 'personal');
    persistence.updateBotRuntimeToolLabel('a', ['tool'], 'tool.start', {
      tool_id: 'tool',
      name: 'delegate_task',
    });
    expect(persistence.forgetBotRuntimeSession).toBeTypeOf('function');
    persistence.forgetBotRuntimeSession('a');
    expect(persistence.updateBotRuntimeToolLabel('a', ['tool'], 'tool.progress', {})).toBe(
      'working'
    );
    expect(persistence.forgetBotRuntimeProfile).toBeTypeOf('function');
    persistence.forgetBotRuntimeProfile('work');
    expect(persistence.readBotRuntimePersistence().b).toBeUndefined();
    expect(persistence.readBotRuntimePersistence().other).toBeDefined();
  });
});

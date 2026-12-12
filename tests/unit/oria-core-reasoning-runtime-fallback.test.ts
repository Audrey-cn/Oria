import { beforeEach, describe, expect, it, vi } from 'vitest';
import { OriaCoreSessionCreationAuthority } from '../../src/modules/oria-shell/hooks/useOriaCoreChatAuthority';
import type { OriaCoreModelCatalog } from '../../src/modules/oria-shell/model/oriaCoreModelCatalog';
import {
  clearRejectedReasoningEfforts,
  hasRejectedReasoningEffort,
} from '../../src/modules/oria-shell/model/reasoningCapability';
import { observeReasoningRuntimeEvent } from '../../src/modules/oria-shell/model/reasoningRuntimeFallback';

const identity = { provider: 'custom-lab', model: 'qwen3-32b' };
const catalog = {
  profile: null,
  providers: [{ slug: identity.provider, configured: true, models: [identity] }],
} as unknown as OriaCoreModelCatalog;

describe('reasoning runtime fallback integration', () => {
  beforeEach(() => clearRejectedReasoningEfforts());

  it('remembers a rejected create parameter and omits it on the next session', async () => {
    const createSession = vi
      .fn()
      .mockRejectedValueOnce(new Error("Unsupported parameter: 'reasoning_effort'"))
      .mockResolvedValue({
        sessionId: 'new-session',
        storedSessionId: 'stored',
        workspaceKind: 'projectless',
        projectId: null,
        cwd: null,
      });
    const authority = new OriaCoreSessionCreationAuthority({ createSession });
    const options = { reasoningEffort: 'medium' as const, modelOverride: { catalog, identity } };
    await expect(authority.create({ workspaceKind: 'projectless' }, options)).rejects.toThrow(
      'reasoning_effort'
    );
    expect(createSession).toHaveBeenCalledTimes(1);
    expect(hasRejectedReasoningEffort(identity)).toBe(true);
    await authority.create({ workspaceKind: 'projectless' }, options);
    expect(createSession.mock.calls[1][0]).not.toHaveProperty('reasoningEffort');
    expect(createSession.mock.calls[1][0]).toMatchObject(identity);
  });

  it('does not poison capability cache on unrelated failures', async () => {
    const createSession = vi.fn().mockRejectedValue(new Error('Network unavailable'));
    const authority = new OriaCoreSessionCreationAuthority({ createSession });
    await expect(
      authority.create(
        { workspaceKind: 'projectless' },
        { reasoningEffort: 'medium', modelOverride: { catalog, identity } }
      )
    ).rejects.toThrow('Network');
    expect(hasRejectedReasoningEffort(identity)).toBe(false);
  });

  it('learns the exact live session identity before observing provider rejection', () => {
    observeReasoningRuntimeEvent({
      session_id: 'fallback-session',
      type: 'session.info',
      receivedAt: 1,
      payload: identity,
    });
    observeReasoningRuntimeEvent({
      session_id: 'different-session',
      type: 'message.complete',
      receivedAt: 2,
      payload: { status: 'error', text: 'Unsupported parameter: reasoning_effort' },
    });
    expect(hasRejectedReasoningEffort(identity)).toBe(false);
    observeReasoningRuntimeEvent({
      session_id: 'fallback-session',
      type: 'message.complete',
      receivedAt: 3,
      payload: { status: 'error', text: 'Unsupported parameter: reasoning_effort' },
    });
    expect(hasRejectedReasoningEffort(identity)).toBe(true);
    expect(hasRejectedReasoningEffort({ ...identity, provider: 'other' })).toBe(false);
  });

  it('does not treat quoted unsupported parameter text in a successful answer as rejection', () => {
    observeReasoningRuntimeEvent({
      session_id: 'success-session',
      type: 'session.info',
      receivedAt: 1,
      payload: identity,
    });
    observeReasoningRuntimeEvent({
      session_id: 'success-session',
      type: 'message.complete',
      receivedAt: 2,
      payload: {
        status: 'complete',
        text: 'Example error: Unsupported parameter: reasoning_effort',
      },
    });
    expect(hasRejectedReasoningEffort(identity)).toBe(false);
  });

  it('drops session route associations when a global runtime exit invalidates live IDs', () => {
    observeReasoningRuntimeEvent({
      session_id: 'old-runtime',
      type: 'session.info',
      receivedAt: 1,
      payload: identity,
    });
    observeReasoningRuntimeEvent({ type: 'host.runtime-exit', receivedAt: 2, payload: {} });
    observeReasoningRuntimeEvent({
      session_id: 'old-runtime',
      type: 'error',
      receivedAt: 3,
      payload: { message: 'Unsupported parameter: reasoning_effort' },
    });
    expect(hasRejectedReasoningEffort(identity)).toBe(false);
  });

  it('attributes an in-flight rejection to the turn model when a model switch is deferred', () => {
    const target = { provider: 'different-provider', model: 'gpt-5' };
    observeReasoningRuntimeEvent({
      session_id: 'deferred-session',
      type: 'session.info',
      receivedAt: 1,
      payload: identity,
    });
    observeReasoningRuntimeEvent({
      session_id: 'deferred-session',
      type: 'message.start',
      receivedAt: 2,
      payload: {},
    });
    observeReasoningRuntimeEvent({
      session_id: 'deferred-session',
      type: 'session.info',
      receivedAt: 3,
      payload: target,
    });
    observeReasoningRuntimeEvent({
      session_id: 'deferred-session',
      type: 'message.complete',
      receivedAt: 4,
      payload: { status: 'error', text: 'Unsupported parameter: reasoning_effort' },
    });
    expect(hasRejectedReasoningEffort(identity)).toBe(true);
    expect(hasRejectedReasoningEffort(target)).toBe(false);
  });

  it('learns a recovered rejection and omits the parameter when creating another session', async () => {
    observeReasoningRuntimeEvent({
      session_id: 'recovered-session',
      type: 'session.info',
      receivedAt: 1,
      payload: identity,
    });
    observeReasoningRuntimeEvent({
      session_id: 'recovered-session',
      type: 'message.start',
      receivedAt: 2,
      payload: {},
    });
    observeReasoningRuntimeEvent({
      session_id: 'recovered-session',
      type: 'status.update',
      receivedAt: 3,
      payload: { kind: 'reasoning_effort.unsupported', text: 'Using provider default.' },
    });
    observeReasoningRuntimeEvent({
      session_id: 'recovered-session',
      type: 'message.complete',
      receivedAt: 4,
      payload: { status: 'complete', text: 'Recovered answer' },
    });
    expect(hasRejectedReasoningEffort(identity)).toBe(true);
    const createSession = vi.fn().mockResolvedValue({
      sessionId: 'after-recovery',
      storedSessionId: 'stored-after-recovery',
      workspaceKind: 'projectless',
      projectId: null,
      cwd: null,
    });
    await new OriaCoreSessionCreationAuthority({ createSession }).create(
      { workspaceKind: 'projectless' },
      {
        reasoningEffort: 'medium',
        modelOverride: { catalog, identity },
      }
    );
    expect(createSession.mock.calls[0][0]).not.toHaveProperty('reasoningEffort');
  });
});

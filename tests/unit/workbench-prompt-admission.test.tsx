import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useOriaCorePromptSubmission } from '../../src/modules/oria-shell/hooks/useOriaCorePromptActions';
import { submitWorkbenchPrompt } from '../../src/modules/oria-shell/model/workbenchPromptAdmission';

const dropped = new Error(
  "Error invoking remote method 'oria-engine:submit-prompt': Error: Oria Engine WebSocket closed (code 1006)"
);
const work = { profile: 'work', storedSessionId: 'stored' };
const createApi = () => {
  const submitPrompt = vi.fn().mockResolvedValue({ accepted: true });
  const api = { submitPrompt } as unknown as ElectronAPI['oriaCore'];
  return { submitPrompt, api };
};
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('manual Workbench send retries', () => {
  it('checks the exact input after a missing ACK and reconciles a terminal result without resending', async () => {
    const { api, submitPrompt } = createApi();
    submitPrompt.mockRejectedValueOnce(dropped);
    api.getPromptReceipt = vi.fn(async ({ submissionId }) => ({
      submissionId: submissionId!,
      status: 'terminal' as const,
      outcome: 'completed',
    }));
    await expect(submitWorkbenchPrompt({}, api, 'public', work, 'hello', [])).resolves.toBe(
      'completed'
    );
    expect(api.getPromptReceipt).toHaveBeenCalledExactlyOnceWith({
      sessionId: 'public',
      submissionId: submitPrompt.mock.calls[0][0].submissionId,
    });
    expect(submitPrompt).toHaveBeenCalledOnce();
  });

  it.each(['unknown', 'mismatch', 'offline', 'absent', 'started'])(
    'gates the next retry on a scoped response (%s)',
    async (state) => {
      const { api, submitPrompt } = createApi();
      const owner = {};
      vi.stubGlobal('electronAPI', { oriaCore: api });
      submitPrompt.mockRejectedValueOnce(dropped);
      const lookup = vi
        .fn()
        .mockRejectedValueOnce(dropped)
        .mockImplementation(async ({ submissionId }) => {
          if (state === 'offline') throw dropped;
          return {
            submissionId: state === 'mismatch' ? 'other' : submissionId,
            status: state === 'mismatch' ? 'absent' : state,
          };
        });
      api.getPromptReceipt = lookup;
      const send = () => submitWorkbenchPrompt(owner, api, 'public', work, 'hello', []);
      await expect(send()).rejects.toThrow('ORIA_CORE_ADMISSION_UNKNOWN');
      if (state === 'absent' || state === 'started') await expect(send()).resolves.toBe('active');
      else await expect(send()).rejects.toThrow('ORIA_CORE_ADMISSION_UNKNOWN');
      expect(submitPrompt).toHaveBeenCalledTimes(state === 'absent' ? 2 : 1);
      if (state === 'absent')
        expect(submitPrompt.mock.calls[0]).toEqual(submitPrompt.mock.calls[1]);
    }
  );

  it('never mistakes a conflicting draft for the original accepted input', async () => {
    const { api, submitPrompt } = createApi();
    api.getPromptReceipt = vi.fn().mockResolvedValue({ status: 'started' });
    submitPrompt.mockRejectedValueOnce(new Error('admission_conflict'));
    await expect(
      submitWorkbenchPrompt({}, api, 'public', work, 'edited draft', [])
    ).rejects.toThrow('ORIA_CORE_ADMISSION_MISMATCH');
    expect(api.getPromptReceipt).not.toHaveBeenCalled();
  });
  it('reuses one uncertain admission only until the same send is confirmed, then starts a new one', async () => {
    const { api, submitPrompt } = createApi();
    const owner = {};
    const send = () => submitWorkbenchPrompt(owner, api, 'public', work, 'hello', ['A', 'B']);
    submitPrompt.mockRejectedValueOnce(dropped);
    await expect(send()).rejects.toBe(dropped);
    expect(submitPrompt).toHaveBeenCalledOnce();
    await send();
    await send();
    const ids = submitPrompt.mock.calls.map(([value]) => value.submissionId);
    expect(ids[0]).toMatch(/^[0-9a-f-]{36}$/);
    expect(ids[1]).toBe(ids[0]);
    expect(ids[2]).not.toBe(ids[0]);
  });

  it.each(['prompt', 'attachments', 'profile', 'session', 'owner', 'bridge', 'refusal'])(
    'does not reuse a send across a changed %s',
    async (change) => {
      const { api, submitPrompt } = createApi();
      const owner = {};
      submitPrompt.mockRejectedValueOnce(
        change === 'refusal' ? new Error('Permission denied') : dropped
      );
      await expect(
        submitWorkbenchPrompt(owner, api, 'public', work, 'hello', ['A', 'B'])
      ).rejects.toThrow();
      await submitWorkbenchPrompt(
        change === 'owner' ? {} : owner,
        change === 'bridge' ? { ...api } : api,
        'public',
        {
          ...work,
          ...(change === 'session' ? { storedSessionId: 'other' } : {}),
          ...(change === 'profile' ? { profile: 'other' } : {}),
        },
        change === 'prompt' ? 'changed' : 'hello',
        change === 'attachments' ? ['B', 'A'] : ['A', 'B']
      );
      expect(submitPrompt.mock.calls[1][0].submissionId).not.toBe(
        submitPrompt.mock.calls[0][0].submissionId
      );
    }
  );

  it('drops an unconfirmed optimistic row and reads the completed turn instead of starting it again', async () => {
    const { api, submitPrompt } = createApi();
    vi.stubGlobal('electronAPI', { oriaCore: api });
    const owner = { current: 'public' };
    const sessionIdentityRef = { current: new Map([['public', work]]) };
    const hydrateSession = vi.fn(async () => ({ status: 'success' as const }));
    let state = { activeSessionId: 'public', activeTurnStatus: 'idle', messages: [] };
    const setProjection = vi.fn((fn) => {
      state = fn(state);
    });
    const { result } = renderHook(() =>
      useOriaCorePromptSubmission(
        {
          activeSessionRef: owner,
          sessionIdentityRef,
          setProjection,
          setError: vi.fn(),
        },
        hydrateSession
      )
    );
    submitPrompt.mockRejectedValueOnce(dropped).mockResolvedValueOnce({
      accepted: true,
      receipt: { status: 'terminal', outcome: 'completed' },
    });
    await act(async () => {
      expect(await result.current('hello')).toBe(false);
    });
    expect(state.messages).toEqual([]);
    expect(submitPrompt).toHaveBeenCalledOnce();
    await act(async () => {
      expect(await result.current('hello')).toBe(true);
    });
    expect(submitPrompt.mock.calls[1][0].submissionId).toBe(
      submitPrompt.mock.calls[0][0].submissionId
    );
    expect(state.activeTurnStatus).toBe('idle');
    expect(hydrateSession).toHaveBeenCalledExactlyOnceWith('public');
  });
});

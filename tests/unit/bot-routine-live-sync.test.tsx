import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useBotShell } from '../../src/modules/bot-shell/hooks/useBotShell';
import { resetBotRuntimePersistence } from '../../src/modules/bot-shell/model/botRuntimePersistence';
import type { BotHostEvent } from '../../src/modules/bot-shell/model/types';

afterEach(() => {
  cleanup();
  resetBotRuntimePersistence();
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('Bot routine lifecycle updates', () => {
  it.each(['cron.fired', 'routine.updated', 'scheduled.complete'])(
    'refreshes owner info for %s without a text message',
    async (type) => {
      let receive!: (event: BotHostEvent) => void;
      let lastRunAt = '2026-11-29T00:00:00Z';
      const api = {
        listProfiles: vi.fn(async () => ['alpha', 'beta']),
        getProfileCatalog: vi.fn(async () => ({
          activeProfile: 'alpha',
          profiles: [
            { profile: 'alpha', name: 'Alpha' },
            { profile: 'beta', name: 'Beta' },
          ],
        })),
        listSessions: vi.fn(async () => [
          { sessionId: 'a', profile: 'alpha', title: 'Alpha', source: 'desktop', updatedAt: null },
          { sessionId: 'b', profile: 'beta', title: 'Beta', source: 'desktop', updatedAt: null },
        ]),
        activateSession: vi.fn(async () => ({})),
        getHistory: vi.fn(async () => []),
        onEvent: vi.fn((listener: typeof receive) => {
          receive = listener;
          return vi.fn();
        }),
        listHubCronJobs: vi.fn(async () => [
          { id: 'daily', name: 'Daily', enabled: true, lastRunAt, state: 'idle' },
        ]),
      };
      Object.defineProperty(window, 'electronAPI', {
        configurable: true,
        value: { oriaCore: api, oriaCoreRuntime: api },
      });
      const { result } = renderHook(() => useBotShell());
      await waitFor(() => expect(result.current.info.routines?.[0]?.updatedAt).toBe(lastRunAt));
      act(() => result.current.selectProfile('beta'));
      await waitFor(() => expect(result.current.info.routines?.[0]?.updatedAt).toBe(lastRunAt));
      const before = api.listHubCronJobs.mock.calls.length;
      lastRunAt = '2026-11-30T00:00:00Z';
      act(() =>
        receive({ type, payload: {}, session_id: 'a', ownerId: 1, receivedAt: Date.now() })
      );
      await waitFor(() => expect(api.listHubCronJobs).toHaveBeenCalledTimes(before + 1));
      expect(api.listHubCronJobs).toHaveBeenCalledTimes(before + 1);
      expect(api.listHubCronJobs).toHaveBeenLastCalledWith({ profile: 'alpha' });
      expect(result.current.info.routines?.[0]?.updatedAt).toBe('2026-11-29T00:00:00Z');
      act(() => result.current.selectProfile('alpha'));
      await waitFor(() => expect(result.current.info.routines?.[0]?.updatedAt).toBe(lastRunAt));
      expect(result.current.thread.messages).toEqual([]);
    }
  );
});

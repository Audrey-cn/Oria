import { afterEach, expect, it, vi } from 'vitest';
import { createMockApi } from '../../src/dev/mock-data/handlers';
import { readState } from '../../src/dev/mock-data/state';

afterEach(() => vi.unstubAllGlobals());

it('exposes member updates on both browser runtime aliases with the group availability policy', async () => {
  const storage = new Map<string, string>();
  vi.stubGlobal('window', {
    location: { search: '?mockOriaCore=1' },
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    },
    setTimeout,
  });
  const api = createMockApi(readState());
  expect(api.oriaCoreRuntime).toBe(api.oriaCore);
  await expect(
    api.oriaCoreRuntime.updateGroupMembers({ room_id: 'room-1', add_members: ['writer'] })
  ).rejects.toThrow('Hosted groups are unavailable in browser mock mode');
  await expect(api.oriaCore.listGroups()).resolves.toEqual({ rooms: [], next_offset: null });
});

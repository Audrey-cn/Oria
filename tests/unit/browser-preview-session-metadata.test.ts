import { beforeEach, describe, expect, it } from 'vitest';
import { createMockApi } from '../../src/dev/mock-data/handlers';
import { readState } from '../../src/dev/mock-data/state';

beforeEach(() => localStorage.clear());

describe('browser preview session metadata', () => {
  it('persists partial rename and pin updates across reloads and isolates sibling threads', async () => {
    const api = createMockApi(readState());
    for (const id of ['one', 'two']) {
      await api.database!.createSession({
        id,
        title: id,
        description: '',
        workspaceKind: 'projectless',
        mode: 'auto',
        kind: 'root',
      });
    }
    await api.oriaCore.updateSessionMetadata('one', { pinned: true });
    await api.oriaCore.updateSessionMetadata('one', { title: 'Renamed' });
    const restored = createMockApi(readState());
    expect(await restored.oriaCore.listSessions()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ sessionId: 'one', title: 'Renamed', pinned: true }),
        expect.objectContaining({ sessionId: 'two', title: 'two', pinned: false }),
      ])
    );
    await restored.oriaCore.updateSessionMetadata('one', { pinned: false });
    expect(await createMockApi(readState()).database!.getSessionById('one')).toMatchObject({
      title: 'Renamed',
      pinned: 0,
    });
  });

  it('rejects updates for missing conversations without creating one', async () => {
    const { oriaCore } = createMockApi(readState());
    await expect(oriaCore.updateSessionMetadata('missing', { pinned: true })).rejects.toThrow(
      /session/i
    );
    expect(await oriaCore.listSessions()).toEqual([]);
  });
});

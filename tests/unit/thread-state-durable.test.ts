import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const electronMock = vi.hoisted(() => ({ userDataPath: '' }));
let activeDatabaseService: { close: () => void } | undefined;

vi.mock('electron', () => ({
  app: {
    getPath: () => electronMock.userDataPath,
    whenReady: () => Promise.resolve(),
  },
}));

describe('durable thread state', () => {
  beforeEach(() => {
    electronMock.userDataPath = mkdtempSync(join(tmpdir(), 'newcc-thread-state-'));
    vi.resetModules();
  });

  afterEach(() => {
    activeDatabaseService?.close();
    activeDatabaseService = undefined;
    rmSync(electronMock.userDataPath, { recursive: true, force: true });
  });

  async function setup() {
    const { databaseService } = await import('@electron/services/database');
    activeDatabaseService = databaseService;
    const { ThreadStateService } = await import('@electron/modules/thread-state/service');
    await databaseService.createSession({
      id: 'thread-1',
      title: 'Thread one',
      description: '',
      mode: 'code',
    });
    return { databaseService, service: new ThreadStateService(databaseService) };
  }

  it('persists pin state and rejects stale draft revisions', async () => {
    const { databaseService, service } = await setup();

    await service.setPinned('thread-1', true);
    const first = await service.putDraft({
      threadId: 'thread-1',
      draft: 'Persist this draft',
      attachmentPaths: ['/workspace/spec.pdf'],
      kernelId: 'newcc-native',
      expectedRevision: 0,
    });

    expect(first).toMatchObject({
      threadId: 'thread-1',
      draft: 'Persist this draft',
      attachmentPaths: ['/workspace/spec.pdf'],
      kernelId: 'newcc-native',
      revision: 1,
    });
    expect((await databaseService.getSessionById('thread-1'))?.pinned).toBe(1);
    await expect(
      service.putDraft({
        threadId: 'thread-1',
        draft: 'Stale writer',
        attachmentPaths: [],
        expectedRevision: 0,
      })
    ).rejects.toThrow('Thread state revision conflict.');
    await expect(service.getThreadState('thread-1')).resolves.toMatchObject({
      pinned: true,
      composer: { draft: 'Persist this draft', revision: 1 },
    });
  });

  it('claims, releases and acknowledges queue heads without losing order', async () => {
    const { service } = await setup();
    await service.enqueueTurn({
      id: 'queued-1',
      threadId: 'thread-1',
      content: 'first',
      attachmentPaths: [],
    });
    await service.enqueueTurn({
      id: 'queued-2',
      threadId: 'thread-1',
      content: 'second',
      attachmentPaths: ['/workspace/input.txt'],
      kernelId: 'newcc-native',
    });
    await service.moveQueuedTurn('thread-1', 'queued-2', 'up');

    expect((await service.getThreadState('thread-1')).queue.map((item) => item.id)).toEqual([
      'queued-2',
      'queued-1',
    ]);
    await expect(service.claimNextQueuedTurn('thread-1')).resolves.toMatchObject({
      id: 'queued-2',
      status: 'dispatching',
    });
    await expect(service.claimNextQueuedTurn('thread-1')).resolves.toBeNull();

    await service.releaseClaim('thread-1', 'queued-2');
    await expect(service.claimNextQueuedTurn('thread-1')).resolves.toMatchObject({
      id: 'queued-2',
    });
    await service.ackClaim('thread-1', 'queued-2');

    expect((await service.getThreadState('thread-1')).queue).toMatchObject([
      { id: 'queued-1', position: 0, status: 'queued' },
    ]);
  });

  it(
    'recovers dispatching queue items after startup and cascades thread deletion',
    async () => {
      const { databaseService, service } = await setup();
      await service.enqueueTurn({
        id: 'queued-restart',
        threadId: 'thread-1',
        content: 'survive restart',
        attachmentPaths: [],
      });
      await service.claimNextQueuedTurn('thread-1');

      await expect(service.recoverDispatchingTurns()).resolves.toBe(1);
      await expect(service.getThreadState('thread-1')).resolves.toMatchObject({
        queue: [{ id: 'queued-restart', status: 'queued' }],
      });

      await databaseService.deleteSession('thread-1');
      await expect(service.getThreadState('thread-1')).rejects.toThrow('Thread was not found.');
    },
    process.platform === 'win32' ? 30_000 : 15_000
  );
});

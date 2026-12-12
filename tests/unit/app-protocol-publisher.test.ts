import { describe, expect, it, vi } from 'vitest';
import { AppProtocolPublisher } from '@electron/modules/app-protocol/publisher';
import type { AppSnapshot } from '@electron/modules/app-protocol/types';

function snapshot(title: string, generatedAt: string): AppSnapshot {
  return {
    schemaVersion: 1,
    generatedAt,
    threads: [
      {
        schemaVersion: 1,
        id: 'thread-1',
        title,
        description: '',
        mode: 'code',
        updatedAt: '2026-08-01T00:00:00.000Z',
        status: { type: 'idle' },
        pendingApprovalCount: 0,
        subagents: [],
      },
    ],
    capabilities: {
      schemaVersion: 1,
      generatedAt,
      entries: [],
    },
  };
}

describe('AppProtocolPublisher', () => {
  it('increments revision only when semantic backend facts change', async () => {
    let title = 'First';
    let generated = 0;
    const service = {
      getAppSnapshot: vi.fn(async () => snapshot(title, `2026-08-01T00:00:0${generated++}.000Z`)),
    };
    const publisher = new AppProtocolPublisher(service, {
      epoch: '11111111-1111-4111-8111-111111111111',
    });
    const listener = vi.fn();
    publisher.subscribe(listener);

    const first = await publisher.getSnapshot();
    const unchanged = await publisher.invalidate('reconcile');
    title = 'Second';
    const changed = await publisher.invalidate('thread-updated');

    expect(first).toMatchObject({ revision: 1, epoch: '11111111-1111-4111-8111-111111111111' });
    expect(unchanged.revision).toBe(1);
    expect(changed.revision).toBe(2);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith(expect.objectContaining({ revision: 2 }));
  });

  it('uses a fresh epoch for a new backend process', async () => {
    const service = { getAppSnapshot: vi.fn(async () => snapshot('Thread', 'now')) };
    const first = new AppProtocolPublisher(service);
    const second = new AppProtocolPublisher(service);

    expect((await first.getSnapshot()).epoch).not.toBe((await second.getSnapshot()).epoch);
  });

  it('reconciles the authoritative source on an explicit snapshot read', async () => {
    let title = 'Before';
    const service = {
      getAppSnapshot: vi.fn(async () => snapshot(title, '2026-08-01T00:00:00.000Z')),
    };
    const publisher = new AppProtocolPublisher(service, {
      epoch: '11111111-1111-4111-8111-111111111111',
    });

    expect((await publisher.getSnapshot()).revision).toBe(1);
    title = 'After';
    const reconciled = await publisher.getSnapshot();

    expect(reconciled).toMatchObject({ revision: 2, snapshot: { threads: [{ title: 'After' }] } });
    expect(service.getAppSnapshot).toHaveBeenCalledTimes(2);
  });

  it('replays every retained revision after a reconnect cursor and continues live delivery', async () => {
    let title = 'Revision 1';
    const service = {
      getAppSnapshot: vi.fn(async () => snapshot(title, '2026-08-01T00:00:00.000Z')),
    };
    const publisher = new AppProtocolPublisher(service, {
      epoch: '11111111-1111-4111-8111-111111111111',
    });
    const first = await publisher.getSnapshot();
    title = 'Revision 2';
    await publisher.invalidate('active');
    title = 'Revision 3';
    await publisher.invalidate('complete');

    const replay = await publisher.replayAfter({ epoch: first.epoch, revision: first.revision });
    expect(replay).toEqual({
      reset: false,
      cursor: { epoch: first.epoch, revision: 3 },
      events: [expect.objectContaining({ revision: 2 }), expect.objectContaining({ revision: 3 })],
    });

    const delivered: number[] = [];
    const unsubscribe = publisher.subscribeFrom(replay.cursor, (envelope) =>
      delivered.push(envelope.revision)
    );
    title = 'Revision 4';
    await publisher.invalidate('next');
    expect(delivered).toEqual([4]);
    unsubscribe();
  });

  it('resets a stale cursor to the current snapshot after a cold restart creates a new epoch', async () => {
    const service = { getAppSnapshot: vi.fn(async () => snapshot('Thread', 'now')) };
    const restarted = new AppProtocolPublisher(service, {
      epoch: '22222222-2222-4222-8222-222222222222',
    });

    const replay = await restarted.replayAfter({
      epoch: '11111111-1111-4111-8111-111111111111',
      revision: 42,
    });

    expect(replay).toEqual({
      reset: true,
      cursor: { epoch: '22222222-2222-4222-8222-222222222222', revision: 1 },
      events: [
        expect.objectContaining({ epoch: '22222222-2222-4222-8222-222222222222', revision: 1 }),
      ],
    });
  });
});

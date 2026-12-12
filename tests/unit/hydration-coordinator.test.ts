import { describe, expect, it, vi } from 'vitest';
import {
  createHydrationCoordinator,
  readHydrationSnapshotUntilStable,
} from '../../src/modules/chat-shell/hooks/hydrationCoordinator';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((nextResolve) => {
    resolve = nextResolve;
  });
  return { promise, resolve };
}

describe('hydration coordinator', () => {
  it('waits for a prior hydration side effect before starting a retry', async () => {
    const coordinator = createHydrationCoordinator();
    const firstGate = deferred<void>();
    const events: string[] = [];
    const first = coordinator.run(async () => {
      events.push('first:start');
      await firstGate.promise;
      events.push('first:end');
      return 'first';
    });
    const second = coordinator.run(async () => {
      events.push('second:start');
      events.push('second:end');
      return 'second';
    });

    await vi.waitFor(() => expect(events).toEqual(['first:start']));
    expect(events).not.toContain('second:start');

    firstGate.resolve();
    await expect(first).resolves.toBe('first');
    await expect(second).resolves.toBe('second');
    expect(events).toEqual(['first:start', 'first:end', 'second:start', 'second:end']);
  });

  it('continues with a queued retry after the earlier hydration fails', async () => {
    const coordinator = createHydrationCoordinator();
    const events: string[] = [];
    const first = coordinator.run(async () => {
      events.push('first');
      throw new Error('read failed');
    });
    const second = coordinator.run(async () => {
      events.push('second');
      return 'recovered';
    });

    await expect(first).rejects.toThrow('read failed');
    await expect(second).resolves.toBe('recovered');
    expect(events).toEqual(['first', 'second']);
  });

  it('discards a stale snapshot when a delete changes session membership during hydration', async () => {
    let membershipVersion = 0;
    const firstRead = deferred<string[]>();
    const readSnapshot = vi
      .fn<() => Promise<string[]>>()
      .mockImplementationOnce(() => firstRead.promise)
      .mockResolvedValueOnce(['remaining-session']);

    const stableRead = readHydrationSnapshotUntilStable(readSnapshot, () => membershipVersion);
    await vi.waitFor(() => expect(readSnapshot).toHaveBeenCalledTimes(1));

    membershipVersion += 1; // successful delete completes while the first read is pending
    firstRead.resolve(['deleted-session', 'remaining-session']);

    await expect(stableRead).resolves.toEqual({
      snapshot: ['remaining-session'],
      membershipVersion: 1,
    });
    expect(readSnapshot).toHaveBeenCalledTimes(2);
  });

  it('discards a stale snapshot when an archive changes session membership during hydration', async () => {
    let membershipVersion = 0;
    const firstRead = deferred<{ visible: string[]; archived: string[] }>();
    const readSnapshot = vi
      .fn<() => Promise<{ visible: string[]; archived: string[] }>>()
      .mockImplementationOnce(() => firstRead.promise)
      .mockResolvedValueOnce({ visible: [], archived: ['archived-session'] });

    const stableRead = readHydrationSnapshotUntilStable(readSnapshot, () => membershipVersion);
    await vi.waitFor(() => expect(readSnapshot).toHaveBeenCalledTimes(1));

    membershipVersion += 1; // successful archive completes while the first read is pending
    firstRead.resolve({ visible: ['archived-session'], archived: [] });

    await expect(stableRead).resolves.toEqual({
      snapshot: { visible: [], archived: ['archived-session'] },
      membershipVersion: 1,
    });
    expect(readSnapshot).toHaveBeenCalledTimes(2);
  });

  it('records the stable version so a late mutation can reject the snapshot before UI commit', async () => {
    let membershipVersion = 3;

    const stableRead = await readHydrationSnapshotUntilStable(
      async () => ['session-before-late-delete'],
      () => membershipVersion
    );
    membershipVersion += 1;

    expect(stableRead.membershipVersion).toBe(3);
    expect(stableRead.membershipVersion).not.toBe(membershipVersion);
  });
});

export interface HydrationCoordinator {
  run<T>(task: () => Promise<T> | T): Promise<T>;
}

export interface StableHydrationSnapshot<T> {
  snapshot: T;
  membershipVersion: number;
}

/**
 * Serializes database-backed hydration attempts for one chat-shell instance.
 * A failed attempt releases the queue so an explicit retry can still run.
 */
export function createHydrationCoordinator(): HydrationCoordinator {
  let tail: Promise<void> = Promise.resolve();

  return {
    run<T>(task: () => Promise<T> | T): Promise<T> {
      const result = tail.then(task);
      tail = result.then(
        () => undefined,
        () => undefined
      );
      return result;
    },
  };
}

/**
 * Membership changes (create, delete, archive and restore) invalidate a
 * database snapshot. Keep reading until a complete snapshot spans no such
 * mutation, so a late hydration commit cannot resurrect or lose a session.
 */
export async function readHydrationSnapshotUntilStable<T>(
  readSnapshot: () => Promise<T>,
  getMembershipVersion: () => number
): Promise<StableHydrationSnapshot<T>> {
  while (true) {
    const versionAtStart = getMembershipVersion();
    const snapshot = await readSnapshot();
    if (getMembershipVersion() === versionAtStart) {
      return { snapshot, membershipVersion: versionAtStart };
    }
  }
}

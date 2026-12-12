import type { OriaCoreProfileSessionIdentity, OriaCoreTurnQueueSnapshot } from './service-types';
import { runtimeProfile } from './service-parsers';

export interface OriaCoreDurableSessionTarget extends OriaCoreProfileSessionIdentity {
  ownershipSessionId: string;
}

export const durableSessionScopeKey = (profile: string | null, storedSessionId: string) =>
  `${profile ?? ''}\0${storedSessionId}`;

export const assertOriaCoreTurnQueueOwner = (
  snapshot: OriaCoreTurnQueueSnapshot,
  target: { profile: string | null; storedSessionId: string }
) => {
  if (
    runtimeProfile(snapshot.profile) !== runtimeProfile(target.profile) ||
    snapshot.storedSessionId !== target.storedSessionId
  ) {
    throw new Error('Oria Core returned a turn queue snapshot for a different durable owner');
  }
  return snapshot;
};

export function createOriaCoreListedSessionTargetResolver(
  listedManagedOwners: ReadonlyMap<
    number,
    ReadonlyMap<string, ReadonlyMap<string, OriaCoreProfileSessionIdentity>>
  >
): (ownerId: number, sessionId: string) => OriaCoreProfileSessionIdentity | null {
  const listedSessionTarget = (ownerId: number, sessionId: string) => {
    const matches = [...(listedManagedOwners.get(ownerId)?.values() ?? [])]
      .map((scope) => scope.get(sessionId))
      .filter(
        (candidate): candidate is { profile: string | null; storedSessionId: string } =>
          candidate !== undefined
      );
    if (!matches.length) return null;
    const [first, ...rest] = matches;
    if (
      !rest.every(
        (candidate) =>
          runtimeProfile(candidate.profile) === runtimeProfile(first.profile) &&
          candidate.storedSessionId === first.storedSessionId
      )
    ) {
      throw new Error(`Oria Core session ${sessionId} has conflicting listed identities`);
    }
    return first;
  };

  return listedSessionTarget;
}

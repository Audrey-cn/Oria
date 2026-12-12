import type {
  OriaCoreTurnQueueItem,
  OriaCoreTurnQueueItemStatus,
  OriaCoreTurnQueueSnapshot,
  OriaCoreTurnQueueState,
} from './service-types';

const queueStates = new Set<OriaCoreTurnQueueState>([
  'active',
  'paused-by-stop',
  'paused-by-error',
]);
const itemStatuses = new Set<OriaCoreTurnQueueItemStatus>(['queued', 'dispatching', 'consumed']);

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value);
  return actual.length === keys.length && actual.every((key) => keys.includes(key));
}

function parseItem(value: unknown): OriaCoreTurnQueueItem | null {
  const item = record(value);
  if (
    !item ||
    !hasExactKeys(item, [
      'queueItemId',
      'position',
      'text',
      'status',
      'dispatchToken',
      'turnId',
      'createdAt',
      'updatedAt',
    ]) ||
    typeof item.queueItemId !== 'string' ||
    !item.queueItemId.trim() ||
    !Number.isInteger(item.position) ||
    Number(item.position) < 0 ||
    typeof item.text !== 'string' ||
    !itemStatuses.has(item.status as OriaCoreTurnQueueItemStatus) ||
    (item.dispatchToken !== null && typeof item.dispatchToken !== 'string') ||
    (item.turnId !== null && typeof item.turnId !== 'string') ||
    typeof item.createdAt !== 'number' ||
    !Number.isFinite(item.createdAt) ||
    typeof item.updatedAt !== 'number' ||
    !Number.isFinite(item.updatedAt)
  ) {
    return null;
  }
  return {
    queueItemId: item.queueItemId,
    position: Number(item.position),
    text: item.text,
    status: item.status as OriaCoreTurnQueueItemStatus,
    dispatchToken: item.dispatchToken,
    turnId: item.turnId,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
  };
}

export function parseOriaCoreTurnQueueSnapshot(value: unknown): OriaCoreTurnQueueSnapshot {
  const snapshot = record(value);
  const items = Array.isArray(snapshot?.items) ? snapshot.items.map(parseItem) : [];
  if (
    !snapshot ||
    !hasExactKeys(snapshot, [
      'profile',
      'storedSessionId',
      'state',
      'revision',
      'pauseReason',
      'items',
    ]) ||
    (snapshot.profile !== null && typeof snapshot.profile !== 'string') ||
    typeof snapshot.storedSessionId !== 'string' ||
    !snapshot.storedSessionId.trim() ||
    !queueStates.has(snapshot.state as OriaCoreTurnQueueState) ||
    !Number.isInteger(snapshot.revision) ||
    Number(snapshot.revision) < 0 ||
    (snapshot.pauseReason !== null && typeof snapshot.pauseReason !== 'string') ||
    !Array.isArray(snapshot.items) ||
    items.some((item) => item === null)
  ) {
    throw new Error('Oria Core returned an invalid turn queue snapshot');
  }
  return {
    profile: snapshot.profile as string | null,
    storedSessionId: snapshot.storedSessionId,
    state: snapshot.state as OriaCoreTurnQueueState,
    revision: Number(snapshot.revision),
    pauseReason: snapshot.pauseReason as string | null,
    items: items as OriaCoreTurnQueueItem[],
  };
}

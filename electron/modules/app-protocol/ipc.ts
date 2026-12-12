import { BrowserWindow, ipcMain } from 'electron';
import {
  serializeAppProtocolCursor,
  serializeAppProtocolEnvelope,
} from '../../shared/app-protocol-envelope';
import { subscribeAppProtocolInvalidations } from '../../shared/app-protocol-signals';
import { windowRegistryService } from '../window-registry';
import { AppProtocolPublisher } from './publisher';
import { appProtocolService } from './service';
import type { AppProtocolCursor, AppProtocolEnvelope, AppProtocolReplay } from './types';

type AppProtocolIpcEvent = {
  sender?: { id?: number; isDestroyed?: () => boolean };
};

export interface AppProtocolIpcSource {
  getSnapshot(): Promise<unknown>;
  subscribe(listener: (snapshot: unknown) => void): () => void;
  replayAfter?(cursor?: AppProtocolCursor): Promise<AppProtocolReplay>;
}

export const appProtocolPublisher = new AppProtocolPublisher(appProtocolService);
subscribeAppProtocolInvalidations((invalidation) => {
  return appProtocolPublisher.invalidate(
    `${invalidation.kind}:${invalidation.source ?? ''}:${invalidation.sessionId ?? ''}`
  );
});

const defaultSource: AppProtocolIpcSource = {
  getSnapshot: () => appProtocolPublisher.getSnapshot(),
  subscribe: (listener) => appProtocolPublisher.subscribe(listener),
  replayAfter: (cursor) => appProtocolPublisher.replayAfter(cursor),
};

let currentSource = defaultSource;
let currentDispose: (() => void) | undefined;
let handlerRegistered = false;
let acceptedSnapshot: AppProtocolEnvelope | undefined;

function authorizedEntry(event: AppProtocolIpcEvent | null | undefined) {
  const sender = event?.sender;
  if (sender?.isDestroyed?.() === true || typeof sender?.id !== 'number') return undefined;
  const entry = windowRegistryService.getByWebContentsId(sender.id);
  return entry?.type === 'main' || (entry?.type === 'thread' && entry.sessionId)
    ? entry
    : undefined;
}

function scopeEnvelope(
  envelope: AppProtocolEnvelope,
  entry: NonNullable<ReturnType<typeof authorizedEntry>>
): AppProtocolEnvelope {
  if (entry.type === 'main') return envelope;
  return {
    ...envelope,
    snapshot: {
      ...envelope.snapshot,
      threads: envelope.snapshot.threads.filter((thread) => thread.id === entry.sessionId),
    },
  };
}

function acceptCandidate(value: unknown): { snapshot: AppProtocolEnvelope; advanced: boolean } {
  const candidate = serializeAppProtocolEnvelope(value);
  const accepted = acceptedSnapshot;
  if (accepted && (candidate.epoch !== accepted.epoch || candidate.revision <= accepted.revision)) {
    return { snapshot: accepted, advanced: false };
  }
  acceptedSnapshot = candidate;
  return { snapshot: candidate, advanced: true };
}

function broadcast(snapshot: AppProtocolEnvelope): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (window.isDestroyed() || window.webContents.isDestroyed()) continue;
    const entry = windowRegistryService.getByWebContentsId(window.webContents.id);
    if (!entry || (entry.type !== 'main' && (entry.type !== 'thread' || !entry.sessionId)))
      continue;
    try {
      window.webContents.send('app-protocol:snapshot-changed', scopeEnvelope(snapshot, entry));
    } catch {
      // A closing renderer cannot block other authorized windows.
    }
  }
}

function publishCandidate(value: unknown): void {
  try {
    const accepted = acceptCandidate(value);
    if (accepted.advanced) broadcast(accepted.snapshot);
  } catch {
    // Malformed backend events fail closed and never cross the IPC boundary.
  }
}

async function replayFromSource(cursor: AppProtocolCursor): Promise<AppProtocolReplay> {
  if (!currentSource.replayAfter) {
    const event = serializeAppProtocolEnvelope(await currentSource.getSnapshot());
    return {
      reset: true,
      cursor: { epoch: event.epoch, revision: event.revision },
      events: [event],
    };
  }
  const replay = await currentSource.replayAfter(cursor);
  if (!replay || typeof replay !== 'object' || typeof replay.reset !== 'boolean') {
    throw new TypeError('Invalid App Protocol replay.');
  }
  const events = replay.events.map(serializeAppProtocolEnvelope);
  const nextCursor = serializeAppProtocolCursor(replay.cursor);
  if (
    events.some(
      (event, index) =>
        event.epoch !== nextCursor.epoch ||
        (index > 0 && event.revision <= events[index - 1]!.revision)
    ) ||
    (events.length > 0 && events.at(-1)!.revision !== nextCursor.revision)
  ) {
    throw new TypeError('Invalid App Protocol replay.');
  }
  return { reset: replay.reset, cursor: nextCursor, events };
}

export function registerAppProtocolIpc(source: AppProtocolIpcSource = defaultSource): void {
  const buffered: unknown[] = [];
  let active = false;
  const dispose = source.subscribe((snapshot) => {
    if (!active) {
      buffered.push(snapshot);
      return;
    }
    publishCandidate(snapshot);
  });

  currentDispose?.();
  currentSource = source;
  acceptedSnapshot = undefined;
  currentDispose = dispose;

  if (!handlerRegistered) {
    ipcMain.handle('app-protocol:get-snapshot', async (event, ...args: unknown[]) => {
      const entry = authorizedEntry(event);
      if (!entry) throw new Error('App Protocol access required.');
      if (args.length !== 0) throw new Error('Invalid App Protocol snapshot request.');
      const accepted = acceptCandidate(await currentSource.getSnapshot());
      return scopeEnvelope(accepted.snapshot, entry);
    });
    ipcMain.handle('app-protocol:list-threads', async (event, ...args: unknown[]) => {
      const entry = authorizedEntry(event);
      if (!entry) throw new Error('App Protocol access required.');
      if (args.length !== 0) throw new Error('Invalid App Protocol thread list request.');
      const threads = await appProtocolService.listThreadSnapshots();
      return entry.type === 'main'
        ? threads
        : threads.filter((thread) => thread.id === entry.sessionId);
    });
    ipcMain.handle('app-protocol:get-thread', (event, threadId: unknown, ...args: unknown[]) => {
      const entry = authorizedEntry(event);
      if (!entry) throw new Error('App Protocol access required.');
      if (args.length !== 0 || typeof threadId !== 'string' || !threadId.trim()) {
        throw new TypeError('threadId must be a non-empty string');
      }
      if (entry.type !== 'main' && entry.sessionId !== threadId.trim()) {
        throw new Error('Unauthorized session access.');
      }
      return appProtocolService.getThreadSnapshot(threadId.trim());
    });
    ipcMain.handle('app-protocol:get-capabilities', (event, ...args: unknown[]) => {
      if (!authorizedEntry(event)) throw new Error('App Protocol access required.');
      if (args.length !== 0) throw new Error('Invalid App Protocol capability request.');
      return appProtocolService.getCapabilitySnapshot();
    });
    ipcMain.handle(
      'app-protocol:reconnect',
      async (event, rawCursor: unknown, ...args: unknown[]) => {
        const entry = authorizedEntry(event);
        if (!entry) throw new Error('App Protocol access required.');
        if (args.length !== 0) throw new TypeError('Invalid App Protocol cursor.');
        const replay = await replayFromSource(serializeAppProtocolCursor(rawCursor));
        return { ...replay, events: replay.events.map((event) => scopeEnvelope(event, entry)) };
      }
    );
    handlerRegistered = true;
  }

  active = true;
  for (const snapshot of buffered) publishCandidate(snapshot);
}

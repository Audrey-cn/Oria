import { randomUUID } from 'crypto';
import {
  APP_PROTOCOL_VERSION,
  type AppProtocolCursor,
  type AppProtocolEnvelope,
  type AppProtocolReplay,
  type AppSnapshot,
} from './types';

export interface AppProtocolSnapshotSource {
  getAppSnapshot(): Promise<AppSnapshot>;
}

type Listener = (snapshot: AppProtocolEnvelope) => void;
const MAX_RETAINED_REVISIONS = 256;

function semanticFingerprint(snapshot: AppSnapshot): string {
  return JSON.stringify({
    schemaVersion: snapshot.schemaVersion,
    threads: snapshot.threads,
    capabilities: {
      schemaVersion: snapshot.capabilities.schemaVersion,
      entries: snapshot.capabilities.entries,
    },
  });
}

export class AppProtocolPublisher {
  private readonly epoch: string;
  private revision = 0;
  private current?: AppProtocolEnvelope;
  private fingerprint?: string;
  private readonly listeners = new Set<Listener>();
  private readonly history: AppProtocolEnvelope[] = [];
  private queue: Promise<void> = Promise.resolve();

  constructor(
    private readonly source: AppProtocolSnapshotSource,
    options: { epoch?: string } = {}
  ) {
    this.epoch = options.epoch ?? randomUUID();
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  subscribeFrom(cursor: AppProtocolCursor, listener: Listener): () => void {
    this.listeners.add(listener);
    if (this.current) {
      for (const event of this.replayFromCurrent(cursor).events) {
        try {
          listener(event);
        } catch {
          // Replaying one failed consumer must not affect publisher state.
        }
      }
    }
    return () => this.listeners.delete(listener);
  }

  async replayAfter(cursor?: AppProtocolCursor): Promise<AppProtocolReplay> {
    await this.getSnapshot();
    return this.replayFromCurrent(cursor);
  }

  async getSnapshot(): Promise<AppProtocolEnvelope> {
    return this.rebuild(true);
  }

  async invalidate(_reason: string): Promise<AppProtocolEnvelope> {
    return this.rebuild(true);
  }

  private rebuild(notify: boolean): Promise<AppProtocolEnvelope> {
    let result!: AppProtocolEnvelope;
    const run = this.queue.then(async () => {
      const snapshot = await this.source.getAppSnapshot();
      const nextFingerprint = semanticFingerprint(snapshot);
      const changed = nextFingerprint !== this.fingerprint;
      if (!this.current || changed) {
        const hadCurrent = Boolean(this.current);
        this.revision += 1;
        this.fingerprint = nextFingerprint;
        this.current = {
          schemaVersion: APP_PROTOCOL_VERSION,
          epoch: this.epoch,
          revision: this.revision,
          generatedAt: snapshot.generatedAt,
          snapshot,
        };
        this.history.push(this.current);
        if (this.history.length > MAX_RETAINED_REVISIONS) {
          this.history.splice(0, this.history.length - MAX_RETAINED_REVISIONS);
        }
        if (notify && hadCurrent) {
          for (const listener of this.listeners) {
            try {
              listener(this.current);
            } catch {
              // One consumer cannot block the remaining desktop windows.
            }
          }
        }
      }
      result = this.current;
    });
    this.queue = run.catch(() => undefined);
    return run.then(() => result);
  }

  private replayFromCurrent(cursor?: AppProtocolCursor): AppProtocolReplay {
    const current = this.current;
    if (!current) throw new Error('App Protocol snapshot is not initialized.');
    const currentCursor = { epoch: current.epoch, revision: current.revision };
    if (!cursor || cursor.epoch !== current.epoch || cursor.revision > current.revision) {
      return { reset: true, cursor: currentCursor, events: [current] };
    }
    if (cursor.revision === current.revision) {
      return { reset: false, cursor: currentCursor, events: [] };
    }
    const events = this.history.filter((event) => event.revision > cursor.revision);
    if (events.length === 0 || events[0]!.revision !== cursor.revision + 1) {
      return { reset: true, cursor: currentCursor, events: [current] };
    }
    return { reset: false, cursor: currentCursor, events };
  }
}

const TERMINAL_DONE_MARKER = '__NEW_CC_TERMINAL_DONE__';
const TERMINAL_DONE_LINE_PATTERN =
  /^__NEW_CC_TERMINAL_DONE__:([a-zA-Z0-9_-]+):(-?\d+|null|undefined)$/;

const MAX_PENDING_TERMINAL_EVENTS = 64;
const MAX_PENDING_TERMINAL_DATA = 256_000;

export interface TerminalDataPayload {
  kind: 'data';
  sessionId: string;
  data: string;
  timestamp: string;
  sequence: number;
}

export interface TerminalExitPayload {
  kind: 'exit';
  sessionId: string;
  code: number | null;
  signal: string | null;
  timestamp: string;
  sequence: number;
}

export type PendingTerminalEvent =
  { kind: 'data'; event: TerminalDataPayload } | { kind: 'exit'; event: TerminalExitPayload };

export class TerminalEventBacklog {
  private readonly events = new Map<string, PendingTerminalEvent[]>();
  private readonly mode: 'bounded' | 'reconnect-flight';
  private readonly maxEvents: number;
  private readonly maxDataLength: number;

  constructor(
    options: {
      mode?: 'bounded' | 'reconnect-flight';
      maxEvents?: number;
      maxDataLength?: number;
    } = {}
  ) {
    this.mode = options.mode ?? 'bounded';
    this.maxEvents = Math.max(1, options.maxEvents ?? MAX_PENDING_TERMINAL_EVENTS);
    this.maxDataLength = Math.max(1, options.maxDataLength ?? MAX_PENDING_TERMINAL_DATA);
  }

  push(item: PendingTerminalEvent): void {
    const sessionId = item.event.sessionId;
    const pending = [...(this.events.get(sessionId) ?? []), item];
    if (this.mode === 'bounded') {
      let dataLength = pending.reduce(
        (total, event) => total + (event.kind === 'data' ? event.event.data.length : 0),
        0
      );
      while (
        pending.length > this.maxEvents ||
        (pending.length > 1 && dataLength > this.maxDataLength)
      ) {
        const removed = pending.shift();
        if (removed?.kind === 'data') dataLength -= removed.event.data.length;
      }
    }
    this.events.set(sessionId, pending);
  }

  take(sessionId: string): PendingTerminalEvent[] {
    const pending = this.events.get(sessionId) ?? [];
    this.events.delete(sessionId);
    return pending;
  }

  clear(): void {
    this.events.clear();
  }

  drain(): PendingTerminalEvent[] {
    const pending = [...this.events.values()].flat();
    this.events.clear();
    return pending;
  }
}

export function settleTerminalFlightBacklog({
  flightBacklog,
  authorizedSessionIds,
  pendingCreateBacklog,
  hasCurrentPendingCreate,
}: {
  flightBacklog: TerminalEventBacklog;
  authorizedSessionIds: Set<string>;
  pendingCreateBacklog: TerminalEventBacklog;
  hasCurrentPendingCreate: boolean;
}): PendingTerminalEvent[] {
  const authorized: PendingTerminalEvent[] = [];
  for (const item of flightBacklog.drain()) {
    if (authorizedSessionIds.has(item.event.sessionId)) authorized.push(item);
    else if (hasCurrentPendingCreate) pendingCreateBacklog.push(item);
  }
  return authorized;
}

export function finalizePendingTerminalCreate(
  pendingCreates: Map<string, unknown>,
  localSessionId: string,
  pendingCreateBacklog: TerminalEventBacklog
): void {
  pendingCreates.delete(localSessionId);
  if (pendingCreates.size === 0) pendingCreateBacklog.clear();
}

export function mergeTerminalEventStreams({
  snapshotEvents,
  liveEvents,
  watermark,
  snapshotLatestSequence,
}: {
  snapshotEvents: PendingTerminalEvent[];
  liveEvents: PendingTerminalEvent[];
  watermark: number;
  snapshotLatestSequence: number;
}): { events: PendingTerminalEvent[]; latestSequence: number } {
  const bySequence = new Map<number, PendingTerminalEvent>();
  for (const item of [...snapshotEvents, ...liveEvents]) {
    if (item.event.sequence <= watermark || bySequence.has(item.event.sequence)) continue;
    bySequence.set(item.event.sequence, item);
  }
  const events = [...bySequence.values()].sort((left, right) =>
    left.event.sequence === right.event.sequence
      ? 0
      : left.event.sequence < right.event.sequence
        ? -1
        : 1
  );
  return {
    events,
    latestSequence: Math.max(
      watermark,
      snapshotLatestSequence,
      events.at(-1)?.event.sequence ?? watermark
    ),
  };
}

export function consumeTerminalCompletionData(
  data: string,
  carry: string
): {
  displayData: string;
  carry: string;
  markers: Array<{ markerId: string; exitCode?: number | null }>;
} {
  const combined = `${carry}${data}`;
  const lines = combined.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  let nextCarry = combined.endsWith('\n') ? '' : (lines.pop() ?? '');
  const markers: Array<{ markerId: string; exitCode?: number | null }> = [];
  const displayLines: string[] = [];

  for (const line of lines) {
    const normalized = line.replace(/\r?\n$/, '');
    const match = TERMINAL_DONE_LINE_PATTERN.exec(normalized);
    if (match) {
      const exitCodeRaw = match[2];
      markers.push({
        markerId: match[1],
        exitCode: /^-?\d+$/.test(exitCodeRaw) ? Number.parseInt(exitCodeRaw, 10) : null,
      });
      continue;
    }
    if (!normalized.includes(TERMINAL_DONE_MARKER)) displayLines.push(line);
  }

  const isPossibleMarkerPrefix =
    nextCarry.length > 0 &&
    (TERMINAL_DONE_MARKER.startsWith(nextCarry) || nextCarry.startsWith(TERMINAL_DONE_MARKER));
  if (!isPossibleMarkerPrefix) {
    if (!nextCarry.includes(TERMINAL_DONE_MARKER)) displayLines.push(nextCarry);
    nextCarry = '';
  }

  return {
    displayData: displayLines.join(''),
    carry: nextCarry,
    markers,
  };
}

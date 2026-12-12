export type SshLatencyHealth = 'healthy' | 'degraded' | 'poor' | 'offline';
export type RemoteConnectionStatus = 'connected' | 'reconnecting' | 'disconnected';

export interface RemoteHealthState {
  readonly status: RemoteConnectionStatus;
  readonly rttMs: number | null;
  readonly health: SshLatencyHealth;
}

type ConnectionOperation = (signal: AbortSignal) => Promise<boolean | void>;

export interface RemoteReconnectOptions {
  /** Establish or replace the connection. Return false or reject on failure. */
  connect: ConnectionOperation;
  /** Check the current connection. Return false or reject on failure. */
  ping: ConnectionOperation;
  onStateChange: (state: RemoteHealthState) => void;
  /** Number of retries after the initial attempt or loss of a healthy connection. */
  maxAttempts?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  heartbeatIntervalMs?: number;
  operationTimeoutMs?: number;
}

export interface RemoteReconnectSupervisor {
  getState(): RemoteHealthState;
  /** Cancel scheduled work and abort any in-flight operation. */
  dispose(): void;
}

export function classifySshLatency(rttMs: number | null | undefined | Error): SshLatencyHealth {
  if (typeof rttMs !== 'number' || !Number.isFinite(rttMs) || rttMs < 0) return 'offline';
  if (rttMs < 120) return 'healthy';
  if (rttMs <= 450) return 'degraded';
  return 'poor';
}

function timerDelay(value: number, minimum: number): number {
  if (!Number.isInteger(value) || value < minimum || value > 2_147_483_647) {
    throw new RangeError('Invalid SSH supervisor timer delay.');
  }
  return value;
}

/** Start a connection attempt and verify it with a heartbeat before reporting it connected. */
export function createRemoteReconnectSupervisor(
  options: RemoteReconnectOptions
): RemoteReconnectSupervisor {
  const { maxAttempts = 5 } = options;
  if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 0) {
    throw new RangeError('Invalid SSH reconnect attempt limit.');
  }
  const baseDelayMs = timerDelay(options.baseDelayMs ?? 1_000, 0);
  const maxDelayMs = timerDelay(options.maxDelayMs ?? 15_000, 0);
  const heartbeatIntervalMs = timerDelay(options.heartbeatIntervalMs ?? 10_000, 1);
  const operationTimeoutMs = timerDelay(options.operationTimeoutMs ?? 15_000, 1);
  const firstDelay = Math.min(baseDelayMs, maxDelayMs);
  const disconnected: RemoteHealthState = {
    status: 'disconnected',
    rttMs: null,
    health: 'offline',
  };
  let state = disconnected;
  let disposed = false;
  let timer: NodeJS.Timeout | undefined;
  let activeOperation: AbortController | undefined;
  let attempts = 0;
  let delay = firstDelay;

  function publish(status: RemoteConnectionStatus, rttMs: number | null = null): void {
    if (disposed || (state.status === status && state.rttMs === rttMs)) return;
    state = { status, rttMs, health: classifySshLatency(rttMs) };
    options.onStateChange(state);
  }

  function schedule(task: () => Promise<void>, waitMs: number): void {
    if (disposed) return;
    timer = setTimeout(() => {
      timer = undefined;
      void task();
    }, waitMs);
    timer.unref();
  }

  async function run(operation: ConnectionOperation): Promise<boolean> {
    const controller = new AbortController();
    activeOperation = controller;
    const { signal } = controller;
    const timeout = setTimeout(() => controller.abort(), operationTimeoutMs);
    timeout.unref();
    let abort: (() => void) | undefined;
    try {
      return await new Promise<boolean>((resolve) => {
        abort = () => {
          clearTimeout(timeout);
          resolve(false);
        };
        signal.addEventListener('abort', abort, { once: true });
        // A rejection from an operation that settles after abort is still handled.
        Promise.resolve()
          .then(() => {
            signal.throwIfAborted();
            return operation(signal);
          })
          .then(
            (result) => resolve(result !== false),
            () => resolve(false)
          );
      });
    } finally {
      clearTimeout(timeout);
      if (abort) signal.removeEventListener('abort', abort);
      activeOperation = undefined;
    }
  }

  function retry(): void {
    if (disposed) return;
    if (attempts >= maxAttempts) {
      publish('disconnected');
      return;
    }
    attempts++;
    publish('reconnecting');
    schedule(connect, delay);
    delay = Math.min(delay * 2, maxDelayMs);
  }

  async function heartbeat(): Promise<void> {
    const startedAt = performance.now();
    const ok = await run(options.ping);
    if (disposed) return;
    if (!ok) {
      retry();
      return;
    }
    attempts = 0;
    delay = firstDelay;
    publish('connected', performance.now() - startedAt);
    schedule(heartbeat, heartbeatIntervalMs);
  }

  async function connect(): Promise<void> {
    const ok = await run(options.connect);
    if (disposed) return;
    if (ok) await heartbeat();
    else retry();
  }

  queueMicrotask(() => {
    if (!disposed) void connect();
  });

  return {
    getState: () => state,
    dispose() {
      disposed = true;
      clearTimeout(timer);
      activeOperation?.abort();
      state = disconnected;
    },
  };
}

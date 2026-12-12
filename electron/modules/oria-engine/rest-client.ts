/** Hub requests use one-use gateway tickets or the fallback sidecar's session token. */
export interface OriaCoreRestRequestOptions {
  /** Profile scope for profile-aware endpoints; null/omitted targets the default scope. */
  profile?: string | null;
  timeoutMs?: number;
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  /** JSON request body; serialized only when present. */
  body?: unknown;
}

const DEFAULT_REST_TIMEOUT_MS = 30_000;
const HUB_STARTUP_TIMEOUT_MS = 60_000;

// Endpoints documented to take tens of seconds on a busy backend (list walks
// the skill tree per profile). Mirror the official STARTUP_REQUEST_TIMEOUT_MS.
const SLOW_READ_PATHS: ReadonlySet<string> = new Set(['/api/skills', '/api/cron/jobs']);

function droppedConnection(cause: unknown, signal: AbortSignal): boolean {
  const transport = cause instanceof Error ? cause.cause : undefined;
  return Boolean(
    !signal.aborted &&
      transport &&
      typeof transport === 'object' &&
      'code' in transport &&
      ['ECONNRESET', 'EPIPE', 'ECONNREFUSED', 'UND_ERR_SOCKET'].includes(String(transport.code))
  );
}

export class OriaCoreRestError extends Error {
  constructor(
    readonly status: number | null,
    message: string,
    readonly path: string,
    readonly transientTransport = false
  ) {
    super(message);
    this.name = 'OriaCoreRestError';
  }
}

/** Narrow typed HTTP contract this client implements. */
export interface OriaCoreRestClientPort {
  request<T>(path: string, options?: OriaCoreRestRequestOptions): Promise<T>;
}

export interface OriaCoreRestClientInput {
  baseUrl: string;
  token: string;
  tokenHeader?: 'X-Oria-Core-Gateway-Ticket';
  redirect?: 'error';
  fetchImpl?: typeof fetch;
  shutdownSignal?: AbortSignal;
  defaultTimeoutMs?: number;
}

function slowReadTimeout(path: string, defaultTimeoutMs: number): number {
  const bare = path.split('?', 1)[0];
  return SLOW_READ_PATHS.has(bare) && HUB_STARTUP_TIMEOUT_MS > defaultTimeoutMs
    ? HUB_STARTUP_TIMEOUT_MS
    : defaultTimeoutMs;
}

async function describeFailure(response: Response, path: string): Promise<never> {
  let detail = '';
  try {
    const body: unknown = await response.json();
    if (body && typeof body === 'object') {
      const candidate = (body as Record<string, unknown>).detail;
      if (typeof candidate === 'string' && candidate.trim()) detail = candidate;
    }
  } catch {
    // Non-JSON error bodies fall through to the bare status message.
  }
  const message = detail
    ? `Oria Engine REST request ${path} failed (${response.status}): ${detail}`
    : `Oria Engine REST request ${path} failed with status ${response.status}`;
  throw new OriaCoreRestError(response.status, message, path);
}

export function createOriaCoreRestClient(input: OriaCoreRestClientInput): {
  request: <T>(path: string, options?: OriaCoreRestRequestOptions) => Promise<T>;
} {
  const baseUrl = input.baseUrl.replace(/\/+$/, '');
  const fetchImpl = input.fetchImpl ?? fetch;
  const defaultTimeoutMs = input.defaultTimeoutMs ?? DEFAULT_REST_TIMEOUT_MS;

  const request = async <T>(path: string, options: OriaCoreRestRequestOptions = {}): Promise<T> => {
    if (!path.startsWith('/api/')) {
      throw new Error(`Oria Engine REST path must stay under /api/: ${path}`);
    }
    const url = new URL(`${baseUrl}${path}`);
    if (options.profile !== null && options.profile !== undefined) {
      url.searchParams.set('profile', options.profile);
    }
    const timeoutMs = Math.max(options.timeoutMs ?? slowReadTimeout(path, defaultTimeoutMs), 1_000);
    const method = options.method ?? 'GET';
    const hasBody = options.body !== undefined;
    // Never issue new work during shutdown. Only reads can be cancelled once sent.
    input.shutdownSignal?.throwIfAborted();
    const shutdown = method === 'GET' ? input.shutdownSignal : undefined;
    const timeout = AbortSignal.timeout(timeoutMs);
    const signal = shutdown ? AbortSignal.any([shutdown, timeout]) : timeout;
    let response: Response;
    try {
      response = await fetchImpl(url, {
        method,
        headers: {
          Accept: 'application/json',
          [input.tokenHeader ?? 'X-Oria-Core-Session-Token']: input.token,
          ...(hasBody ? { 'content-type': 'application/json' } : {}),
        },
        ...(hasBody ? { body: JSON.stringify(options.body) } : {}),
        ...(input.redirect ? { redirect: input.redirect } : {}),
        signal,
      });
    } catch (cause) {
      if (
        shutdown?.aborted &&
        signal.reason === shutdown.reason &&
        (cause === shutdown.reason || (cause instanceof Error && cause.name === 'AbortError'))
      ) {
        throw shutdown.reason;
      }
      const reason =
        cause instanceof Error && cause.name === 'TimeoutError'
          ? `timed out after ${timeoutMs}ms`
          : `failed: ${cause instanceof Error ? cause.message : String(cause)}`;
      throw new OriaCoreRestError(
        null,
        `Oria Engine REST request ${path} ${reason}`,
        path,
        droppedConnection(cause, signal)
      );
    }
    if (!response.ok) await describeFailure(response, path);
    const contentType = response.headers.get('content-type') ?? '';
    if (!contentType.includes('application/json')) {
      throw new OriaCoreRestError(
        response.status,
        `Oria Engine REST request ${path} returned a non-JSON response`,
        path
      );
    }
    try {
      return (await response.json()) as T;
    } catch (cause) {
      // After headers arrive, fetch can reject the body with a generic AbortError.
      if (
        shutdown?.aborted &&
        signal.reason === shutdown.reason &&
        cause instanceof Error &&
        cause.name === 'AbortError'
      )
        throw shutdown.reason;
      // A restart can cut the body stream after a valid 200. Do not treat
      // invalid JSON, a canceled request or an HTTP denial as a reconnect.
      if (droppedConnection(cause, signal)) {
        throw new OriaCoreRestError(null, 'Oria Engine response interrupted', path, true);
      }
      throw cause;
    }
  };

  return { request };
}

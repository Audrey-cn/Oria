import { createHash } from 'node:crypto';

export interface ProviderErrorOptions {
  status?: number;
  code?: string | number;
  retryAfterMs?: number;
  retryable?: boolean;
  hardBreaker?: boolean;
  requestId?: string;
}

const MAX_RETRY_AFTER_MS = 2_147_483_647;

function isHardFailure(
  status: number | undefined,
  code: string | number | undefined,
  message: string
) {
  return (
    status === 401 ||
    status === 402 ||
    status === 403 ||
    /insufficient[_\s-]*quota|quota[_\s-]*(?:has[_\s-]*)?exceeded|exceeded[_\s-]*quota|billing|payment[_\s-]*required|insufficient[_\s-]*credits/i.test(
      `${code ?? ''} ${message}`
    )
  );
}

export class ProviderError extends Error {
  readonly status?: number;
  readonly code?: string | number;
  readonly retryAfterMs?: number;
  readonly retryable: boolean;
  readonly hardBreaker: boolean;
  readonly requestId?: string;

  constructor(message: string, options: ProviderErrorOptions = {}) {
    super(message);
    this.name = 'ProviderError';
    this.status = options.status;
    this.code = options.code;
    this.retryAfterMs =
      options.retryAfterMs !== undefined && Number.isFinite(options.retryAfterMs)
        ? Math.min(MAX_RETRY_AFTER_MS, Math.max(0, options.retryAfterMs))
        : undefined;
    this.hardBreaker =
      options.hardBreaker === true || isHardFailure(options.status, options.code, message);
    this.retryable =
      !this.hardBreaker &&
      (options.retryable ??
        (options.status === undefined ||
          [408, 409, 425, 429].includes(options.status) ||
          options.status >= 500));
    this.requestId = options.requestId;
  }
}

/** A proxy may report a failed completion inside a successful HTTP response. */
export function assertNoCompletionError(value: unknown): void {
  if (!value || typeof value !== 'object') return;
  const body = value as Record<string, unknown>;
  if (body.error == null && body.type !== 'error' && body.status !== 'failed') return;
  const error =
    typeof body.error === 'object' && body.error !== null
      ? (body.error as Record<string, unknown>)
      : body;
  const code = error.code ?? error.type ?? error.status;
  const status = [error.status, error.code]
    .map(Number)
    .find((value) => Number.isInteger(value) && value >= 400 && value < 600);
  const detail = error.message ?? body.error;
  // Keep the breaker semantics, without putting provider text or echoed prompts in an error.
  throw new ProviderError('Provider returned a completion error', {
    status,
    hardBreaker: isHardFailure(
      undefined,
      typeof code === 'string' ? code : undefined,
      typeof detail === 'string' ? detail : ''
    ),
  });
}

/** Parse the two HTTP Retry-After formats without allowing unsafe timer values. */
export function parseRetryAfter(
  value: string | null | undefined,
  now = Date.now()
): number | undefined {
  if (!value?.trim()) return undefined;
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) {
    return Math.min(MAX_RETRY_AFTER_MS, Number(trimmed) * 1_000);
  }
  // Numeric values other than integer seconds must not be interpreted as dates.
  if (/^[\d.+-]/.test(trimmed) && !/^\d{1,2}\s+[A-Za-z]{3}\s/.test(trimmed)) return undefined;
  const timestamp = Date.parse(trimmed);
  if (!Number.isFinite(timestamp) || !Number.isFinite(now)) return undefined;
  return Math.min(MAX_RETRY_AFTER_MS, Math.max(0, timestamp - now));
}

export async function providerErrorFromResponse(
  response: Response,
  context: string
): Promise<ProviderError> {
  let text: string;
  try {
    text = await response.text();
  } catch (error) {
    if (isCancellation(error)) throw error;
    // The response status and headers remain authoritative when its body cannot be read.
    text = 'Unable to read error response body';
  }
  let code: string | number | undefined;
  let message = text;
  try {
    const payload = JSON.parse(text) as {
      error?: { code?: string | number; type?: string; status?: string; message?: string } | string;
      code?: string | number;
      message?: string;
    } | null;
    if (payload && typeof payload === 'object') {
      const error = typeof payload.error === 'object' ? payload.error : undefined;
      const bodyCode = error?.code ?? error?.type ?? error?.status ?? payload.code;
      if (typeof bodyCode === 'string' || typeof bodyCode === 'number') code = bodyCode;
      const bodyMessage = error?.message ?? payload.message ?? payload.error;
      if (typeof bodyMessage === 'string') message = bodyMessage;
    }
  } catch {
    // Plain text errors are common on proxy and local model endpoints.
  }
  return new ProviderError(`${context}: ${response.status} ${message.slice(0, 240)}`, {
    status: response.status,
    code,
    hardBreaker: isHardFailure(response.status, code, message),
    retryAfterMs: parseRetryAfter(response.headers?.get('retry-after')),
    requestId:
      response.headers?.get('x-request-id') ??
      response.headers?.get('request-id') ??
      response.headers?.get('x-correlation-id') ??
      response.headers?.get('x-amzn-requestid') ??
      undefined,
  });
}

/** Adapt legacy providers that expose status/body only in an Error message. */
export function normalizeProviderError(error: unknown): ProviderError {
  if (error instanceof ProviderError) return error;
  const message = error instanceof Error ? error.message : String(error);
  const statusMatch = message.match(/(?:failed:\s*|^)([45]\d{2})(?=\s|:|$)/i);
  const metadata = error && typeof error === 'object' ? (error as ProviderErrorOptions) : undefined;
  const codeMatch =
    message.match(/"error"\s*:\s*\{[^{}]*"(?:code|type)"\s*:\s*"([^"]+)"/) ??
    message.match(/"(?:code|type)"\s*:\s*"([^"]+)"/);
  return new ProviderError(message, {
    status:
      typeof metadata?.status === 'number'
        ? metadata.status
        : statusMatch
          ? Number(statusMatch[1])
          : undefined,
    code:
      typeof metadata?.code === 'string' || typeof metadata?.code === 'number'
        ? metadata.code
        : codeMatch?.[1],
    retryAfterMs: metadata?.retryAfterMs,
    retryable: typeof metadata?.retryable === 'boolean' ? metadata.retryable : undefined,
    hardBreaker: metadata?.hardBreaker === true,
    requestId: typeof metadata?.requestId === 'string' ? metadata.requestId : undefined,
  });
}

export interface ProviderCircuitKey {
  endpoint: string;
  credentialScope: string;
  model: string;
}

export type ProviderCircuitState = 'closed' | 'open' | 'half-open';

interface CircuitEntry {
  state: ProviderCircuitState;
  failures: number;
  generation: number;
  openUntil: number;
  probeInFlight: boolean;
  lastError?: ProviderError;
}

export function providerCredentialScope(apiKey?: string): string {
  return createHash('sha256')
    .update(apiKey ?? '')
    .digest('hex');
}

function circuitId(key: ProviderCircuitKey): string {
  let endpoint = key.endpoint.replace(/\/+$/, '');
  try {
    const url = new URL(endpoint);
    url.username = '';
    url.password = '';
    url.search = '';
    url.hash = '';
    endpoint = url.toString().replace(/\/+$/, '');
  } catch {
    // Custom registered providers may use a logical endpoint instead of a URL.
  }
  // Hash the whole identity as well as the credential scope: map keys never retain secrets.
  return createHash('sha256')
    .update(JSON.stringify([endpoint, key.credentialScope, key.model]))
    .digest('hex');
}

function isCancellation(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as { name?: string; code?: string };
  return (
    candidate.name === 'AbortError' ||
    candidate.name === 'CanceledError' ||
    candidate.code === 'ABORT_ERR' ||
    candidate.code === 'ERR_CANCELED'
  );
}

export class ProviderCircuitBreaker {
  private readonly circuits = new Map<string, CircuitEntry>();
  private readonly failureThreshold: number;
  private readonly cooldownMs: number;
  private readonly now: () => number;

  constructor(
    options: { failureThreshold?: number; cooldownMs?: number; now?: () => number } = {}
  ) {
    this.failureThreshold = options.failureThreshold ?? 5;
    this.cooldownMs = options.cooldownMs ?? 30_000;
    this.now = options.now ?? (() => Date.now());
    if (!Number.isInteger(this.failureThreshold) || this.failureThreshold < 1) {
      throw new RangeError('failureThreshold must be a positive integer');
    }
    if (!Number.isFinite(this.cooldownMs) || this.cooldownMs < 0) {
      throw new RangeError('cooldownMs must be a nonnegative finite number');
    }
  }

  getState(key: ProviderCircuitKey): ProviderCircuitState {
    const entry = this.circuits.get(circuitId(key));
    if (!entry) return 'closed';
    this.refresh(entry);
    return entry.state;
  }

  reset(key?: ProviderCircuitKey): void {
    if (key) this.circuits.delete(circuitId(key));
    else this.circuits.clear();
  }

  async execute<T>(
    key: ProviderCircuitKey,
    operation: () => Promise<T>,
    options: { signal?: AbortSignal } = {}
  ): Promise<T> {
    if (options.signal?.aborted) {
      throw (
        options.signal.reason ??
        Object.assign(new Error('The operation was aborted'), { name: 'AbortError' })
      );
    }
    const id = circuitId(key);
    let entry = this.circuits.get(id);
    if (!entry) {
      entry = { state: 'closed', failures: 0, generation: 0, openUntil: 0, probeInFlight: false };
      this.circuits.set(id, entry);
    }
    this.refresh(entry);
    if (entry.state === 'open' || (entry.state === 'half-open' && entry.probeInFlight)) {
      throw new ProviderError('Provider circuit is open', {
        status: entry.lastError?.status,
        code: 'CIRCUIT_OPEN',
        retryAfterMs: Math.max(0, entry.openUntil - this.now()),
        retryable: entry.lastError?.retryable ?? true,
        hardBreaker: entry.lastError?.hardBreaker ?? false,
        requestId: entry.lastError?.requestId,
      });
    }
    const generation = entry.generation;
    const probe = entry.state === 'half-open';
    if (probe) entry.probeInFlight = true;
    try {
      const result = await operation();
      if (entry.generation === generation) {
        entry.failures = 0;
        if (probe) {
          entry.state = 'closed';
          entry.generation += 1;
          entry.probeInFlight = false;
          entry.lastError = undefined;
        }
      }
      return result;
    } catch (error) {
      if (isCancellation(error) || options.signal?.aborted) {
        if (probe && entry.generation === generation) entry.probeInFlight = false;
        throw error;
      }
      const providerError = normalizeProviderError(error);
      // Retryable results admitted before a trip cannot modify the new generation.
      if (providerError.hardBreaker) {
        // Authentication/billing failures also dominate an earlier concurrent trip.
        this.open(entry, providerError);
      } else if (entry.generation === generation) {
        if (probe) this.open(entry, providerError);
        else if (providerError.retryable) {
          entry.failures += 1;
          if (entry.failures >= this.failureThreshold) this.open(entry, providerError);
        } else entry.failures = 0;
      }
      throw providerError;
    }
  }

  private refresh(entry: CircuitEntry): void {
    if (entry.state === 'open' && this.now() >= entry.openUntil) {
      entry.state = 'half-open';
      entry.probeInFlight = false;
    }
  }

  private open(entry: CircuitEntry, error: ProviderError): void {
    entry.state = 'open';
    entry.generation += 1;
    entry.openUntil = Math.max(
      entry.openUntil,
      this.now() + Math.max(this.cooldownMs, error.retryAfterMs ?? 0)
    );
    entry.probeInFlight = false;
    entry.lastError = error;
  }
}

export const providerCircuitBreaker = new ProviderCircuitBreaker();

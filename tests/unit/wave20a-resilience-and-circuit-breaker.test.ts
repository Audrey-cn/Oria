import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  classifyRetryableError,
  decideRetry,
} from '../../electron/modules/bot-task-ledger/overnight-guard';
import { OriaCoreJsonRpcClient } from '../../electron/modules/oria-engine/json-rpc-client';
import { resolveNewCCOriaCoreInstance } from '../../electron/modules/oria-engine/instance';
import { OriaCoreRuntimeSupervisor } from '../../electron/modules/oria-engine/supervisor';
import { createOriaCoreRuntimeService } from '../../electron/modules/oria-engine/service';
import type { OriaCoreSupervisorPort } from '../../electron/modules/oria-engine/service-types';
import {
  ProviderCircuitBreaker,
  ProviderError,
  providerErrorFromResponse,
  providerCircuitBreaker,
} from '../../electron/modules/provider-registry/circuit-breaker';
import { providerRegistryService } from '../../electron/modules/provider-registry/service';
import { OpenRouterProvider } from '../../electron/modules/provider-registry/openrouter-provider';

vi.mock('electron', () => ({ powerMonitor: undefined }));

const directories: string[] = [];
const supervisors: OriaCoreRuntimeSupervisor[] = [];

afterEach(async () => {
  for (const supervisor of supervisors.splice(0)) {
    const stopping = supervisor.stop({ graceMs: 0 });
    await vi.advanceTimersByTimeAsync(0);
    await stopping;
    await (supervisor as unknown as { forensicsTail: Promise<void> }).forensicsTail;
  }
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  providerCircuitBreaker.reset();
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

const circuitKey = {
  endpoint: 'https://provider.example/v1',
  credentialScope: 'credential-a',
  model: 'model-a',
};
const retryableFailure = () => new ProviderError('upstream unavailable', { status: 503 });

describe('Track 20A shared provider circuit breaker', () => {
  it('opens after five consecutive failures, rejects fast and permits a single recovering probe', async () => {
    let now = 0;
    const breaker = new ProviderCircuitBreaker({ now: () => now });
    const failedRequest = vi.fn(async () => {
      throw retryableFailure();
    });
    expect(breaker.getState(circuitKey)).toBe('closed');
    for (let i = 1; i <= 5; i++) {
      await expect(breaker.execute(circuitKey, failedRequest)).rejects.toBeInstanceOf(
        ProviderError
      );
      expect(breaker.getState(circuitKey)).toBe(i < 5 ? 'closed' : 'open');
    }
    await expect(breaker.execute(circuitKey, failedRequest)).rejects.toBeInstanceOf(ProviderError);
    expect(failedRequest).toHaveBeenCalledTimes(5);
    now = 29_999;
    await expect(breaker.execute(circuitKey, failedRequest)).rejects.toBeInstanceOf(ProviderError);
    expect(failedRequest).toHaveBeenCalledTimes(5);

    now = 30_000;
    let resolveProbe!: (value: string) => void;
    const probe = breaker.execute(
      circuitKey,
      () =>
        new Promise<string>((resolve) => {
          resolveProbe = resolve;
        })
    );
    expect(breaker.getState(circuitKey)).toBe('half-open');
    await expect(breaker.execute(circuitKey, failedRequest)).rejects.toBeInstanceOf(ProviderError);
    expect(failedRequest).toHaveBeenCalledTimes(5);
    resolveProbe('recovered');
    await expect(probe).resolves.toBe('recovered');
    expect(breaker.getState(circuitKey)).toBe('closed');
    await expect(breaker.execute(circuitKey, failedRequest)).rejects.toBeInstanceOf(ProviderError);
    expect(breaker.getState(circuitKey)).toBe('closed');
  });

  it('reopens after a failed half-open probe and starts a fresh cooldown', async () => {
    let now = 0;
    const breaker = new ProviderCircuitBreaker({
      failureThreshold: 1,
      cooldownMs: 100,
      now: () => now,
    });
    const failedRequest = vi.fn(async () => {
      throw retryableFailure();
    });
    await expect(breaker.execute(circuitKey, failedRequest)).rejects.toBeInstanceOf(ProviderError);
    now = 100;
    await expect(breaker.execute(circuitKey, failedRequest)).rejects.toBeInstanceOf(ProviderError);
    expect(breaker.getState(circuitKey)).toBe('open');
    now = 199;
    await expect(breaker.execute(circuitKey, failedRequest)).rejects.toBeInstanceOf(ProviderError);
    expect(failedRequest).toHaveBeenCalledTimes(2);
    now = 200;
    await expect(breaker.execute(circuitKey, async () => 'ok')).resolves.toBe('ok');
    expect(breaker.getState(circuitKey)).toBe('closed');
  });

  it.each([
    { status: 401 },
    { status: 403 },
    { status: 429, code: 'insufficient_quota' },
    { status: 429, message: 'quota exceeded' },
    { status: 429, message: 'billing failed' },
  ])(
    'immediately trips and preserves nonretryability for hard error %j',
    async ({ message, ...fields }) => {
      const breaker = new ProviderCircuitBreaker();
      const error = new ProviderError(message ?? 'provider error', { ...fields, retryable: true });
      expect(error).toMatchObject({ ...fields, retryable: false, hardBreaker: true });
      await expect(
        breaker.execute(circuitKey, async () => {
          throw error;
        })
      ).rejects.toBe(error);
      expect(breaker.getState(circuitKey)).toBe('open');
      const request = vi.fn(async () => 'must not send');
      await expect(breaker.execute(circuitKey, request)).rejects.toMatchObject({
        retryable: false,
        hardBreaker: true,
      });
      expect(request).not.toHaveBeenCalled();
    }
  );

  it('isolates endpoint, credential and model while sharing equivalent normalized endpoints', async () => {
    const breaker = new ProviderCircuitBreaker({ failureThreshold: 1 });
    await expect(
      breaker.execute(circuitKey, async () => {
        throw retryableFailure();
      })
    ).rejects.toBeInstanceOf(ProviderError);
    for (const key of [
      { ...circuitKey, endpoint: 'https://another.example/v1' },
      { ...circuitKey, credentialScope: 'credential-b' },
      { ...circuitKey, model: 'model-b' },
    ])
      await expect(breaker.execute(key, async () => 'ok')).resolves.toBe('ok');
    expect(breaker.getState({ ...circuitKey, endpoint: `${circuitKey.endpoint}/` })).toBe('open');
  });

  it('resets consecutive failures on success and ordinary nonretryable responses', async () => {
    const breaker = new ProviderCircuitBreaker({ failureThreshold: 2 });
    const fail = () =>
      breaker.execute(circuitKey, async () => {
        throw retryableFailure();
      });
    await expect(fail()).rejects.toBeInstanceOf(ProviderError);
    await breaker.execute(circuitKey, async () => 'ok');
    await expect(fail()).rejects.toBeInstanceOf(ProviderError);
    await expect(
      breaker.execute(circuitKey, async () => {
        throw new ProviderError('bad request', { status: 400 });
      })
    ).rejects.toMatchObject({ retryable: false, hardBreaker: false });
    await expect(fail()).rejects.toBeInstanceOf(ProviderError);
    expect(breaker.getState(circuitKey)).toBe('closed');
    await expect(fail()).rejects.toBeInstanceOf(ProviderError);
    expect(breaker.getState(circuitKey)).toBe('open');
  });

  it('does not let an earlier in-flight success close a circuit tripped by another request', async () => {
    const breaker = new ProviderCircuitBreaker({ failureThreshold: 1 });
    let resolveOld!: () => void;
    const old = breaker.execute(
      circuitKey,
      () =>
        new Promise<void>((resolve) => {
          resolveOld = resolve;
        })
    );
    await expect(
      breaker.execute(circuitKey, async () => {
        throw retryableFailure();
      })
    ).rejects.toBeInstanceOf(ProviderError);
    resolveOld();
    await old;
    expect(breaker.getState(circuitKey)).toBe('open');
  });

  it('does not count cancellation as an upstream failure', async () => {
    const breaker = new ProviderCircuitBreaker({ failureThreshold: 1 });
    const aborted = Object.assign(new Error('cancelled'), {
      name: 'AbortError',
      code: 'ABORT_ERR',
    });
    await expect(
      breaker.execute(circuitKey, async () => {
        throw aborted;
      })
    ).rejects.toThrow('cancelled');
    expect(breaker.getState(circuitKey)).toBe('closed');
  });

  it('preserves structured fields on ordinary errors from registered or legacy providers', async () => {
    const breaker = new ProviderCircuitBreaker();
    const fields = {
      status: 429,
      code: 'insufficient_quota',
      retryAfterMs: 45_000,
      retryable: true,
      hardBreaker: true,
      requestId: 'structured-request',
    };
    const ordinaryError = Object.assign(new Error('Too many requests'), fields);
    await expect(
      breaker.execute(circuitKey, async () => {
        throw ordinaryError;
      })
    ).rejects.toMatchObject({ ...fields, retryable: false });
    expect(breaker.getState(circuitKey)).toBe('open');
  });

  it.each([401, 403])(
    'retains hard HTTP %i classification if its response body cannot be read',
    async (status) => {
      const error = await providerErrorFromResponse(
        {
          status,
          headers: new Headers({ 'x-request-id': 'unreadable-body' }),
          text: async () => {
            throw new TypeError('connection lost while reading body');
          },
        } as unknown as Response,
        'Request failed'
      );
      expect(error).toMatchObject({
        status,
        retryable: false,
        hardBreaker: true,
        requestId: 'unreadable-body',
      });
    }
  );

  it.each(['openai', 'gemini', 'ollama'])(
    'does not bypass an open %s model-list circuit through validate',
    async (providerId) => {
      const fetchMock = vi.fn(async () => ({
        ok: false,
        status: 429,
        headers: new Headers({ 'Retry-After': '45' }),
        text: async () => 'Too many requests',
      }));
      vi.stubGlobal('fetch', fetchMock);
      const provider = await providerRegistryService.createFromConfig({
        providerId,
        apiKey: 'test-key',
        baseUrl: circuitKey.endpoint,
      });
      for (let i = 0; i < 5; i++)
        await expect(provider.listModels()).rejects.toMatchObject({ status: 429 });
      expect(await provider.validate()).toMatchObject({ ok: false });
      expect(fetchMock).toHaveBeenCalledTimes(5);
    }
  );

  it('retains structured HTTP fields and shares the breaker between registry and direct OpenRouter instances', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-30T00:00:00Z'));
    const fetchMock = vi.fn(async () => ({
      ok: false,
      status: 429,
      headers: new Headers({
        'Retry-After': 'Mon, 30 Nov 2026 00:00:45 GMT',
        'x-request-id': 'request-20a',
      }),
      text: async () =>
        JSON.stringify({ error: { code: 'rate_limit_exceeded', message: 'Too many requests' } }),
    }));
    vi.stubGlobal('fetch', fetchMock);
    const config = {
      providerId: 'openrouter',
      modelId: 'model-a',
      apiKey: 'test-key',
      baseUrl: circuitKey.endpoint,
    };
    const options = { model: 'model-a', messages: [{ role: 'user' as const, content: 'hi' }] };
    for (let i = 0; i < 5; i++) {
      await expect(
        providerRegistryService.chatCompletionWithProvider('openrouter', config, options)
      ).rejects.toMatchObject({
        status: 429,
        code: 'rate_limit_exceeded',
        retryAfterMs: 45_000,
        retryable: true,
        hardBreaker: false,
        requestId: 'request-20a',
      });
    }
    const direct = new OpenRouterProvider(`${circuitKey.endpoint}/`, 'test-key');
    await expect(direct.chatCompletion(options)).rejects.toBeInstanceOf(ProviderError);
    expect(fetchMock).toHaveBeenCalledTimes(5);
    // Independent credentials and models keep serving requests.
    await expect(
      new OpenRouterProvider(circuitKey.endpoint, 'another-key').chatCompletion(options)
    ).rejects.toMatchObject({ status: 429 });
    await expect(direct.chatCompletion({ ...options, model: 'model-b' })).rejects.toMatchObject({
      status: 429,
    });
    expect(fetchMock).toHaveBeenCalledTimes(7);
  });

  it.each(['openai', 'gemini', 'ollama', 'anthropic', 'openrouter'])(
    'hard-stops %s registry requests across freshly created provider instances',
    async (providerId) => {
      const fetchMock = vi.fn(async () => ({
        ok: false,
        status: 429,
        headers: new Headers(),
        text: async () =>
          JSON.stringify({ error: { code: 'insufficient_quota', message: 'quota exceeded' } }),
      }));
      vi.stubGlobal('fetch', fetchMock);
      const config = {
        providerId,
        modelId: 'model-a',
        apiKey: 'test-key',
        baseUrl: circuitKey.endpoint,
      };
      const options = { model: 'model-a', messages: [{ role: 'user' as const, content: 'hi' }] };
      for (let i = 0; i < 2; i++)
        await expect(
          providerRegistryService.chatCompletionWithProvider(providerId, config, options)
        ).rejects.toMatchObject({ status: 429, retryable: false, hardBreaker: true });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }
  );
});

describe('Track 20A native Hermes metadata', () => {
  it.each([{ seq: 42, replay_epoch: 'epoch-20a' }, { seq: 0, replay_epoch: 0 }, {}])(
    'preserves ordering metadata through JSON-RPC and the runtime service subscriber: %j',
    async (metadata) => {
      const gateway = new OriaCoreJsonRpcClient({ writeLine: () => {} });
      const service = createOriaCoreRuntimeService({
        getStatus: () => ({ state: 'ready', version: 'test', commit: 'test' }),
        onGatewayEvent: (listener: Parameters<OriaCoreJsonRpcClient['onEvent']>[0]) =>
          gateway.onEvent(listener),
        onStatus: () => () => {},
        stop: async () => {},
        request: async (method: string) =>
          method === 'session.create'
            ? {
                session_id: 'session-20a',
                stored_session_id: 'session-20a',
                workspace_kind: 'projectless',
                project_id: null,
                cwd: null,
                info: { cwd: process.cwd() },
              }
            : {},
      } as unknown as OriaCoreSupervisorPort);
      const listener = vi.fn();
      service.onEvent(listener);
      try {
        await service.createSession(20, { workspaceKind: 'projectless' });
        listener.mockClear();
        const event = {
          type: 'message.delta',
          session_id: 'session-20a',
          payload: { text: 'hello' },
          ...metadata,
        };
        gateway.acceptStdoutChunk(
          JSON.stringify({ jsonrpc: '2.0', method: 'event', params: event }) + '\n'
        );
        expect(listener).toHaveBeenCalledExactlyOnceWith({
          ownerId: 20,
          receivedAt: expect.any(Number),
          ...event,
        });
      } finally {
        await service.shutdown();
        gateway.close(new Error('test finished'));
      }
    }
  );

  it.each([
    { seq: 42, replay_epoch: 'gateway-epoch-3' },
    { seq: 0, replay_epoch: 0 },
    { seq: 3 },
    { replay_epoch: 'resumed-epoch' },
    {},
  ])('preserves optional event ordering fields %j', (metadata) => {
    const client = new OriaCoreJsonRpcClient({ writeLine: () => {} });
    const listener = vi.fn();
    client.onEvent(listener);
    const event = {
      type: 'session.message.delta',
      session_id: 'session-20a',
      payload: { text: 'hello' },
      execution_generation: 3,
      ...metadata,
    };
    client.acceptStdoutChunk(
      `${JSON.stringify({ jsonrpc: '2.0', method: 'event', params: event })}\n`
    );
    expect(listener).toHaveBeenCalledExactlyOnceWith(event);
    client.close(new Error('test finished'));
  });

  it.each([
    { admissionId: 'admission-20a', receipt: { status: 'queued', turnId: 'turn-20a' } },
    { admissionId: 'admission-only' },
    { receipt: { admission_id: 'nested-native-id' } },
    {},
    undefined,
  ])('preserves submit receipt fields with legacy accepted shape: %j', async (nativeResult) => {
    const request = vi.fn(async (method: string) => {
      if (method === 'session.create')
        return {
          session_id: 'session-20a',
          stored_session_id: 'session-20a',
          workspace_kind: 'projectless',
          project_id: null,
          cwd: null,
          info: { cwd: process.cwd() },
        };
      return method === 'prompt.submit' ? nativeResult : {};
    });
    const service = createOriaCoreRuntimeService({
      getStatus: () => ({ state: 'ready', version: 'test', commit: 'test' }),
      onGatewayEvent: () => () => {},
      onStatus: () => () => {},
      stop: async () => {},
      request,
    } as unknown as OriaCoreSupervisorPort);
    try {
      await service.createSession(20, { workspaceKind: 'projectless' });
      expect(await service.submitPrompt(20, { sessionId: 'session-20a', text: 'hello' })).toEqual({
        accepted: true,
        ...nativeResult,
      });
      expect(request).toHaveBeenCalledWith(
        'prompt.submit',
        expect.objectContaining({
          session_id: 'session-20a',
          text: 'hello',
        })
      );
    } finally {
      await service.shutdown();
    }
  });

  it('maps the native gateway admission_id to admissionId', async () => {
    const service = createOriaCoreRuntimeService({
      getStatus: () => ({ state: 'ready', version: 'test', commit: 'test' }),
      onGatewayEvent: () => () => {},
      onStatus: () => () => {},
      stop: async () => {},
      request: async (method: string) =>
        method === 'session.create'
          ? {
              session_id: 'session-20a',
              stored_session_id: 'session-20a',
              workspace_kind: 'projectless',
              project_id: null,
              cwd: null,
              info: { cwd: process.cwd() },
            }
          : { status: 'queued', admission_id: 'native-admission-20a', forwarded: true },
    } as unknown as OriaCoreSupervisorPort);
    try {
      await service.createSession(20, { workspaceKind: 'projectless' });
      expect(
        await service.submitPrompt(20, { sessionId: 'session-20a', text: 'hello' })
      ).toMatchObject({ accepted: true, admissionId: 'native-admission-20a' });
    } finally {
      await service.shutdown();
    }
  });
});

class UnresponsiveGateway extends EventEmitter {
  readonly stdout = new EventEmitter();
  readonly stderr = new EventEmitter();
  readonly pid = 20200;
  exitCode: number | null = null;
  signalCode: string | null = null;
  killed = false;
  readonly stdin = {
    writable: true,
    write: (line: string) => {
      const frame = JSON.parse(line);
      if (frame.method.endsWith('.capabilities')) this.emitFrame({ id: frame.id, result: {} });
    },
    end: () => {},
  };
  readonly kill = vi.fn((signal = 'SIGTERM') => {
    this.killed = true;
    if (signal === 'SIGKILL') this.exit(signal);
    return true;
  });
  exit(signal = 'SIGTERM') {
    if (this.exitCode !== null || this.signalCode !== null) return;
    this.signalCode = signal;
    this.emit('exit', null, signal);
  }
  emitFrame(frame: object) {
    this.stdout.emit('data', Buffer.from(`${JSON.stringify({ jsonrpc: '2.0', ...frame })}\n`));
  }
  ready() {
    this.emitFrame({ method: 'event', params: { type: 'gateway.ready', payload: {} } });
  }
}

async function unresponsiveSupervisor() {
  const directory = await mkdtemp(join(tmpdir(), 'wave20a-'));
  directories.push(directory);
  vi.useFakeTimers();
  const children: UnresponsiveGateway[] = [];
  const supervisor = new OriaCoreRuntimeSupervisor({
    paths: {
      manifestPath: '/runtime/manifest.json',
      sourceRoot: '/runtime/source',
      pythonExecutable: '/runtime/python',
      workingDirectory: '/runtime/source',
    },
    identity: { version: 'test', commit: 'test' },
    instance: resolveNewCCOriaCoreInstance({ userDataPath: directory }),
    environment: {},
    restartPolicy: { backoffMs: [20], maxRestarts: 2 },
    processFactory: {
      spawn() {
        const child = new UnresponsiveGateway();
        children.push(child);
        return child as never;
      },
    },
  });
  supervisors.push(supervisor);
  const started = supervisor.start();
  children[0]!.ready();
  await started;
  return { supervisor, children };
}

describe('Track 20A hung child termination', () => {
  it('escalates the 60s RPC fuse from SIGTERM to SIGKILL after 2s and restarts cleanly', async () => {
    const { supervisor, children } = await unresponsiveSupervisor();
    const observed = supervisor.request('session.list', {}).catch((error: Error) => error);
    await vi.advanceTimersByTimeAsync(60_000);
    expect((await observed).message).toContain('timed out after 60000ms');
    expect(children[0]!.kill).toHaveBeenCalledExactlyOnceWith('SIGTERM');
    expect(children[0]!.killed).toBe(true); // Signal delivery is not proof of exit.
    await vi.advanceTimersByTimeAsync(1_999);
    expect(children[0]!.kill).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(children[0]!.kill.mock.calls.map(([signal]) => signal)).toEqual(['SIGTERM', 'SIGKILL']);
    expect(supervisor.getStatus().state).toBe('restarting');
    await vi.advanceTimersByTimeAsync(20);
    expect(children).toHaveLength(2);
    children[1]!.ready();
    await vi.advanceTimersByTimeAsync(2_001);
    expect(supervisor.getStatus().state).toBe('ready');
    expect(children[1]!.kill).not.toHaveBeenCalled();
  });

  it('cancels escalation after the original child exits without touching its replacement', async () => {
    const { supervisor, children } = await unresponsiveSupervisor();
    const observed = supervisor.request('session.list', {}).catch((error: Error) => error);
    await vi.advanceTimersByTimeAsync(60_000);
    await observed;
    children[0]!.exit();
    await vi.advanceTimersByTimeAsync(20);
    children[1]!.ready();
    await vi.advanceTimersByTimeAsync(2_001);
    expect(children[0]!.kill).toHaveBeenCalledExactlyOnceWith('SIGTERM');
    expect(children[1]!.kill).not.toHaveBeenCalled();
  });
});

describe('Track 20A overnight hard stops and server backoff', () => {
  it.each([
    new Error('quota exceeded; please retry'),
    { status: 429, message: 'quota exceeded' },
    { status: 429, code: 'insufficient_quota', message: 'Too many requests' },
    { status: 429, message: 'billing limit reached' },
    new Error('401 retry later'),
    new Error('403 retry later'),
    { status: 401, message: 'rate limited' },
    { status: 403, message: 'rate limited' },
  ])('never retries a hard provider error: %j', (error) => {
    expect(classifyRetryableError(error)).toMatchObject({
      retryable: false,
      hardBreaker: true,
    });
    expect(decideRetry({ error, retryCount: 0, maxRetries: 10 })).toMatchObject({
      action: 'fail',
      cause: 'not_retryable',
    });
  });

  it.each(['12', 'Mon, 30 Nov 2026 00:00:12 GMT'])(
    'honours 429 Retry-After %s before scheduling a retry',
    (retryAfter) => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-11-30T00:00:00Z'));
      const error = {
        status: 429,
        message: 'Too many requests',
        headers: { 'retry-after': retryAfter },
      };
      expect(classifyRetryableError(error)).toMatchObject({
        retryable: true,
        reason: 'rate_limited',
        retryAfterMs: 12_000,
      });
      expect(
        decideRetry({ error, retryCount: 0, maxRetries: 5, backoff: { jitter: 0 } })
      ).toMatchObject({ action: 'retry', delayMs: 12_000 });
    }
  );

  it('reads native Headers and clamps past, enormous and invalid Retry-After values', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-30T00:00:00Z'));
    const classify = (retryAfter: string) =>
      classifyRetryableError({
        status: 429,
        response: { headers: new Headers({ 'Retry-After': retryAfter }) },
      });
    expect(classify('Sun, 29 Nov 2026 00:00:00 GMT').retryAfterMs).toBe(0);
    expect(classify('99999999999999999999').retryAfterMs).toBeLessThanOrEqual(2_147_483_647);
    expect(classify('not a date').retryAfterMs).toBeUndefined();
    expect(classify('-1').retryAfterMs).toBeUndefined();
    expect(classify('1.5').retryAfterMs).toBeUndefined();
    expect(
      classifyRetryableError({ status: 429, retryAfterMs: Infinity }).retryAfterMs
    ).toBeUndefined();
  });
});

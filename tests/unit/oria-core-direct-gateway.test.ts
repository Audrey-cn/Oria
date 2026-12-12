import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type IncomingMessage } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { duplexPair, PassThrough } from 'node:stream';
import { afterEach, expect, it, vi } from 'vitest';
import { powerMonitor } from 'electron';
import { OriaCoreShutdownError } from '../../electron/modules/oria-engine/shutdown-error';
import * as gatewayHttp from '../../electron/modules/oria-engine/gateway-http';
import { GatewayWebSocket } from '../../electron/modules/oria-engine/gateway-websocket';
import { OriaCoreJsonRpcClient } from '../../electron/modules/oria-engine/json-rpc-client';
import { nodeOriaCoreProcessFactory } from '../../electron/modules/oria-engine/process-factory';
import { OriaCoreRuntimeSupervisor } from '../../electron/modules/oria-engine/supervisor';
import { resolveNewCCOriaCoreInstance } from '../../electron/modules/oria-engine/instance';
import { hostPythonExecutable, hostRuntimeAvailable } from './helpers/oria-core-host-python';

vi.mock('electron', async () => ({
  powerMonitor: new (await import('node:events')).EventEmitter(),
}));

// Run a real HTTP upgrade and both ws frame parsers without binding a host port.
const network = vi.hoisted(() => ({ connect: vi.fn() }));
vi.mock('ws', async () => {
  const { createRequire } = await import('node:module');
  const WS = createRequire(import.meta.url)('ws');
  return {
    default: class extends WS {
      constructor(url: string, protocols: string[], options: Record<string, unknown>) {
        expect(options.agent).toBe(false);
        super(url, protocols, { ...options, agent: undefined, createConnection: network.connect });
      }
    },
  };
});
const { WebSocketServer } = createRequire(import.meta.url)('ws');
const cap = 24 * 1024 * 1024;
const power = powerMonitor as unknown as EventEmitter;
let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
  await cleanup?.();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('discards a bootstrap receipt if its stdout pipe fails before close', async () => {
  const stop = vi.fn(async () => {});
  const transport = new GatewayWebSocket(stop);
  const rpc = new OriaCoreJsonRpcClient({ writeLine: (line) => transport.write(line) });
  const exited = vi.fn();
  const child = Object.assign(new EventEmitter(), { stdout: new PassThrough() });
  transport.attach(child as unknown as ChildProcessWithoutNullStreams, rpc, exited);
  child.stdout.write(JSON.stringify({ ws_url: 'ws://127.0.0.1:4321/api/ws', ticket: 'private' }));
  child.stdout.emit('error', new Error('private pipe failure'));
  child.emit('close', 0, null);
  await transport.disconnect();
  expect(stop).toHaveBeenCalledOnce();
  expect(exited).toHaveBeenCalledOnce();
  expect(JSON.stringify(exited.mock.calls)).not.toContain('private');
  expect(transport.httpOwner).toBeNull();
});

it.each(['slow', 'stalled'])(
  'bounds a %s cold upgrade before the profile vault handshake',
  async (mode) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const http = createServer();
    const server = new WebSocketServer({ server: http });
    const [client, peer] = duplexPair();
    network.connect.mockImplementationOnce(({ timeout }: { timeout: number }) => {
      // A duplex pair has no socket idle timer. Model the ClientRequest timeout
      // while the cold owner is still importing the WebSocket route.
      const idle = setTimeout(() => client.emit('timeout'), timeout);
      client.once('data', () => clearTimeout(idle));
      return client;
    });
    const transport = new GatewayWebSocket(undefined, true);
    cleanup = async () => {
      await transport.disconnect();
      peer.destroy();
      server.close();
    };
    const rpc = new OriaCoreJsonRpcClient({ writeLine: (line) => transport.write(line) });
    const events: string[] = [];
    rpc.onEvent((event) => events.push(event.type));
    rpc.onServerRequest((request) => request.respond({ secrets: {} }));
    server.on('connection', (socket: import('ws').default, req: IncomingMessage) => {
      expect(req.headers['x-oria-profile-vault']).toBe('1');
      const id = 'srq-123456abcdef';
      socket.once('message', (data: Buffer) => {
        expect(JSON.parse(data.toString())).toEqual({
          jsonrpc: '2.0',
          id,
          result: { secrets: {} },
        });
        socket.send(
          JSON.stringify({ jsonrpc: '2.0', method: 'event', params: { type: 'gateway.ready' } })
        );
      });
      socket.send(
        JSON.stringify({
          jsonrpc: '2.0',
          id,
          method: 'oria.vault.profile_secrets',
          params: { profile: 'default' },
        })
      );
    });
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough() });
    const exited = vi.fn();
    transport.attach(child as unknown as ChildProcessWithoutNullStreams, rpc, exited);
    child.stdout.end(
      JSON.stringify({
        ws_url: 'ws://127.0.0.1:4321/api/ws',
        api_origin: 'http://127.0.0.1:4321',
        instance_id: 'owner',
        native_http: true,
        ticket: 'private-grant',
      })
    );
    child.emit('close', 0, null);
    await vi.advanceTimersByTimeAsync(7_500);
    expect(exited).not.toHaveBeenCalled();
    if (mode === 'slow') {
      http.emit('connection', peer);
      await vi.waitFor(() => expect(events).toEqual(['gateway.ready']));
      expect(exited).not.toHaveBeenCalled();
    } else {
      await vi.advanceTimersByTimeAsync(12_500);
      expect(exited).toHaveBeenCalledOnce();
      expect(exited.mock.calls[0]?.[2]).toMatch(/upgrade timed out/i);
      expect(events).toEqual([]);
      expect(transport.httpOwner).toBeNull();
    }
  }
);

it('reaps bootstrap before ready, carries full-sized RPCs and events, pings, and reconnects on wake', async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'oria-direct-'));
  const http = createServer();
  const server = new WebSocketServer({ server: http });
  network.connect.mockImplementation(() => {
    const [client, peer] = duplexPair();
    http.emit('connection', peer);
    return client;
  });
  const grants: string[] = [];
  const methods: string[] = [];
  let peer: import('ws').default;
  let oversized = false;
  server.on('connection', (socket: import('ws').default, req: IncomingMessage) => {
    peer = socket;
    grants.push(String(req.headers['sec-websocket-protocol']));
    expect(req.headers['x-oria-vault']).toBe('1');
    // The continuity proof is sent only to a verified native owner, never in RPC or URL.
    if (grants.length === 1)
      expect(req.headers['x-oria-vault-continuity']).toMatch(/^[a-f0-9]{64}$/);
    else expect(req.headers['x-oria-vault-continuity']).toBeUndefined();
    expect(req.url).toBe('/api/ws');
    socket.on('message', (data: Buffer) => {
      const { id, method } = JSON.parse(data.toString());
      methods.push(method);
      const frame = { jsonrpc: '2.0', id, result: '' };
      if (method === 'session.list') {
        frame.result = 'x'.repeat(cap + Number(oversized) - JSON.stringify(frame).length);
      }
      socket.send(JSON.stringify(frame));
    });
    socket.send(
      JSON.stringify({ jsonrpc: '2.0', method: 'event', params: { type: 'gateway.ready' } })
    );
  });
  const children: ChildProcessWithoutNullStreams[] = [];
  const argsSeen: string[][] = [];
  const instance = resolveNewCCOriaCoreInstance({ userDataPath: home });
  const sourceRoot = path.resolve('runtime/oria-engine');
  const supervisor = new OriaCoreRuntimeSupervisor({
    instance,
    paths: {
      sourceRoot,
      workingDirectory: sourceRoot,
      pythonExecutable: hostPythonExecutable ?? '',
      manifestPath: '',
    },
    identity: { version: 'test', commit: 'test' },
    environment: {},
    restartPolicy: { maxRestarts: 1, backoffMs: [1] },
  });
  vi.spyOn(nodeOriaCoreProcessFactory, 'spawn').mockImplementation((command, args, options) => {
    argsSeen.push(args);
    const ticket = 'grant-' + argsSeen.length;
    const capabilities = argsSeen.length === 1 ? ['native-http-v1'] : [];
    // Run the supervisor's actual bootstrap or attach module with the bundled interpreter.
    // Only the existing daemon and its private control channel are fixtures.
    const fixture =
      [
        'from types import SimpleNamespace as S',
        'import oria_core_cli.gateway_runtime as r, oria_core_cli.gateway_runtime_discovery as c',
        `observation=S(state="ready",endpoint=S(api_origin="http://127.0.0.1:4321",pid=2345,instance_id="owner",capabilities=${JSON.stringify(capabilities)}))`,
        'r.discover_gateway_endpoint=lambda *a,**kw: observation',
        // Wake recovery must discover the existing owner without starting a new one.
        argsSeen.length === 1
          ? 'r.ensure_gateway_runtime=r.discover_gateway_endpoint'
          : 'r.ensure_gateway_runtime=None',
        'c._session_ticket=lambda *a,**kw: ' + JSON.stringify(ticket),
      ].join('; ') + '; import runpy;';
    const receipt = {
      ws_url: 'ws://127.0.0.1:4321/api/ws',
      api_origin: 'http://127.0.0.1:4321',
      pid: 2345,
      instance_id: 'owner',
      native_http: capabilities.includes('native-http-v1'),
      ticket,
    };
    const child = hostRuntimeAvailable
      ? spawn(
          command,
          [
            '-I',
            '-c',
            fixture + 'import sys; runpy.run_module(sys.argv.pop(1), run_name="__main__")',
            ...args.slice(2),
          ],
          options
        )
      : spawn(
          process.execPath,
          ['-e', 'console.log(process.argv[1])', JSON.stringify(receipt)],
          options
        );
    children.push(child);
    return child;
  });
  cleanup = async () => {
    await supervisor.stop({ graceMs: 100 });
    server.close();
    await rm(home, { recursive: true, force: true, maxRetries: 5 });
  };
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  const events: string[] = [];
  supervisor.onGatewayEvent((e) => events.push(e.type));
  expect(await supervisor.start()).toMatchObject({ state: 'ready', pid: 2345 });
  expect(children[0].exitCode).toBe(0);
  const mint = vi.spyOn(gatewayHttp, 'mintGatewayHttpEndpoint').mockResolvedValue({
    baseUrl: 'http://127.0.0.1:4321',
    token: 'http-grant',
    tokenHeader: 'X-Oria-Core-Gateway-Ticket',
  });
  expect(await supervisor.getGatewayRestEndpoint('work')).toMatchObject({ token: 'http-grant' });
  expect(mint.mock.calls[0]?.slice(2, 4)).toEqual([
    { origin: 'http://127.0.0.1:4321', instanceId: 'owner' },
    'work',
  ]);
  // Desktop close must cancel a ticket helper before the WebSocket is
  // disconnected. The same transport can still finish pending RPCs.
  const shutdown = new AbortController();
  mint.mockImplementationOnce(
    (_paths, _env, _owner, _profile, signal) =>
      new Promise((_resolve, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      )
  );
  const granting = supervisor.getGatewayRestEndpoint('work', shutdown.signal);
  shutdown.abort(new OriaCoreShutdownError());
  await expect(granting).rejects.toBeInstanceOf(OriaCoreShutdownError);
  expect(supervisor.getStatus().state).toBe('ready');
  expect(argsSeen[0]).toEqual(['-I', '-m', 'oria_desktop_gateway', '--bootstrap-only']);
  expect((await supervisor.request<string>('session.list', {})).length).toBeGreaterThan(cap - 100);
  peer!.send(
    JSON.stringify({ jsonrpc: '2.0', method: 'event', params: { type: 'session.changed' } })
  );
  await vi.waitFor(() => expect(events).toContain('session.changed'));
  vi.advanceTimersByTime(14999);
  expect(methods).not.toContain('gateway.ping');
  vi.advanceTimersByTime(1);
  await vi.waitFor(() => expect(methods).toContain('gateway.ping'));
  const probeCount = methods.filter((m) => m === 'gateway.ping').length;
  power.emit('resume');
  await vi.waitFor(() =>
    expect(methods.filter((m) => m === 'gateway.ping')).toHaveLength(probeCount + 1)
  );
  expect(children).toHaveLength(1);
  oversized = true;
  await expect(supervisor.request('session.list', {})).rejects.toThrow(/frame-limit/);
  await vi.waitFor(() => expect(grants).toHaveLength(2), { timeout: 5000 });
  expect(argsSeen[1]).toEqual(['-I', '-m', 'gateway.desktop_daemon', 'attach']);
  expect(grants).toEqual([
    'oria-core-gateway-v1,oria-core-gateway-ticket.grant-1',
    'oria-core-gateway-v1,oria-core-gateway-ticket.grant-2',
  ]);
  expect(children.every((child) => child.exitCode === 0)).toBe(true);
  await vi.waitFor(() => expect(supervisor.getStatus().state).toBe('ready'));
  expect(await supervisor.getGatewayRestEndpoint('work')).toBeNull();
  await supervisor.stop();
  expect(supervisor.getStatus().state).toBe('stopped');
  expect(await supervisor.getGatewayRestEndpoint()).toBeNull();
  expect(mint).toHaveBeenCalledTimes(2); // One issued grant and one cancelled helper.
  expect(vi.getTimerCount()).toBe(0);
});

async function healthFixture(
  features?: string[],
  httpOwners?: string[],
  receiptScope?: string,
  backoffMs = [10]
) {
  const home = await mkdtemp(path.join(tmpdir(), 'oria-health-'));
  const http = createServer();
  const server = new WebSocketServer({ server: http });
  let drop: () => void;
  network.connect.mockImplementation(() => {
    const [client, peer] = duplexPair();
    drop = () => client.destroy();
    http.emit('connection', peer);
    return client;
  });
  const launches: string[][] = [];
  const failLaunch = new Set<string>();
  let ownerPid = 7811;
  const calls: string[] = [];
  const stalled = new Set<string>();
  const pending = new Map<string, () => void>();
  server.on('connection', (socket: import('ws').default) => {
    socket.on('message', (buf: Buffer) => {
      const { method, id } = JSON.parse(buf.toString());
      calls.push(method);
      const reply = () => socket.send(JSON.stringify({ jsonrpc: '2.0', id, result: { ok: true } }));
      if (stalled.has(method)) pending.set(method, reply);
      else reply();
    });
    socket.send(
      JSON.stringify({
        jsonrpc: '2.0',
        method: 'event',
        params: {
          type: 'gateway.ready',
          payload: {
            heartbeat: true,
            ...(receiptScope && { session_authority: true }),
            ...(features && {
              wire: { min_version: 1, max_version: 2, features, receipt_scope: receiptScope },
            }),
          },
        },
      })
    );
  });
  vi.spyOn(nodeOriaCoreProcessFactory, 'spawn').mockImplementation((_file, args) => {
    launches.push([...args]);
    const mode = args.at(-1)!;
    if (failLaunch.has(mode)) return spawn(process.execPath, ['-e', 'process.exit(1)']);
    if (mode === '--bootstrap-only') ownerPid++;
    const receipt = {
      ws_url: 'ws://127.0.0.1:4555/api/ws',
      ...(httpOwners && {
        api_origin: 'http://127.0.0.1:4555',
        native_http: true,
        instance_id: httpOwners[launches.length - 1],
      }),
      pid: ownerPid,
      ticket: 'ticket-' + launches.length,
    };
    return spawn(process.execPath, ['-e', 'console.log(process.argv[1])', JSON.stringify(receipt)]);
  });
  const supervisor = new OriaCoreRuntimeSupervisor({
    instance: resolveNewCCOriaCoreInstance({ userDataPath: home }),
    paths: {
      sourceRoot: home,
      workingDirectory: home,
      pythonExecutable: process.execPath,
      manifestPath: '',
    },
    identity: { version: 'test', commit: 'test' },
    environment: {},
    restartPolicy: { backoffMs },
    requestTimeoutMs: 1000,
  });
  cleanup = async () => {
    vi.useRealTimers();
    await supervisor.stop({ graceMs: 100 });
    server.close();
    await rm(home, { recursive: true, force: true, maxRetries: 5 });
  };
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  await supervisor.start();
  await vi.waitFor(() => expect(calls).toContain('gateway.capabilities'));
  return { supervisor, launches, calls, stalled, pending, failLaunch, drop: () => drop() };
}

it('cancels grant waiters during backoff without cancelling the shared reconnect', async () => {
  const { supervisor, drop } = await healthFixture(undefined, ['owner', 'owner']);
  const mint = vi
    .spyOn(gatewayHttp, 'mintGatewayHttpEndpoint')
    .mockImplementationOnce(
      (_paths, _env, _owner, _profile, signal) =>
        new Promise((_resolve, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason), { once: true })
        )
    );
  const shutdown = new AbortController();
  const cancelled = vi.fn();
  const onBackoff = new Promise<void>((resolve) => {
    const stop = supervisor.onStatus(({ state }) => {
      if (state !== 'restarting') return;
      stop();
      resolve();
    });
  });
  void supervisor.getGatewayRestEndpoint('scoped', shutdown.signal).catch(cancelled);
  drop();
  await onBackoff;
  await vi.advanceTimersByTimeAsync(0);
  void supervisor.getGatewayRestEndpoint('scoped', shutdown.signal).catch(cancelled);
  const reason = new OriaCoreShutdownError();
  shutdown.abort(reason);
  await vi.advanceTimersByTimeAsync(0);
  expect(cancelled.mock.calls).toEqual([[reason], [reason]]);
  expect(supervisor.getStatus().state).toBe('restarting');
  await vi.waitFor(() => expect(supervisor.getStatus().state).toBe('ready'));
  expect(mint).toHaveBeenCalledOnce();
});

it.each(['original', 'replacement'])(
  'reissues a cancelled HTTP grant only for the same daemon (%s)',
  async (owner) => {
    const { supervisor, drop } = await healthFixture(undefined, ['original', owner]);
    const mint = vi.spyOn(gatewayHttp, 'mintGatewayHttpEndpoint').mockResolvedValue({
      baseUrl: 'http://127.0.0.1:4555',
      token: 'fresh',
    });
    mint.mockImplementationOnce(
      (_paths, _env, _owner, _profile, signal) =>
        new Promise((_resolve, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason), { once: true })
        )
    );
    const ticket = supervisor.getGatewayRestEndpoint('scoped').catch((error) => error);
    drop();
    await vi.waitFor(() => expect(mint.mock.calls[0]?.[4].aborted).toBe(true));
    await vi.waitFor(() => expect(supervisor.getStatus().state).toBe('ready'), { timeout: 3000 });
    if (owner === 'original') {
      expect(await ticket).toMatchObject({ token: 'fresh' });
      expect(mint.mock.calls.map((args) => [args[2].instanceId, args[3]])).toEqual([
        ['original', 'scoped'],
        ['original', 'scoped'],
      ]);
    } else {
      expect(await ticket).toBeInstanceOf(Error);
      expect(mint).toHaveBeenCalledTimes(1);
    }
    mint.mockRejectedValueOnce(new Error('identity denied'));
    await expect(supervisor.getGatewayRestEndpoint('scoped')).rejects.toThrow('identity denied');
  }
);

it.each([true, false])(
  'enables recoverable prompts and replay only on a canonical socket (%s)',
  async (canonical) => {
    const scope = 'f'.repeat(64);
    const { supervisor } = await healthFixture(
      ['prompt.receipt.by_input', 'session.events.since'],
      undefined,
      canonical ? scope : undefined
    );
    expect(supervisor.getStatus().wire).toEqual({
      version: 1,
      fastPing: false,
      ...(canonical && { receiptByInput: true, receiptScope: scope, sessionEventsSince: true }),
    });
    const woke = vi.fn();
    const detach = supervisor.onValidatedWake(woke);
    power.emit('resume');
    await vi.waitFor(() => expect(woke).toHaveBeenCalledTimes(1));
    detach();
  }
);

it.each([true, false])('uses the negotiated fast ping capability on wake (%s)', async (enabled) => {
  const { supervisor, calls } = await healthFixture(enabled ? ['gateway.ping'] : ['future']);
  expect(supervisor.getStatus().wire).toEqual({ version: 1, fastPing: enabled });
  calls.length = 0;
  power.emit('resume');
  await vi.waitFor(() =>
    expect(calls).toEqual([enabled ? 'gateway.ping' : 'gateway.capabilities'])
  );
});

it('validates resume once when it coincides with an in-flight periodic heartbeat', async () => {
  const { supervisor, calls, stalled, pending } = await healthFixture(['gateway.ping']);
  const woke = vi.fn();
  supervisor.onValidatedWake(woke);
  stalled.add('gateway.ping');
  await vi.advanceTimersByTimeAsync(15_000);
  await vi.waitFor(() => expect(pending.has('gateway.ping')).toBe(true));
  power.emit('resume');
  power.emit('resume');
  expect(woke).not.toHaveBeenCalled();
  pending.get('gateway.ping')!();
  await vi.waitFor(() => expect(woke).toHaveBeenCalledOnce());
  expect(calls.filter((method) => method === 'gateway.ping')).toHaveLength(1);
});

it('isolates slow catalog RPCs while the independent heartbeat and an active turn are alive', async () => {
  const { supervisor, launches, stalled, pending, calls } = await healthFixture();
  stalled.add('prompt.submit');
  stalled.add('session.list');
  stalled.add('gateway.capabilities');
  const prompt = supervisor.request('prompt.submit', {}).catch((e) => e);
  const list = supervisor.request('session.list', {});
  const timeout = expect(list).rejects.toThrow(/session.list timed out/);
  await vi.waitFor(() => expect(pending.has('session.list')).toBe(true));
  await vi.advanceTimersByTimeAsync(1000);
  await timeout;
  await vi.waitFor(() => expect(calls).toContain('gateway.ping'));
  power.emit('resume');
  await vi.advanceTimersByTimeAsync(17000);
  expect(launches).toHaveLength(1);
  expect(supervisor.getStatus().state).toBe('ready');
  pending.get('session.list')!();
  pending.get('prompt.submit')!();
  await expect(prompt).resolves.toEqual({ ok: true });
  expect(calls.filter((m) => m === 'prompt.submit')).toHaveLength(1);
  stalled.clear();
  await expect(supervisor.request('session.list', {})).resolves.toEqual({ ok: true });
});

it('detects a silent socket after two misses, pauses during sleep and attaches only once', async () => {
  const { supervisor, launches, stalled, calls } = await healthFixture();
  const failures: string[] = [];
  supervisor.onStatus((s) => {
    if (s.failure) failures.push(s.failure.message);
  });
  stalled.add('gateway.ping');
  power.emit('suspend');
  await vi.advanceTimersByTimeAsync(90000);
  expect(calls).not.toContain('gateway.ping');
  power.emit('resume');
  power.emit('resume');
  await vi.waitFor(() => expect(calls.filter((m) => m === 'gateway.ping')).toHaveLength(1));
  await vi.advanceTimersByTimeAsync(8000);
  await vi.waitFor(() => expect(calls.filter((m) => m === 'gateway.ping')).toHaveLength(2));
  expect(launches).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(8000);
  await vi.waitFor(() => expect(launches).toHaveLength(2));
  expect(launches[1]?.at(-1)).toBe('attach');
  stalled.clear();
  await vi.waitFor(() => expect(supervisor.getStatus().state).toBe('ready'), { timeout: 3000 });
  expect(supervisor.getStatus().pid).toBe(7812);
  expect(failures.some((f) => f.endsWith('heartbeat-timeout'))).toBe(true);
});

it('distinguishes a lost transport from a dead owner and fences failing subscribers', async () => {
  const { supervisor, launches, stalled, pending, drop, calls } = await healthFixture();
  const statuses: string[] = [];
  const unsubscribe = supervisor.onStatus(() => {
    throw new Error('old window gone');
  });
  supervisor.onStatus((s) => statuses.push(s.failure?.code ?? s.state));
  stalled.add('prompt.submit');
  const completion = supervisor.request('prompt.submit', {}).catch((e) => e);
  await vi.waitFor(() => expect(pending.has('prompt.submit')).toBe(true));
  drop();
  await vi.waitFor(() => expect(statuses).toContain('ORIA_CORE_TRANSPORT_CLOSED'));
  unsubscribe();
  await vi.waitFor(() => expect(statuses).toContain('ready'), { timeout: 3000 });
  expect(launches[1]?.at(-1)).toBe('attach');
  expect(await completion).toMatchObject({ code: 'ORIA_CORE_TRANSPORT_CLOSED' });
  expect(calls.filter((m) => m === 'prompt.submit')).toHaveLength(1);
});

it('allows one failed discovery and one bootstrap per abrupt owner loss, then exhausts the ladder', async () => {
  const { supervisor, launches, drop, failLaunch } = await healthFixture();
  failLaunch.add('attach');
  for (let attempt = 1; attempt <= 3; attempt++) {
    drop();
    await vi.waitFor(
      () =>
        expect(supervisor.getStatus()).toMatchObject({
          state: 'ready',
          pid: 7812 + attempt,
        }),
      { timeout: 3000 }
    );
    expect(supervisor.getStatus().restartAttempt).toBe(attempt);
  }
  drop();
  await vi.waitFor(() => expect(supervisor.getStatus().state).toBe('crashed'));
  await vi.advanceTimersByTimeAsync(10_000);
  expect(launches.map((args) => args.at(-1))).toEqual([
    '--bootstrap-only',
    'attach',
    '--bootstrap-only',
    'attach',
    '--bootstrap-only',
    'attach',
    '--bootstrap-only',
  ]);
});

it('honors a stop requested by a status listener between the recovery probe and bootstrap', async () => {
  const { supervisor, launches, drop, failLaunch } = await healthFixture();
  failLaunch.add('attach');
  const off = supervisor.onStatus((status) => {
    if (status.state !== 'restarting' || status.failure?.code !== 'ORIA_CORE_PROCESS_EXIT') return;
    off();
    void supervisor.stop();
  });
  drop();
  await vi.waitFor(() => expect(supervisor.getStatus().state).toBe('stopped'), { timeout: 3000 });
  await vi.advanceTimersByTimeAsync(10_000);
  expect(launches.map((args) => args.at(-1))).toEqual(['--bootstrap-only', 'attach']);
});

it('charges failed replacement bootstraps to the crash budget and never loops through discovery', async () => {
  const { supervisor, launches, drop, failLaunch } = await healthFixture();
  failLaunch.add('attach');
  failLaunch.add('--bootstrap-only');
  drop();
  await vi.waitFor(() => expect(supervisor.getStatus().state).toBe('crashed'), { timeout: 3000 });
  await vi.advanceTimersByTimeAsync(10_000);
  expect(launches.map((args) => args.at(-1))).toEqual([
    '--bootstrap-only',
    'attach',
    '--bootstrap-only',
    '--bootstrap-only',
    '--bootstrap-only',
  ]);
});

it('checks a half-open socket even without a power event, but respects intervening inbound traffic', async () => {
  const { supervisor, launches, stalled, calls } = await healthFixture();
  stalled.add('gateway.ping');
  await vi.advanceTimersByTimeAsync(15000);
  await vi.waitFor(() => expect(calls).toContain('gateway.ping'));
  await expect(supervisor.request('session.list', {})).resolves.toEqual({ ok: true });
  await vi.advanceTimersByTimeAsync(8100);
  expect(calls.filter((m) => m === 'gateway.ping')).toHaveLength(1);
  expect(launches).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(23000);
  await vi.waitFor(() => expect(launches).toHaveLength(2));
  stalled.clear();
  await vi.waitFor(() => expect(supervisor.getStatus().state).toBe('ready'), { timeout: 3000 });
  expect(launches[1]?.at(-1)).toBe('attach');
  await expect(supervisor.request('session.list', {})).resolves.toEqual({ ok: true });
});

it('expires an unanswered durable submit RPC without closing the stream or resending it', async () => {
  const { supervisor, launches, stalled, pending, calls } = await healthFixture(
    ['gateway.ping', 'prompt.receipt.by_input'],
    undefined,
    'b'.repeat(64)
  );
  stalled.add('prompt.submit');
  const rejected = vi.fn();
  const prompt = supervisor
    .request('prompt.submit', {
      submission_id: 'input-one',
      oria_input_digest: 'd'.repeat(64),
      text: 'go',
    })
    .catch(rejected);
  await vi.waitFor(() => expect(pending.has('prompt.submit')).toBe(true));
  await vi.advanceTimersByTimeAsync(1000);
  expect(rejected).toHaveBeenCalledOnce();
  expect(rejected.mock.calls[0][0].message).toMatch(/prompt.submit timed out/);
  await prompt;
  pending.get('prompt.submit')!();
  await expect(supervisor.request('prompt.receipt', { input_id: 'input-one' })).resolves.toEqual({
    ok: true,
  });
  expect(supervisor.getStatus().state).toBe('ready');
  expect(launches).toHaveLength(1);
  expect(calls.filter((m) => m === 'prompt.submit')).toHaveLength(1);
});

it.each(['owner', 'other'])(
  'rechecks the original HTTP identity when a second socket drops (%s)',
  async (owner) => {
    const { supervisor, drop, launches } = await healthFixture(
      undefined,
      ['owner', 'owner', owner],
      undefined,
      [10, 10]
    );
    const mint = vi.spyOn(gatewayHttp, 'mintGatewayHttpEndpoint').mockResolvedValue({
      baseUrl: 'http://127.0.0.1:4555',
      token: 'fresh',
    });
    for (let i = 0; i < 2; i++)
      mint.mockImplementationOnce(
        (_paths, _env, _owner, _profile, signal) =>
          new Promise((_resolve, reject) =>
            signal.addEventListener('abort', () => reject(signal.reason), { once: true })
          )
      );
    const result = supervisor.getGatewayRestEndpoint('work').catch((error) => error);
    drop();
    await vi.waitFor(() => expect(mint).toHaveBeenCalledTimes(2), { timeout: 3000 });
    drop();
    await vi.waitFor(() => expect(launches).toHaveLength(3), { timeout: 3000 });
    await vi.waitFor(() => expect(supervisor.getStatus().state).toBe('ready'), { timeout: 3000 });
    if (owner === 'owner') {
      await vi.waitFor(() => expect(mint).toHaveBeenCalledTimes(3), { timeout: 2000 });
      expect(await result).toMatchObject({ token: 'fresh' });
    } else {
      expect(await result).toBeInstanceOf(Error);
      expect(mint).toHaveBeenCalledTimes(2);
    }
    expect(
      mint.mock.calls.every(
        ([, , current, profile]) => current.instanceId === 'owner' && profile === 'work'
      )
    ).toBe(true);
  }
);

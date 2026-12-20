import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import http, { createServer as createHttpServer } from 'node:http';
import net, { createConnection, type AddressInfo } from 'node:net';
import { Duplex } from 'node:stream';
import { setImmediate as tick } from 'node:timers/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createRfbServerHandshakeFilter,
  prioritizeRfbSecurityTypes,
  startRfbWsBridge,
} from '../../electron/modules/sandbox/rfb-ws-bridge';

vi.mock('node:http', async (load) => {
  const original = await load<typeof import('node:http')>();
  return { ...original, createServer: vi.fn(original.createServer) };
});
vi.mock('node:net', async (load) => {
  const original = await load<typeof import('node:net')>();
  return { ...original, createConnection: vi.fn(original.createConnection) };
});

const closures: Array<() => Promise<void>> = [];
afterEach(async () => {
  try {
    await Promise.all(closures.splice(0).map((close) => close()));
  } finally {
    vi.restoreAllMocks();
    vi.mocked(createConnection).mockReset();
    vi.mocked(createHttpServer).mockReset();
    vi.unstubAllEnvs();
  }
});

function masked(opcode: number, payload: Buffer = Buffer.alloc(0), final = true) {
  const length = payload.length;
  const extended = length < 126 ? 0 : length < 65536 ? 2 : 8;
  const header = Buffer.alloc(2 + extended + 4);
  header[0] = opcode | (final ? 0x80 : 0);
  header[1] = 0x80 | (extended === 0 ? length : extended === 2 ? 126 : 127);
  if (extended === 2) header.writeUInt16BE(length, 2);
  if (extended === 8) header.writeBigUInt64BE(BigInt(length), 2);
  const mask = randomBytes(4);
  mask.copy(header, 2 + extended);
  return Buffer.concat([header, payload.map((byte, i) => byte ^ mask[i % 4])]);
}

function decodeServerFrame(frame: Buffer) {
  expect(frame[0] & 0xf0).toBe(0x80);
  expect(frame[1] & 0x80).toBe(0);
  const tag = frame[1];
  const length =
    tag === 126 ? frame.readUInt16BE(2) : tag === 127 ? Number(frame.readBigUInt64BE(2)) : tag;
  const payload = frame.subarray(tag === 126 ? 4 : tag === 127 ? 10 : 2);
  expect(length).toBe(payload.length);
  expect(tag).toBe(length < 126 ? length : length < 65536 ? 126 : 127);
  return { opcode: frame[0] & 0x0f, payload };
}

// Drive the same public bridge through split and coalesced TCP reads deterministically.
// Only listen/connect are replaced; all parsing, masking and stream flow control run normally.
async function memoryBridge() {
  const server = http.createServer();
  // Supply parsed upgrade requests below in place of the HTTP parser.
  server.removeAllListeners('connection');
  vi.mocked(createHttpServer).mockReturnValueOnce(server);
  vi.spyOn(server, 'listen').mockImplementation((...args) => {
    expect(args.slice(0, 2)).toEqual([0, '127.0.0.1']);
    (args.at(-1) as () => void)();
    return server;
  });
  vi.spyOn(server, 'address').mockReturnValue({
    address: '127.0.0.1',
    port: 35000,
    family: 'IPv4',
  });
  const targets: Duplex[] = [];
  const received: Buffer[] = [];
  const connect = vi.mocked(createConnection).mockImplementation(() => {
    const target = new Duplex({
      read() {},
      write(chunk, _encoding, cb) {
        received.push(Buffer.from(chunk));
        cb();
      },
    });
    targets.push(target);
    return target as net.Socket;
  });
  const bridge = await startRfbWsBridge(5900);
  closures.push(bridge.close);
  const url = new URL(bridge.wsUrl);
  expect(url.pathname).toMatch(/^\/[a-f0-9]{32}$/);
  function upgrade(
    overrides: {
      path?: string;
      method?: string;
      headers?: Record<string, string | undefined>;
    } = {},
    head: Buffer = Buffer.alloc(0)
  ) {
    const writes: Buffer[] = [];
    const client = new Duplex({
      read() {},
      write(chunk, _encoding, cb) {
        writes.push(Buffer.from(chunk));
        cb();
      },
    });
    // The HTTP parser owns the connection until it emits upgrade with any unconsumed head.
    const req = {
      method: overrides.method ?? 'GET',
      url: overrides.path ?? url.pathname,
      httpVersion: '1.1',
      headers: {
        host: url.host,
        origin: 'null',
        connection: 'keep-alive, Upgrade',
        upgrade: 'websocket',
        'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
        'sec-websocket-version': '13',
        ...overrides.headers,
      },
    };
    server.emit('connection', client);
    server.emit('upgrade', req, client, head);
    const headers = writes.shift()!.toString();
    return { client, writes, headers };
  }
  return { ...bridge, url, upgrade, connect, targets, received };
}

describe('RFB WebSocket bridge', () => {
  it('rejects invalid target ports before opening a listener', async () => {
    for (const value of [0, -1, 65536, 1.5, NaN, Infinity]) {
      await expect(startRfbWsBridge(value)).rejects.toThrow('port');
    }
  });

  it('authenticates the path and handshake before opening any target socket', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('ELECTRON_RENDERER_URL', 'http://localhost:4188');
    const { upgrade, url, connect } = await memoryBridge();
    const wrongToken = url.pathname.slice(0, -1) + (url.pathname.endsWith('0') ? '1' : '0');
    const denied = [
      { method: 'POST' },
      { path: '/' },
      { path: wrongToken },
      { path: url.pathname + '?extra' },
      ...[
        { origin: 'https://external.invalid' },
        { origin: 'http://localhost:4188' },
        { origin: 'file:///some/page' },
        { host: 'external.invalid' },
        { connection: 'keep-alive' },
        { upgrade: 'h2c' },
        { 'sec-websocket-version': '8' },
        { 'sec-websocket-key': 'not a key' },
        { 'sec-websocket-protocol': 'base64' },
        { 'sec-websocket-protocol': 'binary, binary' },
        { 'sec-websocket-protocol': 'binary, invalid value' },
      ].map((headers) => ({ headers })),
    ];
    for (const request of denied) expect(upgrade(request).headers).toMatch(/^HTTP\/1.1 403/);
    expect(connect).not.toHaveBeenCalled();
    for (const origin of ['null', 'file://', undefined]) {
      const { headers, client } = upgrade({ headers: { origin } });
      expect(headers).toContain('101 Switching Protocols');
      // RFC 6455 section 1.3 handshake example.
      expect(headers).toContain('Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=');
      client.destroy();
    }
    expect(connect).toHaveBeenCalledTimes(3);
    expect(connect).toHaveBeenCalledWith({ host: '127.0.0.1', port: 5900 });
  });

  it.each(['ELECTRON_RENDERER_URL', 'VITE_DEV_SERVER_URL'])(
    'allows the exact configured local dev origin via %s',
    async (setting) => {
      vi.stubEnv('NODE_ENV', 'development');
      vi.stubEnv('ELECTRON_RENDERER_URL', '');
      vi.stubEnv(setting, 'http://localhost:3711/renderer/');
      const bridge = await memoryBridge();
      const allowed = bridge.upgrade({
        headers: { origin: 'http://localhost:3711', 'sec-websocket-protocol': 'binary' },
      });
      expect(allowed.headers).toContain('101 Switching Protocols');
      expect(allowed.headers).toContain('Sec-WebSocket-Protocol: binary');
      allowed.client.destroy();
      for (const origin of [
        'http://127.0.0.1:3711',
        'http://localhost:3710',
        'http://localhost:3711.invalid',
      ]) {
        expect(bridge.upgrade({ headers: { origin } }).headers).toContain('403');
      }
    }
  );

  it('accepts the default development renderer only when both overrides are empty', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('ELECTRON_RENDERER_URL', '');
    vi.stubEnv('VITE_DEV_SERVER_URL', '');
    const bridge = await memoryBridge();
    expect(bridge.upgrade({ headers: { origin: 'http://localhost:4188' } }).headers).toContain(
      '101 Switching Protocols'
    );
    expect(bridge.upgrade({ headers: { origin: 'http://127.0.0.1:4188' } }).headers).toContain(
      '403'
    );
  });

  it('pauses each sender on backpressure and tears down both transports on repeated close', async () => {
    const bridge = await memoryBridge();
    const { client, writes } = bridge.upgrade();
    const target = bridge.targets[0];
    const large = randomBytes(256 * 1024);
    target.cork();
    client.push(Buffer.concat([masked(2, large), masked(2, Buffer.from('end'))]));
    await tick();
    expect(target.writableNeedDrain).toBe(true);
    expect(target.writableLength).toBe(large.length);
    target.uncork();
    await tick();
    expect(bridge.received[0].equals(large)).toBe(true);
    expect(bridge.received[1].toString()).toBe('end');

    client.cork();
    target.push(large);
    target.push(Buffer.from('end'));
    await tick();
    expect(target.isPaused()).toBe(true);
    expect(writes).toHaveLength(0);
    client.uncork();
    await tick();
    expect(decodeServerFrame(writes[0]).payload.equals(large)).toBe(true);
    expect(decodeServerFrame(writes[1]).payload.toString()).toBe('end');
    await Promise.all([bridge.close(), bridge.close()]);
    expect(client.destroyed && target.destroyed).toBe(true);
  });

  it('relays all binary length boundaries, split headers, coalesced frames and fragmented messages with control frames', async () => {
    const bridge = await memoryBridge();
    const first = masked(2, Buffer.from('first'), false);
    const { client, writes } = bridge.upgrade({}, first.subarray(0, 1));
    for (const byte of first.subarray(1)) {
      client.push(Buffer.of(byte));
      await tick();
    }
    client.push(
      Buffer.concat([
        masked(9, Buffer.from('ping')),
        masked(10),
        masked(0, Buffer.from('last')),
        masked(2),
      ])
    );
    const sizes = [1, 125, 126, 65535, 65536, 128 * 1024 + 1];
    const payloads = sizes.map((size) => randomBytes(size));
    // A lone 'R' is a partial RFB banner. Keep this framing test in raw mode.
    payloads[0][0] = 0x00;
    for (const payload of payloads) {
      const data = masked(2, payload);
      for (let pos = 0; pos < data.length; pos += 8191) {
        client.push(data.subarray(pos, pos + 8191));
        await tick();
      }
      bridge.targets[0].push(payload);
    }
    await tick();
    expect(bridge.received.map((p) => p.length)).toEqual([5, 4, ...sizes]);
    expect(bridge.received[0].toString() + bridge.received[1].toString()).toBe('firstlast');
    const pong = decodeServerFrame(writes.shift()!);
    expect(pong).toEqual({ opcode: 10, payload: Buffer.from('ping') });
    expect(writes).toHaveLength(sizes.length);
    for (const [i, packet] of writes.entries()) {
      const { opcode, payload } = decodeServerFrame(packet);
      expect(opcode).toBe(2);
      expect(payload.equals(payloads[i])).toBe(true);
      expect(bridge.received[i + 2].equals(payloads[i])).toBe(true);
    }
    const close = Buffer.from([3, 232, 111, 107]);
    client.push(masked(8, close));
    await tick();
    expect(decodeServerFrame(writes.at(-1)!)).toEqual({ opcode: 8, payload: close });
    expect(client.destroyed && bridge.targets[0].destroyed).toBe(true);
  });

  it('closes the target on malformed, unsupported, and oversize frames', async () => {
    const bridge = await memoryBridge();
    const violations: Array<[Buffer, number]> = [
      [Buffer.of(0x82, 0), 1002],
      [Buffer.of(0xc2, 0x80), 1002],
      [masked(1), 1003],
      [masked(3), 1002],
      [masked(0), 1002],
      [Buffer.concat([masked(2, Buffer.alloc(0), false), masked(2)]), 1002],
      [masked(9, Buffer.alloc(0), false), 1002],
      [masked(9, Buffer.alloc(126)), 1002],
      [Buffer.from('82fe000100000000', 'hex'), 1002],
      [Buffer.from('82ff000000000000ffff00000000', 'hex'), 1002],
      [Buffer.from('82ff800000000000000000000000', 'hex'), 1002],
      [Buffer.from('82ff000000000080000100000000', 'hex'), 1009],
      [masked(8, Buffer.of(0)), 1002],
      [masked(8, Buffer.of(3, 237)), 1002],
      [masked(8, Buffer.of(3, 232, 255)), 1007],
    ];
    for (const [input, code] of violations) {
      const { client, writes } = bridge.upgrade({}, input);
      await tick();
      const close = decodeServerFrame(writes[0]);
      expect(close.opcode).toBe(8);
      expect(close.payload.readUInt16BE()).toBe(code);
      expect(client.destroyed && bridge.targets.at(-1)!.destroyed).toBe(true);
    }
    expect(bridge.received).toEqual([]);
  });

  it('exchanges real browser WebSocket frames with a loopback TCP echo server and closes active sockets', async () => {
    const devOrigin = 'http://localhost:5173';
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('ELECTRON_RENDERER_URL', devOrigin);
    const peers = new Set<net.Socket>();
    const echo = net.createServer((peer) => {
      peers.add(peer);
      peer.once('close', () => peers.delete(peer));
      peer.pipe(peer);
    });
    const listening = once(echo, 'listening');
    echo.listen(0, '127.0.0.1');
    await listening;
    closures.push(
      () =>
        new Promise<void>((resolve) => {
          for (const peer of peers) peer.destroy();
          echo.close(() => resolve());
        })
    );
    const bridge = await startRfbWsBridge((echo.address() as AddressInfo).port);
    closures.push(bridge.close);
    const url = new URL(bridge.wsUrl);
    expect(url.hostname).toBe('127.0.0.1');
    expect(url.pathname).toMatch(/^\/[a-f0-9]{32}$/);
    for (const [path, origin] of [
      ['/wrong', devOrigin],
      [url.pathname, 'https://untrusted.invalid'],
    ]) {
      const status = await new Promise<number | undefined>((resolve, reject) => {
        http
          .get(
            {
              hostname: url.hostname,
              port: url.port,
              path,
              headers: {
                Connection: 'Upgrade',
                Upgrade: 'websocket',
                Origin: origin,
                'Sec-WebSocket-Version': '13',
                'Sec-WebSocket-Key': randomBytes(16).toString('base64'),
              },
            },
            (response) => {
              response.resume();
              resolve(response.statusCode);
            }
          )
          .on('error', reject);
      });
      expect(status).toBe(403);
    }
    expect(peers.size).toBe(0);
    // The browser API handles binary messages but exposes no ping method. Use a raw
    // HTTP upgrade for control frames and the browser client for the RFB byte stream.
    const request = http.request({
      hostname: url.hostname,
      port: url.port,
      path: url.pathname,
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        Origin: devOrigin,
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': randomBytes(16).toString('base64'),
      },
    });
    const upgrade = once(request, 'upgrade');
    request.end();
    const [, control, head] = await upgrade;
    const reply: Buffer[] = [head];
    control.on('data', (part: Buffer) => reply.push(part));
    const end = once(control, 'end');
    control.write(Buffer.concat([masked(9, Buffer.from('ping')), masked(8, Buffer.of(3, 232))]));
    await end;
    control.destroy();
    expect(Buffer.concat(reply)).toEqual(Buffer.from('8a0470696e67880203e8', 'hex'));
    await vi.waitFor(() => expect(peers.size).toBe(0));

    const wsReq = http.request({
      hostname: url.hostname,
      port: url.port,
      path: url.pathname,
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        Origin: devOrigin,
        'Sec-WebSocket-Protocol': 'binary',
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': randomBytes(16).toString('base64'),
      },
    });
    const wsUpgrade = once(wsReq, 'upgrade');
    wsReq.end();
    const [wsRes, wsSocket, wsHead] = (await wsUpgrade) as [
      http.IncomingMessage,
      net.Socket,
      Buffer,
    ];
    closures.push(async () => {
      wsSocket.destroy();
    });
    expect(wsRes.headers['sec-websocket-protocol']).toBe('binary');

    let incoming = Buffer.from(wsHead);
    const readServerBinaryPayload = (expectedBytes: number) =>
      new Promise<Buffer>((resolve, reject) => {
        const payloads: Buffer[] = [];
        let collected = 0;
        const drain = () => {
          while (incoming.length >= 2) {
            const b1 = incoming[1];
            let len = b1 & 0x7f;
            let offset = 2;
            if (len === 126) {
              if (incoming.length < 4) return;
              len = incoming.readUInt16BE(2);
              offset = 4;
            } else if (len === 127) {
              if (incoming.length < 10) return;
              len = Number(incoming.readBigUInt64BE(2));
              offset = 10;
            }
            if (incoming.length < offset + len) return;
            const chunk = incoming.subarray(offset, offset + len);
            incoming = incoming.subarray(offset + len);
            payloads.push(Buffer.from(chunk));
            collected += chunk.length;
            if (collected >= expectedBytes) {
              cleanup();
              resolve(Buffer.concat(payloads));
              return;
            }
          }
        };
        const onData = (part: Buffer) => {
          incoming = Buffer.concat([incoming, part]);
          drain();
        };
        const onClose = () => {
          cleanup();
          reject(new Error('WebSocket closed before TCP echo'));
        };
        const cleanup = () => {
          wsSocket.off('data', onData);
          wsSocket.off('close', onClose);
        };
        wsSocket.on('data', onData);
        wsSocket.on('close', onClose);
        drain();
      });

    for (const length of [16, 1024, 160 * 1024]) {
      const data = randomBytes(length);
      const echoed = readServerBinaryPayload(data.length);
      wsSocket.write(masked(2, data));
      expect((await echoed).equals(data)).toBe(true);
    }
    expect(peers.size).toBe(1);
    const peerClosed = once([...peers][0], 'close');
    const wsClosed = once(wsSocket, 'close');
    await Promise.all([bridge.close(), bridge.close(), wsClosed, peerClosed]);
    expect(peers.size).toBe(0);
    const retry = net.createConnection({ host: url.hostname, port: Number(url.port) });
    const [error] = await once(retry, 'error');
    expect(error.code).toBe('ECONNREFUSED');
  });

  it('promotes VNC Auth (2) ahead of Apple ARD (30) for macOS while preserving all other OS lists', () => {
    // macOS Screen Sharing / Remote Management with VNC password enabled
    expect([...prioritizeRfbSecurityTypes(Uint8Array.from([30, 33, 36, 2, 35]))]).toEqual([
      2, 30, 33, 36, 35,
    ]);
    // macOS without VNC password enabled (ARD-only fallback preserved)
    expect([...prioritizeRfbSecurityTypes(Uint8Array.from([30, 33, 36, 35]))]).toEqual([
      30, 33, 36, 35,
    ]);
    // Linux / Windows / Docker VNC servers stay untouched
    expect([...prioritizeRfbSecurityTypes(Uint8Array.from([2]))]).toEqual([2]);
    expect([...prioritizeRfbSecurityTypes(Uint8Array.from([1]))]).toEqual([1]);
    expect([...prioritizeRfbSecurityTypes(Uint8Array.from([19, 2]))]).toEqual([19, 2]);
    expect([...prioritizeRfbSecurityTypes(Uint8Array.from([16, 2]))]).toEqual([16, 2]);
  });

  it('reorders fragmented RFB 3.889 macOS security types and passes RFB 3.3 / raw streams through', () => {
    const filter = createRfbServerHandshakeFilter();
    expect(filter(Buffer.from('RFB 003.'))).toBeNull();
    expect(filter(Buffer.from('889\n'))?.toString('ascii')).toBe('RFB 003.889\n');
    expect(filter(Buffer.from([5, 30, 33]))).toBeNull();
    expect([...(filter(Buffer.from([36, 2, 35])) ?? [])]).toEqual([5, 2, 30, 33, 36, 35]);
    // Subsequent framebuffer bytes pass through unmodified
    const payload = Buffer.from([0xde, 0xad, 0xbe, 0xef]);
    expect(filter(payload)).toBe(payload);

    // RFB 3.3 passes through without waiting for a security-types list
    const filter33 = createRfbServerHandshakeFilter();
    const b33 = filter33(Buffer.from('RFB 003.003\n'));
    expect(b33?.toString('ascii')).toBe('RFB 003.003\n');
    const sec33 = Buffer.from([0, 0, 0, 2]);
    expect(filter33(sec33)).toBe(sec33);

    // Non-RFB arbitrary binary stream passes through immediately
    const partial = createRfbServerHandshakeFilter();
    expect(partial(Buffer.from('R'))).toBeNull();
    expect(partial(Buffer.from([0, 1]))).toEqual(Buffer.from([0x52, 0, 1]));
    const filterRaw = createRfbServerHandshakeFilter();
    const raw = Buffer.from([0x01, 0x02]);
    expect(filterRaw(raw)).toEqual(raw);
  });
});

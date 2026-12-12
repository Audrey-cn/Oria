import { isUtf8 } from 'node:buffer';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage } from 'node:http';
import { createConnection, type AddressInfo, type Socket } from 'node:net';
import type { Duplex } from 'node:stream';

const loopback = '127.0.0.1';
const maxMessageBytes = 8 * 1024 * 1024;
const websocketGuid = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const RFB_BANNER_LENGTH = 12;
const RFB_BANNER_PREFIX = Buffer.from('RFB ');
const RFB_SECURITY_TYPE_VNC_AUTH = 2;
const RFB_SECURITY_TYPE_ARD = 30;

/**
 * macOS Screen Sharing / Remote Management advertises Apple ARD (30) ahead of
 * standard VNC Auth (2) — e.g. `[30, 33, 36, 2, 35]`. noVNC picks the first
 * supported type in server order, so it selects ARD (30), which macOS 14/15
 * frequently rejects even with valid OS credentials. When both VNC Auth (2)
 * and ARD (30) are offered, promote 2 ahead of 30 while preserving all other
 * security types (Linux, Windows, Docker, and ARD-only macOS stay untouched).
 */
export function prioritizeRfbSecurityTypes(types: Uint8Array): Buffer {
  const vncIndex = types.indexOf(RFB_SECURITY_TYPE_VNC_AUTH);
  const ardIndex = types.indexOf(RFB_SECURITY_TYPE_ARD);
  if (vncIndex === -1 || ardIndex === -1 || vncIndex < ardIndex) {
    return Buffer.from(types);
  }
  const reordered = Buffer.allocUnsafe(types.length);
  reordered[0] = RFB_SECURITY_TYPE_VNC_AUTH;
  let offset = 1;
  for (let i = 0; i < types.length; i++) {
    if (i === vncIndex) continue;
    reordered[offset++] = types[i];
  }
  return reordered;
}

export function createRfbServerHandshakeFilter(): (chunk: Buffer) => Buffer | null {
  let stage: 'banner' | 'security-types' | 'passthrough' = 'banner';
  let pending: Buffer = Buffer.alloc(0);

  return (chunk: Buffer): Buffer | null => {
    if (stage === 'passthrough') return chunk;
    pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;

    if (stage === 'banner') {
      const prefixCheckLen = Math.min(pending.length, RFB_BANNER_PREFIX.length);
      for (let i = 0; i < prefixCheckLen; i++) {
        if (pending[i] !== RFB_BANNER_PREFIX[i]) {
          const out = pending;
          pending = Buffer.alloc(0);
          stage = 'passthrough';
          return out;
        }
      }
      if (pending.length < RFB_BANNER_LENGTH) return null;
      const banner = pending.subarray(0, RFB_BANNER_LENGTH);
      const match = /^RFB (\d{3})\.(\d{3})\n$/.exec(banner.toString('ascii'));
      if (!match) {
        const out = pending;
        pending = Buffer.alloc(0);
        stage = 'passthrough';
        return out;
      }
      const major = Number(match[1]);
      const minor = Number(match[2]);
      const rest = pending.subarray(RFB_BANNER_LENGTH);
      pending = Buffer.alloc(0);
      if (major < 3 || (major === 3 && minor < 7)) {
        stage = 'passthrough';
        return rest.length ? Buffer.concat([banner, rest]) : banner;
      }
      stage = 'security-types';
      if (!rest.length) return banner;
      pending = rest;
      // Fall through to inspect security-types if the server coalesced them.
      const count = pending[0];
      if (count === 0) {
        const out = Buffer.concat([banner, pending]);
        pending = Buffer.alloc(0);
        stage = 'passthrough';
        return out;
      }
      if (pending.length < 1 + count) return banner;
      const reordered = prioritizeRfbSecurityTypes(pending.subarray(1, 1 + count));
      const tail = pending.subarray(1 + count);
      pending = Buffer.alloc(0);
      stage = 'passthrough';
      return Buffer.concat([banner, Buffer.from([count]), reordered, tail]);
    }

    // stage === 'security-types'
    const count = pending[0];
    if (count === 0) {
      const out = pending;
      pending = Buffer.alloc(0);
      stage = 'passthrough';
      return out;
    }
    if (pending.length < 1 + count) return null;
    const reordered = prioritizeRfbSecurityTypes(pending.subarray(1, 1 + count));
    const tail = pending.subarray(1 + count);
    pending = Buffer.alloc(0);
    stage = 'passthrough';
    return tail.length
      ? Buffer.concat([Buffer.from([count]), reordered, tail])
      : Buffer.concat([Buffer.from([count]), reordered]);
  };
}

function developmentOrigin(): string | undefined {
  if (process.env.NODE_ENV !== 'development') return;
  const configured =
    process.env.ELECTRON_RENDERER_URL || process.env.VITE_DEV_SERVER_URL || 'http://localhost:4188';
  try {
    const url = new URL(configured);
    if (
      ['http:', 'https:'].includes(url.protocol) &&
      ['localhost', loopback, '[::1]'].includes(url.hostname)
    )
      return url.origin;
  } catch {
    // A malformed development URL grants no additional origin.
  }
}

function validUpgrade(
  req: IncomingMessage,
  host: string,
  token: Buffer,
  devOrigin?: string
): boolean {
  const { headers } = req;
  const path = req.url ?? '';
  if (
    !/^\/[0-9a-f]{32}$/.test(path) ||
    !timingSafeEqual(token, Buffer.from(path.slice(1), 'hex'))
  ) {
    return false;
  }
  const origin = headers.origin;
  const key = headers['sec-websocket-key'];
  return (
    req.method === 'GET' &&
    req.httpVersion === '1.1' &&
    headers.host === host &&
    (origin === undefined || origin === 'null' || origin === 'file://' || origin === devOrigin) &&
    headers.upgrade?.toLowerCase() === 'websocket' &&
    !!headers.connection
      ?.toLowerCase()
      .split(',')
      .some((value) => value.trim() === 'upgrade') &&
    headers['sec-websocket-version'] === '13' &&
    typeof key === 'string' &&
    /^[A-Za-z0-9+/]{21}[AQgw]==$/.test(key)
  );
}

// Server frames are always final and unmasked.
function frame(opcode: number, payload: Buffer): Buffer {
  const length = payload.length;
  const headerSize = length <= 125 ? 2 : length <= 65535 ? 4 : 10;
  const data = Buffer.allocUnsafe(headerSize + length);
  data[0] = 0x80 | opcode;
  data[1] = headerSize === 2 ? length : headerSize === 4 ? 126 : 127;
  if (headerSize === 4) data.writeUInt16BE(length, 2);
  if (headerSize === 10) data.writeBigUInt64BE(BigInt(length), 2);
  payload.copy(data, headerSize);
  return data;
}

function closeCode(code: number): Buffer {
  const payload = Buffer.alloc(2);
  payload.writeUInt16BE(code);
  return payload;
}

function closeReply(payload: Buffer): Buffer {
  if (payload.length === 0) return payload;
  if (payload.length === 1) return closeCode(1002);
  const code = payload.readUInt16BE();
  const valid =
    (code >= 1000 && code <= 1014 && ![1004, 1005, 1006].includes(code)) ||
    (code >= 3000 && code <= 4999);
  if (!valid) return closeCode(1002);
  return isUtf8(payload.subarray(2)) ? payload : closeCode(1007);
}

function relay(client: Duplex, target: Socket, head: Buffer) {
  let ending = false;
  function finish(payload: Buffer) {
    if (ending || client.destroyed) return;
    ending = true;
    target.destroy();
    // Give a slow reader a bounded interval to receive the close frame.
    const timeout = setTimeout(() => client.destroy(), 1000);
    timeout.unref();
    client.once('close', () => clearTimeout(timeout));
    client.end(frame(8, payload), () => client.destroy());
  }

  // Read each complete field from Node's bounded socket queue. A split header
  // or mask stays there until complete, without repeatedly copying a growing frame.
  let prefix: Buffer | null = null;
  let payloadSize = 0;
  let mask: Buffer | null = null;
  let fragmented = false;
  let messageBytes = 0;

  function pump() {
    while (!ending && !target.destroyed && !client.writableNeedDrain && !target.writableNeedDrain) {
      prefix ??= client.read(2) as Buffer | null;
      if (!prefix || prefix.length !== 2) return;
      const opcode = prefix[0] & 0x0f;
      const final = (prefix[0] & 0x80) !== 0;
      const lengthTag = prefix[1] & 0x7f;
      if (!mask) {
        if ((prefix[0] & 0x70) !== 0 || (prefix[1] & 0x80) === 0) return finish(closeCode(1002));
        if (opcode === 1) return finish(closeCode(1003));
        if (![0, 2, 8, 9, 10].includes(opcode)) return finish(closeCode(1002));
        if (opcode >= 8 && (!final || lengthTag > 125)) return finish(closeCode(1002));
        if (opcode < 8 && (opcode === 0) !== fragmented) return finish(closeCode(1002));

        const extended = lengthTag === 127 ? 8 : lengthTag === 126 ? 2 : 0;
        const fields = client.read(extended + 4) as Buffer | null;
        if (!fields || fields.length !== extended + 4) return;
        let length = BigInt(lengthTag);
        if (extended === 8) length = fields.readBigUInt64BE();
        if (extended === 2) length = BigInt(fields.readUInt16BE());
        if (
          (extended === 8 && (length < 65536n || length >= 1n << 63n)) ||
          (extended === 2 && length < 126n)
        ) {
          return finish(closeCode(1002));
        }
        if (length > BigInt(maxMessageBytes)) return finish(closeCode(1009));
        payloadSize = Number(length);
        mask = fields.subarray(extended);
        if (opcode < 8) {
          messageBytes += payloadSize;
          if (messageBytes > maxMessageBytes) return finish(closeCode(1009));
          fragmented = !final;
          if (final) messageBytes = 0;
        }
      }
      const payload =
        payloadSize === 0 ? Buffer.alloc(0) : (client.read(payloadSize) as Buffer | null);
      if (!payload || payload.length !== payloadSize) return;
      for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
      prefix = null;
      mask = null;
      if (opcode === 8) return finish(closeReply(payload));
      if (opcode === 9) client.write(frame(10, payload));
      if (opcode < 8 && payload.length) target.write(payload);
    }
  }

  client.once('error', () => client.destroy());
  client.once('end', () => {
    if (!ending) client.destroy();
  });
  client.once('close', () => target.destroy());
  target.once('error', () => finish(closeCode(1011)));
  target.once('close', () => finish(closeCode(1000)));
  const filterServerChunk = createRfbServerHandshakeFilter();
  target.on('data', (payload: Buffer) => {
    const out = filterServerChunk(payload);
    if (out && out.length && !ending && !client.write(frame(2, out))) target.pause();
  });
  target.on('drain', pump);
  client.on('drain', () => {
    pump();
    if (!client.writableNeedDrain && !ending) target.resume();
  });
  if (head.length) client.unshift(head);
  client.on('readable', pump);
  pump();
}

export async function startRfbWsBridge(
  targetTcpPort: number,
  options?: { singleClient?: boolean }
): Promise<{
  wsUrl: string;
  close(): Promise<void>;
}> {
  if (!Number.isInteger(targetTcpPort) || targetTcpPort < 1 || targetTcpPort > 65535) {
    throw new RangeError('Invalid RFB target port');
  }
  const singleClient = options?.singleClient === true;
  const token = randomBytes(16);
  const devOrigin = developmentOrigin();
  const sockets = new Set<Duplex>();
  let activePair: { client: Duplex; target: Socket } | null = null;
  let handoffQueue: Promise<void> = Promise.resolve();
  function track(socket: Duplex) {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  }
  function closeActivePair(): Promise<void> {
    const previous = activePair;
    activePair = null;
    if (!previous) return Promise.resolve();
    const { client: prevClient, target: prevTarget } = previous;
    if (!prevClient.destroyed) prevClient.destroy();
    if (prevTarget.destroyed) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 150);
      timer.unref();
      prevTarget.once('close', () => {
        clearTimeout(timer);
        resolve();
      });
      prevTarget.destroy();
    });
  }
  const server = createServer({ maxHeaderSize: 8192, headersTimeout: 5000 }, (_req, res) => {
    res.writeHead(403, { Connection: 'close' }).end();
  });
  server.maxConnections = 16;
  server.on('connection', track);
  let host = '';
  server.on('upgrade', (req, client, head) => {
    const protocol = req.headers['sec-websocket-protocol'];
    const protocols = typeof protocol === 'string' ? protocol.split(',').map((p) => p.trim()) : [];
    const binary =
      protocols.includes('binary') &&
      new Set(protocols).size === protocols.length &&
      protocols.every((p) => /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(p));
    if (!validUpgrade(req, host, token, devOrigin) || (protocol !== undefined && !binary)) {
      client.on('error', () => client.destroy());
      client.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n', () =>
        client.destroy()
      );
      return;
    }
    const accept = createHash('sha1')
      .update(req.headers['sec-websocket-key']! + websocketGuid)
      .digest('base64');
    client.write(
      [
        'HTTP/1.1 101 Switching Protocols',
        'Upgrade: websocket',
        'Connection: Upgrade',
        'Sec-WebSocket-Accept: ' + accept,
        ...(binary ? ['Sec-WebSocket-Protocol: binary'] : []),
        '',
        '',
      ].join('\r\n')
    );
    const connectTarget = () => {
      if (client.destroyed) return;
      const target = createConnection({ host: loopback, port: targetTcpPort });
      track(target);
      if (singleClient) {
        const pair = { client, target };
        activePair = pair;
        target.once('close', () => {
          if (activePair === pair) activePair = null;
        });
      }
      relay(client, target, head);
    };
    if (singleClient) {
      handoffQueue = handoffQueue
        .then(() => closeActivePair())
        .then(() => {
          connectTarget();
        });
    } else {
      connectTarget();
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, loopback, () => {
      host = loopback + ':' + (server.address() as AddressInfo).port;
      server.off('error', reject);
      resolve();
    });
  });
  let closing: Promise<void> | undefined;
  return {
    wsUrl: 'ws://' + host + '/' + token.toString('hex'),
    close() {
      if (closing) return closing;
      const stopped = new Promise<void>((resolve) => server.close(() => resolve()));
      const disconnected = Array.from(
        sockets,
        (socket) =>
          new Promise<void>((resolve) => {
            socket.once('close', resolve);
            socket.destroy();
          })
      );
      closing = Promise.all([stopped, ...disconnected]).then(() => undefined);
      return closing;
    },
  };
}

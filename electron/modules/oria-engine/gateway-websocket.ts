import { GATEWAY_UPGRADE_MS } from '../../shared/startup-budgets';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import WebSocket from 'ws';
import type { OriaCoreJsonRpcClient } from './json-rpc-client';

export const GATEWAY_FRAME_BYTES = 24 * 1024 * 1024;
const PROTOCOL = 'oria-core-gateway-v1';

export interface GatewayTransport {
  readonly pid?: number;
  write(line: string): void;
  disconnect(options?: { closeStdin?: boolean; graceMs?: number }): Promise<void>;
}

export interface GatewayHttpOwner {
  origin: string;
  instanceId: string;
}

function parseHandshake(line: string) {
  const data = JSON.parse(line);
  const url = new URL(data.ws_url);
  if (
    !['ws:', 'wss:'].includes(url.protocol) ||
    !(url.hostname === '[::1]' || /^127(?:\.\d{1,3}){3}$/.test(url.hostname)) ||
    url.username ||
    url.password ||
    url.pathname !== '/api/ws' ||
    url.search ||
    url.hash ||
    typeof data.ticket !== 'string' ||
    !/^[A-Za-z0-9_-]{1,256}$/.test(data.ticket)
  )
    throw new Error('Invalid gateway handshake');

  // Only grant HTTP credentials to the same loopback listener as the authenticated socket.
  const origin = url.origin.replace(/^ws/, 'http');
  return {
    url: url.href,
    ticket: data.ticket as string,
    pid: Number.isSafeInteger(data.pid) && data.pid > 0 ? Number(data.pid) : undefined,
    httpOwner:
      data.native_http === true &&
      typeof data.api_origin === 'string' &&
      URL.canParse(data.api_origin) &&
      new URL(data.api_origin).href === origin + '/' &&
      typeof data.instance_id === 'string' &&
      data.instance_id
        ? { origin, instanceId: String(data.instance_id) }
        : null,
  };
}

/** One generation: reap the bootstrap and drain its pipes before opening the socket. */
export class GatewayWebSocket implements GatewayTransport {
  pid?: number;
  httpOwner: GatewayHttpOwner | null = null;
  readonly lifetime = new AbortController();
  // Close 1006 alone cannot distinguish local rejection from a dropped peer.
  // Keep a closed vocabulary here. Neither payloads nor upgrade headers are safe.
  private fault?:
    'heartbeat-timeout' | 'rpc-closed' | 'frame-limit' | 'invalid-frame' | 'connection-reset';
  private received = 0;
  get inboundRevision() {
    return this.received;
  }
  private socket?: WebSocket;
  private closing = false;
  private closed!: () => void;
  private readonly done = new Promise<void>((resolve) => {
    this.closed = resolve;
  });

  constructor(
    private stopBootstrap?: () => Promise<void>,
    private profileVault = false,
    private readonly vaultContinuity?: string
  ) {}

  attach(
    child: ChildProcessWithoutNullStreams,
    client: OriaCoreJsonRpcClient,
    onExit: (code: number | null, signal: NodeJS.Signals | null, reason?: string) => void
  ) {
    let output = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('error', () => {
      // A partial receipt must not authorize an upgrade, even if it happens
      // to parse. A late bootstrap event cannot retire the attached socket.
      if (!this.socket) void this.disconnect();
    });
    child.stdout.on('data', (chunk: string) => {
      if (this.closing) return;
      if (output.length + chunk.length > 65536) {
        void this.disconnect();
        return;
      }
      output += chunk;
    });
    const finish = (code: number | null, signal: NodeJS.Signals | null, reason?: string) => {
      this.closing = true;
      this.httpOwner = null;
      this.lifetime.abort();
      this.closed();
      onExit(code, signal, reason);
    };
    child.once('close', (code, signal) => {
      this.stopBootstrap = undefined;
      if (this.closing || code !== 0) return finish(code || null, signal);
      try {
        const handshake = parseHandshake(output);
        output = '';
        this.pid = handshake.pid;
        const socket = new WebSocket(
          handshake.url,
          [PROTOCOL, 'oria-core-gateway-ticket.' + handshake.ticket],
          {
            headers: {
              'X-Oria-Vault': '1',
              ...(this.vaultContinuity &&
                handshake.httpOwner && {
                  'X-Oria-Vault-Continuity': this.vaultContinuity,
                }),
              ...(this.profileVault && handshake.httpOwner && { 'X-Oria-Profile-Vault': '1' }),
            },
            agent: false,
            maxPayload: GATEWAY_FRAME_BYTES,
            handshakeTimeout: GATEWAY_UPGRADE_MS,
            perMessageDeflate: false,
          }
        );
        this.socket = socket;
        socket.once('open', () => {
          if (socket.protocol !== PROTOCOL) return void this.fail('invalid-frame');
          this.httpOwner = handshake.httpOwner;
        });
        socket.on('message', (data: Buffer, binary: boolean) => {
          if (binary || socket.protocol !== PROTOCOL) return void this.fail('invalid-frame');
          if (!this.closing) {
            this.received++;
            client.acceptMessage(data.toString('utf8'));
          }
        });
        // ws follows an error with close. Never log upgrade headers or tickets.
        let upgradeTimedOut = false;
        socket.on('error', (error: Error) => {
          if (error.message === 'Opening handshake has timed out') upgradeTimedOut = true;
          const code = (error as NodeJS.ErrnoException).code;
          if (code === 'WS_ERR_UNSUPPORTED_MESSAGE_LENGTH') this.fault ??= 'frame-limit';
          if (code === 'ECONNRESET') this.fault ??= 'connection-reset';
        });
        socket.once('close', (closeCode: number) => {
          finish(
            null,
            null,
            upgradeTimedOut
              ? `Oria Engine WebSocket upgrade timed out after ${GATEWAY_UPGRADE_MS}ms`
              : `Oria Engine WebSocket closed (code ${closeCode})` +
                  (this.fault ? `: ${this.fault}` : '')
          );
        });
      } catch {
        // JSON parse and subprotocol errors can include the private handshake.
        finish(null, null, 'Invalid Oria Engine WebSocket handshake');
      }
    });
  }

  write(line: string) {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN)
      throw new Error('Gateway socket is closed');
    this.socket.send(line.trimEnd());
  }

  fail(reason: 'heartbeat-timeout' | 'rpc-closed' | 'invalid-frame') {
    if (!this.closing) this.fault ??= reason;
    return this.disconnect();
  }

  async disconnect(options: { closeStdin?: boolean; graceMs?: number } = {}) {
    if (this.closing) return this.done;
    this.closing = true;
    this.httpOwner = null;
    this.lifetime.abort();
    const socket = this.socket;
    if (!socket) {
      await this.stopBootstrap?.();
      return this.done;
    }
    if (options.closeStdin && socket.readyState === WebSocket.OPEN) {
      socket.close();
      const timer = setTimeout(() => socket.terminate(), options.graceMs ?? 2000);
      try {
        await this.done;
      } finally {
        clearTimeout(timer);
      }
    } else {
      socket.terminate();
      await this.done;
    }
  }
}

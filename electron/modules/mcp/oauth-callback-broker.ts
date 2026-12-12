import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { constantTimeStateMatches } from './oauth-provider';

export type OAuthCallbackBrokerStatus =
  'idle' | 'listening' | 'completed' | 'cancelled' | 'expired';

export interface OAuthCallbackBrokerOptions {
  expectedState: string;
  complete: (searchParams: URLSearchParams) => Promise<void>;
  ttlMs?: number;
  maxUrlBytes?: number;
  pathToken?: string;
  onExpired?: () => void | Promise<void>;
}

export class OAuthCallbackBroker {
  private readonly expectedState: string;
  private readonly complete: OAuthCallbackBrokerOptions['complete'];
  private readonly ttlMs: number;
  private readonly maxUrlBytes: number;
  private readonly callbackPath: string;
  private readonly onExpired?: () => void;
  private server?: Server;
  private timer?: ReturnType<typeof setTimeout>;
  private currentStatus: OAuthCallbackBrokerStatus = 'idle';
  private consumed = false;

  constructor(options: OAuthCallbackBrokerOptions) {
    this.expectedState = options.expectedState;
    this.complete = options.complete;
    this.ttlMs = options.ttlMs ?? 5 * 60_000;
    this.maxUrlBytes = options.maxUrlBytes ?? 8_192;
    this.callbackPath = `/oauth/callback/${options.pathToken ?? randomUUID()}`;
    this.onExpired = options.onExpired;
  }

  status(): OAuthCallbackBrokerStatus {
    return this.currentStatus;
  }

  async start(): Promise<URL> {
    if (this.currentStatus !== 'idle')
      throw new Error('OAuth callback broker has already started.');
    this.server = createServer((request, response) => {
      void this.handle(request.method, request.url, response);
    });
    await new Promise<void>((resolve, reject) => {
      this.server!.once('error', reject);
      this.server!.listen(0, '127.0.0.1', () => {
        this.server!.removeListener('error', reject);
        resolve();
      });
    });
    const address = this.server.address();
    if (!address || typeof address === 'string' || address.address !== '127.0.0.1') {
      await this.closeServer();
      throw new Error('OAuth callback broker failed to bind loopback.');
    }
    this.currentStatus = 'listening';
    this.timer = setTimeout(() => {
      if (this.currentStatus !== 'listening') return;
      this.currentStatus = 'expired';
      void this.closeServer(true);
      void this.onExpired?.();
    }, this.ttlMs);
    this.timer.unref?.();
    return new URL(`http://127.0.0.1:${address.port}${this.callbackPath}`);
  }

  private async handle(
    method: string | undefined,
    rawUrl: string | undefined,
    response: import('node:http').ServerResponse
  ): Promise<void> {
    if (method !== 'GET' || !rawUrl || Buffer.byteLength(rawUrl) > this.maxUrlBytes) {
      response.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' });
      response.end('Invalid OAuth callback.');
      return;
    }
    const callback = new URL(rawUrl, 'http://127.0.0.1');
    if (callback.pathname !== this.callbackPath) {
      response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      response.end('Not found.');
      return;
    }
    if (
      this.currentStatus !== 'listening' ||
      this.consumed ||
      !constantTimeStateMatches(this.expectedState, callback.searchParams.get('state') ?? undefined)
    ) {
      response.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' });
      response.end('Invalid or expired OAuth state.');
      return;
    }

    // Consume before exchanging the code so retry/replay cannot reach the SDK.
    this.consumed = true;
    this.currentStatus = 'completed';
    if (this.timer) clearTimeout(this.timer);
    try {
      await this.complete(callback.searchParams);
      if (this.currentStatus !== 'completed' || response.destroyed || response.writableEnded)
        return;
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(
        '<!doctype html><title>Oria</title><p>Authorization complete. You can close this window.</p>'
      );
    } catch {
      if (this.currentStatus === 'completed' && !response.destroyed && !response.writableEnded) {
        response.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' });
        response.end('Authorization failed. Return to Oria.');
      }
    } finally {
      await this.closeServer();
    }
  }

  async cancel(): Promise<void> {
    if (this.currentStatus === 'cancelled' || this.currentStatus === 'expired') return;
    this.consumed = true;
    this.currentStatus = 'cancelled';
    if (this.timer) clearTimeout(this.timer);
    await this.closeServer(true);
  }

  private async closeServer(force = false): Promise<void> {
    const server = this.server;
    this.server = undefined;
    if (!server?.listening) return;
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      if (force) server.closeAllConnections?.();
    });
  }
}

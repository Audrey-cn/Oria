import { randomUUID } from 'node:crypto';
import { createServer, type ServerResponse } from 'node:http';
import { constantTimeStateMatches } from './oauth-provider';

export interface McpOAuthLoopbackCallback {
  code: string;
  state: string;
  iss?: string;
}

export interface McpOAuthLoopbackRelayOptions {
  expectedState: string;
  handler(callback: McpOAuthLoopbackCallback): Promise<void>;
  timeoutMs?: number;
}

export interface McpOAuthLoopbackRelay {
  redirectUri: string;
  /** Resolves after the remote handler accepts the callback. */
  completed: Promise<void>;
  cancel(): Promise<void>;
}

const MAX_LISTENERS = 8;
const DEFAULT_TIMEOUT_MS = 5 * 60_000;
let activeListeners = 0;

function respond(response: ServerResponse, status: number, body: string): void {
  response.writeHead(status, {
    'Cache-Control': 'no-store',
    Connection: 'close',
    'Content-Type': 'text/plain; charset=utf-8',
    'Referrer-Policy': 'no-referrer',
  });
  response.end(body);
}

export async function startMcpOAuthLoopbackRelay({
  expectedState,
  handler,
  timeoutMs = DEFAULT_TIMEOUT_MS,
}: McpOAuthLoopbackRelayOptions): Promise<McpOAuthLoopbackRelay> {
  if (!expectedState) throw new Error('MCP OAuth state is required.');
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 15 * 60_000) {
    throw new Error('Invalid MCP OAuth listener timeout.');
  }
  if (activeListeners >= MAX_LISTENERS) throw new Error('MCP OAuth listener limit reached.');
  activeListeners++;

  const callbackPath = `/oauth/callback/${randomUUID()}`;
  let resolveCompleted!: () => void;
  let rejectCompleted!: (reason: unknown) => void;
  const completed = new Promise<void>((resolve, reject) => {
    resolveCompleted = resolve;
    rejectCompleted = reject;
  });
  // A browser can redirect or the timeout can fire before the caller awaits completion.
  void completed.catch(() => {});

  let timer: ReturnType<typeof setTimeout> | undefined;
  let closing: Promise<void> | undefined;
  const server = createServer({ maxHeaderSize: 16_384 }, (request, response) => {
    if (request.method !== 'GET') {
      response.setHeader('Allow', 'GET');
      respond(response, 405, 'Method not allowed.');
      return;
    }
    const target = request.url ?? '';
    const queryStart = target.indexOf('?');
    const path = queryStart === -1 ? target : target.slice(0, queryStart);
    if (path !== callbackPath) {
      respond(response, 404, 'Not found.');
      return;
    }
    if (closing || target.includes('#') || Buffer.byteLength(target) > 8192) {
      respond(response, 400, 'Invalid OAuth callback.');
      return;
    }
    const params = new URLSearchParams(queryStart === -1 ? '' : target.slice(queryStart + 1));
    const [code, state, iss] = ['code', 'state', 'iss'].map((name) => params.get(name));
    if (
      !code ||
      !state ||
      iss === '' ||
      params.has('error') ||
      ['code', 'state', 'iss'].some((name) => params.getAll(name).length > 1) ||
      !constantTimeStateMatches(expectedState, state)
    ) {
      respond(response, 400, 'Invalid OAuth callback.');
      return;
    }
    respond(response, 200, 'Authorization received. You can close this window and return to Oria.');
    void close();
    // Preserve this response long enough to flush it, and close every other connection.
    for (const socket of sockets) {
      if (socket !== request.socket) socket.destroy();
    }
    const callback = { code, state, ...(iss === null ? {} : { iss }) };
    void Promise.resolve()
      .then(() => handler(callback))
      .then(resolveCompleted, rejectCompleted);
  });

  const sockets = new Set<import('node:net').Socket>();
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });

  function close(): Promise<void> {
    clearTimeout(timer);
    return (closing ??= new Promise<void>((resolve) => {
      server.close(() => {
        activeListeners--;
        resolve();
      });
    }));
  }

  function stop(reason: Error): Promise<void> {
    if (closing) return closing;
    const closed = close();
    server.closeAllConnections();
    rejectCompleted(reason);
    return closed;
  }

  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.off('error', reject);
        resolve();
      });
    });
  } catch (error) {
    activeListeners--;
    throw error;
  }

  const address = server.address();
  if (!address || typeof address === 'string') {
    const error = new Error('MCP OAuth could not bind to loopback.');
    await stop(error);
    throw error;
  }
  timer = setTimeout(() => {
    void stop(new Error('MCP OAuth callback timed out.'));
  }, timeoutMs);
  timer.unref();
  return {
    redirectUri: `http://127.0.0.1:${address.port}${callbackPath}`,
    completed,
    cancel: () => stop(new Error('MCP OAuth callback was cancelled.')),
  };
}

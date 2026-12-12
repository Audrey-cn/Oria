import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { URL } from 'node:url';
import { app } from 'electron';
import { agentBridgeService } from '../agent-bridge';
import { appProtocolService } from '../app-protocol/service';
import { appProtocolPublisher } from '../app-protocol/ipc';
import {
  formatAppProtocolCursor,
  parseAppProtocolCursor,
  serializeAppProtocolEnvelope,
} from '../../shared/app-protocol-envelope';
import { setAppServerCapabilityRunning } from '../app-protocol/capabilities';
import { modelSettingsService } from '../model-settings';
import type { ModelSettings } from '../model-settings';
import { pluginRegistryService } from '../plugins';
import { dispatchAppServerRequest, type AppServerPorts, type AppServerRouteResult } from './routes';

export interface AppServerConfig {
  port: number;
  host: string;
  authToken: string | null;
  corsOrigins: string[];
}

const DEFAULT_CONFIG: AppServerConfig = {
  port: 4193,
  host: '127.0.0.1',
  authToken: null,
  corsOrigins: ['http://localhost:*', 'http://127.0.0.1:*'],
};
const MAX_BODY_BYTES = 1024 * 1024;

let server: ReturnType<typeof createServer> | null = null;
let config: AppServerConfig = { ...DEFAULT_CONFIG };
let startedAt: number | null = null;
const eventStreams = new Set<ServerResponse>();

function productionPorts(): AppServerPorts {
  return {
    listThreads: () => appProtocolService.listThreadSnapshots(),
    getThread: (id) => appProtocolService.getThreadSnapshot(id),
    getSettings: () => modelSettingsService.get(),
    updateSettings: (patch) => modelSettingsService.set(patch as Partial<ModelSettings>),
    listPlugins: async () => (await pluginRegistryService.list()).plugins,
    setPluginEnabled: (id, enabled) => pluginRegistryService.setEnabled(id, enabled),
    sendMessage: async (threadId, message) => ({
      threadId,
      accepted: true,
      response: await agentBridgeService.sendMessage({
        sessionId: threadId,
        message,
        mode: 'chat',
      }),
    }),
  };
}

function originAllowed(origin: string): boolean {
  return config.corsOrigins.some((allowed) => {
    if (allowed === origin) return true;
    if (!allowed.endsWith(':*')) return false;
    const prefix = allowed.slice(0, -1);
    return origin.startsWith(prefix) && /^\d+$/.test(origin.slice(prefix.length));
  });
}

function setCorsHeaders(req: IncomingMessage, res: ServerResponse): void {
  const origin = req.headers.origin;
  if (origin && originAllowed(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, Last-Event-ID');
}

function sendJson(req: IncomingMessage, res: ServerResponse, result: AppServerRouteResult): void {
  setCorsHeaders(req, res);
  res.writeHead(result.statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(result.body));
}

function validateAuth(req: IncomingMessage): boolean {
  if (!config.authToken) return false;
  const header = req.headers.authorization;
  if (!header) return false;
  const token = header.startsWith('Bearer ') ? header.slice(7) : header;
  const expected = Buffer.from(config.authToken);
  const actual = Buffer.from(token);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

function readJsonBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve(undefined);
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function writeSseEnvelope(
  res: ServerResponse,
  event: 'app-protocol.reset' | 'app-protocol.snapshot',
  envelope: Awaited<ReturnType<typeof appProtocolPublisher.getSnapshot>>
): void {
  const safeEnvelope = serializeAppProtocolEnvelope(envelope);
  res.write(
    `id: ${formatAppProtocolCursor({ epoch: safeEnvelope.epoch, revision: safeEnvelope.revision })}\n`
  );
  res.write(`event: ${event}\n`);
  res.write(`data: ${JSON.stringify(safeEnvelope)}\n\n`);
}

async function handleEventStream(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL
): Promise<void> {
  if (req.method !== 'GET') {
    sendJson(req, res, { statusCode: 405, body: { error: 'Method not allowed' } });
    return;
  }
  const keys = [...url.searchParams.keys()];
  if (keys.some((key) => key !== 'cursor') || url.searchParams.getAll('cursor').length > 1) {
    sendJson(req, res, { statusCode: 400, body: { error: 'Invalid event stream query' } });
    return;
  }
  const headerCursor = req.headers['last-event-id'];
  const queryCursor = url.searchParams.get('cursor') ?? undefined;
  if (
    Array.isArray(headerCursor) ||
    (queryCursor && headerCursor && queryCursor !== headerCursor)
  ) {
    sendJson(req, res, { statusCode: 400, body: { error: 'Invalid event stream cursor' } });
    return;
  }
  let cursor;
  try {
    cursor =
      queryCursor || headerCursor
        ? parseAppProtocolCursor(queryCursor ?? headerCursor!)
        : undefined;
  } catch {
    sendJson(req, res, { statusCode: 400, body: { error: 'Invalid event stream cursor' } });
    return;
  }

  const replay = await appProtocolPublisher.replayAfter(cursor);
  setCorsHeaders(req, res);
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders();
  eventStreams.add(res);
  replay.events.forEach((envelope, index) =>
    writeSseEnvelope(
      res,
      replay.reset && index === 0 ? 'app-protocol.reset' : 'app-protocol.snapshot',
      envelope
    )
  );

  let dispose = appProtocolPublisher.subscribeFrom(replay.cursor, (envelope) => {
    if (res.destroyed || res.writableEnded) return;
    try {
      writeSseEnvelope(res, 'app-protocol.snapshot', envelope);
    } catch {
      dispose();
      eventStreams.delete(res);
    }
  });
  req.once('close', () => {
    dispose();
    eventStreams.delete(res);
  });
}

async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? '/', `http://${config.host}:${config.port}`);
  if (req.method === 'OPTIONS') {
    setCorsHeaders(req, res);
    res.writeHead(204);
    res.end();
    return;
  }
  if (!validateAuth(req)) {
    sendJson(req, res, { statusCode: 401, body: { error: 'Unauthorized' } });
    return;
  }
  if (url.pathname === '/api/events' || url.pathname === '/api/events/') {
    await handleEventStream(req, res, url);
    return;
  }
  if (url.pathname === '/api/health' || url.pathname === '/api/health/') {
    sendJson(req, res, {
      statusCode: 200,
      body: { status: 'ok', timestamp: new Date().toISOString() },
    });
    return;
  }
  if (url.pathname === '/api/status' || url.pathname === '/api/status/') {
    const threads = await appProtocolService.listThreadSnapshots();
    sendJson(req, res, {
      statusCode: 200,
      body: {
        version: app.getVersion(),
        protocolVersion: 1,
        uptime: startedAt ? Math.floor((Date.now() - startedAt) / 1000) : 0,
        activeThreads: threads.filter((thread) => thread.status.type === 'active').length,
      },
    });
    return;
  }
  let body: unknown;
  if (req.method === 'POST' || req.method === 'PATCH') {
    try {
      body = await readJsonBody(req);
    } catch (error) {
      sendJson(req, res, {
        statusCode:
          error instanceof Error && error.message === 'Request body too large' ? 413 : 400,
        body: { error: error instanceof Error ? error.message : 'Invalid request body' },
      });
      return;
    }
  }
  const result = await dispatchAppServerRequest(
    { method: req.method ?? 'GET', pathname: url.pathname, body },
    productionPorts()
  );
  sendJson(req, res, result);
}

export async function startAppServer(customConfig?: Partial<AppServerConfig>): Promise<void> {
  if (server) return;
  config = { ...DEFAULT_CONFIG, ...customConfig };
  if (!config.authToken) {
    config.authToken = randomBytes(32).toString('hex');
    console.info(
      '[AppServer] No authToken provided — generated one for this run. ' +
        'Read it via getAppServerConfig().authToken.'
    );
  }

  return new Promise((resolve, reject) => {
    server = createServer((req, res) => {
      void handleRequest(req, res).catch((error) => {
        console.error(
          '[AppServer] Request handler error:',
          error instanceof Error ? error.message : error
        );
        if (!res.headersSent) {
          sendJson(req, res, { statusCode: 500, body: { error: 'Internal server error' } });
        } else {
          res.end();
        }
      });
    });
    server.on('error', (error) => {
      console.error('[AppServer] Server error:', (error as Error).message);
      server = null;
      setAppServerCapabilityRunning(false);
      reject(error);
    });
    server.listen(config.port, config.host, () => {
      const address = server?.address();
      if (address && typeof address !== 'string') {
        config = { ...config, port: (address as AddressInfo).port };
      }
      startedAt = Date.now();
      setAppServerCapabilityRunning(true);
      console.info(`[AppServer] Started on http://${config.host}:${config.port}`);
      resolve();
    });
  });
}

export async function stopAppServer(): Promise<void> {
  if (!server) return;
  for (const stream of eventStreams) {
    stream.end();
  }
  eventStreams.clear();
  return new Promise((resolve, reject) => {
    server!.close((error) => {
      if (error) {
        reject(error);
        return;
      }
      server = null;
      startedAt = null;
      setAppServerCapabilityRunning(false);
      resolve();
    });
  });
}

export function isAppServerRunning(): boolean {
  return server !== null;
}

export function getAppServerConfig(): AppServerConfig {
  return { ...config, corsOrigins: [...config.corsOrigins] };
}

export function updateAppServerConfig(updates: Partial<AppServerConfig>): void {
  config = {
    ...config,
    ...updates,
    ...(updates.corsOrigins ? { corsOrigins: [...updates.corsOrigins] } : {}),
  };
}

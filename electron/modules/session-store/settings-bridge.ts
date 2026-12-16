import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import type { AgentTaskPort } from '../bot-task-ledger/agent-tasks';
import { getAgentConnectors, type ConnectorCatalogReader } from './desktop-connectors';
import {
  getAgentSettings,
  restrictedPreferenceResponse,
  setDesktopPreferences,
} from './desktop-preferences';

const host = '127.0.0.1';
const maxBody = 8192;
// Task prompts can be long, and Python escapes non-ASCII text, so allow more room on these routes.
const maxTaskBody = 65536;
const allowedConnectorArgKeys = new Set(['profile', 'query', 'status']);
const taskRoutes = {
  '/oria_task_list': ['status', 'bot'],
  '/oria_task_start': ['bot', 'title', 'prompt', 'mode', 'acceptance_criteria'],
  '/oria_task_steer': ['task_id', 'note'],
  '/oria_task_cancel': ['task_id'],
} as const;
type TaskRoute = keyof typeof taskRoutes;
const isTaskRoute = (url: string | undefined): url is TaskRoute =>
  url !== undefined && Object.hasOwn(taskRoutes, url);

export interface SettingsBridgeOptions {
  getConnectorCatalog?: ConnectorCatalogReader;
  /** Bot task ledger access for the Agent. Resolved per call: the ledger is composed later. */
  getTaskPort?: () => AgentTaskPort | undefined;
}

export function createSettingsServer(token: string, options: SettingsBridgeOptions = {}) {
  const expected = Buffer.from('Bearer ' + token);

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const reply = (status: number, body: unknown) =>
      res
        .writeHead(status, {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store',
        })
        .end(JSON.stringify(body));
    const authorization = Buffer.from(req.headers.authorization ?? '');
    if (
      req.headers.host !== host + ':' + req.socket.localPort ||
      req.headers.origin !== undefined ||
      authorization.length !== expected.length ||
      !timingSafeEqual(expected, authorization)
    ) {
      reply(403, { ok: false, error: 'Unauthorized' });
      return;
    }
    if (
      req.method !== 'POST' ||
      !(
        ['/oria_settings_get', '/oria_settings_set', '/oria_connectors_list'].includes(
          req.url ?? ''
        ) || isTaskRoute(req.url)
      )
    ) {
      reply(404, { ok: false, error: 'Unknown tool' });
      return;
    }
    const chunks: Buffer[] = [];
    let bytes = 0;
    for await (const chunk of req) {
      bytes += chunk.length;
      if (bytes > (isTaskRoute(req.url) ? maxTaskBody : maxBody)) {
        reply(413, { ok: false, error: 'Request too large' });
        return;
      }
      chunks.push(chunk);
    }
    let args;
    try {
      args = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      reply(400, { ok: false, error: 'Invalid JSON' });
      return;
    }
    if (isTaskRoute(req.url)) {
      const allowed: readonly string[] = taskRoutes[req.url];
      if (
        !args ||
        typeof args !== 'object' ||
        Array.isArray(args) ||
        Object.entries(args).some(
          ([key, value]) => !allowed.includes(key) || typeof value !== 'string'
        )
      ) {
        reply(400, { ok: false, error: 'Invalid tool arguments' });
        return;
      }
      const port = options.getTaskPort?.();
      if (!port) {
        reply(200, {
          ok: false,
          unavailable: true,
          error:
            'The Oria task ledger is not ready yet. Retry shortly or ask the user to open the app.',
        });
        return;
      }
      try {
        const input = args as Record<string, string>;
        const result =
          req.url === '/oria_task_list'
            ? await port.list(input)
            : req.url === '/oria_task_start'
              ? await port.start(input as Parameters<AgentTaskPort['start']>[0])
              : req.url === '/oria_task_steer'
                ? await port.steer(input as Parameters<AgentTaskPort['steer']>[0])
                : await port.cancel(input as Parameters<AgentTaskPort['cancel']>[0]);
        reply(200, result);
      } catch {
        reply(200, { ok: false, error: 'The task request failed. Retry once, then report it.' });
      }
      return;
    }
    if (req.url === '/oria_connectors_list') {
      if (
        !args ||
        typeof args !== 'object' ||
        Array.isArray(args) ||
        Object.keys(args).some((key) => !allowedConnectorArgKeys.has(key))
      ) {
        reply(400, { ok: false, error: 'Invalid tool arguments' });
        return;
      }
      const result = await getAgentConnectors(args, options.getConnectorCatalog);
      reply(result.ok || result.unavailable ? 200 : 400, result);
      return;
    }
    const get = req.url === '/oria_settings_get';
    if (
      !args ||
      typeof args !== 'object' ||
      Array.isArray(args) ||
      (get
        ? Object.keys(args).length !== 0
        : Object.keys(args).length !== 1 || !Object.hasOwn(args, 'patch'))
    ) {
      if (
        !get &&
        args &&
        typeof args === 'object' &&
        Object.keys(args).some((key) => key !== 'patch')
      ) {
        reply(200, restrictedPreferenceResponse);
      } else {
        reply(400, { ok: false, error: 'Invalid tool arguments' });
      }
      return;
    }
    const patch = args.patch;
    if (
      !get &&
      patch &&
      typeof patch === 'object' &&
      (Object.hasOwn(patch, 'dreamConsolidationMode') ||
        Reflect.get(patch, 'autoDreamEnabled') === true)
    ) {
      reply(200, restrictedPreferenceResponse);
      return;
    }
    reply(200, get ? getAgentSettings() : setDesktopPreferences(patch));
  }

  return createServer(
    { requestTimeout: 5000, headersTimeout: 5000, maxHeaderSize: 4096 },
    (req, res) => {
      void handle(req, res).catch(() => {
        if (!res.headersSent) res.writeHead(500).end('{"ok":false,"error":"Settings unavailable"}');
        else res.destroy();
      });
    }
  );
}

export async function startSettingsBridge(controlDir: string, options: SettingsBridgeOptions = {}) {
  const token = randomBytes(32).toString('hex');
  const server = createSettingsServer(token, options);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, host, resolve);
  });
  server.unref();
  const address = server.address();
  const descriptor = path.join(controlDir, 'settings-bridge.json');
  const temporary = descriptor + '.' + randomUUID();
  try {
    if (!address || typeof address === 'string') throw new Error('No loopback address');
    const port = address.port;
    await mkdir(controlDir, { recursive: true, mode: 0o700 });
    await writeFile(temporary, JSON.stringify({ port, token }), { mode: 0o600, flag: 'wx' });
    await rename(temporary, descriptor);
  } catch (error) {
    server.close();
    await rm(temporary, { force: true });
    throw error;
  }

  return async () => {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
    await rm(descriptor, { force: true });
  };
}

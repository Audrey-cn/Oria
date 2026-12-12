import type { ThreadDetailSnapshot, ThreadSnapshot } from '../app-protocol';

export interface AppServerPorts {
  listThreads(): Promise<ThreadSnapshot[]>;
  getThread(id: string): Promise<ThreadDetailSnapshot | undefined>;
  getSettings(): Promise<unknown>;
  updateSettings(patch: Record<string, unknown>): Promise<unknown>;
  listPlugins(): Promise<unknown[]>;
  setPluginEnabled(id: string, enabled: boolean): Promise<unknown>;
  sendMessage?: (threadId: string, message: string) => Promise<unknown>;
}

export interface AppServerRequest {
  method: string;
  pathname: string;
  body?: unknown;
}

export interface AppServerRouteResult {
  statusCode: number;
  body: unknown;
}

function jsonObject(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function decoded(value: string): string | undefined {
  try {
    return decodeURIComponent(value);
  } catch {
    return undefined;
  }
}

export async function dispatchAppServerRequest(
  request: AppServerRequest,
  ports: AppServerPorts
): Promise<AppServerRouteResult> {
  const method = request.method.toUpperCase();
  const pathname = request.pathname.replace(/\/+$/, '') || '/';

  if (method === 'GET' && pathname === '/api/threads') {
    try {
      return { statusCode: 200, body: await ports.listThreads() };
    } catch {
      return { statusCode: 500, body: { error: 'Failed to list threads' } };
    }
  }

  const messageMatch = pathname.match(/^\/api\/threads\/([^/]+)\/messages$/);
  if (method === 'POST' && messageMatch) {
    if (!ports.sendMessage) {
      return {
        statusCode: 503,
        body: { error: 'Capability unavailable', capability: 'thread-message-send' },
      };
    }
    const threadId = decoded(messageMatch[1]);
    const body = jsonObject(request.body);
    const message = body?.message;
    if (!threadId || typeof message !== 'string' || !message.trim()) {
      return { statusCode: 400, body: { error: 'A non-empty message is required' } };
    }
    try {
      return { statusCode: 202, body: await ports.sendMessage(threadId, message.trim()) };
    } catch {
      return { statusCode: 500, body: { error: 'Failed to send message' } };
    }
  }

  const threadMatch = pathname.match(/^\/api\/threads\/([^/]+)$/);
  if (method === 'GET' && threadMatch) {
    const threadId = decoded(threadMatch[1]);
    if (!threadId) return { statusCode: 400, body: { error: 'Invalid thread id' } };
    try {
      const thread = await ports.getThread(threadId);
      return thread
        ? { statusCode: 200, body: thread }
        : { statusCode: 404, body: { error: 'Thread not found' } };
    } catch {
      return { statusCode: 500, body: { error: 'Failed to get thread' } };
    }
  }

  if (method === 'GET' && pathname === '/api/settings') {
    try {
      return { statusCode: 200, body: await ports.getSettings() };
    } catch {
      return { statusCode: 500, body: { error: 'Failed to get settings' } };
    }
  }

  if (method === 'PATCH' && pathname === '/api/settings') {
    const patch = jsonObject(request.body);
    if (!patch) return { statusCode: 400, body: { error: 'Settings patch must be an object' } };
    try {
      return { statusCode: 200, body: await ports.updateSettings(patch) };
    } catch {
      return { statusCode: 500, body: { error: 'Failed to update settings' } };
    }
  }

  if (method === 'GET' && pathname === '/api/plugins') {
    try {
      return { statusCode: 200, body: await ports.listPlugins() };
    } catch {
      return { statusCode: 500, body: { error: 'Failed to list plugins' } };
    }
  }

  const pluginMatch = pathname.match(/^\/api\/plugins\/([^/]+)\/(enable|disable)$/);
  if (method === 'POST' && pluginMatch) {
    const pluginId = decoded(pluginMatch[1]);
    if (!pluginId) return { statusCode: 400, body: { error: 'Invalid plugin id' } };
    try {
      return {
        statusCode: 200,
        body: await ports.setPluginEnabled(pluginId, pluginMatch[2] === 'enable'),
      };
    } catch {
      return { statusCode: 500, body: { error: 'Failed to update plugin' } };
    }
  }

  const knownPath =
    pathname === '/api/threads' ||
    pathname === '/api/settings' ||
    pathname === '/api/plugins' ||
    Boolean(threadMatch || messageMatch || pluginMatch);
  return knownPath
    ? { statusCode: 405, body: { error: 'Method not allowed' } }
    : { statusCode: 404, body: { error: 'Not found' } };
}

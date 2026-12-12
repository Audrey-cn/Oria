/**
 * HTTP-based agent client for browser development environment.
 * Connects to the DevAgentServer running in Electron main process
 * via HTTP API + SSE for real-time streaming events.
 */

const MODULE_NAME = 'browserHttpAgentClient';

// Fire-and-forget IPC logger: errors are swallowed because logging failures
// must never break the caller. The Electron main process handles persistence.
const log = {
  debug: (message: string, data?: unknown) =>
    window.electronAPI?.logger?.writeLog('debug', MODULE_NAME, message, data).catch(() => {}),
  info: (message: string, data?: unknown) =>
    window.electronAPI?.logger?.writeLog('info', MODULE_NAME, message, data).catch(() => {}),
  warn: (message: string, data?: unknown) =>
    window.electronAPI?.logger?.writeLog('warn', MODULE_NAME, message, data).catch(() => {}),
  error: (message: string, data?: unknown) =>
    window.electronAPI?.logger?.writeLog('error', MODULE_NAME, message, data).catch(() => {}),
};

const AGENT_SERVER_URL = 'http://localhost:4192';

export interface BrowserHttpAgentClient {
  sendMessage: (input: {
    sessionId: string;
    message: string;
    originalUserMessage?: string;
    modelProvider?: string;
    modelName?: string;
    projectContext?: Record<string, unknown>;
    mode?: 'act' | 'plan';
  }) => Promise<{ source: 'newcc-native' | 'fallback' }>;
  configure: (config: {
    providerId: string;
    modelId: string;
    apiKey: string;
    [key: string]: unknown;
  }) => Promise<{ success: boolean }>;
}

let sseConnected = false;

let _sseRetryTimer: ReturnType<typeof setTimeout> | null = null;

function connectSSE() {
  if (sseConnected) {
    log.debug('SSE already connected, skipping');
    return;
  }
  sseConnected = true;
  log.info('Connecting SSE', { url: `${AGENT_SERVER_URL}/api/agent/events` });

  const eventSource = new EventSource(`${AGENT_SERVER_URL}/api/agent/events`);

  eventSource.onopen = () => {
    log.info('SSE connection opened successfully');
  };

  eventSource.addEventListener('agent-event', (rawEvent) => {
    try {
      const data = JSON.parse(rawEvent.data);
      const { channel, payload } = data as { channel: string; payload: Record<string, unknown> };
      log.debug('Received SSE event', { channel, payload });
      if (window.electronAPI?.agent) {
        log.debug('Emitting agent event via electronAPI', { channel });
        window.electronAPI.agent?.emit?.(channel, payload);
      } else {
        log.warn('window.electronAPI.agent not available');
      }

      // Dispatch window CustomEvent for agent-mapper → useChatStore/useTodoStore
      window.dispatchEvent(
        new CustomEvent('agent-event', {
          detail: { kind: channel, ...payload },
        })
      );
    } catch (err) {
      log.error('Failed to parse SSE event', err);
    }
  });

  eventSource.onerror = () => {
    log.error('SSE connection error, reconnecting in 3s');
    sseConnected = false;
    eventSource.close();
    _sseRetryTimer = setTimeout(() => {
      log.info('Retrying SSE connection');
      connectSSE();
    }, 3000);
  };
}

function createBrowserHttpAgentClient(): BrowserHttpAgentClient {
  return {
    async sendMessage(input) {
      log.debug('sendMessage called', { sessionId: input.sessionId, mode: input.mode });
      connectSSE();
      const res = await fetch(`${AGENT_SERVER_URL}/api/agent/send-message`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      });
      log.debug('sendMessage response', { status: res.status });
      if (!res.ok) {
        const error = await res.json().catch(() => ({ error: 'Unknown error' }));
        log.error('sendMessage failed', error);
        throw new Error(error.error || `HTTP ${res.status}`);
      }
      const result = await res.json();
      log.info('sendMessage success', result);
      return { source: 'newcc-native' as const };
    },
    async configure(config) {
      log.debug('configure called', { providerId: config.providerId, modelId: config.modelId });
      const res = await fetch(`${AGENT_SERVER_URL}/api/agent/configure`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(config),
      });
      if (!res.ok) {
        const error = await res.json().catch(() => ({ error: 'Unknown error' }));
        log.error('configure failed', error);
        throw new Error(error.error || `HTTP ${res.status}`);
      }
      return res.json();
    },
  };
}

export { createBrowserHttpAgentClient };

import type { SendAgentMessageInput } from '../types';
import { createBrowserHttpAgentClient } from './browserHttpAgentClient';
import { createModuleLogger } from '@/shared/services/logger';

const log = createModuleLogger('agentClient');
const DEV_AGENT_SERVER_URL = 'http://localhost:4192';

let httpAgentClientCache: ReturnType<typeof createBrowserHttpAgentClient> | null = null;

function isBrowserDevMode(): boolean {
  return typeof window !== 'undefined' && !!window.__NEW_CC_BROWSER_RUNTIME__;
}

async function getHttpAgentClient() {
  if (httpAgentClientCache) {
    log.debug('HTTP client already cached');
    return httpAgentClientCache;
  }
  try {
    log.debug('Checking DevAgentServer health', {
      url: `${DEV_AGENT_SERVER_URL}/api/agent/health`,
    });
    const res = await fetch(`${DEV_AGENT_SERVER_URL}/api/agent/health`);
    log.debug('Health check response', { status: res.status, ok: res.ok });
    if (res.ok) {
      httpAgentClientCache = createBrowserHttpAgentClient();
      log.info('HTTP client created successfully');
      return httpAgentClientCache;
    } else {
      log.warn('Health check failed', { status: res.status });
    }
  } catch (err) {
    log.error('Health check failed - DevAgentServer not running?', err);
  }
  log.debug('getHttpAgentClient returning null');
  return null;
}

export async function sendAgentMessage(
  input: SendAgentMessageInput
): Promise<AgentMessageResponse> {
  log.debug('sendAgentMessage called', {
    sessionId: input.sessionId,
    message: input.message.substring(0, 50),
  });

  if (isBrowserDevMode()) {
    log.debug('isBrowserDevMode = true, trying HTTP client');
    const httpClient = await getHttpAgentClient();
    if (httpClient) {
      log.debug('HTTP client available, calling sendMessage');
      try {
        await httpClient.sendMessage({
          sessionId: input.sessionId,
          message: input.message,
          originalUserMessage: input.originalUserMessage,
          modelProvider: input.modelProvider,
          modelName: input.modelName,
          projectContext: input.projectContext,
          mode: input.mode as 'plan' | 'act' | undefined,
        });
        log.info('HTTP sendMessage succeeded');
        return {
          id: `agent-${Date.now()}`,
          role: 'assistant',
          content: '',
          createdAt: new Date().toISOString(),
          source: 'newcc-native',
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : 'HTTP agent error';
        log.error('HTTP sendMessage failed', { message });
        return {
          id: `agent-error-${Date.now()}`,
          role: 'assistant',
          content: `Agent error: ${message}`,
          createdAt: new Date().toISOString(),
          source: 'fallback',
        };
      }
    } else {
      log.debug('HTTP client not available, falling back to electronAPI');
    }
  } else {
    log.debug('isBrowserDevMode = false');
  }

  const client = window.electronAPI?.agent;
  if (client) {
    log.debug('Using window.electronAPI.agent.sendMessage');
    return client.sendMessage(input);
  }

  log.warn('No client available, returning browser-preview fallback');
  return {
    id: `preview-${Date.now()}`,
    role: 'assistant',
    content:
      `Preview received: ${input.message}\n\n` +
      'Electron IPC is not available in the browser preview. Run the desktop app to connect this chat to AgentBridge and the configured model provider.',
    createdAt: new Date().toISOString(),
    source: 'browser-preview',
  };
}

export async function configureAgent(config: {
  providerId: string;
  modelId: string;
  apiKey?: string;
  baseUrl?: string;
  chatCompletionPath?: string;
  temperature?: number;
  maxTokens?: number;
}): Promise<{ configured: boolean; reason?: string }> {
  if (isBrowserDevMode()) {
    const httpClient = await getHttpAgentClient();
    if (httpClient) {
      try {
        await httpClient.configure({
          providerId: config.providerId,
          modelId: config.modelId,
          apiKey: config.apiKey ?? '',
          baseUrl: config.baseUrl,
          chatCompletionPath: config.chatCompletionPath,
          temperature: config.temperature,
          maxTokens: config.maxTokens,
        });
        return { configured: true };
      } catch {
        return { configured: false, reason: 'HTTP configure failed' };
      }
    }
  }

  const client = window.electronAPI?.agent;
  if (client?.configure) {
    return client.configure(config);
  }

  return {
    configured: false,
    reason: 'Electron IPC is not available in browser preview.',
  };
}

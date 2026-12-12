import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentMessageRequest } from '../../electron/modules/agent-bridge/types';

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  getSettings: vi.fn(),
  getRuntimeConfig: vi.fn(),
  configure: vi.fn(),
  sendMessage: vi.fn(),
  listKernels: vi.fn(),
  getKernelDiagnostics: vi.fn(),
}));

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      mocks.handlers.set(channel, handler);
    }),
  },
}));

vi.mock('../../electron/modules/model-settings', () => ({
  modelSettingsService: {
    get: mocks.getSettings,
    getRuntimeConfig: mocks.getRuntimeConfig,
  },
}));

vi.mock('../../electron/modules/agent-bridge/service', () => ({
  agentBridgeService: {
    configure: mocks.configure,
    sendMessage: mocks.sendMessage,
    listKernels: mocks.listKernels,
    getKernelDiagnostics: mocks.getKernelDiagnostics,
  },
}));

vi.mock('../../electron/modules/window-registry', () => ({
  windowRegistryService: { isSessionAuthorized: vi.fn(() => true) },
}));

import { registerAgentBridgeIpc } from '../../electron/modules/agent-bridge/ipc';

function agentSendMessageHandler() {
  registerAgentBridgeIpc();
  const handler = mocks.handlers.get('agent:send-message');
  if (!handler) throw new Error('agent:send-message handler was not registered');
  return handler;
}

describe('agent bridge model selection IPC', () => {
  beforeEach(() => {
    mocks.handlers.clear();
    mocks.getSettings.mockReset();
    mocks.getRuntimeConfig.mockReset();
    mocks.configure.mockReset();
    mocks.sendMessage.mockReset();
    mocks.listKernels.mockReset();
    mocks.getKernelDiagnostics.mockReset();
    mocks.sendMessage.mockResolvedValue({
      id: 'assistant-1',
      role: 'assistant',
      content: 'ok',
      createdAt: '2026-06-01T00:00:00.000Z',
      source: 'newcc-native',
    });
    mocks.getSettings.mockResolvedValue({
      modelProvider: 'openai',
      modelName: 'gpt-4o',
      providers: {
        openai: {
          providerId: 'openai',
          apiKeyConfigured: true,
          models: [{ id: 'gpt-4o', name: 'GPT-4o' }],
        },
        gemini: {
          providerId: 'gemini',
          apiKeyConfigured: true,
          models: [{ id: 'gemini-2.0-flash', name: 'Gemini 2.0 Flash' }],
        },
        ollama: {
          providerId: 'ollama',
          providerType: 'ollama',
          apiKeyConfigured: false,
          models: [{ id: 'deepseek-r1', name: 'DeepSeek R1' }],
        },
        'local-vllm': {
          providerId: 'local-vllm',
          providerType: 'openai-compatible',
          apiKeyConfigured: false,
          models: [{ id: 'qwen-coder-local', name: 'Qwen Coder Local' }],
        },
      },
    });
  });

  it('configures the agent with the provider and model from the current run request', async () => {
    mocks.getRuntimeConfig.mockResolvedValue({
      providerId: 'gemini',
      modelId: 'gemini-2.0-flash',
      apiKey: 'gemini-key',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      temperature: 0.7,
      maxTokens: 4096,
    });
    const handler = agentSendMessageHandler();
    const request: AgentMessageRequest = {
      sessionId: 'session-1',
      message: 'hello',
      modelProvider: 'gemini',
      modelName: 'gemini-2.0-flash',
    };

    const response = await handler(undefined, request);

    expect(mocks.getRuntimeConfig).toHaveBeenCalledWith('gemini', 'gemini-2.0-flash');
    expect(mocks.configure).toHaveBeenCalledWith(
      expect.objectContaining({
        providerId: 'gemini',
        modelId: 'gemini-2.0-flash',
        apiKey: 'gemini-key',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      })
    );
    expect(mocks.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        ...request,
        runtimeModelConfig: expect.objectContaining({
          providerId: 'gemini',
          modelId: 'gemini-2.0-flash',
        }),
        modelSelectionSource: 'request',
      })
    );
    expect(response).toMatchObject({ content: 'ok', source: 'newcc-native' });
  });

  it('uses the current New CC settings model when a run request does not specify one', async () => {
    mocks.getRuntimeConfig.mockResolvedValue({
      providerId: 'openai',
      modelId: 'gpt-4o',
      apiKey: 'openai-key',
      baseUrl: 'https://api.openai.com/v1',
      temperature: 0.7,
      maxTokens: 4096,
    });
    const handler = agentSendMessageHandler();
    const request: AgentMessageRequest = {
      sessionId: 'session-1',
      message: 'hello',
    };

    await handler(undefined, request);

    expect(mocks.getRuntimeConfig).toHaveBeenCalledWith('openai', 'gpt-4o');
    expect(mocks.configure).toHaveBeenCalledWith(
      expect.objectContaining({
        providerId: 'openai',
        modelId: 'gpt-4o',
      })
    );
    expect(mocks.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'session-1',
        message: 'hello',
        modelProvider: 'openai',
        modelName: 'gpt-4o',
        runtimeModelConfig: expect.objectContaining({
          providerId: 'openai',
          modelId: 'gpt-4o',
        }),
        modelSelectionSource: 'settings',
      })
    );
  });

  it('uses a requested provider and its first configured model when only provider is specified', async () => {
    mocks.getRuntimeConfig.mockResolvedValue({
      providerId: 'gemini',
      modelId: 'gemini-2.0-flash',
      apiKey: 'gemini-key',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    });
    const handler = agentSendMessageHandler();

    await handler(undefined, {
      sessionId: 'session-1',
      message: 'hello',
      modelProvider: 'gemini',
    } satisfies AgentMessageRequest);

    expect(mocks.getRuntimeConfig).toHaveBeenCalledWith('gemini', 'gemini-2.0-flash');
    expect(mocks.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        modelProvider: 'gemini',
        modelName: 'gemini-2.0-flash',
        modelSelectionSource: 'request',
      })
    );
  });

  it('does not reuse the settings model when only a different provider is requested', async () => {
    mocks.getRuntimeConfig.mockResolvedValue({
      providerId: 'ollama',
      modelId: 'deepseek-r1',
      baseUrl: 'http://localhost:11434',
    });
    const handler = agentSendMessageHandler();

    await handler(undefined, {
      sessionId: 'session-1',
      message: 'hello',
      modelProvider: 'ollama',
    } satisfies AgentMessageRequest);

    expect(mocks.getRuntimeConfig).toHaveBeenCalledWith('ollama', 'deepseek-r1');
    expect(mocks.getRuntimeConfig).not.toHaveBeenCalledWith('ollama', 'gpt-4o');
    expect(mocks.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        modelProvider: 'ollama',
        modelName: 'deepseek-r1',
        modelSelectionSource: 'request',
      })
    );
  });

  it('does not require an API key for custom compatible providers that map to OpenAI runtime', async () => {
    mocks.getRuntimeConfig.mockResolvedValue({
      providerId: 'openai',
      modelId: 'qwen-coder-local',
      baseUrl: 'http://127.0.0.1:8000/v1',
    });
    const handler = agentSendMessageHandler();

    await handler(undefined, {
      sessionId: 'session-1',
      message: 'hello',
      modelProvider: 'local-vllm',
      modelName: 'qwen-coder-local',
    } satisfies AgentMessageRequest);

    expect(mocks.configure).toHaveBeenCalledWith(
      expect.objectContaining({
        providerId: 'openai',
        modelId: 'qwen-coder-local',
        baseUrl: 'http://127.0.0.1:8000/v1',
      })
    );
    expect(mocks.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        modelProvider: 'local-vllm',
        modelName: 'qwen-coder-local',
        modelSelectionSource: 'request',
      })
    );
  });

  it('blocks Gemini runs when the selected provider has no API key configured', async () => {
    mocks.getRuntimeConfig.mockResolvedValue({
      providerId: 'gemini',
      modelId: 'gemini-2.0-flash',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    });
    const handler = agentSendMessageHandler();

    const response = await handler(undefined, {
      sessionId: 'session-1',
      message: 'hello',
      modelProvider: 'gemini',
      modelName: 'gemini-2.0-flash',
    } satisfies AgentMessageRequest);

    expect(mocks.configure).not.toHaveBeenCalled();
    expect(mocks.sendMessage).not.toHaveBeenCalled();
    expect(response).toMatchObject({
      role: 'assistant',
      source: 'fallback',
    });
    expect(response.content).toContain('API key is not configured for provider "gemini"');
  });
});

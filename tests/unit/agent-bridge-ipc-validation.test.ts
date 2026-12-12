import { beforeEach, describe, expect, it, vi } from 'vitest';

const handlers = new Map<string, (...args: unknown[]) => unknown>();
const ownershipHarness = vi.hoisted(() => ({
  isSessionAuthorized: vi.fn(() => true),
}));

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      handlers.set(channel, handler);
    }),
  },
}));

vi.mock('@electron/modules/window-registry', () => ({
  windowRegistryService: ownershipHarness,
}));

vi.mock('@electron/modules/agent-bridge/service', () => ({
  agentBridgeService: {
    sendMessage: vi.fn(() => ({
      id: 'msg-1',
      role: 'assistant',
      content: 'ok',
      createdAt: new Date().toISOString(),
    })),
    cancelActiveRun: vi.fn(() => ({ ok: true, cancelled: true, runId: 'r1', kernelId: 'k1' })),
    steerActiveRun: vi.fn(() => ({ ok: true })),
    resumeActiveRun: vi.fn(() => ({
      runId: 'r2',
      events: (async function* () {})(),
      result: Promise.resolve({ status: 'complete' }),
    })),
    setWorkspaceMode: vi.fn(() => ({})),
    getKernelDiagnostics: vi.fn(() => ({})),
    listAdvisers: vi.fn(() => []),
    connectAdviser: vi.fn(() => ({})),
    chooseAdviserPath: vi.fn(() => ({})),
    acknowledgeAdviser: vi.fn(() => ({})),
    listKernels: vi.fn(() => ({ activeKernelId: 'native', kernels: [] })),
    configure: vi.fn(),
    getGoal: vi.fn(() => null),
    setGoal: vi.fn((_id: string, _patch: unknown) => ({
      threadId: 'session-1',
      objective: 'test',
      status: 'active',
      tokenBudget: null,
      tokensUsed: 0,
      timeUsedSeconds: 0,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    })),
    clearGoal: vi.fn(() => ({ cleared: true })),
  },
}));

vi.mock('@electron/modules/model-settings', () => ({
  modelSettingsService: {
    get: vi.fn(() => ({
      modelProvider: 'anthropic',
      modelName: 'claude-sonnet-4-20250514',
      providers: {
        anthropic: {
          providerType: 'anthropic',
          models: [{ id: 'claude-sonnet-4-20250514' }],
        },
      },
    })),
    getRuntimeConfig: vi.fn(() => ({ apiKey: 'test-key' })),
  },
}));

vi.mock('@electron/modules/provider-catalog', () => ({
  getDefaultModel: vi.fn(() => ({ providerId: 'test', modelId: 'test-model' })),
}));

vi.mock('@electron/services/database', () => ({
  databaseService: {
    getSessionById: vi.fn(() => null),
    createSession: vi.fn(),
    updateSession: vi.fn(),
    deleteSession: vi.fn(),
    getMessages: vi.fn(() => []),
    addMessage: vi.fn(),
    setSessionGoal: vi.fn(),
    clearSessionGoal: vi.fn(),
    recordSessionGoalUsage: vi.fn(),
  },
}));

vi.mock('@electron/modules/agent-bridge/canonical-assistant-response', () => ({
  persistCanonicalAssistantMessage: vi.fn(),
}));

vi.mock('@electron/modules/agent-bridge/kernel/kernel-config-store', () => ({
  readKernelSettings: vi.fn(() => ({})),
  writeKernelSettings: vi.fn(),
}));

// Import and register after mocks are set up
import { registerAgentBridgeIpc } from '@electron/modules/agent-bridge/ipc';
import { agentBridgeService } from '@electron/modules/agent-bridge/service';

describe('agent-bridge IPC input validation', () => {
  beforeEach(() => {
    handlers.clear();
    vi.clearAllMocks();
    ownershipHarness.isSessionAuthorized.mockReturnValue(true);
    registerAgentBridgeIpc();
  });

  describe('setWorkspaceMode', () => {
    it('rejects non-string mode values', async () => {
      const handler = handlers.get('agent:set-workspace-mode');
      expect(handler).toBeDefined();
      await expect(handler!(null, 123)).rejects.toThrow();
    });

    it('rejects invalid mode strings', async () => {
      const handler = handlers.get('agent:set-workspace-mode')!;
      await expect(handler(null, 'invalid-mode')).rejects.toThrow();
    });

    it('accepts valid mode strings', async () => {
      const handler = handlers.get('agent:set-workspace-mode')!;
      await expect(handler(null, 'guided')).resolves.toBeDefined();
      await expect(handler(null, 'strict')).resolves.toBeDefined();
      await expect(handler(null, 'autonomous-sandbox')).resolves.toBeDefined();
    });
  });

  describe('cancel', () => {
    it('rejects empty sessionId', async () => {
      const handler = handlers.get('agent:cancel')!;
      await expect(handler(null, '')).rejects.toThrow();
    });

    it('rejects non-string sessionId', async () => {
      const handler = handlers.get('agent:cancel')!;
      await expect(handler(null, 123)).rejects.toThrow();
    });

    it('accepts valid sessionId', async () => {
      const handler = handlers.get('agent:cancel')!;
      await expect(handler(null, 'session-123')).resolves.toBeDefined();
    });

    it('rejects a forged cross-window cancellation before it reaches the agent service', async () => {
      ownershipHarness.isSessionAuthorized.mockReturnValue(false);
      const handler = handlers.get('agent:cancel')!;

      await expect(
        handler({ sender: { id: 22, isDestroyed: () => false } }, 'session-owned-by-window-11')
      ).rejects.toThrow('Unauthorized session access');
      expect(agentBridgeService.cancelActiveRun).not.toHaveBeenCalled();
    });

    it('isolates a cancellation sent by an already-destroyed owner', async () => {
      const handler = handlers.get('agent:cancel')!;

      await expect(
        handler({ sender: { id: 11, isDestroyed: () => true } }, 'session-owned-by-window-11')
      ).rejects.toThrow('Unauthorized session access');
      expect(ownershipHarness.isSessionAuthorized).not.toHaveBeenCalled();
      expect(agentBridgeService.cancelActiveRun).not.toHaveBeenCalled();
    });
  });

  describe('goal-set', () => {
    it('rejects empty sessionId', async () => {
      const handler = handlers.get('agent:goal-set')!;
      await expect(handler(null, '', { objective: 'test' })).rejects.toThrow('Invalid session id');
    });

    it('rejects missing objective when objective field is explicitly empty', async () => {
      const handler = handlers.get('agent:goal-set')!;
      await expect(handler(null, 'session-1', { objective: '' })).rejects.toThrow('objective');
    });

    it('rejects empty objective', async () => {
      const handler = handlers.get('agent:goal-set')!;
      await expect(handler(null, 'session-1', { objective: '  ' })).rejects.toThrow('objective');
    });

    it('rejects invalid status', async () => {
      const handler = handlers.get('agent:goal-set')!;
      await expect(handler(null, 'session-1', { status: 'invalid' })).rejects.toThrow(
        'Invalid goal status'
      );
    });

    it('accepts valid goal set', async () => {
      const handler = handlers.get('agent:goal-set')!;
      await expect(handler(null, 'session-1', { objective: 'fix tests' })).resolves.toBeDefined();
    });

    it('accepts valid status change', async () => {
      const handler = handlers.get('agent:goal-set')!;
      await expect(handler(null, 'session-1', { status: 'paused' })).resolves.toBeDefined();
      await expect(handler(null, 'session-1', { status: 'active' })).resolves.toBeDefined();
      await expect(handler(null, 'session-1', { status: 'complete' })).resolves.toBeDefined();
    });

    it('rejects negative token budget', async () => {
      const handler = handlers.get('agent:goal-set')!;
      await expect(
        handler(null, 'session-1', { objective: 'test', tokenBudget: -100 })
      ).rejects.toThrow();
    });

    it('accepts null token budget', async () => {
      const handler = handlers.get('agent:goal-set')!;
      await expect(
        handler(null, 'session-1', { objective: 'test', tokenBudget: null })
      ).resolves.toBeDefined();
    });
  });

  describe('goal-get', () => {
    it('rejects empty sessionId', async () => {
      const handler = handlers.get('agent:goal-get')!;
      await expect(handler(null, '')).rejects.toThrow('Invalid session id');
    });

    it('accepts valid sessionId', async () => {
      const handler = handlers.get('agent:goal-get')!;
      await expect(handler(null, 'session-1')).resolves.toBeNull();
    });
  });

  describe('goal-clear', () => {
    it('rejects empty sessionId', async () => {
      const handler = handlers.get('agent:goal-clear')!;
      await expect(handler(null, '')).rejects.toThrow('Invalid session id');
    });

    it('accepts valid sessionId', async () => {
      const handler = handlers.get('agent:goal-clear')!;
      await expect(handler(null, 'session-1')).resolves.toBeDefined();
    });
  });

  describe('setEvaluatorModel', () => {
    it('rejects non-string model id', async () => {
      const handler = handlers.get('agent:set-evaluator-model')!;
      await expect(handler(null, 123)).rejects.toThrow('Evaluator model ID must be a string');
    });

    it('rejects model id exceeding 200 chars', async () => {
      const handler = handlers.get('agent:set-evaluator-model')!;
      await expect(handler(null, 'a'.repeat(201))).rejects.toThrow('maximum length');
    });

    it('rejects model id with invalid characters', async () => {
      const handler = handlers.get('agent:set-evaluator-model')!;
      await expect(handler(null, 'model id with spaces')).rejects.toThrow('invalid characters');
    });

    it('accepts string model id', async () => {
      const handler = handlers.get('agent:set-evaluator-model')!;
      await expect(handler(null, 'claude-haiku-4-5')).resolves.toBeDefined();
    });
  });

  describe('steer', () => {
    it('rejects empty sessionId', async () => {
      const handler = handlers.get('agent:steer-active-run')!;
      await expect(handler(null, '', 'fix the bug')).rejects.toThrow('Invalid session id');
    });

    it('rejects non-string sessionId', async () => {
      const handler = handlers.get('agent:steer-active-run')!;
      await expect(handler(null, 123, 'fix the bug')).rejects.toThrow('Invalid session id');
    });

    it('rejects empty message', async () => {
      const handler = handlers.get('agent:steer-active-run')!;
      await expect(handler(null, 'session-1', '')).rejects.toThrow(
        'Steer message must be a non-empty string'
      );
    });

    it('rejects non-string message', async () => {
      const handler = handlers.get('agent:steer-active-run')!;
      await expect(handler(null, 'session-1', 123)).rejects.toThrow(
        'Steer message must be a non-empty string'
      );
    });

    it('accepts valid steer request', async () => {
      const handler = handlers.get('agent:steer-active-run')!;
      await expect(handler(null, 'session-1', 'fix the bug')).resolves.toBeDefined();
    });

    it('rejects a cross-window steer request', async () => {
      ownershipHarness.isSessionAuthorized.mockReturnValue(false);
      const handler = handlers.get('agent:steer-active-run')!;

      await expect(
        handler({ sender: { id: 22, isDestroyed: () => false } }, 'session-1', 'fix the bug')
      ).rejects.toThrow('Unauthorized session access');
      expect(agentBridgeService.steerActiveRun).not.toHaveBeenCalled();
    });
  });

  describe('resume', () => {
    it('rejects empty sessionId', async () => {
      const handler = handlers.get('agent:resume-active-run')!;
      await expect(handler(null, '', 'continue')).rejects.toThrow('Invalid session id');
    });

    it('rejects non-string sessionId', async () => {
      const handler = handlers.get('agent:resume-active-run')!;
      await expect(handler(null, 123, 'continue')).rejects.toThrow('Invalid session id');
    });

    it('rejects non-string message when provided', async () => {
      const handler = handlers.get('agent:resume-active-run')!;
      await expect(handler(null, 'session-1', 123)).rejects.toThrow(
        'Resume message must be a string'
      );
    });

    it('accepts valid resume with message', async () => {
      const handler = handlers.get('agent:resume-active-run')!;
      await expect(handler(null, 'session-1', 'continue please')).resolves.toBeDefined();
    });

    it('accepts resume without message', async () => {
      const handler = handlers.get('agent:resume-active-run')!;
      await expect(handler(null, 'session-1')).resolves.toBeDefined();
    });

    it('rejects a cross-window resume request', async () => {
      ownershipHarness.isSessionAuthorized.mockReturnValue(false);
      const handler = handlers.get('agent:resume-active-run')!;

      await expect(
        handler({ sender: { id: 22, isDestroyed: () => false } }, 'session-1')
      ).rejects.toThrow('Unauthorized session access');
      expect(agentBridgeService.resumeActiveRun).not.toHaveBeenCalled();
    });
  });

  describe('sendMessage', () => {
    it('rejects non-object request', async () => {
      const handler = handlers.get('agent:send-message')!;
      await expect(handler(null, 'not-an-object')).rejects.toThrow('Invalid message request');
    });

    it('rejects null request', async () => {
      const handler = handlers.get('agent:send-message')!;
      await expect(handler(null, null)).rejects.toThrow('Invalid message request');
    });

    it('rejects missing sessionId', async () => {
      const handler = handlers.get('agent:send-message')!;
      await expect(handler(null, { message: 'hello' })).rejects.toThrow('Invalid session id');
    });

    it('rejects non-string message', async () => {
      const handler = handlers.get('agent:send-message')!;
      await expect(handler(null, { sessionId: 's-1', message: 123 })).rejects.toThrow(
        'Message must be a string'
      );
    });

    it('rejects renderer-supplied filesystem attachment paths', async () => {
      const handler = handlers.get('agent:send-message')!;
      await expect(
        handler(null, {
          sessionId: 's-1',
          message: 'summarize this',
          attachmentPaths: ['/etc/passwd'],
        })
      ).rejects.toThrow('Invalid attachment reference');
    });

    it('accepts local attachment store ids', async () => {
      const handler = handlers.get('agent:send-message')!;
      await expect(
        handler(null, {
          sessionId: 's-1',
          message: 'summarize this',
          attachmentPaths: [`sha256:${'a'.repeat(64)}`],
        })
      ).resolves.toBeDefined();
    });

    it('accepts valid message request', async () => {
      const handler = handlers.get('agent:send-message')!;
      await expect(handler(null, { sessionId: 's-1', message: 'hello' })).resolves.toBeDefined();
    });

    it('rejects a cross-window message before model configuration or execution', async () => {
      ownershipHarness.isSessionAuthorized.mockReturnValue(false);
      const handler = handlers.get('agent:send-message')!;

      await expect(
        handler(
          { sender: { id: 22, isDestroyed: () => false } },
          { sessionId: 'session-owned-by-window-11', message: 'forged' }
        )
      ).rejects.toThrow('Unauthorized session access');
      expect(agentBridgeService.configure).not.toHaveBeenCalled();
      expect(agentBridgeService.sendMessage).not.toHaveBeenCalled();
    });
  });

  describe('listKernels', () => {
    it('returns kernel list without validation errors', async () => {
      const handler = handlers.get('agent:list-kernels')!;
      await expect(handler(null)).resolves.toBeDefined();
    });
  });

  describe('getKernelDiagnostics', () => {
    it('returns diagnostics without validation errors', async () => {
      const handler = handlers.get('agent:get-kernel-diagnostics')!;
      await expect(handler(null)).resolves.toBeDefined();
    });
  });
});

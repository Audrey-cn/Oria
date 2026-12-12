import { tmpdir } from 'node:os';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PermissionDecision, PermissionEnginePort, PolicyProfile } from '@electron/modules/execution-policy';

/** The shared automation browser's active tab — the data class under test. */
const SHARED_URL = 'https://bank.example/transfer?account=SECRET-42#confirm';

const electronHarness = vi.hoisted(() => ({
  webContentsById: new Map<
    number,
    { isDestroyed: () => boolean; send: (...args: unknown[]) => void }
  >(),
  windowsByWebContents: new Map<
    object,
    {
      isDestroyed: () => boolean;
      webContents: { isDestroyed: () => boolean; send: (...args: unknown[]) => void };
    }
  >(),
}));

vi.mock('electron', () => {
  class BrowserWindow {}
  return {
    app: { getPath: () => tmpdir() },
    systemPreferences: { getMediaAccessStatus: () => 'granted' },
    webContents: { fromId: (id: number) => electronHarness.webContentsById.get(id) ?? null },
    BrowserWindow: Object.assign(BrowserWindow, {
      fromWebContents: (contents: object) =>
        electronHarness.windowsByWebContents.get(contents) ?? null,
    }),
  };
});

vi.mock('@electron/modules/browser/service', () => ({
  browserRuntimeService: {
    ensureReady: vi.fn(async () => true),
    getPageInfo: vi.fn(async () => ({ url: SHARED_URL, title: 'Transfer', text: '' })),
  },
}));

vi.mock('@electron/modules/mcp/service', () => ({
  mcpHostService: { getUserToolBindings: vi.fn(() => []) },
}));

import { ToolRegistryService } from '@electron/modules/tool-registry/service';
import { windowRegistryService } from '@electron/modules/window-registry';
import { approvalPayloadFor } from '@electron/modules/tool-registry/approval-payload';
import type { PendingToolCall } from '@electron/modules/tool-registry/types';

const promptDecision: PermissionDecision = {
  decision: 'prompt',
  ruleId: 'risk.effectful-action',
  risk: 'dangerous',
  reason: 'Acts on a live page.',
  decisionSource: 'policy',
  recoverable: true,
};

const profile: PolicyProfile = {
  version: 'newcc-permission-v1',
  runMode: 'standard',
  source: 'interactive',
  environment: 'local',
  allowRecoverableWithoutPrompt: false,
  requireApprovalForEffects: true,
  smartReviewEnabled: true,
  requireDurableGrantForUnattended: false,
};

function harness() {
  const engine: PermissionEnginePort = {
    evaluate: vi.fn(async () => promptDecision),
    resolvePrompt: vi.fn(async () => promptDecision),
    getProfile: () => profile,
  };
  return {
    engine,
    service: new ToolRegistryService(
      { buildBrowserTools: () => [], buildComputerUseTools: () => [] },
      undefined,
      { permissionEngine: engine }
    ),
  };
}

function attachWindow(webContentsId: number) {
  const send = vi.fn();
  const contents = { isDestroyed: () => false, send };
  electronHarness.webContentsById.set(webContentsId, contents);
  electronHarness.windowsByWebContents.set(contents, {
    isDestroyed: () => false,
    webContents: contents,
  });
  return send;
}

const urlTargets = (payload: unknown) =>
  (payload as { targets?: Array<{ kind: string; value: string }> }).targets?.filter(
    (item) => item.kind === 'url'
  ) ?? [];

const firstPayload = (send: ReturnType<typeof vi.fn>) => send.mock.calls[0][1] as PendingToolCall;

function requestBrowserApproval(service: ToolRegistryService) {
  return service.requestApprovalDetailed(
    'session-a',
    'browser_click',
    { selector: '#confirm' },
    { risk: 'dangerous', category: 'write', reason: 'Acts on a live page.' },
    { runId: 'run-a' }
  );
}

describe('shared automation browser URL stays out of non-main approval surfaces', () => {
  beforeEach(() => {
    electronHarness.webContentsById.clear();
    electronHarness.windowsByWebContents.clear();
    for (const entry of windowRegistryService.getAll()) {
      windowRegistryService.unregister(entry.id, entry.generation);
    }
  });

  it('folds the shared tab URL into the approval surface at all', async () => {
    attachWindow(1);
    windowRegistryService.register('main', 1, 'main');
    const mainSend = electronHarness.webContentsById.get(1)!.send;
    const { service } = harness();

    void requestBrowserApproval(service);

    await vi.waitFor(() => expect(mainSend).toHaveBeenCalled());
    const payload = firstPayload(mainSend);
    expect(payload.toolName).toBe('browser_click');
    expect(urlTargets(payload)).toEqual([
      expect.objectContaining({
        value: SHARED_URL,
        normalizedValue: 'https://bank.example/transfer',
      }),
    ]);
  });

  it('keeps the shared URL out of the thread window that owns the session', async () => {
    const mainSend = attachWindow(1);
    const threadSend = attachWindow(11);
    windowRegistryService.register('main', 1, 'main');
    windowRegistryService.register('thread:session-a', 11, 'thread', 'session-a');
    const { service } = harness();

    void requestBrowserApproval(service);

    await vi.waitFor(() => expect(threadSend).toHaveBeenCalled());
    const mainPayload = firstPayload(mainSend);
    const threadPayload = firstPayload(threadSend);

    // The main window keeps the shared URL: it is where the browser panel lives.
    expect(urlTargets(mainPayload)).toHaveLength(1);
    expect(mainPayload.targets).toContainEqual(
      expect.objectContaining({ kind: 'tool', normalizedValue: 'browser_click' })
    );

    // The session-matching thread window gets the same request without it, and
    // without losing any target kind the renderers read.
    expect(threadPayload.toolName).toBe('browser_click');
    expect(threadPayload.targets).toContainEqual(
      expect.objectContaining({ kind: 'tool', normalizedValue: 'browser_click' })
    );
    expect(urlTargets(threadPayload)).toEqual([]);
    expect(JSON.stringify(threadPayload)).not.toContain('bank.example');
  });

  it('keeps the shared URL out of a quick window too', async () => {
    const mainSend = attachWindow(1);
    const quickSend = attachWindow(21);
    windowRegistryService.register('main', 1, 'main');
    windowRegistryService.register('quick:session-a', 21, 'quick', 'session-a');
    const { service } = harness();

    void requestBrowserApproval(service);

    await vi.waitFor(() => expect(quickSend).toHaveBeenCalled());
    expect(urlTargets(firstPayload(mainSend))).toHaveLength(1);
    expect(urlTargets(firstPayload(quickSend))).toEqual([]);
    expect(JSON.stringify(firstPayload(quickSend))).not.toContain('bank.example');
  });

  it('leaves request URLs the agent itself supplied untouched on every window', async () => {
    const mainSend = attachWindow(1);
    const threadSend = attachWindow(11);
    windowRegistryService.register('main', 1, 'main');
    windowRegistryService.register('thread:session-a', 11, 'thread', 'session-a');
    const { service } = harness();

    void service.requestApprovalDetailed(
      'session-a',
      'browser_navigate',
      { url: 'https://docs.example/guide' },
      { risk: 'cautious', category: 'write', reason: 'Navigates the shared browser.' },
      { runId: 'run-a' }
    );

    await vi.waitFor(() => expect(threadSend).toHaveBeenCalled());
    // The destination the agent asked for is the request itself, not shared state.
    expect(urlTargets(firstPayload(threadSend))).toEqual([
      expect.objectContaining({ value: 'https://docs.example/guide' }),
    ]);
    expect(urlTargets(firstPayload(mainSend))).toEqual([
      expect.objectContaining({ value: 'https://docs.example/guide' }),
    ]);
  });

  it('negative control: the unscoped delivery path is what leaked the URL', async () => {
    const threadSend = attachWindow(11);
    windowRegistryService.register('thread:session-a', 11, 'thread', 'session-a');

    const call = {
      sessionId: 'session-a',
      toolCallId: 'call-1',
      toolName: 'browser_click',
      input: { selector: '#confirm' },
      status: 'pending',
      targets: [
        { kind: 'tool', value: 'browser_click', normalizedValue: 'browser_click' },
        { kind: 'url', value: SHARED_URL, normalizedValue: 'https://bank.example/transfer' },
      ],
    } as unknown as PendingToolCall;

    // Pre-fix shape: one payload for every recipient, whatever window kind.
    windowRegistryService.sendToSession('session-a', 'tool:request-approval', call);
    expect(urlTargets(firstPayload(threadSend))).toHaveLength(1);

    // The fixed rule drops exactly that target for the same recipient, and only
    // for non-main recipients.
    expect(urlTargets(approvalPayloadFor('thread', call))).toEqual([]);
    expect(urlTargets(approvalPayloadFor('quick', call))).toEqual([]);
    expect(urlTargets(approvalPayloadFor('main', call))).toHaveLength(1);
  });
});

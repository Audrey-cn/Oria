import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const harness = vi.hoisted(() => ({
  browserWindows: new Map<
    number,
    {
      getPosition: ReturnType<typeof vi.fn>;
      getSize: ReturnType<typeof vi.fn>;
      isDestroyed: ReturnType<typeof vi.fn>;
    }
  >(),
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  contents: new Map<number, { isDestroyed: () => boolean; send: ReturnType<typeof vi.fn> }>(),
  readWindowBelow: vi.fn(),
  requestScreenRecording: vi.fn(),
  screenAccessStatus: vi.fn(() => 'granted'),
  openPath: vi.fn(async () => ''),
  showOpenDialog: vi.fn(),
  showSaveDialog: vi.fn(),
  bindSessionWorkspaceRoot: vi.fn(async () => undefined),
  releaseWorkspaceRoots: vi.fn(),
  resolveSessionWorkspaceRoot: vi.fn(() => '/native/cwd'),
  unbindSessionWorkspaceRoot: vi.fn(),
  validateSessionWorkspacePath: vi.fn((_sender, _sessionId, target: string) =>
    target.includes('escape') ? null : `/native/cwd/${target}`
  ),
  readVerifiedWorkspaceFile: vi.fn(async (_root: string, target: string) => ({
    status: 'available' as const,
    path: target,
    bytes: Buffer.from('verified-content'),
    byteSize: 16,
    truncated: false,
  })),
  listChanges: vi.fn(async () => ({
    rootPath: '/native/cwd',
    backend: 'git' as const,
    changedFiles: [],
    summaryText: 'No changes',
  })),
  getFileDiff: vi.fn(async (_root: string, filePath: string) => ({
    filePath,
    content: 'diff',
    source: 'git' as const,
  })),
  getByWebContentsId: vi.fn(() => ({ type: 'main' })),
  isSessionAuthorized: vi.fn(() => true),
}));

vi.mock('@electron/modules/oria-engine/window-below', () => ({
  readWindowBelow: harness.readWindowBelow,
}));

vi.mock('@electron/modules/oria-engine/preview-target', () => ({
  readVerifiedOriaCoreWorkspaceFile: harness.readVerifiedWorkspaceFile,
}));

vi.mock('@electron/modules/workspace-fs/root-registry', () => ({
  bindSessionWorkspaceRoot: harness.bindSessionWorkspaceRoot,
  releaseWorkspaceRoots: harness.releaseWorkspaceRoots,
  resolveSessionWorkspaceRoot: harness.resolveSessionWorkspaceRoot,
  unbindSessionWorkspaceRoot: harness.unbindSessionWorkspaceRoot,
  validateSessionWorkspacePath: harness.validateSessionWorkspacePath,
}));

vi.mock('@electron/modules/change-tracker/service', () => ({
  changeTrackerService: {
    listChanges: harness.listChanges,
    getFileDiff: harness.getFileDiff,
  },
}));

vi.mock('@electron/modules/window-registry', () => ({
  windowRegistryService: {
    getByWebContentsId: harness.getByWebContentsId,
    isSessionAuthorized: harness.isSessionAuthorized,
  },
}));

function setProcessPlatform(platform: NodeJS.Platform): () => void {
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { configurable: true, value: platform });
  return () => Object.defineProperty(process, 'platform', descriptor!);
}

vi.mock('electron', () => ({
  app: {
    getPath: vi.fn(() => '/tmp/newcc-test'),
  },
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      harness.handlers.set(channel, handler);
    }),
    removeHandler: vi.fn((channel: string) => harness.handlers.delete(channel)),
  },
  webContents: {
    fromId: vi.fn((id: number) => harness.contents.get(id)),
  },
  BrowserWindow: {
    fromWebContents: vi.fn((contents: { id: number }) => harness.browserWindows.get(contents.id)),
  },
  systemPreferences: {
    askForMediaAccess: harness.requestScreenRecording,
    getMediaAccessStatus: harness.screenAccessStatus,
  },
  dialog: {
    showOpenDialog: harness.showOpenDialog,
    showSaveDialog: harness.showSaveDialog,
  },
  shell: {
    openPath: harness.openPath,
  },
}));

function serviceDouble() {
  const eventListeners = new Map<number, (event: unknown) => void>();
  let statusListener: ((status: unknown) => void) | undefined;
  let profilesChangedListener: ((event: unknown) => void) | undefined;
  return {
    initialize: vi.fn(),
    getStatus: vi.fn(() => ({ state: 'ready', version: 'fixture-version', commit: 'pinned' })),
    getCrashForensics: vi.fn(async () => []),
    rewriteComposerPrompt: vi.fn(async () => ({ suggestion: 'Improved prompt' })),
    cancelComposerRewrite: vi.fn(async () => undefined),
    branchSession: vi.fn(async () => ({
      sessionId: 'branch-live',
      storedSessionId: 'branch-stored',
      workspaceKind: 'projectless' as const,
      projectId: null,
      cwd: null,
      profile: null,
    })),
    listModelOptions: vi.fn(async () => ({
      profile: null,
      current: { provider: 'anthropic', model: 'claude-sonnet' },
      sessionCurrent: null,
      deferred: null,
      providers: [],
      refreshedAt: '2026-08-16T00:00:00.000Z',
    })),
    listAdvancedModelSettings: vi.fn(async () => ({
      profile: null,
      auxiliary: {
        main: { provider: 'anthropic', model: 'claude-sonnet' },
        tasks: [],
      },
      moa: {
        defaultPreset: 'default',
        activePreset: '',
        presetCount: 1,
        enabledPresetCount: 0,
        defaultPresetComplete: true,
        enabled: false,
        aggregator: { provider: 'anthropic', model: 'claude-sonnet' },
        referenceModelCount: 0,
      },
    })),
    setAuxiliaryModel: vi.fn(async () => undefined),
    setModel: vi.fn(async (input: { provider: string; model: string; scope: string }) => ({
      provider: input.provider,
      model: input.model,
      scope: input.scope,
      deferred: false,
      confirmationRequired: false,
      confirmationMessage: null,
    })),
    setSessionModelCapability: vi.fn(async (input) => input),
    saveModelProviderKey: vi.fn(async () => undefined),
    disconnectModelProvider: vi.fn(async () => undefined),
    startModelProviderAuth: vi.fn(async () => ({
      attemptId: 'attempt-1',
      kind: 'browser' as const,
      authorizationUrl: 'https://auth.example/authorize',
      userCode: null,
      expiresAt: '2026-08-16T01:00:00.000Z',
    })),
    getModelProviderAuthStatus: vi.fn(async () => ({
      attemptId: 'attempt-1',
      status: 'pending' as const,
    })),
    completeModelProviderAuth: vi.fn(async () => ({
      attemptId: 'attempt-1',
      status: 'connected' as const,
    })),
    cancelModelProviderAuth: vi.fn(async () => undefined),
    testModelProvider: vi.fn(async ({ provider }: { provider: string }) => ({
      provider,
      ok: true,
      reachable: true,
      authenticated: true,
      message: null,
      checkedAt: '2026-08-22T04:05:06.000Z',
    })),
    testCustomModelProvider: vi.fn(async () => ({ ok: true, reachable: true, models: ['m1'] })),
    upsertCustomModelProvider: vi.fn(async () => ({
      slug: 'custom',
      name: 'Custom',
      source: 'custom' as const,
      configured: true,
      authenticated: false,
      available: true,
      current: false,
      userDefined: true,
      authKind: 'api_key' as const,
      warning: null,
      models: [],
    })),
    preflightDeleteCustomModelProvider: vi.fn(async () => ({
      provider: 'custom',
      profileDefault: false,
      sessionCount: 0,
      automationCount: 0,
      fallbackCount: 0,
      auxiliaryCount: 0,
      requiresConfirmation: false,
      revision: 'rev-1',
    })),
    deleteCustomModelProvider: vi.fn(async () => undefined),
    preflightCopyProfileModels: vi.fn(async () => ({ providers: [], continuousSync: false })),
    copyProfileModels: vi.fn(async () => ({ providers: [], continuousSync: false })),
    repairSessionModelIdentity: vi.fn(async () => ({
      status: 'repaired' as const,
      profile: null,
      sessionId: 's1',
      provider: 'anthropic',
      model: 'claude-sonnet',
    })),
    listSessions: vi.fn(async () => []),
    listProfiles: vi.fn(async () => []),
    getProfileContext: vi.fn(async () => ({
      activeProfile: null,
      profiles: [{ name: 'Default', profile: null, isDefault: true }],
    })),
    setActiveProfile: vi.fn(async () => ({
      activeProfile: 'work',
      profiles: [
        { name: 'Default', profile: null, isDefault: true },
        { name: 'work', profile: 'work', isDefault: false },
      ],
    })),
    getProfileCatalog: vi.fn(async () => ({
      activeProfile: null,
      profiles: [],
    })),
    listMessagingPlatforms: vi.fn(async (_ownerId, { profile }) => ({
      profile,
      platforms: [],
      pendingPairingCount: 0,
    })),
    updateMessagingPlatform: vi.fn(async (_ownerId, input) => ({
      ok: true as const,
      profile: input.profile,
      platformId: input.platformId,
      generation: '0123456789abcdef',
    })),
    restartMessagingPlatform: vi.fn(async (_ownerId, input) => ({
      ok: true as const,
      profile: input.profile,
      platformId: input.platformId,
      generation: input.generation,
    })),
    testMessagingPlatform: vi.fn(async (_ownerId, input) => ({
      ok: true,
      profile: input.profile,
      platformId: input.platformId,
      state: 'connected',
      message: 'Channel is connected.',
    })),
    listMessagingPairings: vi.fn(async (_ownerId, { profile }) => ({
      profile,
      pending: [],
      approved: [],
    })),
    approveMessagingPairing: vi.fn(async (_ownerId, input) => ({
      ok: true as const,
      profile: input.profile,
      platform: input.platform,
      requestId: input.requestId,
      userId: input.userId,
    })),
    revokeMessagingPairing: vi.fn(async (_ownerId, input) => ({
      ok: true as const,
      profile: input.profile,
      platform: input.platform,
      userId: input.userId,
    })),
    createProfile: vi.fn(async () => ({
      name: 'work',
      profile: 'work',
      isDefault: false,
      path: '/profiles/work',
      gatewayRunning: false,
      model: null,
      provider: null,
      skillCount: 0,
      description: '',
      descriptionAuto: false,
    })),
    renameProfile: vi.fn(async () => ({
      name: 'research',
      profile: 'research',
      isDefault: false,
      path: '/profiles/research',
      gatewayRunning: false,
      model: null,
      provider: null,
      skillCount: 0,
      description: '',
      descriptionAuto: false,
    })),
    deleteProfile: vi.fn(async (_ownerId, { profile }) => ({ deletedProfile: profile })),
    getProfileSoul: vi.fn(async () => ({ content: '', exists: false })),
    setProfileSoul: vi.fn(async () => ({ ok: true as const })),
    importProfile: vi.fn(async () => ({
      name: 'imported',
      profile: 'imported',
      isDefault: false,
      path: '/profiles/imported',
      gatewayRunning: false,
      model: null,
      provider: null,
      skillCount: 0,
      description: '',
      descriptionAuto: false,
    })),
    exportProfile: vi.fn(async (_ownerId, input) => ({ filePath: input.outputPath })),
    listProjects: vi.fn(async () => []),
    upsertProjectPath: vi.fn(async () => ({
      id: 'p1',
      path: '/repo',
      profile: null,
      isAuto: false,
    })),
    renameProject: vi.fn(async () => ({ id: 'p1', path: '/repo', profile: null, isAuto: false })),
    removeProject: vi.fn(async () => undefined),
    resolveProject: vi.fn(async () => ({
      profile: null,
      isAuto: false,
      projectId: 'p1',
      root: '/repo',
    })),
    createSession: vi.fn(async () => ({ sessionId: 's1', storedSessionId: 's1' })),
    activateSession: vi.fn(async () => undefined),
    getHistory: vi.fn(async () => []),
    submitPrompt: vi.fn(async () => ({ accepted: true as const })),
    getGoalStatus: vi.fn(async () => ({
      goal: null,
      notice: 'No goal set',
    })),
    setGoal: vi.fn(async () => ({
      goal: {
        sessionId: 's1',
        objective: 'ship it',
        status: 'active' as const,
        turnsUsed: 0,
        maxTurns: 20,
        pausedReason: null,
      },
      notice: 'Goal set',
      kickoffPrompt: 'ship it',
    })),
    draftGoal: vi.fn(async () => ({
      goal: {
        sessionId: 's1',
        objective: 'ship it with acceptance criteria',
        status: 'active' as const,
        turnsUsed: 0,
        maxTurns: 20,
        pausedReason: null,
      },
      notice: 'Goal drafted',
      kickoffPrompt: 'ship it with acceptance criteria',
    })),
    pauseGoal: vi.fn(async () => ({
      goal: {
        sessionId: 's1',
        objective: 'ship it',
        status: 'paused' as const,
        turnsUsed: 1,
        maxTurns: 20,
        pausedReason: 'user-paused',
      },
      notice: 'Goal pause',
    })),
    resumeGoal: vi.fn(async () => ({
      goal: {
        sessionId: 's1',
        objective: 'ship it',
        status: 'active' as const,
        turnsUsed: 1,
        maxTurns: 20,
        pausedReason: null,
      },
      notice: 'Goal resume',
    })),
    clearGoal: vi.fn(async () => ({
      goal: null,
      notice: 'Goal clear',
    })),
    getPermissionMode: vi.fn(async () => ({
      currentModeId: 'default' as const,
      availableModes: [
        { id: 'default' as const, name: 'Strict', description: 'Ask before edits.' },
        { id: 'accept_edits' as const, name: 'Standard', description: 'Smart approvals.' },
        { id: 'dont_ask' as const, name: 'Full access', description: 'Allow session.' },
      ],
    })),
    setPermissionMode: vi.fn(async (_ownerId: number, input: { modeId: string }) => ({
      currentModeId: input.modeId,
      availableModes: [],
    })),
    listTurnQueue: vi.fn(),
    enqueueTurn: vi.fn(),
    editQueuedTurn: vi.fn(),
    moveQueuedTurn: vi.fn(),
    removeQueuedTurn: vi.fn(),
    sendQueuedTurnNow: vi.fn(),
    pauseTurnQueue: vi.fn(),
    resumeTurnQueue: vi.fn(),
    interrupt: vi.fn(async () => ({ accepted: true as const, status: 'interrupted' as const })),
    steer: vi.fn(async () => ({ accepted: true as const, status: 'steered' as const })),
    respond: vi.fn(async () => undefined),
    listApprovals: vi.fn(async () => []),
    respondApproval: vi.fn(async () => ({
      resolved: 1,
      approvalId: 'approval-1',
      choice: 'once' as const,
    })),
    respondDesktopRead: vi.fn(async () => undefined),
    getOwnedSessionCwd: vi.fn(() => '/native/cwd'),
    getOwnedProjectSessionCwd: vi.fn(() => '/native/cwd'),
    resolvePreviewTarget: vi.fn(async () => ({
      kind: 'url' as const,
      source: 'https://example.com',
      label: 'https://example.com',
      url: 'https://example.com',
    })),
    closeSession: vi.fn(async () => undefined),
    deleteSession: vi.fn(async () => undefined),
    setSessionArchived: vi.fn(async () => undefined),
    updateSessionMetadata: vi.fn(async () => undefined),
    exportSessionPayload: vi.fn(),
    searchSemanticArchives: vi.fn(),
    exportArchivedConversationPayload: vi.fn(),
    createSemanticArchive: vi.fn(),
    getSemanticArchive: vi.fn(),
    commitSemanticArchive: vi.fn(),
    cancelSemanticArchive: vi.fn(),
    retainSemanticArchiveSource: vi.fn(),
    purgeSemanticArchiveSource: vi.fn(),
    purgeDueSemanticArchives: vi.fn(),
    exportSemanticArchiveSource: vi.fn(),
    continueFromSemanticArchive: vi.fn(),
    prepareProfileHandoff: vi.fn(),
    cancelProfileHandoff: vi.fn(),
    commitProfileHandoff: vi.fn(),
    listProfileHandoffWorkflows: vi.fn(),
    reconcileProfileHandoffs: vi.fn(),
    renameProfileHandoffWorkflow: vi.fn(),
    setProfileHandoffWorkflowArchived: vi.fn(),
    recordProfileHandoffTombstone: vi.fn(),
    releaseOwner: vi.fn(async () => undefined),
    shutdown: vi.fn(async () => undefined),
    subscribeIpcEvents: vi.fn((ownerId: number, listener: (event: unknown) => void) => {
      eventListeners.set(ownerId, listener);
      return { flush: vi.fn(), dispose: () => eventListeners.delete(ownerId) };
    }),
    onStatus: vi.fn((listener: (status: unknown) => void) => {
      statusListener = listener;
      return () => {
        statusListener = undefined;
      };
    }),
    onProfilesChanged: vi.fn((listener: (event: unknown) => void) => {
      profilesChangedListener = listener;
      return () => {
        profilesChangedListener = undefined;
      };
    }),
    emitEvent: (event: { ownerId: unknown; type: string; payload: unknown }) =>
      eventListeners.get(Number(event.ownerId))?.(event),
    emitStatus: (status: unknown) => statusListener?.(status),
    emitProfilesChanged: (event: unknown) => profilesChangedListener?.(event),
  };
}

function sender(id: number) {
  let destroyed = false;
  let destroyListener: (() => void) | undefined;
  const send = vi.fn();
  const value = {
    id,
    isDestroyed: () => destroyed,
    once: vi.fn((name: string, listener: () => void) => {
      if (name === 'destroyed') destroyListener = listener;
    }),
    removeListener(name: string, listener: () => void) {
      if (name === 'destroyed' && destroyListener === listener) destroyListener = undefined;
    },
    send,
    destroy() {
      destroyed = true;
      destroyListener?.();
    },
  };
  harness.contents.set(id, value);
  return value;
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((next, fail) => {
    resolve = next;
    reject = fail;
  });
  return { promise, resolve, reject };
}

// R9N-D01: the gated runtime's cwd accessors are async, so activation steps
// that used to run synchronously inside the handler call (the ownership probe
// before bindSessionWorkspaceRoot) now land a microtask later. Flush the
// pending chain before asserting on intermediate state — e.g. that a bind was
// invoked while its returned promise is still pending.
function flushAsync() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

async function streamingIpcFixture() {
  const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
  const { createOriaCoreRuntimeService } = await import('@electron/modules/oria-engine/service');
  const { createOriaCoreRuntimeApi } = await import('@electron/preload-api/oria-engine');
  const gateway = new EventEmitter();
  const supervisor = {
    getStatus: () => ({ state: 'ready' }),
    onGatewayEvent: (listener: () => void) => gateway.on('event', listener),
    onStatus: (listener: () => void) => {
      gateway.on('status', listener);
      return () => gateway.off('status', listener);
    },
    stop: vi.fn(async () => undefined),
    request: vi.fn(async () => ({
      session_id: 's1',
      stored_session_id: 's1',
      workspace_kind: 'projectless',
      project_id: null,
      cwd: null,
      info: { cwd: process.cwd() },
    })),
  };
  const service = createOriaCoreRuntimeService(supervisor as never);
  const owner = sender(10);
  const window = Object.assign(new EventEmitter(), {
    getPosition: vi.fn(),
    getSize: vi.fn(),
    isDestroyed: vi.fn(() => false),
  });
  harness.browserWindows.set(owner.id, window);
  const renderer = new EventEmitter();
  owner.send.mockImplementation((channel, frame) => renderer.emit(channel, {}, frame));
  const api = createOriaCoreRuntimeApi(renderer as never);
  const received = vi.fn();
  api.onEvent(received);
  const raw = vi.fn();
  service.onEvent(raw);
  const dispose = registerOriaCoreRuntimeIpc(service);
  await harness.handlers.get('oria-engine:create-session')!(
    { sender: owner },
    { workspaceKind: 'projectless' }
  );
  let seq = 0;
  const emit = (type: string, text: string) =>
    gateway.emit('event', {
      type,
      session_id: 's1',
      seq: ++seq,
      replay_epoch: 'epoch',
      payload: { text, offset: seq - 1 },
    });
  return { emit, owner, service, window, raw, received, dispose, gateway, api };
}

describe('Hermes runtime IPC', () => {
  beforeEach(() => {
    harness.handlers.clear();
    harness.browserWindows.clear();
    harness.contents.clear();
    vi.clearAllMocks();
    harness.showOpenDialog.mockReset();
    harness.showSaveDialog.mockReset();
    harness.isSessionAuthorized.mockReturnValue(true);
    harness.getByWebContentsId.mockReturnValue({ type: 'main' });
  });

  it('advertises the main IPC schema without starting an owner or calling the gateway', async () => {
    const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
    const { createOriaCoreRuntimeApi } = await import('@electron/preload-api/oria-engine');
    const service = serviceDouble();
    const dispose = registerOriaCoreRuntimeIpc(service as never);
    const event = { sender: sender(908) };
    const invoke = vi.fn(async (channel: string, ...args: unknown[]) =>
      harness.handlers.get(channel)!(event, ...args)
    );
    const api = createOriaCoreRuntimeApi({ invoke } as never);
    try {
      expect(invoke).not.toHaveBeenCalled();
      await expect(api.getIpcProtocol()).resolves.toEqual({
        version: 1,
        capabilities: {
          nullableSessionListProfile: true,
          promptReceipt: true,
          resolveUnknownPrompt: true,
        },
      });
      expect(invoke).toHaveBeenCalledExactlyOnceWith('oria-engine:get-ipc-protocol');
      expect(service.getStatus).not.toHaveBeenCalled();
      expect(service.subscribeIpcEvents).not.toHaveBeenCalled();
      for (const options of [{ profile: null }, { profile: 'work' }, {}]) {
        await api.listSessions(options);
        expect(service.listSessions).toHaveBeenLastCalledWith(908, options);
      }
    } finally {
      dispose();
    }
    expect(harness.handlers.has('oria-engine:get-ipc-protocol')).toBe(false);
  });

  it('adds and removes profile MCP servers through main-window IPC', async () => {
    const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
    const service = {
      ...serviceDouble(),
      addHubMcpServer: vi.fn(async () => undefined),
      removeHubMcpServer: vi.fn(async () => ({ ok: true })),
    };
    const dispose = registerOriaCoreRuntimeIpc(service as never);
    const event = { sender: sender(907) };
    try {
      const add = harness.handlers.get('oria-engine:add-hub-mcp-server')!;
      const remove = harness.handlers.get('oria-engine:remove-hub-mcp-server')!;
      const input = { profile: null, name: 'example-server', url: 'https://example.test/mcp' };
      expect(() => add(event, { ...input, command: 'node' })).toThrow(/invalid/i);
      await add(event, input);
      expect(service.addHubMcpServer).toHaveBeenCalledExactlyOnceWith(907, input);
      const stdio = {
        profile: null,
        name: 'local-mcp',
        command: 'npx',
        args: ['-y', 'example-mcp'],
        env: { MCP_TOKEN: 'fixture-token' },
      };
      const http = { ...input, auth: 'header', bearer_token: 'fixture-token' };
      await add(event, stdio);
      await add(event, http);
      expect(service.addHubMcpServer).toHaveBeenNthCalledWith(2, 907, stdio);
      expect(service.addHubMcpServer).toHaveBeenNthCalledWith(3, 907, http);
      expect(() => add(event, { ...http, url: 'http://example.test/mcp' })).toThrow(/invalid/i);
      expect(() => add(event, { ...http, bearer_token: undefined })).toThrow(/invalid/i);
      expect(() => add(event, { ...stdio, env: { 'invalid-name': 'fixture-token' } })).toThrow(
        /invalid/i
      );
      expect(() => add(event, { ...input, env: stdio.env })).toThrow(/invalid/i);
      expect(service.addHubMcpServer).toHaveBeenCalledTimes(3);
      const target = { profile: null, name: input.name };
      await expect(remove(event, target)).resolves.toEqual({ ok: true });
      expect(service.removeHubMcpServer).toHaveBeenCalledExactlyOnceWith(907, target);
      harness.getByWebContentsId.mockReturnValue({ type: 'thread' });
      expect(() => remove(event, target)).toThrow('Main window access required.');
    } finally {
      dispose();
    }
  });

  it('routes compat prompts only through the registered actual sender and ignores forged owners', async () => {
    const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
    const service = serviceDouble();
    const dispose = registerOriaCoreRuntimeIpc(service as never);
    try {
      const firstOwner = sender(901);
      const actualOwner = sender(902);
      const unregistered = sender(903);
      await harness.handlers.get('oria-engine:get-status')!({ sender: firstOwner });
      await harness.handlers.get('oria-engine:get-status')!({ sender: actualOwner });
      const send = harness.handlers.get('agent:send-message')!;
      service.submitPrompt.mockImplementationOnce(async (...args: unknown[]) => {
        service.emitEvent({ ownerId: args[0], type: 'message.delta', payload: { text: 'reply' } });
        return { accepted: true as const };
      });
      await send({ sender: actualOwner }, { sessionId: 's1', message: 'hello', ownerId: 901 });
      expect(service.submitPrompt).toHaveBeenLastCalledWith(902, {
        sessionId: 's1',
        text: 'hello',
      });
      expect(actualOwner.send).toHaveBeenCalledWith('oria-engine:event', {
        ownerId: 902,
        type: 'message.delta',
        payload: { text: 'reply' },
      });
      expect(firstOwner.send).not.toHaveBeenCalled();
      service.submitPrompt.mockClear();
      await expect(
        send({ sender: unregistered }, { sessionId: 's1', message: 'forged', ownerId: 902 })
      ).rejects.toThrow(/registered owner/);
      expect(service.submitPrompt).not.toHaveBeenCalled();
    } finally {
      dispose();
    }
  });

  it('validates composer rewrites and cancellation against the sender session authority', async () => {
    const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
    const service = serviceDouble();
    const dispose = registerOriaCoreRuntimeIpc(service as never);
    const event = { sender: sender(207) };
    const input = {
      sessionId: 's1',
      requestId: '5ed091b8-b24b-4c90-81eb-66ec899494a7',
      input: 'draft',
      language: 'en',
    };
    const rewrite = harness.handlers.get('composer:rewrite-prompt')!;
    const cancel = harness.handlers.get('composer:cancel-rewrite')!;
    await expect(rewrite(event, input)).resolves.toEqual({ suggestion: 'Improved prompt' });
    expect(service.rewriteComposerPrompt).toHaveBeenCalledWith(input);
    const routedInput = {
      ...input,
      mainModel: { provider: 'openrouter', model: 'vendor/fast-model' },
      preferMainModel: true,
    };
    await rewrite(event, routedInput);
    expect(service.rewriteComposerPrompt).toHaveBeenLastCalledWith(routedInput);
    await cancel(event, { sessionId: input.sessionId, requestId: input.requestId });
    expect(service.cancelComposerRewrite).toHaveBeenCalledWith({
      sessionId: 's1',
      requestId: input.requestId,
    });
    expect(() => rewrite(event, { ...input, input: ' ' })).toThrow(
      'Invalid Oria Core composer rewrite'
    );
    expect(() => rewrite(event, { ...input, input: 'x'.repeat(16001) })).toThrow(
      'Invalid Oria Core composer rewrite'
    );
    expect(() => rewrite(event, { ...input, profile: 'foreign' })).toThrow(
      'Invalid Oria Core composer rewrite'
    );
    expect(() => cancel(event, { sessionId: 's1', requestId: 'bad' })).toThrow(
      'Invalid Oria Core composer rewrite cancellation'
    );
    const draftInput = {
      profile: 'research',
      requestId: input.requestId,
      input: 'draft',
      language: 'en',
    };
    await rewrite(event, draftInput);
    expect(service.rewriteComposerPrompt).toHaveBeenLastCalledWith(draftInput);
    await cancel(event, { profile: 'research', requestId: input.requestId });
    harness.isSessionAuthorized.mockReturnValue(false);
    expect(() => rewrite(event, input)).toThrow('not authorized');
    expect(() => rewrite(event, routedInput)).toThrow('not authorized');
    expect(() => cancel(event, { sessionId: input.sessionId, requestId: input.requestId })).toThrow(
      'not authorized'
    );
    expect(service.rewriteComposerPrompt).toHaveBeenCalledTimes(3);
    dispose();
  });

  it('broadcasts profile changes only to registered live owners and unsubscribes on teardown', async () => {
    const { ORIA_CORE_RUNTIME_CHANNELS, registerOriaCoreRuntimeIpc } =
      await import('@electron/modules/oria-engine/ipc');
    const service = serviceDouble();
    const dispose = registerOriaCoreRuntimeIpc(service as never);
    const first = sender(201);
    const second = sender(202);
    const stranger = sender(203);
    await harness.handlers.get(ORIA_CORE_RUNTIME_CHANNELS.getStatus)?.({ sender: first });
    await harness.handlers.get(ORIA_CORE_RUNTIME_CHANNELS.getStatus)?.({ sender: second });
    const event = { reason: 'fs-watch', timestamp: 123 };
    service.emitProfilesChanged(event);
    expect(first.send).toHaveBeenCalledWith('oria-engine:profiles-changed', event);
    expect(second.send).toHaveBeenCalledWith('oria-engine:profiles-changed', event);
    expect(stranger.send).not.toHaveBeenCalled();
    second.destroy();
    first.send.mockClear();
    second.send.mockClear();
    service.emitProfilesChanged({ reason: 'mutation', timestamp: 124 });
    expect(first.send).toHaveBeenCalledOnce();
    expect(second.send).not.toHaveBeenCalled();
    dispose();
    first.send.mockClear();
    service.emitProfilesChanged(event);
    expect(first.send).not.toHaveBeenCalled();
    expect(harness.handlers.has(ORIA_CORE_RUNTIME_CHANNELS.profilesChanged)).toBe(false);
  });

  it('isolates a failing stream flush and renderer send on both broadcast channels', async () => {
    const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
    const service = serviceDouble();
    const dispose = registerOriaCoreRuntimeIpc(service as never);
    const stale = sender(201);
    const live = sender(202);
    const stranger = sender(203);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const register = harness.handlers.get('oria-engine:get-status')!;
      await register({ sender: stale });
      await register({ sender: live });
      const [first, second] = service.subscribeIpcEvents.mock.results.map((r) => r.value);
      first.flush.mockImplementation(() => {
        throw new Error('private flush error');
      });
      stale.send.mockImplementation(() => {
        throw new Error('private send error');
      });
      const status = { state: 'restarting' };
      const change = { reason: 'fs-watch', timestamp: 123 };
      service.emitStatus(status);
      service.emitProfilesChanged(change);
      expect(second.flush).toHaveBeenCalledTimes(2);
      expect(live.send.mock.calls).toEqual([
        ['oria-engine:status', status],
        ['oria-engine:profiles-changed', change],
      ]);
      expect(stranger.send).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledExactlyOnceWith(
        '[OriaEngineIPC] Renderer stream delivery failed'
      );
      first.flush.mockReset();
      stale.send.mockReset();
      service.emitStatus({ state: 'ready' });
      expect(stale.send).toHaveBeenCalledWith('oria-engine:status', { state: 'ready' });
    } finally {
      warn.mockRestore();
      dispose();
    }
  });

  it('never forwards a queued event to a different registration with the same renderer id', async () => {
    const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
    const service = serviceDouble();
    const dispose = registerOriaCoreRuntimeIpc(service as never);
    try {
      const register = harness.handlers.get('oria-engine:get-status')!;
      const original = sender(301);
      await register({ sender: original });
      const oldSend = service.subscribeIpcEvents.mock.calls[0][1];
      const replacement = sender(original.id);
      oldSend({ ownerId: original.id, type: 'message.delta', payload: { text: 'old' } });
      original.destroy();
      await register({ sender: replacement });
      oldSend({ ownerId: original.id, type: 'message.delta', payload: { text: 'old' } });
      expect(replacement.send).not.toHaveBeenCalled();
      const current = { ownerId: replacement.id, type: 'message.delta', payload: { text: 'new' } };
      service.emitEvent(current);
      expect(replacement.send).toHaveBeenCalledExactlyOnceWith('oria-engine:event', current);
    } finally {
      dispose();
    }
  });

  it('registers and removes all hosted group channels with the runtime bridge', async () => {
    const { ORIA_CORE_RUNTIME_CHANNELS, registerOriaCoreRuntimeIpc } =
      await import('@electron/modules/oria-engine/ipc');
    const dispose = registerOriaCoreRuntimeIpc(serviceDouble() as never);
    const groupChannels = [
      'oria-engine:groups-capabilities',
      'oria-engine:groups-list',
      'oria-engine:groups-create',
      'oria-engine:groups-state',
      'oria-engine:groups-log',
      'oria-engine:groups-rename',
      'oria-engine:groups-context',
      'oria-engine:groups-disband',
      'oria-engine:groups-send',
      'oria-engine:groups-stop',
      'oria-engine:groups-retry',
      'oria-engine:groups-discard',
      'oria-engine:groups-approve',
      'oria-engine:groups-attachment-upload',
      'oria-engine:groups-attachment-download',
    ];
    expect(
      Object.values(ORIA_CORE_RUNTIME_CHANNELS)
        .filter((channel) => channel.startsWith('oria-engine:groups-'))
        .sort()
    ).toEqual([...groupChannels].sort());
    for (const channel of groupChannels) expect(harness.handlers.has(channel)).toBe(true);
    expect(harness.handlers.has('oria-core:groups:update-members')).toBe(true);
    dispose();
    for (const channel of groupChannels) expect(harness.handlers.has(channel)).toBe(false);
    expect(harness.handlers.has('oria-core:groups:update-members')).toBe(false);
  });

  it('turn queue channels pass only strict public inputs with the requesting owner id', async () => {
    const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
    const service = serviceDouble();
    registerOriaCoreRuntimeIpc(service as never);
    const event = { sender: sender(71) };

    await harness.handlers.get('oria-engine:list-turn-queue')?.(event, { sessionId: 's1' });
    await harness.handlers.get('oria-engine:enqueue-turn')?.(event, {
      sessionId: 's1',
      text: ' next ',
      idempotencyKey: ' request-1 ',
      expectedRevision: 0,
    });
    await harness.handlers.get('oria-engine:edit-queued-turn')?.(event, {
      sessionId: 's1',
      queueItemId: ' queue-1 ',
      text: ' edited ',
      expectedRevision: 1,
    });
    await harness.handlers.get('oria-engine:move-queued-turn')?.(event, {
      sessionId: 's1',
      queueItemId: ' queue-1 ',
      direction: 'down',
      expectedRevision: 2,
    });
    await harness.handlers.get('oria-engine:remove-queued-turn')?.(event, {
      sessionId: 's1',
      queueItemId: ' queue-1 ',
      expectedRevision: 3,
    });
    await harness.handlers.get('oria-engine:send-queued-turn-now')?.(event, {
      sessionId: 's1',
      queueItemId: ' queue-1 ',
      expectedRevision: 4,
    });
    await harness.handlers.get('oria-engine:pause-turn-queue')?.(event, {
      sessionId: 's1',
      expectedRevision: 5,
    });
    await harness.handlers.get('oria-engine:resume-turn-queue')?.(event, {
      sessionId: 's1',
      expectedRevision: 6,
    });

    expect(service.listTurnQueue).toHaveBeenCalledWith(71, 's1');
    expect(service.enqueueTurn).toHaveBeenCalledWith(71, {
      sessionId: 's1',
      text: ' next ',
      idempotencyKey: 'request-1',
      expectedRevision: 0,
    });
    expect(service.editQueuedTurn).toHaveBeenCalledWith(71, {
      sessionId: 's1',
      queueItemId: 'queue-1',
      text: ' edited ',
      expectedRevision: 1,
    });
    expect(service.moveQueuedTurn).toHaveBeenCalledWith(71, {
      sessionId: 's1',
      queueItemId: 'queue-1',
      direction: 'down',
      expectedRevision: 2,
    });
    expect(service.removeQueuedTurn).toHaveBeenCalledWith(71, {
      sessionId: 's1',
      queueItemId: 'queue-1',
      expectedRevision: 3,
    });
    expect(service.sendQueuedTurnNow).toHaveBeenCalledWith(71, {
      sessionId: 's1',
      queueItemId: 'queue-1',
      expectedRevision: 4,
    });
    expect(service.pauseTurnQueue).toHaveBeenCalledWith(71, {
      sessionId: 's1',
      expectedRevision: 5,
    });
    expect(service.resumeTurnQueue).toHaveBeenCalledWith(71, {
      sessionId: 's1',
      expectedRevision: 6,
    });
  });

  it('turn queue channels require main or matching-thread authorization after session listing', async () => {
    const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
    const service = serviceDouble();
    registerOriaCoreRuntimeIpc(service as never);
    const event = { sender: sender(73) };
    await harness.handlers.get('oria-engine:list-sessions')?.(event, {});
    harness.isSessionAuthorized.mockReturnValue(false);

    const deniedInputs: Record<string, Record<string, unknown>> = {
      'oria-engine:prefetch-history-window': { sessionId: 'other-session' },
      'oria-engine:list-turn-queue': { sessionId: 'other-session' },
      'oria-engine:enqueue-turn': {
        sessionId: 'other-session',
        text: 'next',
        idempotencyKey: 'request-1',
        expectedRevision: 0,
      },
      'oria-engine:edit-queued-turn': {
        sessionId: 'other-session',
        queueItemId: 'queue-1',
        text: 'edited',
        expectedRevision: 0,
      },
      'oria-engine:move-queued-turn': {
        sessionId: 'other-session',
        queueItemId: 'queue-1',
        direction: 'up',
        expectedRevision: 0,
      },
      'oria-engine:remove-queued-turn': {
        sessionId: 'other-session',
        queueItemId: 'queue-1',
        expectedRevision: 0,
      },
      'oria-engine:send-queued-turn-now': {
        sessionId: 'other-session',
        queueItemId: 'queue-1',
        expectedRevision: 0,
      },
      'oria-engine:pause-turn-queue': {
        sessionId: 'other-session',
        expectedRevision: 0,
      },
      'oria-engine:resume-turn-queue': {
        sessionId: 'other-session',
        expectedRevision: 0,
      },
    };

    for (const [channel, input] of Object.entries(deniedInputs)) {
      expect(() => harness.handlers.get(channel)?.(event, input)).toThrow(/not authorized/i);
    }
    for (const operation of [
      service.listTurnQueue,
      service.enqueueTurn,
      service.editQueuedTurn,
      service.moveQueuedTurn,
      service.removeQueuedTurn,
      service.sendQueuedTurnNow,
      service.pauseTurnQueue,
      service.resumeTurnQueue,
    ]) {
      expect(operation).not.toHaveBeenCalled();
    }
  });

  it('turn queue channels return a structured-clone success envelope', async () => {
    const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
    const service = serviceDouble();
    const queue = {
      profile: 'default',
      storedSessionId: 'stored-1',
      state: 'active' as const,
      revision: 2,
      pauseReason: null,
      items: [],
    };
    service.listTurnQueue.mockResolvedValue(queue);
    registerOriaCoreRuntimeIpc(service as never);

    await expect(
      harness.handlers.get('oria-engine:list-turn-queue')?.(
        { sender: sender(74) },
        { sessionId: 'session-1' }
      )
    ).resolves.toEqual({ ok: true, value: queue });
  });

  it('turn queue channels serialize a typed revision conflict with its latest snapshot', async () => {
    const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
    const { OriaCoreTurnQueueConflictError } =
      await import('@electron/modules/oria-engine/service-types');
    const service = serviceDouble();
    const queue = {
      profile: 'work',
      storedSessionId: 'stored-work',
      state: 'paused-by-stop' as const,
      revision: 8,
      pauseReason: 'user-stopped',
      items: [],
    };
    service.enqueueTurn.mockRejectedValue(
      new OriaCoreTurnQueueConflictError('queue revision changed', queue)
    );
    registerOriaCoreRuntimeIpc(service as never);

    const result = await harness.handlers.get('oria-engine:enqueue-turn')?.(
      { sender: sender(75) },
      {
        sessionId: 'session-1',
        text: 'next',
        idempotencyKey: 'request-1',
        expectedRevision: 7,
      }
    );
    expect(result).toEqual({
      ok: false,
      error: {
        kind: 'turn_queue_revision_conflict',
        message: 'queue revision changed',
        queue,
      },
    });
    expect(JSON.parse(JSON.stringify(result))).toEqual(result);
  });

  it('turn queue channels reject hidden identity, dispatch, unknown, and invalid bounds', async () => {
    const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
    const service = serviceDouble();
    registerOriaCoreRuntimeIpc(service as never);
    const event = { sender: sender(72) };
    const validByChannel: Record<string, Record<string, unknown>> = {
      'oria-engine:list-turn-queue': { sessionId: 's1' },
      'oria-engine:enqueue-turn': {
        sessionId: 's1',
        text: 'next',
        idempotencyKey: 'request-1',
        expectedRevision: 0,
      },
      'oria-engine:edit-queued-turn': {
        sessionId: 's1',
        queueItemId: 'queue-1',
        text: 'edited',
        expectedRevision: 0,
      },
      'oria-engine:move-queued-turn': {
        sessionId: 's1',
        queueItemId: 'queue-1',
        direction: 'up',
        expectedRevision: 0,
      },
      'oria-engine:remove-queued-turn': {
        sessionId: 's1',
        queueItemId: 'queue-1',
        expectedRevision: 0,
      },
      'oria-engine:send-queued-turn-now': {
        sessionId: 's1',
        queueItemId: 'queue-1',
        expectedRevision: 0,
      },
      'oria-engine:pause-turn-queue': { sessionId: 's1', expectedRevision: 0 },
      'oria-engine:resume-turn-queue': { sessionId: 's1', expectedRevision: 0 },
    };

    for (const [channel, input] of Object.entries(validByChannel)) {
      for (const hidden of [
        { profile: 'work' },
        { storedSessionId: 'stored-work' },
        { dispatchToken: 'dispatch-1' },
        { unknown: true },
      ]) {
        expect(() => harness.handlers.get(channel)?.(event, { ...input, ...hidden })).toThrow(
          /invalid/i
        );
      }
      if ('expectedRevision' in input) {
        expect(() =>
          harness.handlers.get(channel)?.(event, { ...input, expectedRevision: -1 })
        ).toThrow(/invalid/i);
      }
    }

    for (const channel of ['oria-engine:enqueue-turn', 'oria-engine:edit-queued-turn']) {
      for (const text of ['', '   ', 'x'.repeat(1_000_001)]) {
        expect(() =>
          harness.handlers.get(channel)?.(event, {
            ...validByChannel[channel],
            text,
          })
        ).toThrow(/invalid/i);
      }
    }
    for (const idempotencyKey of ['', '   ', 'x'.repeat(257)]) {
      expect(() =>
        harness.handlers.get('oria-engine:enqueue-turn')?.(event, {
          ...validByChannel['oria-engine:enqueue-turn'],
          idempotencyKey,
        })
      ).toThrow(/invalid/i);
    }
    for (const channel of [
      'oria-engine:edit-queued-turn',
      'oria-engine:move-queued-turn',
      'oria-engine:remove-queued-turn',
      'oria-engine:send-queued-turn-now',
    ]) {
      for (const queueItemId of ['', '   ', 'x'.repeat(257)]) {
        expect(() =>
          harness.handlers.get(channel)?.(event, {
            ...validByChannel[channel],
            queueItemId,
          })
        ).toThrow(/invalid/i);
      }
    }
    expect(() =>
      harness.handlers.get('oria-engine:move-queued-turn')?.(event, {
        ...validByChannel['oria-engine:move-queued-turn'],
        direction: 'sideways',
      })
    ).toThrow(/invalid/i);
    expect(service.listTurnQueue).not.toHaveBeenCalled();
    expect(service.enqueueTurn).not.toHaveBeenCalled();
  });

  it('reports a lost connection to the new preload without rejecting recovery IPC or masking permission failures', async () => {
    const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
    const { createOriaCoreRuntimeApi } = await import('@electron/preload-api/oria-engine');
    const { OriaCoreTransportClosedError } =
      await import('@electron/modules/oria-engine/shutdown-error');
    const service = { ...serviceDouble(), getOriaCoreWorkspaceConfig: vi.fn() };
    const dispose = registerOriaCoreRuntimeIpc(service as never);
    const event = { sender: sender(911) };
    const responses: unknown[] = [];
    const api = createOriaCoreRuntimeApi({
      invoke: async (channel: string, ...args: unknown[]) => {
        const result = await harness.handlers.get(channel)!(event, ...args);
        responses.push(result);
        return result;
      },
    } as never);
    try {
      const lost = new OriaCoreTransportClosedError('Gateway socket is closed');
      service.activateSession.mockRejectedValueOnce(lost);
      service.listProfileHandoffWorkflows.mockRejectedValueOnce(lost);
      await expect(api.activateSession('saved')).rejects.toThrow('ORIA_CORE_TRANSPORT_CLOSED');
      await expect(api.listProfileHandoffWorkflows()).rejects.toThrow('ORIA_CORE_TRANSPORT_CLOSED');
      expect(responses).toEqual([
        { oriaRecovery: 'transport-closed' },
        { oriaRecovery: 'transport-closed' },
      ]);
      service.getOriaCoreWorkspaceConfig.mockRejectedValueOnce(lost);
      await expect(api.getWorkspaceConfig({ profile: null })).rejects.toThrow(
        'ORIA_CORE_TRANSPORT_CLOSED'
      );
      expect(responses.at(2)).toEqual({ oriaRecovery: 'transport-closed' });
      service.listTurnQueue.mockRejectedValueOnce(lost);
      service.getHistory.mockRejectedValueOnce(lost);
      service.listApprovals.mockRejectedValueOnce(lost);
      await expect(api.listTurnQueue('saved')).rejects.toThrow('ORIA_CORE_TRANSPORT_CLOSED');
      await expect(api.getHistory('saved')).rejects.toThrow('ORIA_CORE_TRANSPORT_CLOSED');
      await expect(api.listApprovals('saved')).rejects.toThrow('ORIA_CORE_TRANSPORT_CLOSED');
      expect(responses.slice(3)).toEqual(Array(3).fill({ oriaRecovery: 'transport-closed' }));
      expect(service.activateSession).toHaveBeenCalledTimes(1);
      expect(service.listProfileHandoffWorkflows).toHaveBeenCalledTimes(1);
      // A prior preload cannot decode the reply and must still see a rejection.
      service.activateSession.mockRejectedValueOnce(lost);
      await expect(
        harness.handlers.get('oria-engine:activate-session')!(event, 'saved')
      ).rejects.toBe(lost);
      service.activateSession.mockRejectedValueOnce(new Error('Gateway socket is closed'));
      await expect(api.activateSession('saved')).rejects.toThrow('Gateway socket is closed');
      harness.isSessionAuthorized.mockReturnValueOnce(false);
      await expect(api.activateSession('other')).rejects.toThrow(/not authorized/);
      service.listProfileHandoffWorkflows.mockResolvedValueOnce([]);
      await expect(api.listProfileHandoffWorkflows()).resolves.toEqual([]);
      await expect(api.activateSession('saved')).resolves.toBeUndefined();
    } finally {
      dispose();
    }
  });

  it('allows only the main window or the matching thread window to activate a session', async () => {
    const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
    const service = serviceDouble();
    registerOriaCoreRuntimeIpc(service as never);
    const event = { sender: sender(70) };
    const handler = harness.handlers.get('oria-engine:activate-session');

    harness.isSessionAuthorized.mockReturnValueOnce(false);
    expect(() => handler?.(event, 'other-session')).toThrow(/not authorized/i);
    expect(service.activateSession).not.toHaveBeenCalled();

    harness.isSessionAuthorized.mockReturnValueOnce(true);
    await expect(handler?.(event, 'bound-session')).resolves.toBeUndefined();
    expect(service.activateSession).toHaveBeenCalledWith(70, 'bound-session');
  });

  it('allows project listing but requires the main window for every project mutation and resolve', async () => {
    const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
    const service = serviceDouble();
    registerOriaCoreRuntimeIpc(service as never);
    const event = { sender: sender(78) };

    await harness.handlers.get('oria-engine:list-projects')?.(event);
    await harness.handlers.get('oria-engine:list-projects')?.(event, { profile: null });
    await harness.handlers.get('oria-engine:list-profiles')?.(event);
    await harness.handlers.get('oria-engine:get-profile-context')?.(event);
    await harness.handlers.get('oria-engine:set-active-profile')?.(event, { profile: 'work' });
    expect(service.listProjects).toHaveBeenNthCalledWith(1, 78, undefined);
    expect(service.listProjects).toHaveBeenNthCalledWith(2, 78, null);
    expect(service.listProfiles).toHaveBeenCalledWith(78);
    expect(service.getProfileContext).toHaveBeenCalledWith(78);
    expect(service.setActiveProfile).toHaveBeenCalledWith(78, { profile: 'work' });

    harness.getByWebContentsId.mockReturnValue({ type: 'thread', sessionId: 's1' });
    const project = { id: '/repo', path: '/repo', profile: null, isAuto: true };
    for (const [channel, input] of [
      ['oria-engine:upsert-project-path', { path: '/repo', profile: null, name: 'Repo' }],
      ['oria-engine:rename-project', { ...project, name: 'Repo' }],
      ['oria-engine:remove-project', project],
      ['oria-engine:resolve-project', project],
    ] as const) {
      expect(() => harness.handlers.get(channel)?.(event, input)).toThrow(/main window/i);
    }
    expect(service.upsertProjectPath).not.toHaveBeenCalled();
    expect(service.renameProject).not.toHaveBeenCalled();
    expect(service.removeProject).not.toHaveBeenCalled();
    expect(service.resolveProject).not.toHaveBeenCalled();
  });

  it('validates active profile selection through a fixed strict channel', async () => {
    const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
    const service = serviceDouble();
    registerOriaCoreRuntimeIpc(service as never);
    const event = { sender: sender(80) };

    await harness.handlers.get('oria-engine:set-active-profile')?.(event, { profile: null });
    expect(service.setActiveProfile).toHaveBeenCalledWith(80, { profile: null });

    for (const input of [{}, { profile: 1 }, { profile: 'work', extra: true }, { profile: '' }]) {
      expect(() => harness.handlers.get('oria-engine:set-active-profile')?.(event, input)).toThrow(
        /invalid/i
      );
    }
  });

  it('lists messaging inventory through an exact public Profile input', async () => {
    const { ORIA_CORE_RUNTIME_CHANNELS, registerOriaCoreRuntimeIpc } =
      await import('@electron/modules/oria-engine/ipc');
    const service = serviceDouble();
    registerOriaCoreRuntimeIpc(service as never);
    const event = { sender: sender(80) };
    const handler = harness.handlers.get(ORIA_CORE_RUNTIME_CHANNELS.listMessagingPlatforms);

    await handler?.(event, { profile: null });
    await handler?.(event, { profile: 'work' });
    expect(service.listMessagingPlatforms).toHaveBeenNthCalledWith(1, 80, { profile: null });
    expect(service.listMessagingPlatforms).toHaveBeenNthCalledWith(2, 80, { profile: 'work' });

    for (const input of [
      {},
      { profile: 'default' },
      { profile: '' },
      { profile: 'work', extra: true },
      { profile: 1 },
    ]) {
      expect(() => handler?.(event, input)).toThrow(/invalid/i);
    }
    expect(service.listMessagingPlatforms).toHaveBeenCalledTimes(2);
  });

  it('forwards strict main-window channel update, test, and pairing mutations', async () => {
    const { ORIA_CORE_RUNTIME_CHANNELS, registerOriaCoreRuntimeIpc } =
      await import('@electron/modules/oria-engine/ipc');
    const service = serviceDouble();
    registerOriaCoreRuntimeIpc(service as never);
    const event = { sender: sender(80) };
    const update = {
      profile: 'work',
      platformId: 'feishu',
      enabled: null,
      fields: { app_secret: 'ipc-secret-sentinel' },
      clearFields: [],
    };
    const request = {
      profile: 'work',
      platform: 'feishu',
      requestId: 'a1b2c3d4e5f60718',
      userId: 'work-user',
      userName: 'Bee',
    };

    await harness.handlers.get(ORIA_CORE_RUNTIME_CHANNELS.updateMessagingPlatform)?.(event, update);
    const restart = {
      profile: 'work',
      platformId: 'feishu',
      generation: '0123456789abcdef',
    };
    await harness.handlers.get(ORIA_CORE_RUNTIME_CHANNELS.restartMessagingPlatform)?.(
      event,
      restart
    );
    await harness.handlers.get(ORIA_CORE_RUNTIME_CHANNELS.testMessagingPlatform)?.(event, {
      profile: 'work',
      platformId: 'feishu',
    });
    await harness.handlers.get(ORIA_CORE_RUNTIME_CHANNELS.listMessagingPairings)?.(event, {
      profile: 'work',
    });
    await harness.handlers.get(ORIA_CORE_RUNTIME_CHANNELS.approveMessagingPairing)?.(
      event,
      request
    );
    await harness.handlers.get(ORIA_CORE_RUNTIME_CHANNELS.revokeMessagingPairing)?.(event, request);

    expect(service.updateMessagingPlatform).toHaveBeenCalledWith(80, update);
    expect(service.restartMessagingPlatform).toHaveBeenCalledWith(80, restart);
    expect(service.testMessagingPlatform).toHaveBeenCalledWith(80, {
      profile: 'work',
      platformId: 'feishu',
    });
    expect(service.listMessagingPairings).toHaveBeenCalledWith(80, { profile: 'work' });
    expect(service.approveMessagingPairing).toHaveBeenCalledWith(80, request);
    expect(service.revokeMessagingPairing).toHaveBeenCalledWith(80, request);

    for (const invalid of [
      { ...update, fields: { FEISHU_APP_SECRET: 'secret' } },
      { ...update, clearFields: ['app_secret', 'app_secret'] },
      { ...update, fields: { app_secret: 'secret' }, clearFields: ['app_secret'] },
      { ...update, extra: true },
    ]) {
      expect(() =>
        harness.handlers.get(ORIA_CORE_RUNTIME_CHANNELS.updateMessagingPlatform)?.(event, invalid)
      ).toThrow(/invalid/i);
    }
    expect(service.updateMessagingPlatform).toHaveBeenCalledTimes(1);
    for (const invalid of [
      { ...restart, generation: 'stale' },
      { ...restart, profile: 'default' },
      { ...restart, extra: true },
    ]) {
      expect(() =>
        harness.handlers.get(ORIA_CORE_RUNTIME_CHANNELS.restartMessagingPlatform)?.(event, invalid)
      ).toThrow(/invalid/i);
    }
    expect(service.restartMessagingPlatform).toHaveBeenCalledTimes(1);
  });

  it('registers strict main-window Profile lifecycle channels without renderer paths', async () => {
    const { ORIA_CORE_RUNTIME_CHANNELS, registerOriaCoreRuntimeIpc } =
      await import('@electron/modules/oria-engine/ipc');
    const service = serviceDouble();
    registerOriaCoreRuntimeIpc(service as never);
    const event = { sender: sender(81) };
    const calls = [
      [
        ORIA_CORE_RUNTIME_CHANNELS.createProfile,
        { name: 'work', cloneSource: { kind: 'none' } },
        'createProfile',
      ],
      [
        ORIA_CORE_RUNTIME_CHANNELS.renameProfile,
        { profile: 'work', newName: 'research' },
        'renameProfile',
      ],
      [ORIA_CORE_RUNTIME_CHANNELS.deleteProfile, { profile: 'research' }, 'deleteProfile'],
      [
        ORIA_CORE_RUNTIME_CHANNELS.setProfileSoul,
        { profile: null, content: '# Soul' },
        'setProfileSoul',
      ],
      [ORIA_CORE_RUNTIME_CHANNELS.exportProfile, { profile: null }, 'exportProfile'],
    ] as const;

    harness.showSaveDialog.mockResolvedValue({
      canceled: false,
      filePath: '/tmp/default.tar.gz',
    });
    for (const [channel, input] of calls) {
      expect(harness.handlers.get(channel), channel).toBeTypeOf('function');
      await harness.handlers.get(channel)?.(event, input);
    }
    await harness.handlers.get(ORIA_CORE_RUNTIME_CHANNELS.getProfileCatalog)?.(event);
    await harness.handlers.get(ORIA_CORE_RUNTIME_CHANNELS.getProfileSoul)?.(event, {
      profile: null,
    });

    expect(service.createProfile).toHaveBeenCalledWith(81, {
      name: 'work',
      cloneSource: { kind: 'none' },
    });
    expect(service.renameProfile).toHaveBeenCalledWith(81, {
      profile: 'work',
      newName: 'research',
    });
    expect(service.deleteProfile).toHaveBeenCalledWith(81, { profile: 'research' });
    expect(service.setProfileSoul).toHaveBeenCalledWith(81, { profile: null, content: '# Soul' });
    expect(service.exportProfile).toHaveBeenCalledWith(81, {
      profile: null,
      outputPath: '/tmp/default.tar.gz',
    });
    expect(service.getProfileCatalog).toHaveBeenCalledWith(81);
    expect(service.getProfileSoul).toHaveBeenCalledWith(81, { profile: null });
    expect(harness.showSaveDialog).toHaveBeenCalledWith(
      expect.objectContaining({
        defaultPath: expect.stringMatching(/\.tar\.gz$/),
        filters: [{ name: 'Oria Profile archive', extensions: ['tar.gz'] }],
      })
    );

    vi.mocked(service.getProfileCatalog).mockClear();
    await expect(
      Promise.resolve().then(() =>
        harness.handlers.get(ORIA_CORE_RUNTIME_CHANNELS.getProfileCatalog)?.(event, {
          unexpected: true,
        })
      )
    ).rejects.toThrow(/invalid/i);
    expect(service.getProfileCatalog).not.toHaveBeenCalled();

    for (const [channel, input, method] of calls) {
      vi.mocked(service[method]).mockClear();
      await expect(
        Promise.resolve().then(() =>
          harness.handlers.get(channel)?.(event, { ...input, unexpected: true })
        )
      ).rejects.toThrow(/invalid/i);
      expect(service[method]).not.toHaveBeenCalled();
    }
    for (const [channel, input] of [
      [
        ORIA_CORE_RUNTIME_CHANNELS.createProfile,
        { name: 'work', cloneSource: { kind: 'none' }, path: '/tmp/x' },
      ],
      [ORIA_CORE_RUNTIME_CHANNELS.exportProfile, { profile: null, outputPath: '/tmp/x' }],
    ] as const) {
      await expect(
        Promise.resolve().then(() => harness.handlers.get(channel)?.(event, input))
      ).rejects.toThrow(/invalid/i);
    }
  });

  it('supports explicit clone sources and rejects runtime Profile sentinels at IPC', async () => {
    const { ORIA_CORE_RUNTIME_CHANNELS, registerOriaCoreRuntimeIpc } =
      await import('@electron/modules/oria-engine/ipc');
    const service = serviceDouble();
    registerOriaCoreRuntimeIpc(service as never);
    const event = { sender: sender(84) };
    const create = harness.handlers.get(ORIA_CORE_RUNTIME_CHANNELS.createProfile);

    for (const input of [
      { name: 'blank', cloneSource: { kind: 'none' } },
      { name: 'from-default', cloneSource: { kind: 'profile', profile: null } },
      { name: 'from-work', cloneSource: { kind: 'profile', profile: 'work' } },
    ] as const) {
      await create?.(event, input);
    }
    expect(service.createProfile.mock.calls).toEqual([
      [84, { name: 'blank', cloneSource: { kind: 'none' } }],
      [84, { name: 'from-default', cloneSource: { kind: 'profile', profile: null } }],
      [84, { name: 'from-work', cloneSource: { kind: 'profile', profile: 'work' } }],
    ]);

    const invalidCalls = [
      [
        ORIA_CORE_RUNTIME_CHANNELS.createProfile,
        { name: 'default', cloneSource: { kind: 'none' } },
        'createProfile',
      ],
      [
        ORIA_CORE_RUNTIME_CHANNELS.createProfile,
        { name: ' work ', cloneSource: { kind: 'none' } },
        'createProfile',
      ],
      [
        ORIA_CORE_RUNTIME_CHANNELS.createProfile,
        { name: 'copy', cloneSource: { kind: 'profile', profile: 'default' } },
        'createProfile',
      ],
      [
        ORIA_CORE_RUNTIME_CHANNELS.createProfile,
        { name: 'copy', cloneSource: { kind: 'profile', profile: ' work ' } },
        'createProfile',
      ],
      [
        ORIA_CORE_RUNTIME_CHANNELS.createProfile,
        { name: 'copy', cloneSource: { kind: 'none', unexpected: true } },
        'createProfile',
      ],
      [
        ORIA_CORE_RUNTIME_CHANNELS.renameProfile,
        { profile: 'default', newName: 'research' },
        'renameProfile',
      ],
      [
        ORIA_CORE_RUNTIME_CHANNELS.renameProfile,
        { profile: 'work', newName: 'default' },
        'renameProfile',
      ],
      [ORIA_CORE_RUNTIME_CHANNELS.deleteProfile, { profile: 'default' }, 'deleteProfile'],
      [ORIA_CORE_RUNTIME_CHANNELS.getProfileSoul, { profile: 'default' }, 'getProfileSoul'],
      [
        ORIA_CORE_RUNTIME_CHANNELS.setProfileSoul,
        { profile: 'default', content: 'Soul' },
        'setProfileSoul',
      ],
      [ORIA_CORE_RUNTIME_CHANNELS.exportProfile, { profile: 'default' }, 'exportProfile'],
    ] as const;
    for (const [channel, input, method] of invalidCalls) {
      vi.mocked(service[method]).mockClear();
      await expect(
        Promise.resolve().then(() => harness.handlers.get(channel)?.(event, input))
      ).rejects.toThrow(/invalid/i);
      expect(service[method]).not.toHaveBeenCalled();
    }
  });

  it('keeps Profile import and export cancellation outside the Gateway service', async () => {
    const { ORIA_CORE_RUNTIME_CHANNELS, registerOriaCoreRuntimeIpc } =
      await import('@electron/modules/oria-engine/ipc');
    const service = serviceDouble();
    registerOriaCoreRuntimeIpc(service as never);
    const event = { sender: sender(82) };
    harness.showOpenDialog.mockResolvedValueOnce({ canceled: true, filePaths: [] });
    harness.showSaveDialog.mockResolvedValueOnce({ canceled: true });

    await expect(
      harness.handlers.get(ORIA_CORE_RUNTIME_CHANNELS.importProfile)?.(event)
    ).resolves.toEqual({ cancelled: true, profile: null });
    await expect(
      harness.handlers.get(ORIA_CORE_RUNTIME_CHANNELS.exportProfile)?.(event, { profile: 'work' })
    ).resolves.toEqual({ cancelled: true, filePath: null });

    expect(service.importProfile).not.toHaveBeenCalled();
    expect(service.exportProfile).not.toHaveBeenCalled();
    expect(harness.showOpenDialog).toHaveBeenCalledWith({
      title: 'Import Oria Profile',
      properties: ['openFile'],
      filters: [{ name: 'Oria Profile archive', extensions: ['tar.gz'] }],
    });
  });

  it('requires the main window for every Profile lifecycle mutation', async () => {
    const { ORIA_CORE_RUNTIME_CHANNELS, registerOriaCoreRuntimeIpc } =
      await import('@electron/modules/oria-engine/ipc');
    const service = serviceDouble();
    registerOriaCoreRuntimeIpc(service as never);
    const event = { sender: sender(83) };
    harness.getByWebContentsId.mockReturnValue({ type: 'thread', sessionId: 's1' });

    for (const [channel, input] of [
      [ORIA_CORE_RUNTIME_CHANNELS.createProfile, { name: 'work', cloneSource: { kind: 'none' } }],
      [ORIA_CORE_RUNTIME_CHANNELS.renameProfile, { profile: 'work', newName: 'research' }],
      [ORIA_CORE_RUNTIME_CHANNELS.deleteProfile, { profile: 'work' }],
      [ORIA_CORE_RUNTIME_CHANNELS.setProfileSoul, { profile: null, content: 'Soul' }],
      [ORIA_CORE_RUNTIME_CHANNELS.importProfile, undefined],
      [ORIA_CORE_RUNTIME_CHANNELS.exportProfile, { profile: null }],
    ] as const) {
      await expect(
        Promise.resolve().then(() => harness.handlers.get(channel)?.(event, input))
      ).rejects.toThrow(/main window/i);
    }
    expect(harness.showOpenDialog).not.toHaveBeenCalled();
    expect(harness.showSaveDialog).not.toHaveBeenCalled();
  });

  it('validates strict project parameters before forwarding main-window actions', async () => {
    const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
    const service = serviceDouble();
    registerOriaCoreRuntimeIpc(service as never);
    const event = { sender: sender(79) };
    const valid = { id: '/repo', path: '/repo', profile: null, isAuto: true };

    expect(() =>
      harness.handlers.get('oria-engine:upsert-project-path')?.(event, {
        path: '/repo',
        profile: 'work',
        extra: true,
      })
    ).toThrow(/invalid/i);
    expect(() =>
      harness.handlers.get('oria-engine:rename-project')?.(event, { ...valid, name: '' })
    ).toThrow(/invalid/i);
    expect(() =>
      harness.handlers.get('oria-engine:remove-project')?.(event, { ...valid, isAuto: 'true' })
    ).toThrow(/invalid/i);
    expect(() =>
      harness.handlers.get('oria-engine:resolve-project')?.(event, { ...valid, profile: 7 })
    ).toThrow(/invalid/i);

    await harness.handlers.get('oria-engine:upsert-project-path')?.(event, {
      path: '/repo',
      profile: null,
      name: 'Repo',
    });
    await harness.handlers.get('oria-engine:rename-project')?.(event, {
      ...valid,
      name: 'Repo',
    });
    await harness.handlers.get('oria-engine:remove-project')?.(event, valid);
    await harness.handlers.get('oria-engine:resolve-project')?.(event, valid);
    expect(service.upsertProjectPath).toHaveBeenCalledWith(79, {
      path: '/repo',
      profile: null,
      name: 'Repo',
    });
    expect(service.renameProject).toHaveBeenCalledWith(79, { ...valid, name: 'Repo' });
    expect(service.removeProject).toHaveBeenCalledWith(79, valid);
    expect(service.resolveProject).toHaveBeenCalledWith(79, valid);
  });

  it('re-resolves a project and opens only its canonical existing root', async () => {
    const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
    const service = serviceDouble();
    const canonicalRoot = await mkdtemp(path.join(tmpdir(), 'newcc-project-open-'));
    service.resolveProject.mockResolvedValueOnce({
      profile: 'work',
      isAuto: false,
      projectId: 'project-1',
      root: canonicalRoot,
    });
    registerOriaCoreRuntimeIpc(service as never);
    const owner = sender(80);
    const ref = {
      id: 'project-1',
      path: '/renderer/forged/path',
      profile: 'work',
      isAuto: false,
    };

    try {
      await expect(
        harness.handlers.get('oria-engine:open-project-folder')?.({ sender: owner }, ref)
      ).resolves.toEqual({ ok: true });
      expect(service.resolveProject).toHaveBeenCalledWith(80, ref);
      expect(harness.openPath).toHaveBeenCalledWith(canonicalRoot);
      expect(harness.openPath).not.toHaveBeenCalledWith(ref.path);
    } finally {
      await rm(canonicalRoot, { recursive: true, force: true });
    }
  });

  it('rejects project folder opens from thread windows', async () => {
    const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
    const service = serviceDouble();
    registerOriaCoreRuntimeIpc(service as never);
    harness.getByWebContentsId.mockReturnValue({ type: 'thread', sessionId: 's1' });
    const ref = { id: 'project-1', path: '/repo', profile: null, isAuto: false };

    await expect(
      harness.handlers.get('oria-engine:open-project-folder')?.({ sender: sender(81) }, ref)
    ).rejects.toThrow(/main window/i);
    expect(service.resolveProject).not.toHaveBeenCalled();
    expect(harness.openPath).not.toHaveBeenCalled();
  });

  it('reports folder open failures without mutating project state', async () => {
    const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
    const service = serviceDouble();
    const canonicalRoot = await mkdtemp(path.join(tmpdir(), 'newcc-project-open-error-'));
    service.resolveProject.mockResolvedValueOnce({
      profile: null,
      isAuto: false,
      projectId: 'project-1',
      root: canonicalRoot,
    });
    harness.openPath.mockResolvedValueOnce('No application can open this directory');
    registerOriaCoreRuntimeIpc(service as never);
    const ref = { id: 'project-1', path: '/repo', profile: null, isAuto: false };

    try {
      await expect(
        harness.handlers.get('oria-engine:open-project-folder')?.({ sender: sender(82) }, ref)
      ).resolves.toEqual({ ok: false, error: 'No application can open this directory' });
      expect(service.upsertProjectPath).not.toHaveBeenCalled();
      expect(service.renameProject).not.toHaveBeenCalled();
      expect(service.removeProject).not.toHaveBeenCalled();
    } finally {
      await rm(canonicalRoot, { recursive: true, force: true });
    }
  });

  it('validates metadata patches and forwards only strict session fields', async () => {
    const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
    const service = serviceDouble();
    registerOriaCoreRuntimeIpc(service as never);
    const event = { sender: sender(71) };
    const handler = harness.handlers.get('oria-engine:update-session-metadata');

    expect(() => handler?.(event, {})).toThrow(/invalid/i);
    expect(() => handler?.(event, { sessionId: 's1', patch: { title: '' } })).toThrow(/invalid/i);
    expect(() => handler?.(event, { sessionId: 's1', patch: { pinned: 'true' } })).toThrow(
      /invalid/i
    );
    expect(() => handler?.(event, { sessionId: 's1', patch: { pinned: true, extra: 1 } })).toThrow(
      /invalid/i
    );
    await handler?.(event, {
      sessionId: 's1',
      patch: { title: 'Renamed', pinned: true },
    });

    expect(service.updateSessionMetadata).toHaveBeenCalledWith(71, 's1', {
      title: 'Renamed',
      pinned: true,
    });
  });

  it('writes a complete Hermes export only after payload and save approval', async () => {
    const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
    const service = serviceDouble();
    const dir = await mkdtemp(path.join(tmpdir(), 'oria-core-export-'));
    const filePath = path.join(dir, 'conversation.json');
    service.exportSessionPayload.mockResolvedValue({
      schemaVersion: 1,
      exportedAt: '2026-08-12T12:00:00.000Z',
      session: { id: 's1', title: 'A/B', pinned: false },
      messages: [],
    });
    harness.showSaveDialog.mockResolvedValue({ canceled: false, filePath });
    registerOriaCoreRuntimeIpc(service as never);
    try {
      const result = await harness.handlers.get('oria-engine:export-session')?.(
        { sender: sender(72) },
        's1'
      );
      expect(result).toEqual({ cancelled: false, filePath });
      expect(JSON.parse(await readFile(filePath, 'utf8'))).toEqual(
        await service.exportSessionPayload.mock.results[0].value
      );
      expect(harness.showSaveDialog).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'Export Oria Core conversation',
          defaultPath: 'A-B-s1.json',
        })
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('does not write an export when saving is cancelled or Hermes fails', async () => {
    const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
    const service = serviceDouble();
    registerOriaCoreRuntimeIpc(service as never);
    harness.showSaveDialog.mockResolvedValueOnce({ canceled: true });
    service.exportSessionPayload.mockResolvedValueOnce({
      schemaVersion: 1,
      exportedAt: '2026-08-12T12:00:00.000Z',
      session: { id: 's1', title: 'Cancelled', pinned: false },
      messages: [],
    });
    await expect(
      harness.handlers.get('oria-engine:export-session')?.({ sender: sender(73) }, 's1')
    ).resolves.toEqual({ cancelled: true, filePath: null });

    service.exportSessionPayload.mockRejectedValueOnce(new Error('Hermes unavailable'));
    await expect(
      harness.handlers.get('oria-engine:export-session')?.({ sender: sender(74) }, 's1')
    ).resolves.toEqual({ cancelled: false, filePath: null, error: 'Hermes unavailable' });
    expect(harness.showSaveDialog).toHaveBeenCalledTimes(1);
  });

  it('derives ownership only from the invoking webContents', async () => {
    const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
    const service = serviceDouble();
    registerOriaCoreRuntimeIpc(service as never);
    const owner = sender(41);

    await harness.handlers.get('oria-engine:create-session')?.(
      { sender: owner },
      { workspaceKind: 'project', projectId: 'p_repo', cwd: '/tmp', title: 'Native' }
    );
    await harness.handlers.get('oria-engine:branch-session')?.({ sender: owner }, 's1');
    await harness.handlers.get('oria-engine:submit-prompt')?.(
      { sender: owner },
      { sessionId: 's1', text: 'hello' }
    );

    expect(service.createSession).toHaveBeenCalledWith(41, {
      workspaceKind: 'project',
      projectId: 'p_repo',
      cwd: '/tmp',
      title: 'Native',
    });
    expect(service.branchSession).toHaveBeenCalledWith(41, 's1');
    expect(service.submitPrompt).toHaveBeenCalledWith(41, { sessionId: 's1', text: 'hello' });
    expect([...harness.handlers.keys()]).not.toEqual(
      expect.arrayContaining([
        'oria-engine:request',
        'oria-engine:spawn',
        'oria-engine:set-executable',
        'oria-engine:set-environment',
        'oria-engine:set-root',
      ])
    );
  });

  it.each([0, 1, 10])('forwards prompts with %i valid attachment IDs', async (count) => {
    const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
    const service = serviceDouble();
    registerOriaCoreRuntimeIpc(service as never);
    const attachmentIds = Array.from(
      { length: count },
      (_, index) => `sha256:${index.toString(16).padStart(64, '0')}`
    );
    const input = { sessionId: 's1', text: 'hello', attachmentIds };

    await expect(
      harness.handlers.get('oria-engine:submit-prompt')?.({ sender: sender(41) }, input)
    ).resolves.toEqual({ accepted: true });
    expect(service.submitPrompt).toHaveBeenCalledWith(41, input);
  });

  it('scopes receipt reads and acknowledgements to the invoking owner and refuses overrides', async () => {
    const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
    const { createOriaCoreRuntimeApi } = await import('@electron/preload-api/oria-engine');
    const service = {
      ...serviceDouble(),
      getPromptReceipt: vi.fn(async () => null),
      resolveUnknownPrompt: vi.fn(async () => ({ outcome: 'interrupted' })),
    };
    const dispose = registerOriaCoreRuntimeIpc(service as never);
    const event = { sender: sender(47) };
    const invoke = vi.fn(async (channel: string, ...args: unknown[]) =>
      harness.handlers.get(channel)!(event, ...args)
    );
    const api = createOriaCoreRuntimeApi({ invoke } as never);
    try {
      const input = { sessionId: 's1', submissionId: '3e6f420e-6117-41be-a3aa-adcc80236be6' };
      await expect(api.getPromptReceipt(input)).resolves.toBeNull();
      expect(service.getPromptReceipt).toHaveBeenCalledWith(47, input);
      const resolution = { ...input, admissionId: 'a1' };
      await expect(api.resolveUnknownPrompt(resolution)).resolves.toEqual({
        outcome: 'interrupted',
      });
      expect(service.resolveUnknownPrompt).toHaveBeenCalledWith(47, resolution);
      for (const extra of [
        { profile: 'other' },
        { executionGeneration: 4 },
        { admissionId: '' },
        { submissionId: '../file' },
      ]) {
        await expect(api.resolveUnknownPrompt({ ...resolution, ...extra })).rejects.toThrow(
          /Invalid Oria Core/
        );
      }
      for (const extra of [{ profile: 'other' }, { principal: 'a' }, { submissionId: '../file' }]) {
        await expect(api.getPromptReceipt({ ...input, ...extra })).rejects.toThrow(
          /Invalid Oria Core/
        );
      }
      harness.isSessionAuthorized.mockReturnValue(false);
      await expect(api.getPromptReceipt(input)).rejects.toThrow(/not authorized/);
      await expect(api.resolveUnknownPrompt(resolution)).rejects.toThrow(/not authorized/);
      expect(service.resolveUnknownPrompt).toHaveBeenCalledTimes(1);
      expect(service.getPromptReceipt).toHaveBeenCalledTimes(1);
    } finally {
      dispose();
    }
  });

  it('rejects malformed or excessive prompt attachment IDs before dispatch', async () => {
    const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
    const service = serviceDouble();
    registerOriaCoreRuntimeIpc(service as never);
    const event = { sender: sender(41) };
    const validId = `sha256:${'a'.repeat(64)}`;

    for (const attachmentIds of [
      ['/tmp/attachment.png'],
      ['a'.repeat(64)],
      [`sha256:${'a'.repeat(63)}`],
      [`sha256:${'g'.repeat(64)}`],
      [`sha256:${'A'.repeat(64)}`],
      [42],
      validId,
      Array.from({ length: 11 }, (_, index) => `sha256:${index.toString(16).padStart(64, '0')}`),
    ]) {
      expect(() =>
        harness.handlers.get('oria-engine:submit-prompt')?.(event, {
          sessionId: 's1',
          text: 'hello',
          attachmentIds,
        })
      ).toThrow(/Invalid Oria Core/i);
    }
    expect(service.submitPrompt).not.toHaveBeenCalled();
  });

  it('forwards exact goal controls through fixed session-scoped channels', async () => {
    const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
    const service = serviceDouble();
    registerOriaCoreRuntimeIpc(service as never);
    const event = { sender: sender(42) };

    await expect(
      harness.handlers.get('oria-engine:set-goal')?.(event, {
        sessionId: 's1',
        objective: ' ship it ',
      })
    ).resolves.toMatchObject({ kickoffPrompt: 'ship it' });
    await expect(
      harness.handlers.get('oria-engine:draft-goal')?.(event, {
        sessionId: 's1',
        objective: ' ship it ',
      })
    ).resolves.toMatchObject({ kickoffPrompt: 'ship it with acceptance criteria' });
    await harness.handlers.get('oria-engine:get-goal-status')?.(event, { sessionId: 's1' });
    await harness.handlers.get('oria-engine:pause-goal')?.(event, { sessionId: 's1' });
    await harness.handlers.get('oria-engine:resume-goal')?.(event, { sessionId: 's1' });
    await harness.handlers.get('oria-engine:clear-goal')?.(event, { sessionId: 's1' });

    expect(service.setGoal).toHaveBeenCalledWith(42, { sessionId: 's1', objective: 'ship it' });
    expect(service.draftGoal).toHaveBeenCalledWith(42, { sessionId: 's1', objective: 'ship it' });
    expect(service.getGoalStatus).toHaveBeenCalledWith(42, { sessionId: 's1' });
    expect(service.pauseGoal).toHaveBeenCalledWith(42, { sessionId: 's1' });
    expect(service.resumeGoal).toHaveBeenCalledWith(42, { sessionId: 's1' });
    expect(service.clearGoal).toHaveBeenCalledWith(42, { sessionId: 's1' });
  });

  it('goal channels require matching session authorization and strict input', async () => {
    const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
    const service = serviceDouble();
    registerOriaCoreRuntimeIpc(service as never);
    const event = { sender: sender(43) };

    harness.isSessionAuthorized.mockReturnValueOnce(false);
    expect(() =>
      harness.handlers.get('oria-engine:set-goal')?.(event, {
        sessionId: 'other-session',
        objective: 'ship it',
      })
    ).toThrow(/not authorized/i);

    for (const input of [
      { sessionId: 's1', objective: '' },
      { sessionId: 's1', objective: '   ' },
      { sessionId: 's1', objective: 'ship it', extra: true },
      { sessionId: '', objective: 'ship it' },
    ]) {
      expect(() => harness.handlers.get('oria-engine:set-goal')?.(event, input)).toThrow(
        /invalid/i
      );
    }

    expect(service.setGoal).not.toHaveBeenCalled();
  });

  it('forwards exact Hermes permission modes through fixed session-scoped channels', async () => {
    const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
    const service = serviceDouble();
    registerOriaCoreRuntimeIpc(service as never);
    const event = { sender: sender(42) };

    await harness.handlers.get('oria-engine:get-permission-mode')?.(event, {
      sessionId: 's1',
    });
    await harness.handlers.get('oria-engine:set-permission-mode')?.(event, {
      sessionId: 's1',
      modeId: 'accept_edits',
    });

    expect(service.getPermissionMode).toHaveBeenCalledWith(42, { sessionId: 's1' });
    expect(service.setPermissionMode).toHaveBeenCalledWith(42, {
      sessionId: 's1',
      modeId: 'accept_edits',
    });
  });

  it('validates and forwards a four-tier execution policy on the existing session mode channel', async () => {
    const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
    const service = serviceDouble();
    registerOriaCoreRuntimeIpc(service as never);
    const event = { sender: sender(42) };
    await harness.handlers.get('oria-engine:set-permission-mode')?.(event, {
      sessionId: 's1',
      modeId: 'dont_ask',
      executionPolicy: 'full-auto',
    });
    expect(service.setPermissionMode).toHaveBeenCalledWith(42, {
      sessionId: 's1',
      modeId: 'dont_ask',
      executionPolicy: 'full-auto',
    });
    expect(() =>
      harness.handlers.get('oria-engine:set-permission-mode')?.(event, {
        sessionId: 's1',
        modeId: 'dont_ask',
        executionPolicy: 'anything',
      })
    ).toThrow(/invalid/i);
  });

  it('forwards a projectless session without a renderer cwd', async () => {
    const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
    const service = serviceDouble();
    registerOriaCoreRuntimeIpc(service as never);
    const owner = sender(43);

    await harness.handlers.get('oria-engine:create-session')?.(
      { sender: owner },
      { workspaceKind: 'projectless' }
    );

    expect(service.createSession).toHaveBeenCalledWith(43, { workspaceKind: 'projectless' });
  });

  it('does not bind a projectless session private cwd as a workspace root', async () => {
    const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
    const service = serviceDouble();
    service.getOwnedProjectSessionCwd.mockImplementation(() => {
      throw new Error('Oria Core session s1 is not a project workspace');
    });
    registerOriaCoreRuntimeIpc(service as never);
    const owner = sender(44);

    await expect(
      harness.handlers.get('oria-engine:activate-workspace')?.({ sender: owner }, 's1')
    ).rejects.toThrow(/project workspace/i);

    expect(harness.bindSessionWorkspaceRoot).not.toHaveBeenCalled();
    expect(service.getOwnedSessionCwd).not.toHaveBeenCalled();
  });

  it('returns null from resolve-preview-target for non-project file targets (quiet degrade)', async () => {
    const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
    const service = serviceDouble();
    service.resolvePreviewTarget.mockRejectedValue(
      new Error('Oria Core session s-projectless is not a project workspace')
    );
    registerOriaCoreRuntimeIpc(service as never);
    const owner = sender(45);
    const event = { sender: owner };

    await expect(
      harness.handlers.get('oria-engine:resolve-preview-target')?.(event, {
        sessionId: 's-projectless',
        target: './report.md',
      })
    ).resolves.toBeNull();

    // URL path still uses the service (success) — not converted to null.
    service.resolvePreviewTarget.mockResolvedValue({
      kind: 'url',
      source: 'https://example.com',
      label: 'https://example.com',
      url: 'https://example.com',
    });
    await expect(
      harness.handlers.get('oria-engine:resolve-preview-target')?.(event, {
        sessionId: 's-projectless',
        target: 'https://example.com',
      })
    ).resolves.toMatchObject({ kind: 'url', url: 'https://example.com' });
  });

  it('continues to reject workspace activation after a projectless session is closed and resumed', async () => {
    const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
    const { createOriaCoreRuntimeService } = await import('@electron/modules/oria-engine/service');
    const supervisor = {
      start: vi.fn(),
      getStatus: vi.fn(() => ({ state: 'ready' })),
      request: vi.fn(async (method: string) => {
        if (method === 'session.create') {
          return {
            session_id: 'projectless-live',
            stored_session_id: 'projectless-stored',
            workspace_kind: 'projectless',
            project_id: null,
            cwd: null,
            info: { cwd: '/private/cwd' },
          };
        }
        if (method === 'session.resume') {
          return {
            session_id: 'projectless-resumed',
            workspace_kind: 'projectless',
            project_id: null,
            cwd: null,
            info: { cwd: '/private/cwd' },
          };
        }
        return {};
      }),
      stop: vi.fn(),
      onGatewayEvent: vi.fn(() => () => undefined),
      onStatus: vi.fn(() => () => undefined),
    };
    const service = createOriaCoreRuntimeService(supervisor as never);
    registerOriaCoreRuntimeIpc(service);
    const owner = sender(45);
    const create = harness.handlers.get('oria-engine:create-session')!;
    const activateWorkspace = harness.handlers.get('oria-engine:activate-workspace')!;

    const created = (await create({ sender: owner }, { workspaceKind: 'projectless' })) as {
      sessionId: string;
    };
    await service.closeSession(owner.id, created.sessionId);
    await service.activateSession(owner.id, created.sessionId);

    await expect(activateWorkspace({ sender: owner }, created.sessionId)).rejects.toThrow(
      /project workspace/i
    );
    expect(harness.bindSessionWorkspaceRoot).not.toHaveBeenCalled();
  });

  it('reads metadata from the invoking BrowserWindow without requesting Screen Recording', async () => {
    const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
    const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
    try {
      for (const platform of ['darwin', 'linux'] as const) {
        const restorePlatform = setProcessPlatform(platform);
        const owner = sender(platform === 'darwin' ? 61 : 62);
        const ownerWindow = Object.assign(new EventEmitter(), {
          getPosition: vi.fn(() => [10, 20]),
          getSize: vi.fn(() => [900, 700]),
          isDestroyed: vi.fn(() => false),
        });
        harness.browserWindows.set(owner.id, ownerWindow);
        harness.readWindowBelow.mockResolvedValueOnce({ frontmost: null, platform, window: null });
        registerOriaCoreRuntimeIpc(serviceDouble() as never);
        const handler = harness.handlers.get('oria-engine:read-window-below');

        expect(handler).toBeTypeOf('function');
        await handler?.({ sender: owner });

        expect(ownerWindow.getPosition).toHaveBeenCalledOnce();
        expect(ownerWindow.getSize).toHaveBeenCalledOnce();
        expect(harness.readWindowBelow).toHaveBeenLastCalledWith(
          process.pid,
          { x: 10, y: 20, width: 900, height: 700 },
          true
        );
        if (platform === 'darwin') {
          expect(harness.screenAccessStatus).toHaveBeenCalledWith('screen');
        } else {
          expect(harness.screenAccessStatus).not.toHaveBeenCalled();
        }
        expect(harness.requestScreenRecording).not.toHaveBeenCalled();
        vi.clearAllMocks();
        restorePlatform();
      }
    } finally {
      Object.defineProperty(process, 'platform', originalPlatform!);
    }
  });

  it('accepts only the native Hermes model overrides for session creation', async () => {
    const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
    const service = serviceDouble();
    registerOriaCoreRuntimeIpc(service as never);
    const owner = sender(42);

    await harness.handlers.get('oria-engine:create-session')?.(
      { sender: owner },
      {
        workspaceKind: 'project',
        projectId: 'p_repo',
        cwd: '/tmp',
        model: 'gpt-5',
        provider: 'openai',
        reasoningEffort: 'medium',
        fast: false,
      }
    );

    expect(service.createSession).toHaveBeenCalledWith(42, {
      workspaceKind: 'project',
      projectId: 'p_repo',
      cwd: '/tmp',
      model: 'gpt-5',
      provider: 'openai',
      reasoningEffort: 'medium',
      fast: false,
    });
  });

  it('rejects extra properties and malformed prompt responses', async () => {
    const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
    const service = serviceDouble();
    registerOriaCoreRuntimeIpc(service as never);
    const event = { sender: sender(7) };

    const invalidCreates = [
      { workspaceKind: 'project', cwd: '/tmp' },
      { workspaceKind: 'project', projectId: 'p_repo' },
      { workspaceKind: 'projectless', cwd: '/tmp' },
      { workspaceKind: 'projectless', projectId: 'p_repo' },
      { workspaceKind: 'projectless', trustedManagedWorktree: true },
      { workspaceKind: 'projectless', managedWorktreeAuthorization: { signature: 'forged' } },
      {
        workspaceKind: 'project',
        projectId: 'p_repo',
        cwd: '/tmp',
        trustedManagedWorktree: true,
      },
      {
        workspaceKind: 'project',
        projectId: 'p_repo',
        cwd: '/tmp',
        managed_worktree_authorization: { signature: 'forged' },
      },
    ];
    for (const input of invalidCreates) {
      expect(() => harness.handlers.get('oria-engine:create-session')?.(event, input)).toThrow(
        /invalid/i
      );
    }
    expect(() =>
      harness.handlers.get('oria-engine:respond')?.(event, {
        kind: 'approval',
        sessionId: 's1',
        choice: 'once',
        password: 'must-not-cross-this-variant',
      })
    ).toThrow(/invalid/i);

    expect(service.createSession).not.toHaveBeenCalled();
    expect(service.respond).not.toHaveBeenCalled();
  });

  it('validates and owner-scopes fixed native desktop read responses', async () => {
    const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
    const service = serviceDouble();
    registerOriaCoreRuntimeIpc(service as never);
    const event = { sender: sender(7) };

    await harness.handlers.get('oria-engine:respond-desktop-read')?.(event, {
      sessionId: 's1',
      kind: 'window',
      requestId: 'read-11',
      text: '',
    });

    expect(service.respondDesktopRead).toHaveBeenCalledWith(7, {
      sessionId: 's1',
      kind: 'window',
      requestId: 'read-11',
      text: '',
    });
    const assisted = { sessionId: 's1', kind: 'previewAct', requestId: 'p1', text: '{"ok":true}' };
    await harness.handlers.get('oria-engine:respond-desktop-read')?.(event, assisted);
    expect(service.respondDesktopRead).toHaveBeenCalledWith(7, assisted);
    expect(() =>
      harness.handlers.get('oria-engine:respond-desktop-read')?.(event, {
        ...assisted,
        method: 'preview.act.respond',
      })
    ).toThrow(/invalid/i);
    expect(() =>
      harness.handlers.get('oria-engine:respond-desktop-read')?.(event, {
        sessionId: 's1',
        kind: 'window',
        requestId: 'read-11',
        text: 'ok',
        method: 'prompt.submit',
      })
    ).toThrow(/invalid/i);
  });

  it('validates and owner-scopes exact approval list and response calls', async () => {
    const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
    const service = serviceDouble();
    registerOriaCoreRuntimeIpc(service as never);
    const event = { sender: sender(17) };

    await harness.handlers.get('oria-engine:list-approvals')?.(event, 's1');
    await harness.handlers.get('oria-engine:respond-approval')?.(event, {
      sessionId: 's1',
      approvalId: 'approval-1',
      choice: 'once',
    });

    expect(service.listApprovals).toHaveBeenCalledWith(17, 's1');
    expect(service.respondApproval).toHaveBeenCalledWith(17, {
      sessionId: 's1',
      approvalId: 'approval-1',
      choice: 'once',
    });
    for (const invalid of [
      { sessionId: 's1', approvalId: '', choice: 'once' },
      { sessionId: 's1', approvalId: 'approval-1', choice: 'root' },
      { sessionId: 's1', approvalId: 'approval-1', choice: 'once', extra: true },
    ]) {
      expect(() => harness.handlers.get('oria-engine:respond-approval')?.(event, invalid)).toThrow(
        /invalid/i
      );
    }
  });

  it('validates archived list and archive mutation inputs before calling the service', async () => {
    const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
    const service = serviceDouble();
    registerOriaCoreRuntimeIpc(service as never);
    const event = { sender: sender(8) };

    await harness.handlers.get('oria-engine:list-sessions')?.(event, { archived: 'only' });
    await harness.handlers.get('oria-engine:set-session-archived')?.(event, {
      sessionId: 'saved-1',
      archived: true,
    });

    expect(service.listSessions).toHaveBeenCalledWith(8, { archived: 'only' });
    await harness.handlers.get('oria-engine:list-sessions')?.(event, { profile: null });
    expect(service.listSessions).toHaveBeenLastCalledWith(8, { profile: null });
    expect(() =>
      harness.handlers.get('oria-engine:list-sessions')?.(event, { profile: '' })
    ).toThrow(/invalid/i);
    expect(service.setSessionArchived).toHaveBeenCalledWith(8, 'saved-1', true);
    expect(() =>
      harness.handlers.get('oria-engine:list-sessions')?.(event, { archived: 'invalid' })
    ).toThrow(/invalid/i);
    expect(() =>
      harness.handlers.get('oria-engine:set-session-archived')?.(event, {
        sessionId: 'saved-1',
        archived: 'yes',
      })
    ).toThrow(/invalid/i);
  });

  it('forwards only the strict main-window profile handoff requests with the sender owner', async () => {
    const { ORIA_CORE_RUNTIME_CHANNELS, registerOriaCoreRuntimeIpc } =
      await import('@electron/modules/oria-engine/ipc');
    const service = serviceDouble();
    service.prepareProfileHandoff.mockResolvedValue({ previewToken: 'handoff-1' });
    service.commitProfileHandoff.mockResolvedValue({ sessionId: 'target-1' });
    registerOriaCoreRuntimeIpc(service as never);
    const event = { sender: sender(80) };
    const input = {
      sourceSessionId: 'source-1',
      targetProfile: 'compliance',
      goal: 'Review the claim set',
      attachmentIds: [`sha256:${'a'.repeat(64)}`],
    };
    const invoke = (channel: string, value?: unknown) =>
      Promise.resolve(harness.handlers.get(channel)?.(event, value));

    await invoke(ORIA_CORE_RUNTIME_CHANNELS.prepareProfileHandoff, input);
    await invoke(ORIA_CORE_RUNTIME_CHANNELS.cancelProfileHandoff, { previewToken: 'handoff-1' });
    await invoke(ORIA_CORE_RUNTIME_CHANNELS.commitProfileHandoff, { previewToken: 'handoff-1' });
    await invoke(ORIA_CORE_RUNTIME_CHANNELS.listProfileHandoffWorkflows);
    await invoke(ORIA_CORE_RUNTIME_CHANNELS.reconcileProfileHandoffs);
    await invoke(ORIA_CORE_RUNTIME_CHANNELS.renameProfileHandoffWorkflow, {
      workflowId: 'workflow-1',
      title: 'Compliance review',
    });
    await invoke(ORIA_CORE_RUNTIME_CHANNELS.archiveProfileHandoffWorkflow, {
      workflowId: 'workflow-1',
      archived: true,
    });
    await invoke(ORIA_CORE_RUNTIME_CHANNELS.recordProfileHandoffTombstone, {
      sessionId: 'source-1',
    });

    expect(service.prepareProfileHandoff).toHaveBeenCalledWith(80, input);
    expect(service.cancelProfileHandoff).toHaveBeenCalledWith(80, 'handoff-1');
    expect(service.commitProfileHandoff).toHaveBeenCalledWith(80, 'handoff-1');
    expect(service.listProfileHandoffWorkflows).toHaveBeenCalledWith(80);
    expect(service.reconcileProfileHandoffs).toHaveBeenCalledWith(80);
    expect(service.renameProfileHandoffWorkflow).toHaveBeenCalledWith(
      80,
      'workflow-1',
      'Compliance review'
    );
    expect(service.setProfileHandoffWorkflowArchived).toHaveBeenCalledWith(80, 'workflow-1', true);
    expect(service.recordProfileHandoffTombstone).toHaveBeenCalledWith(80, 'source-1');
  });

  it('rejects forged, malformed, and non-main profile handoff requests before the service', async () => {
    const { ORIA_CORE_RUNTIME_CHANNELS, registerOriaCoreRuntimeIpc } =
      await import('@electron/modules/oria-engine/ipc');
    const service = serviceDouble();
    registerOriaCoreRuntimeIpc(service as never);
    const event = { sender: sender(81) };
    const invoke = (channel: string, value?: unknown) =>
      Promise.resolve().then(() => harness.handlers.get(channel)?.(event, value));

    await expect(
      invoke(ORIA_CORE_RUNTIME_CHANNELS.commitProfileHandoff, {
        previewToken: 'handoff-1',
        target: { profile: 'admin', storedSessionId: 'forged' },
      })
    ).rejects.toThrow('Invalid Oria Core profile handoff commit');
    await expect(
      invoke(ORIA_CORE_RUNTIME_CHANNELS.prepareProfileHandoff, {
        sourceSessionId: 'source-1',
        targetProfile: null,
        attachmentIds: [`sha256:${'a'.repeat(64)}`],
        ownerId: 999,
      })
    ).rejects.toThrow('Invalid Oria Core profile handoff prepare');
    await expect(
      invoke(ORIA_CORE_RUNTIME_CHANNELS.prepareProfileHandoff, {
        sourceSessionId: 'source-1',
        targetProfile: null,
        attachmentIds: ['sha256:not-a-digest'],
      })
    ).rejects.toThrow('Invalid Oria Core profile handoff prepare');
    await expect(
      invoke(ORIA_CORE_RUNTIME_CHANNELS.renameProfileHandoffWorkflow, {
        workflowId: 'workflow-1',
        title: 'x'.repeat(501),
      })
    ).rejects.toThrow('Invalid Oria Core profile handoff workflow rename');
    await expect(
      invoke(ORIA_CORE_RUNTIME_CHANNELS.archiveProfileHandoffWorkflow, {
        workflowId: 'workflow-1',
        archived: true,
        status: 'committed',
      })
    ).rejects.toThrow('Invalid Oria Core profile handoff workflow archive');
    await expect(
      invoke(ORIA_CORE_RUNTIME_CHANNELS.recordProfileHandoffTombstone, {
        sessionId: 'source-1',
        profile: 'admin',
        storedSessionId: 'forged',
        workflowId: 'workflow-forged',
        title: 'forged',
      })
    ).rejects.toThrow('Invalid Oria Core profile handoff tombstone');

    harness.getByWebContentsId.mockReturnValue({ type: 'thread', sessionId: 'source-1' });
    for (const [channel, value] of [
      [
        ORIA_CORE_RUNTIME_CHANNELS.prepareProfileHandoff,
        {
          sourceSessionId: 'source-1',
          targetProfile: null,
          attachmentIds: [],
        },
      ],
      [ORIA_CORE_RUNTIME_CHANNELS.cancelProfileHandoff, { previewToken: 'handoff-1' }],
      [ORIA_CORE_RUNTIME_CHANNELS.commitProfileHandoff, { previewToken: 'handoff-1' }],
      [ORIA_CORE_RUNTIME_CHANNELS.listProfileHandoffWorkflows, undefined],
      [ORIA_CORE_RUNTIME_CHANNELS.reconcileProfileHandoffs, undefined],
      [
        ORIA_CORE_RUNTIME_CHANNELS.renameProfileHandoffWorkflow,
        {
          workflowId: 'workflow-1',
          title: 'Rename',
        },
      ],
      [
        ORIA_CORE_RUNTIME_CHANNELS.archiveProfileHandoffWorkflow,
        {
          workflowId: 'workflow-1',
          archived: false,
        },
      ],
      [ORIA_CORE_RUNTIME_CHANNELS.recordProfileHandoffTombstone, { sessionId: 'source-1' }],
    ] as const) {
      await expect(invoke(channel, value)).rejects.toThrow(/main window/i);
    }

    expect(service.prepareProfileHandoff).not.toHaveBeenCalled();
    expect(service.cancelProfileHandoff).not.toHaveBeenCalled();
    expect(service.commitProfileHandoff).not.toHaveBeenCalled();
    expect(service.listProfileHandoffWorkflows).not.toHaveBeenCalled();
    expect(service.reconcileProfileHandoffs).not.toHaveBeenCalled();
    expect(service.renameProfileHandoffWorkflow).not.toHaveBeenCalled();
    expect(service.setProfileHandoffWorkflowArchived).not.toHaveBeenCalled();
    expect(service.recordProfileHandoffTombstone).not.toHaveBeenCalled();
  });

  it('exposes only named semantic archive operations with validated inputs', async () => {
    const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
    const service = serviceDouble();
    registerOriaCoreRuntimeIpc(service as never);
    const event = { sender: sender(18) };

    await harness.handlers.get('oria-engine:create-semantic-archive')?.(event, 'saved-1');
    await harness.handlers.get('oria-engine:get-semantic-archive')?.(event, {
      previewToken: 'preview-1',
    });
    await harness.handlers.get('oria-engine:retain-semantic-archive-source')?.(event, {
      sessionId: 'saved-1',
      retain: true,
    });
    await harness.handlers.get('oria-engine:continue-from-semantic-archive')?.(event, 'saved-1');

    expect(service.createSemanticArchive).toHaveBeenCalledWith(18, 'saved-1');
    expect(service.getSemanticArchive).toHaveBeenCalledWith(18, {
      previewToken: 'preview-1',
    });
    expect(service.retainSemanticArchiveSource).toHaveBeenCalledWith(18, 'saved-1', true);
    expect(service.continueFromSemanticArchive).toHaveBeenCalledWith(18, 'saved-1');
    expect(() => harness.handlers.get('oria-engine:cancel-semantic-archive')?.(event, {})).toThrow(
      /invalid/i
    );
    expect(() =>
      harness.handlers.get('oria-engine:retain-semantic-archive-source')?.(event, {
        sessionId: 'saved-1',
        retain: 'yes',
      })
    ).toThrow(/invalid/i);
  });

  it('validates semantic archive search before invoking the owner-scoped service', async () => {
    const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
    const service = serviceDouble();
    service.searchSemanticArchives.mockResolvedValue({
      matchedSessionIds: ['public-a'],
      failed: [
        {
          profile: 'offline',
          sessionIds: ['public-b'],
          error: 'profile unavailable',
        },
      ],
    });
    registerOriaCoreRuntimeIpc(service as never);
    const event = { sender: sender(81) };
    const handler = harness.handlers.get('oria-engine:search-semantic-archives');

    await expect(
      handler?.(event, { query: 'provider migration', sessionIds: ['public-a', 'public-b'] })
    ).resolves.toEqual({
      matchedSessionIds: ['public-a'],
      failed: [
        {
          profile: 'offline',
          sessionIds: ['public-b'],
          error: 'profile unavailable',
        },
      ],
    });
    expect(service.searchSemanticArchives).toHaveBeenCalledWith(81, {
      query: 'provider migration',
      sessionIds: ['public-a', 'public-b'],
    });

    for (const invalid of [
      { query: 'provider migration', sessionIds: [] },
      { query: 'provider migration', sessionIds: ['public-a', 'public-a'] },
      {
        query: 'provider migration',
        sessionIds: Array.from({ length: 501 }, (_, index) => `public-${index}`),
      },
      { query: '   ', sessionIds: ['public-a'] },
      { query: 'provider migration', sessionIds: ['public-a'], extra: true },
    ]) {
      expect(() => handler?.(event, invalid)).toThrow(/invalid/i);
    }
    expect(service.searchSemanticArchives).toHaveBeenCalledTimes(1);
  });

  it('batch semantic archive export writes one attempt-all manifest in input order', async () => {
    const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
    const service = serviceDouble();
    const dir = await mkdtemp(path.join(tmpdir(), 'oria-core-archive-batch-'));
    const filePath = path.join(dir, 'hermes-archives.json');
    harness.showSaveDialog.mockResolvedValue({ canceled: false, filePath });
    service.exportArchivedConversationPayload
      .mockResolvedValueOnce({
        kind: 'semantic_source',
        payload: { schema_version: 1, logical_session_id: 'stored-a' },
      })
      .mockRejectedValueOnce(new Error('source already purged'));
    registerOriaCoreRuntimeIpc(service as never);

    try {
      const result = await harness.handlers.get('oria-engine:export-archived-conversations')?.(
        { sender: sender(82) },
        ['public-a', 'public-b']
      );

      expect(result).toEqual({
        cancelled: false,
        filePath,
        succeededIds: ['public-a'],
        failed: [{ sessionId: 'public-b', error: 'source already purged' }],
      });
      expect(harness.showSaveDialog).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'Export archived Oria Core conversations',
          defaultPath: 'oria-core-archived-conversations.json',
        })
      );
      expect(service.exportArchivedConversationPayload.mock.calls).toEqual([
        [82, 'public-a'],
        [82, 'public-b'],
      ]);
      expect(harness.showSaveDialog.mock.invocationCallOrder[0]).toBeLessThan(
        service.exportArchivedConversationPayload.mock.invocationCallOrder[0]
      );
      expect(JSON.parse(await readFile(filePath, 'utf8'))).toEqual({
        schemaVersion: 1,
        exportedAt: expect.any(String),
        conversations: [
          {
            sessionId: 'public-a',
            kind: 'semantic_source',
            payload: { schema_version: 1, logical_session_id: 'stored-a' },
          },
        ],
        failures: [{ sessionId: 'public-b', error: 'source already purged' }],
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('batch semantic archive export cancellation performs zero Hermes exports', async () => {
    const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
    const service = serviceDouble();
    harness.showSaveDialog.mockResolvedValue({ canceled: true });
    registerOriaCoreRuntimeIpc(service as never);

    await expect(
      harness.handlers.get('oria-engine:export-archived-conversations')?.({ sender: sender(83) }, [
        'public-a',
      ])
    ).resolves.toEqual({
      cancelled: true,
      filePath: null,
      succeededIds: [],
      failed: [],
    });
    expect(service.exportArchivedConversationPayload).not.toHaveBeenCalled();
  });

  it('sends consecutive deltas in one IPC send and flushes before tool, error and status events', async () => {
    const { emit, owner, raw, received, dispose, gateway, api } = await streamingIpcFixture();
    vi.useFakeTimers();
    try {
      const once = vi.fn(() => unsubscribe());
      const unsubscribe = api.onEvent(once);
      emit('message.delta', 'a');
      vi.advanceTimersByTime(15);
      emit('message.delta', 'b');
      expect(owner.send).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(owner.send).toHaveBeenCalledTimes(1);
      expect(received.mock.calls).toEqual(raw.mock.calls);
      emit('reasoning.delta', 'r');
      emit('thinking.delta', 't');
      emit('tool.start', 'tool');
      expect(owner.send).toHaveBeenCalledTimes(3);
      emit('message.delta', 'c');
      emit('turn.error', 'error');
      expect(owner.send).toHaveBeenCalledTimes(5);
      emit('thinking.delta', 'd');
      gateway.emit('status', { state: 'ready' });
      expect(owner.send.mock.calls.slice(-2).map(([channel]) => channel)).toEqual([
        'oria-engine:event',
        'oria-engine:status',
      ]);
      expect(received.mock.calls).toEqual(raw.mock.calls);
      expect(once).toHaveBeenCalledTimes(1);
    } finally {
      dispose();
      vi.useRealTimers();
    }
  });

  it('flushes before window close, session release and IPC disposal', async () => {
    const { emit, owner, service, window, raw, received, dispose } = await streamingIpcFixture();
    vi.useFakeTimers();
    try {
      emit('message.delta', 'e');
      window.emit('close');
      expect(received.mock.calls).toEqual(raw.mock.calls);
      emit('message.delta', 'f');
      const closing = service.closeSession(owner.id, 's1');
      expect(received.mock.calls).toEqual(raw.mock.calls);
      await closing;
      expect(vi.getTimerCount()).toBe(0);
      await service.createSession(owner.id, { workspaceKind: 'projectless' });
      emit('message.delta', 'g');
      dispose();
      expect(received.mock.calls).toEqual(raw.mock.calls);
      expect(vi.getTimerCount()).toBe(0);
      expect(window.listenerCount('close')).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the other owner streaming and revokes session access after a gateway crash despite a stale renderer', async () => {
    const { emit, owner, service, window, gateway, dispose } = await streamingIpcFixture();
    const live = sender(11);
    const stranger = sender(12);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.useFakeTimers();
    try {
      await harness.handlers.get('oria-engine:activate-session')!({ sender: live }, 's1');
      await service.submitPrompt(live.id, { sessionId: 's1', text: 'start' });
      owner.send.mockImplementation(() => {
        throw new Error('private session text');
      });
      emit('message.delta', 'timer');
      vi.advanceTimersByTime(16);
      emit('message.delta', 'closing');
      window.emit('close');
      emit('tool.start', 'immediate');
      emit('message.delta', 'pending');
      gateway.emit('status', { state: 'crashed' });
      expect(live.send.mock.calls).toEqual([
        ...[
          'message.delta',
          'message.delta',
          'tool.start',
          'message.delta',
          'host.runtime-exit',
        ].map((type) => ['oria-engine:event', expect.objectContaining({ ownerId: live.id, type })]),
        ['oria-engine:status', { state: 'crashed' }],
      ]);
      expect(stranger.send).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
      expect(warn).toHaveBeenCalledExactlyOnceWith(
        '[OriaEngineIPC] Renderer stream delivery failed'
      );
      await expect(
        service.submitPrompt(live.id, { sessionId: 's1', text: 'late' })
      ).rejects.toThrow(/does not own/);
    } finally {
      warn.mockRestore();
      dispose();
      vi.useRealTimers();
    }
  });

  it('clears pending timers when a renderer disappears abruptly', async () => {
    const { emit, owner, window, dispose } = await streamingIpcFixture();
    vi.useFakeTimers();
    try {
      emit('message.delta', 'pending');
      expect(vi.getTimerCount()).toBe(1);
      owner.destroy();
      expect(vi.getTimerCount()).toBe(0);
      expect(window.listenerCount('close')).toBe(0);
      expect(owner.send).not.toHaveBeenCalled();
    } finally {
      dispose();
      vi.useRealTimers();
    }
  });

  it('bounds a synchronous burst and forwards an oversized delta immediately', async () => {
    const { emit, owner, raw, received, dispose } = await streamingIpcFixture();
    vi.useFakeTimers();
    try {
      for (let i = 0; i < 64; i++) emit('message.delta', String(i));
      expect(owner.send).toHaveBeenCalledTimes(1);
      emit('message.delta', 'pending');
      emit('message.delta', 'x'.repeat(32 * 1024));
      expect(owner.send).toHaveBeenCalledTimes(3);
      expect(received.mock.calls).toEqual(raw.mock.calls);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      dispose();
      vi.useRealTimers();
    }
  });

  it('routes events only to a registered live owner and asynchronously tears down destroyed owners', async () => {
    const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
    const service = serviceDouble();
    registerOriaCoreRuntimeIpc(service as never);
    const owner = sender(10);
    const stranger = sender(11);

    await harness.handlers.get('oria-engine:get-status')?.({ sender: owner });
    service.emitEvent({ ownerId: 10, type: 'message.delta', payload: { text: 'a' } });
    service.emitEvent({ ownerId: 11, type: 'message.delta', payload: { text: 'b' } });

    expect(owner.send).toHaveBeenCalledWith(
      'oria-engine:event',
      expect.objectContaining({ ownerId: 10 })
    );
    expect(stranger.send).not.toHaveBeenCalled();

    owner.destroy();
    await vi.waitFor(() => expect(service.releaseOwner).toHaveBeenCalledWith(10));
    service.emitEvent({ ownerId: 10, type: 'message.delta', payload: { text: 'c' } });
    expect(owner.send).toHaveBeenCalledTimes(1);
    expect(harness.releaseWorkspaceRoots).toHaveBeenCalledWith(owner);
  });

  it.each([
    ['groups-list', 'listGroups', {}],
    ['groups-capabilities', 'getGroupCapabilities', undefined],
    ['list-model-options', 'listModelOptions', { profile: null }],
    ['get-workspace-config', 'getOriaCoreWorkspaceConfig', { profile: null }],
    ['get-hub-memory-status', 'getHubMemoryStatus', { profile: null }],
    ['get-starmap-graph', 'getStarmapGraph', { profile: null }],
    ['list-hub-cron-jobs', 'listHubCronJobs', { profile: null }],
    ['get-fallback-models', 'getFallbackModels', { profile: null }],
    ['get-history-timeline', 'getHistoryTimeline', { sessionId: 'work', afterRowId: 0 }],
    ['get-anchored-history', 'getAnchoredHistory', { sessionId: 'work', rowId: 1 }],
  ] as const)(
    'drops only terminal %s cancellations after IPC disposal',
    async (channel, method, input) => {
      const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
      const { OriaCoreShutdownError } =
        await import('@electron/modules/oria-engine/shutdown-error');
      const read = deferred<unknown>();
      const service = { ...serviceDouble(), [method]: vi.fn(() => read.promise) };
      const dispose = registerOriaCoreRuntimeIpc(service as never);
      const owner = sender(201);
      const pending = harness.handlers.get('oria-engine:' + channel)!({ sender: owner }, input);
      dispose();
      read.reject(new OriaCoreShutdownError());
      await expect(pending).resolves.toBeUndefined();
      expect(service.releaseOwner).toHaveBeenCalledExactlyOnceWith(201);
    }
  );

  it.each([
    ['list-projects', 'projects.tree', { profile: null }],
    ['list-profiles', 'profiles.list', undefined],
    ['get-profile-context', 'profiles.list', undefined],
    ['get-profile-catalog', 'newcc.profiles.catalog', undefined],
    ['describe-profile', 'profiles.describe', { profile: 'work' }],
    ['prefetch-history-window', 'session.history', { sessionId: 'work' }],
  ] as const)(
    'drops terminal %s cancellation during a real service read only after disposal',
    async (channel, rpc, input) => {
      const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
      const { createOriaCoreRuntimeService } =
        await import('@electron/modules/oria-engine/service');
      const { OriaCoreShutdownError } =
        await import('@electron/modules/oria-engine/shutdown-error');
      const read = deferred<never>();
      const request = vi.fn(async (method: string) => {
        if (method === 'session.resume')
          return {
            session_id: 'live',
            workspace_kind: 'projectless',
            project_id: null,
            cwd: null,
            info: { cwd: process.cwd() },
          };
        if (method === 'session.close') return { accepted: true };
        return read.promise;
      });
      const resolveEndpoint = vi.fn();
      const service = createOriaCoreRuntimeService(
        {
          getStatus: () => ({ state: 'ready' }),
          onGatewayEvent: () => () => undefined,
          onStatus: () => () => undefined,
          request,
        } as never,
        { resolveEndpoint, stop: vi.fn() }
      );
      const dispose = registerOriaCoreRuntimeIpc(service);
      const owner = sender(206);
      if (rpc === 'session.history') await service.activateSession(owner.id, 'work');
      const invoke = () =>
        harness.handlers.get('oria-engine:' + channel)!({ sender: owner }, input);
      const shutdown = new OriaCoreShutdownError();
      request.mockRejectedValueOnce(shutdown);
      await expect(invoke()).rejects.toBe(shutdown);
      const pending = invoke();
      expect(request).toHaveBeenLastCalledWith(rpc, expect.any(Object));
      dispose();
      read.reject(shutdown);
      await expect(pending).resolves.toBeUndefined();
      expect(resolveEndpoint).not.toHaveBeenCalled();
    }
  );

  it('keeps active shutdown failures and unrelated failures after destruction observable', async () => {
    const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
    const { OriaCoreShutdownError } = await import('@electron/modules/oria-engine/shutdown-error');
    const read = deferred<unknown>();
    const shutdown = new OriaCoreShutdownError();
    const service = {
      ...serviceDouble(),
      getHubMemoryStatus: vi.fn(() => read.promise).mockRejectedValueOnce(shutdown),
    };
    const dispose = registerOriaCoreRuntimeIpc(service as never);
    const owner = sender(202);
    const invoke = () =>
      harness.handlers.get('oria-engine:get-hub-memory-status')!(
        { sender: owner },
        { profile: null }
      );
    await expect(invoke()).rejects.toBe(shutdown);
    const pending = invoke();
    owner.destroy();
    const failure = new Error('Oria Core REST backend stopped during endpoint resolution');
    read.reject(failure);
    await expect(pending).rejects.toBe(failure);
    dispose();
  });

  it('drops stale frame replies without closing a live session or swallowing current frame results', async () => {
    const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
    const read = deferred<unknown>();
    const service = {
      ...serviceDouble(),
      getStarmapGraph: vi.fn(() => read.promise).mockResolvedValueOnce({ initial: true }),
    };
    const dispose = registerOriaCoreRuntimeIpc(service as never);
    const owner = sender(203);
    const invoke = harness.handlers.get('oria-engine:get-starmap-graph')!;
    const event = {
      sender: owner,
      senderFrame: { detached: false },
    };
    const input = { profile: null };
    await expect(invoke(event, input)).resolves.toEqual({ initial: true });
    const pending = invoke(event, input);
    event.senderFrame.detached = true;
    // Electron warns on late access to the event after navigation.
    Object.defineProperty(event, 'senderFrame', {
      get() {
        throw new Error('late senderFrame read');
      },
    });
    const current = invoke({ sender: owner, senderFrame: { detached: false } }, input);
    read.resolve({ graph: 'fresh' });
    await expect(pending).resolves.toBeUndefined();
    await expect(current).resolves.toEqual({ graph: 'fresh' });
    await expect(invoke({ sender: owner, senderFrame: null }, input)).resolves.toBeUndefined();
    expect(service.getStarmapGraph).toHaveBeenCalledTimes(3);
    expect(service.releaseOwner).not.toHaveBeenCalled();
    dispose();
  });

  it('cancels both in-flight handoff readers without granting a replacement the old authority', async () => {
    const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
    const { createOriaCoreRuntimeService } = await import('@electron/modules/oria-engine/service');
    const first = deferred<unknown>();
    const request = vi
      .fn(async (method: string) => {
        if (method === 'session.handoff.reconcile') return { repaired: [], recovery_required: [] };
        if (method === 'session.handoff.list')
          return { workflows: [], handoffs: [], tombstones: [] };
        throw new Error('Unexpected RPC ' + method);
      })
      .mockImplementationOnce(() => first.promise);
    const service = createOriaCoreRuntimeService({
      getStatus: () => ({ state: 'ready' }),
      onGatewayEvent: () => () => undefined,
      onStatus: () => () => undefined,
      request,
    } as never);
    const dispose = registerOriaCoreRuntimeIpc(service);
    const old = sender(204);
    const reconcile = harness.handlers.get('oria-engine:reconcile-profile-handoffs')!;
    const list = harness.handlers.get('oria-engine:list-profile-handoff-workflows')!;
    const pending = reconcile({ sender: old });
    const pendingList = list({ sender: old });
    await expect(reconcile({ sender: sender(205) })).rejects.toThrow(
      /authority owned by renderer 204/
    );
    old.destroy();
    const replacement = sender(204);
    const fresh = list({ sender: replacement });
    first.resolve({ repaired: [], recovery_required: [] });
    await expect(Promise.all([pending, pendingList])).resolves.toEqual([undefined, undefined]);
    await expect(fresh).resolves.toEqual({ workflows: [], handoffs: [], tombstones: [] });
    expect(request.mock.calls.map(([method]) => method)).toEqual([
      'session.handoff.reconcile',
      'session.handoff.reconcile',
      'session.handoff.list',
    ]);
    dispose();
  });

  it('serves the crash-forensics tail with strict input validation', async () => {
    const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
    const service = serviceDouble();
    (service.getCrashForensics as ReturnType<typeof vi.fn>).mockResolvedValue([
      { id: 'report-1', at: '2026-08-18T00:00:00.000Z', state: 'crashed' },
    ]);
    registerOriaCoreRuntimeIpc(service as never);
    const event = { sender: sender(90) };

    // Default input → full bounded tail.
    await expect(
      harness.handlers.get('oria-engine:get-crash-forensics')?.(event, {})
    ).resolves.toEqual([{ id: 'report-1', at: '2026-08-18T00:00:00.000Z', state: 'crashed' }]);
    expect(service.getCrashForensics).toHaveBeenCalledWith({});

    // A bounded limit passes through untouched.
    await harness.handlers.get('oria-engine:get-crash-forensics')?.(event, { limit: 3 });
    expect(service.getCrashForensics).toHaveBeenCalledWith({ limit: 3 });

    // Out-of-range and foreign inputs are rejected at the boundary.
    for (const badInput of [{ limit: 0 }, { limit: 101 }, { evil: true }]) {
      await expect(
        Promise.resolve().then(() =>
          harness.handlers.get('oria-engine:get-crash-forensics')?.(event, badInput)
        )
      ).rejects.toThrow(/Invalid Oria Core crash forensics input/);
    }
    expect(service.getCrashForensics).toHaveBeenCalledTimes(2);
  });

  it('binds the owned native cwd and routes preview and change reads without renderer roots', async () => {
    const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
    const service = serviceDouble();
    registerOriaCoreRuntimeIpc(service as never);
    const owner = sender(31);
    const event = { sender: owner };

    await expect(
      harness.handlers.get('oria-engine:activate-workspace')?.(event, 's1')
    ).resolves.toEqual({ ok: true, cwd: '/native/cwd' });
    expect(service.getOwnedProjectSessionCwd).toHaveBeenCalledWith(31, 's1');
    expect(harness.bindSessionWorkspaceRoot).toHaveBeenCalledWith(owner, 's1', '/native/cwd');

    await harness.handlers.get('oria-engine:resolve-preview-target')?.(event, {
      sessionId: 's1',
      target: './report.md',
    });
    expect(service.resolvePreviewTarget).toHaveBeenCalledWith(31, {
      sessionId: 's1',
      target: './report.md',
    });

    await expect(
      harness.handlers.get('oria-engine:read-workspace-changes')?.(event, 's1')
    ).resolves.toMatchObject({ rootPath: '/native/cwd', backend: 'git' });
    expect(harness.listChanges).toHaveBeenCalledWith('/native/cwd');

    await expect(
      harness.handlers.get('oria-engine:read-workspace-file-diff')?.(event, {
        sessionId: 's1',
        filePath: 'src/main.ts',
      })
    ).resolves.toMatchObject({ filePath: 'src/main.ts', source: 'git' });
    expect(harness.getFileDiff).toHaveBeenCalledWith('/native/cwd', 'src/main.ts', {
      verifiedFallbackContent: 'verified-content',
    });
  });

  it('awaits gated cwd accessors before the binder and change tracker see them (R9N-D01)', async () => {
    const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
    const { gateOriaCoreInitialization } =
      await import('@electron/modules/oria-engine/initialization-gate');
    const raw = serviceDouble();
    // The real composition hands registerOriaCoreRuntimeIpc the GATED service:
    // even with sync string accessors underneath, the gate returns Promises.
    const gated = gateOriaCoreInitialization(raw as never, {
      status: async () => ({ initialized: true }),
    });
    registerOriaCoreRuntimeIpc(gated as never);
    const owner = sender(313);
    const event = { sender: owner };

    await expect(
      harness.handlers.get('oria-engine:activate-workspace')?.(event, 's1')
    ).resolves.toEqual({ ok: true, cwd: '/native/cwd' });
    const boundArgs = harness.bindSessionWorkspaceRoot.mock.calls.at(-1);
    expect(typeof boundArgs?.[2]).toBe('string');
    expect(boundArgs).toEqual([owner, 's1', '/native/cwd']);

    await expect(
      harness.handlers.get('oria-engine:read-workspace-changes')?.(event, 's1')
    ).resolves.toMatchObject({ rootPath: '/native/cwd', backend: 'git' });
    const listedRoot = harness.listChanges.mock.calls.at(-1)?.[0];
    expect(typeof listedRoot).toBe('string');
    expect(listedRoot).toBe('/native/cwd');

    // The file-diff ownership probe must await too: an unawaited rejection
    // would float past the guard and let the diff proceed unowned.
    raw.getOwnedSessionCwd.mockImplementation(() => {
      throw new Error('Hermes owner mismatch.');
    });
    await expect(
      harness.handlers.get('oria-engine:read-workspace-file-diff')?.(event, {
        sessionId: 's1',
        filePath: 'src/main.ts',
      })
    ).rejects.toThrow('Hermes owner mismatch.');
  });

  it('rejects a workspace diff before the change tracker when canonical resolution escapes', async () => {
    const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
    const service = serviceDouble();
    registerOriaCoreRuntimeIpc(service as never);
    const owner = sender(311);

    await expect(
      harness.handlers.get('oria-engine:read-workspace-file-diff')?.(
        { sender: owner },
        { sessionId: 's1', filePath: 'escape/outside.ts' }
      )
    ).resolves.toMatchObject({ source: 'unavailable' });
    expect(harness.getFileDiff).not.toHaveBeenCalled();
  });

  it('passes verified fallback content instead of reopening a path swapped to an external symlink', async () => {
    const workspaceRoot = await mkdtemp(path.join(tmpdir(), 'oria-core-diff-race-'));
    const outsideRoot = await mkdtemp(path.join(tmpdir(), 'oria-core-diff-outside-'));
    const filePath = path.join(workspaceRoot, 'notes.txt');
    const outsidePath = path.join(outsideRoot, 'private.txt');
    await writeFile(filePath, 'inside-content');
    await writeFile(outsidePath, 'external-secret');
    harness.resolveSessionWorkspaceRoot.mockReturnValue(workspaceRoot);
    harness.validateSessionWorkspacePath.mockReturnValue(filePath);
    harness.readVerifiedWorkspaceFile.mockImplementationOnce(async () => ({
      status: 'available' as const,
      path: filePath,
      bytes: Buffer.from(await readFile(filePath, 'utf8')),
      byteSize: 14,
      truncated: false,
    }));
    harness.getFileDiff.mockImplementationOnce(
      async (
        root: string,
        relativePath: string,
        options?: { verifiedFallbackContent?: string | null }
      ) => {
        await rm(filePath);
        await symlink(outsidePath, filePath);
        const content =
          options && 'verifiedFallbackContent' in options
            ? options.verifiedFallbackContent
            : await readFile(path.join(root, relativePath), 'utf8');
        return {
          filePath: relativePath,
          content: content ?? 'unavailable',
          source: 'preview' as const,
        };
      }
    );
    try {
      const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
      registerOriaCoreRuntimeIpc(serviceDouble() as never);
      const result = await harness.handlers.get('oria-engine:read-workspace-file-diff')?.(
        { sender: sender(312) },
        { sessionId: 's1', filePath: 'notes.txt' }
      );

      expect(result).toMatchObject({ content: 'inside-content', source: 'preview' });
      expect(JSON.stringify(result)).not.toContain('external-secret');
    } finally {
      await rm(workspaceRoot, { recursive: true, force: true });
      await rm(outsideRoot, { recursive: true, force: true });
    }
  });

  it('serializes workspace binds from independent renderer hooks for one sender', async () => {
    const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
    const service = serviceDouble();
    service.getOwnedProjectSessionCwd.mockImplementation((_ownerId, sessionId) => `/${sessionId}`);
    const slowA = deferred<void>();
    harness.bindSessionWorkspaceRoot.mockImplementationOnce(() => slowA.promise);
    registerOriaCoreRuntimeIpc(service as never);
    const owner = sender(331);
    const handler = harness.handlers.get('oria-engine:activate-workspace')!;

    const activationA = handler({ sender: owner }, 'A') as Promise<unknown>;
    const activationB = handler({ sender: owner }, 'B') as Promise<unknown>;
    await flushAsync();
    expect(harness.bindSessionWorkspaceRoot.mock.calls).toEqual([[owner, 'A', '/A']]);

    slowA.resolve();
    await expect(activationA).resolves.toEqual({ ok: true, cwd: '/A' });
    await expect(activationB).resolves.toEqual({ ok: true, cwd: '/B' });
    expect(harness.bindSessionWorkspaceRoot.mock.calls).toEqual([
      [owner, 'A', '/A'],
      [owner, 'B', '/B'],
    ]);
  });

  it('continues the main activation queue after an earlier bind fails', async () => {
    const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
    const service = serviceDouble();
    service.getOwnedProjectSessionCwd.mockImplementation((_ownerId, sessionId) => `/${sessionId}`);
    harness.bindSessionWorkspaceRoot.mockRejectedValueOnce(new Error('A bind failed'));
    registerOriaCoreRuntimeIpc(service as never);
    const owner = sender(332);
    const handler = harness.handlers.get('oria-engine:activate-workspace')!;

    const activationA = handler({ sender: owner }, 'A') as Promise<unknown>;
    const activationB = handler({ sender: owner }, 'B') as Promise<unknown>;

    await expect(activationA).rejects.toThrow('A bind failed');
    await expect(activationB).resolves.toEqual({ ok: true, cwd: '/B' });
    expect(harness.bindSessionWorkspaceRoot.mock.calls).toEqual([
      [owner, 'A', '/A'],
      [owner, 'B', '/B'],
    ]);
  });

  it('drops a destroyed sender activation queue before its owner id is reused', async () => {
    const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
    const service = serviceDouble();
    service.getOwnedProjectSessionCwd.mockImplementation((_ownerId, sessionId) => `/${sessionId}`);
    const abandoned = deferred<void>();
    harness.bindSessionWorkspaceRoot.mockImplementationOnce(() => abandoned.promise);
    registerOriaCoreRuntimeIpc(service as never);
    const oldOwner = sender(333);
    const handler = harness.handlers.get('oria-engine:activate-workspace')!;

    const oldActivation = handler({ sender: oldOwner }, 'A') as Promise<unknown>;
    oldOwner.destroy();
    const replacement = sender(333);
    const replacementActivation = handler({ sender: replacement }, 'B') as Promise<unknown>;

    await flushAsync();
    expect(harness.bindSessionWorkspaceRoot).toHaveBeenCalledWith(replacement, 'B', '/B');
    await expect(replacementActivation).resolves.toEqual({ ok: true, cwd: '/B' });
    abandoned.resolve();
    await expect(oldActivation).rejects.toThrow(/destroyed/i);
  });

  it('removes a late workspace bind when close wins the ownership race', async () => {
    const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
    const service = serviceDouble();
    let owned = true;
    service.getOwnedProjectSessionCwd.mockImplementation(() => {
      if (!owned) throw new Error('Renderer no longer owns Hermes session s1');
      return '/native/cwd';
    });
    service.closeSession.mockImplementation(async () => {
      owned = false;
    });
    const bind = deferred<void>();
    harness.bindSessionWorkspaceRoot.mockImplementationOnce(() => bind.promise);
    registerOriaCoreRuntimeIpc(service as never);
    const owner = sender(34);
    const event = { sender: owner };

    const activation = harness.handlers.get('oria-engine:activate-workspace')?.(event, 's1');
    await flushAsync();
    expect(harness.bindSessionWorkspaceRoot).toHaveBeenCalledWith(owner, 's1', '/native/cwd');
    await harness.handlers.get('oria-engine:close-session')?.(event, 's1');
    bind.resolve();

    await expect(activation).rejects.toThrow(/no longer owns/i);
    expect(harness.unbindSessionWorkspaceRoot).toHaveBeenCalledTimes(2);
    expect(harness.unbindSessionWorkspaceRoot).toHaveBeenLastCalledWith(owner, 's1');
  });

  it('removes a late workspace bind when delete wins the ownership race', async () => {
    const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
    const service = serviceDouble();
    let owned = true;
    service.getOwnedProjectSessionCwd.mockImplementation(() => {
      if (!owned) throw new Error('Renderer no longer owns Hermes session s1');
      return '/native/cwd';
    });
    service.deleteSession.mockImplementation(async () => {
      owned = false;
      return 's1';
    });
    const bind = deferred<void>();
    harness.bindSessionWorkspaceRoot.mockImplementationOnce(() => bind.promise);
    registerOriaCoreRuntimeIpc(service as never);
    const owner = sender(35);
    const event = { sender: owner };

    const activation = harness.handlers.get('oria-engine:activate-workspace')?.(event, 's1');
    await flushAsync();
    expect(harness.bindSessionWorkspaceRoot).toHaveBeenCalledWith(owner, 's1', '/native/cwd');
    await harness.handlers.get('oria-engine:delete-session')?.(event, 's1');
    bind.resolve();

    await expect(activation).rejects.toThrow(/no longer owns/i);
    expect(harness.unbindSessionWorkspaceRoot).toHaveBeenCalledTimes(2);
    expect(harness.unbindSessionWorkspaceRoot).toHaveBeenLastCalledWith(owner, 's1');
  });

  it('validates preview and workspace requests and unbinds only after native close succeeds', async () => {
    const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
    const service = serviceDouble();
    registerOriaCoreRuntimeIpc(service as never);
    const owner = sender(32);
    const event = { sender: owner };

    await expect(
      harness.handlers.get('oria-engine:resolve-preview-target')?.(event, {
        sessionId: 's1',
        target: 'x'.repeat(16_385),
      })
    ).rejects.toThrow(/invalid/i);
    await expect(
      harness.handlers.get('oria-engine:read-workspace-file-diff')?.(event, {
        sessionId: 's1',
        filePath: 'x'.repeat(4_097),
      })
    ).rejects.toThrow(/invalid/i);

    await harness.handlers.get('oria-engine:close-session')?.(event, 's1');
    expect(harness.unbindSessionWorkspaceRoot).toHaveBeenCalledWith(owner, 's1');

    service.closeSession.mockRejectedValueOnce(new Error('native close failed'));
    await expect(harness.handlers.get('oria-engine:close-session')?.(event, 's2')).rejects.toThrow(
      'native close failed'
    );
    expect(harness.unbindSessionWorkspaceRoot).not.toHaveBeenCalledWith(owner, 's2');
  });

  it('forwards hub cron redelivery without invoking the trigger path', async () => {
    const { ORIA_CORE_RUNTIME_CHANNELS, registerOriaCoreRuntimeIpc } =
      await import('@electron/modules/oria-engine/ipc');
    const service = serviceDouble();
    service.redeliverHubCronJob = vi.fn(async () => ({
      id: 'job-1',
      redelivery: { executionId: 'exec-2', state: 'pending' },
    }));
    service.triggerHubCronJob = vi.fn(async () => ({ id: 'job-1' }));
    registerOriaCoreRuntimeIpc(service as never);
    const event = { sender: sender(402) };
    const input = { profile: null, id: 'job-1', executionId: 'exec-2' };
    expect(ORIA_CORE_RUNTIME_CHANNELS.redeliverHubCronJob).toBe(
      'oria-engine:redeliver-hub-cron-job'
    );
    await harness.handlers.get('oria-engine:redeliver-hub-cron-job')?.(event, input);
    expect(service.redeliverHubCronJob).toHaveBeenCalledWith(402, input);
    expect(service.triggerHubCronJob).not.toHaveBeenCalled();
    expect(() =>
      harness.handlers.get('oria-engine:redeliver-hub-cron-job')?.(event, {
        profile: null,
        id: 'job-1',
      })
    ).toThrow(/invalid/i);
    expect(() =>
      harness.handlers.get('oria-engine:redeliver-hub-cron-job')?.(event, {
        profile: 'studio',
        id: 'job-1',
        executionId: 'exec-2',
        extra: true,
      })
    ).toThrow(/invalid/i);
    expect(service.redeliverHubCronJob).toHaveBeenCalledOnce();
    expect(service.triggerHubCronJob).not.toHaveBeenCalled();
  });

  it('forwards hub cron run-once-paused on its own channel without invoking trigger', async () => {
    const { ORIA_CORE_RUNTIME_CHANNELS, registerOriaCoreRuntimeIpc } =
      await import('@electron/modules/oria-engine/ipc');
    const service = serviceDouble();
    service.runOncePausedHubCronJob = vi.fn(async () => ({ id: 'job-1', enabled: false }));
    service.triggerHubCronJob = vi.fn(async () => ({ id: 'job-1', enabled: true }));
    registerOriaCoreRuntimeIpc(service as never);
    const event = { sender: sender(403) };
    const input = { profile: 'studio', id: 'job-1' };
    expect(ORIA_CORE_RUNTIME_CHANNELS.runOncePausedHubCronJob).toBe(
      'oria-engine:run-once-paused-hub-cron-job'
    );
    await harness.handlers.get('oria-engine:run-once-paused-hub-cron-job')?.(event, input);
    expect(service.runOncePausedHubCronJob).toHaveBeenCalledWith(403, input);
    expect(service.triggerHubCronJob).not.toHaveBeenCalled();
    expect(() =>
      harness.handlers.get('oria-engine:run-once-paused-hub-cron-job')?.(event, {
        profile: null,
        id: 'job-1',
        resume: true,
      })
    ).toThrow(/invalid/i);
    expect(service.runOncePausedHubCronJob).toHaveBeenCalledOnce();
  });

  it('registers and forwards the exact Hermes model-authority allowlist', async () => {
    const { ORIA_CORE_RUNTIME_CHANNELS, registerOriaCoreRuntimeIpc } =
      await import('@electron/modules/oria-engine/ipc');
    const service = serviceDouble();
    registerOriaCoreRuntimeIpc(service as never);
    const event = { sender: sender(401) };
    const customProvider = {
      profile: 'qa',
      provider: 'custom-provider',
      name: 'Custom Provider',
      baseUrl: 'https://models.example/v1',
      apiMode: 'chat_completions',
      defaultModel: 'model-1',
      models: ['model-1', 'model-2'],
      discovery: true,
    };
    const calls: Array<[string, string, Record<string, unknown>]> = [
      [
        'listModelOptions',
        'oria-engine:list-model-options',
        {
          profile: null,
          sessionId: 's1',
          includeUnconfigured: true,
          refresh: false,
          explicitOnly: true,
        },
      ],
      ['listAdvancedModelSettings', 'oria-engine:list-advanced-model-settings', { profile: 'qa' }],
      [
        'setAuxiliaryModel',
        'oria-engine:set-auxiliary-model',
        { profile: 'qa', task: 'vision', provider: 'custom:shared', model: 'shared-model' },
      ],
      [
        'setModel',
        'oria-engine:set-model',
        {
          profile: 'qa',
          sessionId: 's1',
          scope: 'session',
          provider: 'anthropic',
          model: 'claude-sonnet',
          confirmExpensiveModel: true,
        },
      ],
      [
        'setSessionModelCapability',
        'oria-engine:set-session-model-capability',
        {
          profile: 'qa',
          sessionId: 's1',
          capability: 'reasoning',
          value: 'none',
        },
      ],
      [
        'saveModelProviderKey',
        'oria-engine:save-model-provider-key',
        { profile: null, provider: 'anthropic', apiKey: 'provider-secret' },
      ],
      [
        'disconnectModelProvider',
        'oria-engine:disconnect-model-provider',
        { profile: null, provider: 'anthropic' },
      ],
      [
        'startModelProviderAuth',
        'oria-engine:start-model-provider-auth',
        { profile: null, provider: 'anthropic' },
      ],
      [
        'getModelProviderAuthStatus',
        'oria-engine:get-model-provider-auth-status',
        { profile: null, provider: 'anthropic', attemptId: 'attempt-1' },
      ],
      [
        'completeModelProviderAuth',
        'oria-engine:complete-model-provider-auth',
        {
          profile: null,
          provider: 'anthropic',
          attemptId: 'attempt-1',
          authorizationCode: 'authorization-secret',
        },
      ],
      [
        'cancelModelProviderAuth',
        'oria-engine:cancel-model-provider-auth',
        { profile: null, provider: 'anthropic', attemptId: 'attempt-1' },
      ],
      [
        'testModelProvider',
        'oria-engine:test-model-provider',
        { profile: 'qa', provider: 'anthropic' },
      ],
      ['testCustomModelProvider', 'oria-engine:test-custom-model-provider', customProvider],
      ['upsertCustomModelProvider', 'oria-engine:upsert-custom-model-provider', customProvider],
      [
        'preflightDeleteCustomModelProvider',
        'oria-engine:preflight-delete-custom-model-provider',
        { profile: 'qa', provider: 'custom-provider' },
      ],
      [
        'deleteCustomModelProvider',
        'oria-engine:delete-custom-model-provider',
        { profile: 'qa', provider: 'custom-provider', revision: 'rev-1', confirm: true },
      ],
      [
        'preflightCopyProfileModels',
        'oria-engine:preflight-copy-profile-models',
        { sourceProfile: null, targetProfile: 'qa', providers: ['anthropic', 'custom-provider'] },
      ],
      [
        'copyProfileModels',
        'oria-engine:copy-profile-models',
        { sourceProfile: null, targetProfile: 'qa', providers: ['anthropic', 'custom-provider'] },
      ],
      [
        'repairSessionModelIdentity',
        'oria-engine:repair-session-model-identity',
        { profile: null, sessionId: 's1', provider: 'anthropic' },
      ],
    ];

    expect(
      Object.fromEntries(
        calls.map(([method, _channel]) => [
          method,
          ORIA_CORE_RUNTIME_CHANNELS[method as keyof typeof ORIA_CORE_RUNTIME_CHANNELS],
        ])
      )
    ).toEqual(Object.fromEntries(calls.map(([method, channel]) => [method, channel])));

    for (const [method, channel, input] of calls) {
      const handler = harness.handlers.get(channel);
      expect(handler, channel).toBeTypeOf('function');
      await handler?.(event, input);
      expect(service[method as keyof typeof service]).toHaveBeenCalledWith(input);
    }

    expect([...harness.handlers.keys()]).not.toEqual(
      expect.arrayContaining([
        'oria-engine:model-request',
        'oria-engine:config-get',
        'oria-engine:config-set',
        'oria-engine:get-model-provider-key',
      ])
    );
  });

  it('rejects unknown fields for every Hermes model-authority operation', async () => {
    const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
    const service = serviceDouble();
    registerOriaCoreRuntimeIpc(service as never);
    const event = { sender: sender(402) };
    const customProvider = {
      profile: null,
      name: 'Custom Provider',
      baseUrl: 'http://localhost:11434/v1',
      apiMode: 'chat_completions',
      defaultModel: 'model-1',
      models: ['model-1'],
      discovery: false,
    };
    const cases: Array<[string, string, Record<string, unknown>]> = [
      ['listModelOptions', 'oria-engine:list-model-options', { profile: null }],
      ['listAdvancedModelSettings', 'oria-engine:list-advanced-model-settings', { profile: null }],
      [
        'setAuxiliaryModel',
        'oria-engine:set-auxiliary-model',
        { profile: null, task: 'vision', provider: null, model: null },
      ],
      [
        'setModel',
        'oria-engine:set-model',
        { profile: null, scope: 'profile', provider: 'anthropic', model: 'model-1' },
      ],
      [
        'setSessionModelCapability',
        'oria-engine:set-session-model-capability',
        { profile: null, sessionId: 's1', capability: 'fast', value: true },
      ],
      [
        'saveModelProviderKey',
        'oria-engine:save-model-provider-key',
        { profile: null, provider: 'anthropic', apiKey: 'secret' },
      ],
      [
        'disconnectModelProvider',
        'oria-engine:disconnect-model-provider',
        { profile: null, provider: 'anthropic' },
      ],
      [
        'startModelProviderAuth',
        'oria-engine:start-model-provider-auth',
        { profile: null, provider: 'anthropic' },
      ],
      [
        'getModelProviderAuthStatus',
        'oria-engine:get-model-provider-auth-status',
        { profile: null, provider: 'anthropic', attemptId: 'attempt-1' },
      ],
      [
        'completeModelProviderAuth',
        'oria-engine:complete-model-provider-auth',
        {
          profile: null,
          provider: 'anthropic',
          attemptId: 'attempt-1',
          authorizationCode: 'code',
        },
      ],
      [
        'cancelModelProviderAuth',
        'oria-engine:cancel-model-provider-auth',
        { profile: null, provider: 'anthropic', attemptId: 'attempt-1' },
      ],
      [
        'testModelProvider',
        'oria-engine:test-model-provider',
        { profile: null, provider: 'anthropic' },
      ],
      ['testCustomModelProvider', 'oria-engine:test-custom-model-provider', customProvider],
      ['upsertCustomModelProvider', 'oria-engine:upsert-custom-model-provider', customProvider],
      [
        'preflightDeleteCustomModelProvider',
        'oria-engine:preflight-delete-custom-model-provider',
        { profile: null, provider: 'custom-provider' },
      ],
      [
        'deleteCustomModelProvider',
        'oria-engine:delete-custom-model-provider',
        { profile: null, provider: 'custom-provider', revision: 'rev-1', confirm: true },
      ],
      [
        'preflightCopyProfileModels',
        'oria-engine:preflight-copy-profile-models',
        { sourceProfile: null, targetProfile: 'qa', providers: ['anthropic'] },
      ],
      [
        'copyProfileModels',
        'oria-engine:copy-profile-models',
        { sourceProfile: null, targetProfile: 'qa', providers: ['anthropic'] },
      ],
      [
        'repairSessionModelIdentity',
        'oria-engine:repair-session-model-identity',
        { profile: null, sessionId: 's1', provider: 'anthropic' },
      ],
    ];

    for (const [method, channel, input] of cases) {
      await expect(
        Promise.resolve().then(() =>
          harness.handlers.get(channel)?.(event, { ...input, unexpected: true })
        )
      ).rejects.toThrow(/Invalid Oria Core/i);
      expect(service[method as keyof typeof service]).not.toHaveBeenCalled();
    }
  });

  it('limits auxiliary model mutations to the main window and declared tasks', async () => {
    const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
    const service = serviceDouble();
    registerOriaCoreRuntimeIpc(service as never);
    const event = { sender: sender(402) };
    const input = { profile: 'work', task: 'vision', provider: null, model: null };
    harness.getByWebContentsId.mockReturnValue({ type: 'thread', sessionId: 's1' });
    await expect(
      Promise.resolve().then(() =>
        harness.handlers.get('oria-engine:set-auxiliary-model')?.(event, input)
      )
    ).rejects.toThrow(/main window/i);
    expect(service.setAuxiliaryModel).not.toHaveBeenCalled();
    harness.getByWebContentsId.mockReturnValue({ type: 'main' });
    for (const patch of [
      { task: '__proto__' },
      { task: 'vision.model' },
      { profile: '../work' },
      { provider: 'anthropic' },
      { model: '' },
    ]) {
      await expect(
        Promise.resolve().then(() =>
          harness.handlers.get('oria-engine:set-auxiliary-model')?.(event, {
            ...input,
            ...patch,
          })
        )
      ).rejects.toThrow(/invalid/i);
    }
    expect(service.setAuxiliaryModel).not.toHaveBeenCalled();
    await harness.handlers.get('oria-engine:set-auxiliary-model')?.(event, input);
    expect(service.setAuxiliaryModel).toHaveBeenCalledWith(input);
  });

  it.each(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'])(
    'accepts %s reasoning effort for session creation and capability updates',
    async (reasoningEffort) => {
      const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
      const service = serviceDouble();
      registerOriaCoreRuntimeIpc(service as never);
      const event = { sender: sender(403) };
      const sessionInput = { workspaceKind: 'projectless', reasoningEffort };
      const capabilityInput = {
        profile: null,
        sessionId: 's1',
        capability: 'reasoning',
        value: reasoningEffort,
      };

      await harness.handlers.get('oria-engine:create-session')?.(event, sessionInput);
      await harness.handlers.get('oria-engine:set-session-model-capability')?.(
        event,
        capabilityInput
      );

      expect(service.createSession).toHaveBeenCalledWith(403, sessionInput);
      expect(service.setSessionModelCapability).toHaveBeenCalledWith(capabilityInput);
    }
  );

  it('enforces nullable Profiles, exact scopes, bounded values and bounded unique arrays', async () => {
    const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
    const service = serviceDouble();
    registerOriaCoreRuntimeIpc(service as never);
    const event = { sender: sender(403) };
    const invalid: Array<[string, Record<string, unknown>]> = [
      ['oria-engine:list-model-options', { profile: undefined }],
      ['oria-engine:list-model-options', { profile: '' }],
      ['oria-engine:list-model-options', { profile: 'p'.repeat(257) }],
      ['oria-engine:list-advanced-model-settings', { profile: undefined }],
      ['oria-engine:list-advanced-model-settings', { profile: '' }],
      ['oria-engine:list-advanced-model-settings', { profile: 'p'.repeat(257) }],
      [
        'oria-engine:set-model',
        { profile: null, scope: 'global', provider: 'anthropic', model: 'model-1' },
      ],
      [
        'oria-engine:set-model',
        { profile: null, scope: 'profile', provider: 'p'.repeat(257), model: 'model-1' },
      ],
      [
        'oria-engine:set-model',
        { profile: null, scope: 'profile', provider: 'anthropic', model: 'm'.repeat(513) },
      ],
      [
        'oria-engine:set-session-model-capability',
        { profile: null, sessionId: 's1', capability: 'fast', value: 'fast' },
      ],
      [
        'oria-engine:set-session-model-capability',
        { profile: null, sessionId: 's1', capability: 'reasoning', value: 'extreme' },
      ],
      ['oria-engine:save-model-provider-key', { profile: null, provider: 'anthropic', apiKey: '' }],
      [
        'oria-engine:save-model-provider-key',
        { profile: null, provider: 'anthropic', apiKey: 'k'.repeat(100_001) },
      ],
      ['oria-engine:test-model-provider', { profile: null, provider: '' }],
      ['oria-engine:test-model-provider', { profile: null, provider: 'anthropic', refresh: true }],
      [
        'oria-engine:test-custom-model-provider',
        {
          profile: null,
          name: 'Custom',
          baseUrl: 'https://models.example/v1',
          apiMode: 'chat_completions',
          defaultModel: 'model-1',
          models: Array.from({ length: 501 }, (_, index) => `model-${index}`),
          discovery: true,
        },
      ],
      [
        'oria-engine:test-custom-model-provider',
        {
          profile: null,
          name: 'Custom',
          baseUrl: 'https://models.example/v1',
          apiMode: 'chat_completions',
          defaultModel: 'model-1',
          models: ['model-1', 'model-1'],
          discovery: true,
        },
      ],
      [
        'oria-engine:copy-profile-models',
        {
          sourceProfile: null,
          targetProfile: 'qa',
          providers: Array.from({ length: 501 }, (_, index) => `provider-${index}`),
        },
      ],
    ];

    for (const [channel, input] of invalid) {
      await expect(
        Promise.resolve().then(() => harness.handlers.get(channel)?.(event, input))
      ).rejects.toThrow(/Invalid Oria Core/i);
    }
    expect(service.listModelOptions).not.toHaveBeenCalled();
    expect(service.setModel).not.toHaveBeenCalled();
    expect(service.saveModelProviderKey).not.toHaveBeenCalled();
    expect(service.testModelProvider).not.toHaveBeenCalled();
    expect(service.testCustomModelProvider).not.toHaveBeenCalled();
    expect(service.copyProfileModels).not.toHaveBeenCalled();
  });

  it('accepts only credential-free HTTP(S) custom provider URLs and no custom headers', async () => {
    const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
    const service = serviceDouble();
    registerOriaCoreRuntimeIpc(service as never);
    const event = { sender: sender(404) };
    const input = {
      profile: null,
      name: 'Local Provider',
      baseUrl: 'http://localhost:11434/v1',
      apiMode: 'anthropic_messages',
      defaultModel: 'model-1',
      models: ['model-1'],
      discovery: false,
    };
    const invoke = (value: Record<string, unknown>) =>
      Promise.resolve().then(() =>
        harness.handlers.get('oria-engine:test-custom-model-provider')?.(event, value)
      );

    await expect(invoke(input)).resolves.toEqual({ ok: true, reachable: true, models: ['m1'] });
    await expect(invoke({ ...input, baseUrl: 'https://models.example/v1' })).resolves.toEqual({
      ok: true,
      reachable: true,
      models: ['m1'],
    });
    await expect(invoke({ ...input, baseUrl: 'ftp://models.example/v1' })).rejects.toThrow(
      /Invalid Oria Core/i
    );
    await expect(
      invoke({ ...input, baseUrl: 'https://user:password@models.example/v1' })
    ).rejects.toThrow(/Invalid Oria Core/i);
    await expect(
      invoke({ ...input, headers: { authorization: 'Bearer renderer-secret' } })
    ).rejects.toThrow(/Invalid Oria Core/i);
    expect(JSON.stringify(service.testCustomModelProvider.mock.calls)).not.toContain(
      'renderer-secret'
    );
  });

  it('rejects forged stored session ids and session operations from the wrong renderer owner', async () => {
    const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
    const service = serviceDouble();
    registerOriaCoreRuntimeIpc(service as never);
    const event = { sender: sender(405) };

    await expect(
      Promise.resolve().then(() =>
        harness.handlers.get('oria-engine:repair-session-model-identity')?.(event, {
          profile: null,
          sessionId: 'public-s1',
          storedSessionId: 'forged-durable-id',
          provider: 'anthropic',
        })
      )
    ).rejects.toThrow(/Invalid Oria Core/i);

    harness.isSessionAuthorized.mockReturnValue(false);
    for (const [channel, input] of [
      ['oria-engine:list-model-options', { profile: null, sessionId: 'foreign' }],
      [
        'oria-engine:set-model',
        {
          profile: null,
          sessionId: 'foreign',
          scope: 'once',
          provider: 'anthropic',
          model: 'model-1',
        },
      ],
      [
        'oria-engine:set-session-model-capability',
        { profile: null, sessionId: 'foreign', capability: 'fast', value: true },
      ],
      [
        'oria-engine:repair-session-model-identity',
        { profile: null, sessionId: 'foreign', provider: 'anthropic' },
      ],
    ] as const) {
      await expect(
        Promise.resolve().then(() => harness.handlers.get(channel)?.(event, input))
      ).rejects.toThrow(/not authorized/i);
    }
    expect(service.listModelOptions).not.toHaveBeenCalled();
    expect(service.setModel).not.toHaveBeenCalled();
    expect(service.setSessionModelCapability).not.toHaveBeenCalled();
    expect(service.repairSessionModelIdentity).not.toHaveBeenCalled();
  });

  it('never echoes provider secrets in successful or rejected IPC results', async () => {
    const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
    const service = serviceDouble();
    const secret = 'renderer-provider-key';
    service.saveModelProviderKey.mockResolvedValueOnce({ apiKey: secret } as never);
    registerOriaCoreRuntimeIpc(service as never);
    const event = { sender: sender(406) };
    const handler = harness.handlers.get('oria-engine:save-model-provider-key');

    const result = await handler?.(event, { profile: null, provider: 'anthropic', apiKey: secret });
    expect(result).toBeUndefined();
    expect(String(result)).not.toContain(secret);

    const oversizedSecret = `secret-${'k'.repeat(100_000)}`;
    let error: unknown;
    try {
      await handler?.(event, {
        profile: null,
        provider: 'anthropic',
        apiKey: oversizedSecret,
      });
    } catch (cause) {
      error = cause;
    }
    expect(error).toBeInstanceOf(Error);
    expect(String(error)).toBe('Error: Invalid Oria Core model provider key input.');
    expect(String(error)).not.toContain(oversizedSecret);

    const authorizationCode = 'renderer-authorization-code';
    const authResult = await harness.handlers.get('oria-engine:complete-model-provider-auth')?.(
      event,
      {
        profile: null,
        provider: 'anthropic',
        attemptId: 'attempt-1',
        authorizationCode,
      }
    );
    expect(authResult).toEqual({ attemptId: 'attempt-1', status: 'connected' });
    expect(JSON.stringify(authResult)).not.toContain(authorizationCode);
  });

  it('routes hub mutation channels to the service with strict inputs', async () => {
    const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
    const service = {
      toggleHubSkill: vi.fn(async () => ({ ok: true, name: 'alpha', enabled: false })),
      deleteLocalSkill: vi.fn(async () => ({ ok: true, message: 'deleted' })),
      localizeSkillDescriptions: vi.fn(async () => ({ alpha: '阿尔法技能' })),
      createHubCronJob: vi.fn(async () => ({ id: 'job-1' })),
      updateHubCronJob: vi.fn(async () => ({ id: 'job-1' })),
      installHubMcpEntry: vi.fn(async () => ({
        ok: true,
        name: 'github',
        pid: null,
        action: 'mcp-install-github',
        background: true,
      })),
      resetHubMemory: vi.fn(async () => ({ ok: true, deleted: [] })),
      createHubWebhook: vi.fn(async () => ({ secret: 'one-time', name: 'deploy' })),
      runCurator: vi.fn(async () => ({
        ok: true,
        name: 'curator-run',
        pid: 1,
        actionId: null,
        alreadyRunning: false,
      })),
      getHubActionStatus: vi.fn(async () => ({
        name: 'curator-run',
        running: false,
        exitCode: 0,
        pid: null,
        lines: [],
      })),
      subscribeIpcEvents: vi.fn(() => ({ flush: vi.fn(), dispose: vi.fn() })),
      onStatus: vi.fn(() => () => undefined),
      onProfilesChanged: vi.fn(() => () => undefined),
    };
    registerOriaCoreRuntimeIpc(service as never);
    const event = { sender: sender(91) };
    const invoke = (channel: string, value?: unknown) =>
      Promise.resolve().then(() => harness.handlers.get(channel)?.(event, value));

    await invoke('oria-engine:toggle-hub-skill', {
      profile: 'work',
      name: ' alpha ',
      enabled: false,
    });
    expect(service.toggleHubSkill).toHaveBeenCalledWith(91, {
      profile: 'work',
      name: 'alpha',
      enabled: false,
    });

    await invoke('oria-engine:delete-local-skill', {
      profile: 'work',
      name: ' learned-skill ',
    });
    expect(service.deleteLocalSkill).toHaveBeenCalledWith(91, {
      profile: 'work',
      name: 'learned-skill',
    });

    await invoke('oria-engine:localize-skill-descriptions', {
      language: 'zh',
      entries: [{ name: 'alpha', description: 'Alpha skill' }],
    });
    expect(service.localizeSkillDescriptions).toHaveBeenCalledWith(91, {
      language: 'zh',
      entries: [{ name: 'alpha', description: 'Alpha skill' }],
    });

    await invoke('oria-engine:create-hub-cron-job', {
      profile: null,
      payload: {
        prompt: ' Summarize ',
        schedule: '0 9 * * *',
        workdir: ' /projects/work ',
        approval_policy: 'deny',
        terminal_backend: 'local',
      },
    });
    expect(service.createHubCronJob).toHaveBeenCalledWith(91, {
      profile: null,
      payload: {
        prompt: 'Summarize',
        schedule: '0 9 * * *',
        workdir: '/projects/work',
        approval_policy: 'deny',
        terminal_backend: 'local',
      },
    });
    await invoke('oria-engine:update-hub-cron-job', {
      profile: null,
      id: 'job-1',
      updates: { workdir: null, approval_policy: null, terminal_backend: null },
    });
    expect(service.updateHubCronJob).toHaveBeenCalledWith(91, {
      profile: null,
      id: 'job-1',
      updates: { workdir: null, approval_policy: null, terminal_backend: null },
    });

    await invoke('oria-engine:install-hub-mcp-catalog-entry', {
      profile: null,
      name: 'github',
      env: { TOKEN: 'secret' },
    });
    expect(service.installHubMcpEntry).toHaveBeenCalledWith(91, {
      profile: null,
      name: 'github',
      env: { TOKEN: 'secret' },
    });

    await invoke('oria-engine:reset-hub-memory', { profile: null, target: 'all' });
    expect(service.resetHubMemory).toHaveBeenCalledWith(91, {
      profile: null,
      target: 'all',
    });

    await invoke('oria-engine:create-hub-webhook', {
      profile: null,
      payload: { name: 'Deploy Hook', description: 'Deploy hook' },
    });
    expect(service.createHubWebhook).toHaveBeenCalledWith(91, {
      profile: null,
      payload: { name: 'Deploy Hook', description: 'Deploy hook' },
    });

    await invoke('oria-engine:run-hub-curator', { profile: null });
    expect(service.runCurator).toHaveBeenCalledWith(91, { profile: null });

    await invoke('oria-engine:get-hub-action-status', {
      profile: null,
      name: 'curator-run',
      lines: 50,
    });
    expect(service.getHubActionStatus).toHaveBeenCalledWith(91, {
      profile: null,
      name: 'curator-run',
      lines: 50,
    });

    await expect(
      invoke('oria-engine:create-hub-cron-job', {
        profile: null,
        payload: { schedule: '0 9 * * *' },
      })
    ).rejects.toThrow('Invalid Oria Core capability hub cron create');
    await expect(
      invoke('oria-engine:update-hub-cron-job', {
        profile: null,
        id: 'job-1',
        updates: { approval_policy: 'approve' },
      })
    ).rejects.toThrow('Invalid Oria Core capability hub cron update');
    await expect(
      invoke('oria-engine:install-hub-mcp-catalog-entry', {
        profile: null,
        name: 'github',
        env: { TOKEN: 123 },
      })
    ).rejects.toThrow('Invalid Oria Core capability hub mcp catalog install');
  });
});

describe('Hermes runtime preload', () => {
  it('exposes fixed named calls and listener-scoped unsubscribe closures', async () => {
    const { createOriaCoreRuntimeApi } = await import('@electron/preload-api/oria-engine');
    const listeners = new Map<string, (...args: unknown[]) => void>();
    const ipc = {
      invoke: vi.fn(),
      on: vi.fn((channel: string, listener: (...args: unknown[]) => void) => {
        listeners.set(channel, listener);
      }),
      removeListener: vi.fn(),
    };
    const api = createOriaCoreRuntimeApi(ipc as never);
    const listener = vi.fn();
    const unsubscribe = api.onEvent(listener);

    expect(Object.keys(api).sort()).toEqual([
      'activateSession',
      'activateWorkspace',
      'addHubMcpServer',
      'approveGroupTask',
      'approveMessagingPairing',
      'archiveProfileHandoffWorkflow',
      'authMcpServer',
      'branchSession',
      'cancelComposerRewrite',
      'cancelModelProviderAuth',
      'cancelProfileHandoff',
      'cancelSemanticArchive',
      'clearGoal',
      'closeSession',
      'commitProfileHandoff',
      'commitSemanticArchive',
      'completeModelProviderAuth',
      'configureProfile',
      'continueFromSemanticArchive',
      'continueScopedJsonRecovery',
      'copyProfileModels',
      'createGroup',
      'createHubCronJob',
      'createHubWebhook',
      'createProfile',
      'createSemanticArchive',
      'createSession',
      'deleteCustomModelProvider',
      'deleteEnvVar',
      'deleteHubCronJob',
      'deleteHubWebhook',
      'deleteLocalSkill',
      'deleteProfile',
      'deleteSession',
      'describeProfile',
      'disbandGroup',
      'discardGroupTask',
      'discardScopedJsonRecovery',
      'disconnectModelProvider',
      'downloadGroupAttachment',
      'draftGoal',
      'editQueuedTurn',
      'enableHubWebhooks',
      'enqueueTurn',
      'exportArchivedConversations',
      'exportProfile',
      'exportSemanticArchiveSource',
      'exportSession',
      'getAchievementRecentUnlocks',
      'getAchievementScanStatus',
      'getAchievements',
      'getAdvancedConfig',
      'getAdvancedModelSettings',
      'getAnchoredHistory',
      'getAuthority',
      'getAutomationBlueprints',
      'getChatConfig',
      'getCrashForensics',
      'getCronDeliveryTargets',
      'getCuratorStatus',
      'getFallbackModels',
      'getGoalStatus',
      'getGroupCapabilities',
      'getGroupLog',
      'getGroupState',
      'getHistory',
      'getHistoryTimeline',
      'getHistoryWindow',
      'getHubActionStatus',
      'getHubCronJob',
      'getHubMcpCatalog',
      'getHubMemoryProviderConfig',
      'getHubMemoryStatus',
      'getHubOpStatus',
      'getHubSkillDetail',
      'getHubUsageAnalytics',
      'getIpcProtocol',
      'getKanbanBoard',
      'getKanbanStats',
      'getMcpOAuthFlow',
      'getMemoryConfig',
      'getMemoryProviderOAuthStatus',
      'getModelProviderAuthStatus',
      'getPermissionMode',
      'getProfileCatalog',
      'getProfileContext',
      'getProfileSoul',
      'getPromptReceipt',
      'getSafetyConfig',
      'getScopedJsonRecovery',
      'getSemanticArchive',
      'getStarmapGraph',
      'getStatus',
      'getTerminalBackends',
      'getToolsetConfig',
      'getToolsetModels',
      'getWebhookDetail',
      'getWorkspaceConfig',
      'importProfile',
      'installHubMcpEntry',
      'installSkillFromHub',
      'instantiateAutomationBlueprint',
      'interrupt',
      'listAdvancedModelSettings',
      'listApprovals',
      'listEnvVars',
      'listGroups',
      'listHubCronJobs',
      'listHubSkillSources',
      'listHubSkills',
      'listKanbanBoards',
      'listMessagingPairings',
      'listMessagingPlatforms',
      'listModelOptions',
      'listProfileHandoffWorkflows',
      'listProfiles',
      'listProjects',
      'listSessions',
      'listSlashCommands',
      'listToolsets',
      'listTurnQueue',
      'listWebhooks',
      'listWorkspaceFiles',
      'localizeSkillDescriptions',
      'messagingOnboarding',
      'moveQueuedTurn',
      'onEvent',
      'onProfilesChanged',
      'onStatus',
      'onStatusChanged',
      'openProjectFolder',
      'pauseGoal',
      'pauseHubCronJob',
      'pauseTurnQueue',
      'prefetchHistoryWindow',
      'preflightCopyProfileModels',
      'preflightDeleteCustomModelProvider',
      'prepareProfileHandoff',
      'previewSkillHub',
      'purgeDueSemanticArchives',
      'purgeSemanticArchiveSource',
      'readWindowBelow',
      'readWorkspaceChanges',
      'readWorkspaceFileDiff',
      'reassignSessionWorkspace',
      'reconcileProfileHandoffs',
      'recordProfileHandoffTombstone',
      'redeliverHubCronJob',
      'removeHubMcpServer',
      'removeProject',
      'removeQueuedTurn',
      'renameGroup',
      'renameProfile',
      'renameProfileHandoffWorkflow',
      'renameProject',
      'repairSessionModelIdentity',
      'rescanAchievements',
      'resetHubMemory',
      'resolvePreviewTarget',
      'resolveProject',
      'resolveUnknownPrompt',
      'respond',
      'respondApproval',
      'respondDesktopRead',
      'restartMessagingPlatform',
      'restartOriaCoreGateway',
      'resumeGoal',
      'resumeHubCronJob',
      'resumeTurnQueue',
      'retainSemanticArchiveSource',
      'retryGroupTask',
      'revalidateConnection',
      'revealEnvVar',
      'reviewJsonDraft',
      'revokeMessagingPairing',
      'rewriteComposerPrompt',
      'runCurator',
      'runOncePausedHubCronJob',
      'saveAdvancedConfig',
      'saveAuxiliaryModel',
      'saveChatConfig',
      'saveMemoryConfig',
      'saveModelProviderKey',
      'saveSafetyConfig',
      'saveWorkspaceConfig',
      'scanSkillHub',
      'searchSemanticArchives',
      'searchSkillsHub',
      'selectTerminalBackend',
      'selectToolsetModel',
      'selectToolsetProvider',
      'sendGroupMessage',
      'sendQueuedTurnNow',
      'setActiveProfile',
      'setAuxiliaryModel',
      'setCuratorPaused',
      'setEnvVar',
      'setFallbackModels',
      'setGoal',
      'setHubWebhookEnabled',
      'setMcpServerEnabled',
      'setModel',
      'setPermissionMode',
      'setProfileSoul',
      'setSessionArchived',
      'setSessionModelCapability',
      'setToolsetEnabled',
      'startHubOp',
      'startMemoryProviderOAuth',
      'startModelProviderAuth',
      'steer',
      'stopGroup',
      'submitPrompt',
      'testCustomModelProvider',
      'testMcpServer',
      'testMessagingPlatform',
      'testModelProvider',
      'toggleHubSkill',
      'triggerHubCronJob',
      'uninstallSkillFromHub',
      'updateGroupContext',
      'updateGroupMembers',
      'updateHubCronJob',
      'updateMessagingPlatform',
      'updateSessionMetadata',
      'updateSkillsFromHub',
      'uploadGroupAttachment',
      'upsertCustomModelProvider',
      'upsertProjectPath',
    ]);
    expect(api).not.toHaveProperty('request');
    expect(api).not.toHaveProperty('spawn');
    expect(api).not.toHaveProperty('setExecutable');
    expect(api).not.toHaveProperty('setEnvironment');

    const mcpServer = { profile: null, name: 'example-mcp' };
    const mcpCreate = { ...mcpServer, url: 'https://example.test/mcp' };
    await api.addHubMcpServer(mcpCreate);
    await api.removeHubMcpServer(mcpServer);
    expect(ipc.invoke).toHaveBeenCalledWith('oria-engine:add-hub-mcp-server', mcpCreate);
    expect(ipc.invoke).toHaveBeenCalledWith('oria-engine:remove-hub-mcp-server', mcpServer);
    const rewriteInput = { sessionId: 's1', requestId: 'id', input: 'draft', language: 'en' };
    await api.rewriteComposerPrompt(rewriteInput);
    await api.cancelComposerRewrite({ sessionId: 's1', requestId: 'id' });
    expect(ipc.invoke).toHaveBeenCalledWith('composer:rewrite-prompt', rewriteInput);
    expect(ipc.invoke).toHaveBeenCalledWith('composer:cancel-rewrite', {
      sessionId: 's1',
      requestId: 'id',
    });
    const profile = { profile: 'work' };
    const vision = { ...profile, task: 'vision', provider: 'mimo', model: 'mimo-v2.6-pro' };
    await api.getAdvancedModelSettings(profile);
    await api.saveAuxiliaryModel(vision);
    expect(ipc.invoke).toHaveBeenCalledWith('oria-engine:list-advanced-model-settings', profile);
    expect(ipc.invoke).toHaveBeenCalledWith('oria-engine:set-auxiliary-model', vision);

    await api.listSessions({ archived: 'only' });
    await api.setSessionArchived('saved-1', true);
    await api.deleteLocalSkill({ profile: null, name: 'learned-skill' });
    await api.localizeSkillDescriptions({
      language: 'zh',
      entries: [{ name: 'learned-skill', description: 'Learned skill' }],
    });
    expect(ipc.invoke).toHaveBeenCalledWith('oria-engine:list-sessions', {
      archived: 'only',
    });
    expect(ipc.invoke).toHaveBeenCalledWith('oria-engine:set-session-archived', {
      sessionId: 'saved-1',
      archived: true,
    });
    expect(ipc.invoke).toHaveBeenCalledWith('oria-engine:delete-local-skill', {
      profile: null,
      name: 'learned-skill',
    });
    expect(ipc.invoke).toHaveBeenCalledWith('oria-engine:localize-skill-descriptions', {
      language: 'zh',
      entries: [{ name: 'learned-skill', description: 'Learned skill' }],
    });

    listeners.get('oria-engine:event')?.({}, { type: 'message.delta' });
    expect(listener).toHaveBeenCalledWith({ type: 'message.delta' });
    unsubscribe();
    expect(ipc.removeListener).toHaveBeenCalledWith(
      'oria-engine:event',
      listeners.get('oria-engine:event')
    );
  });
});

it('shares one status IPC subscription across shell surfaces and releases the last listener', async () => {
  const { createOriaCoreRuntimeApi } = await import('@electron/preload-api/oria-engine');
  const renderer = new EventEmitter();
  const api = createOriaCoreRuntimeApi(renderer as never);
  const receive = vi.fn();
  const channel = 'oria-engine:status';
  const off = Array.from({ length: 12 }, (_, i) =>
    i % 2 ? api.onStatus(receive) : api.onStatusChanged(receive)
  );
  expect(renderer.listenerCount(channel)).toBe(1);
  off[0]();
  off[0]();
  renderer.emit(channel, {}, { state: 'ready' });
  expect(receive).toHaveBeenCalledTimes(11);
  expect(receive).toHaveBeenCalledWith({ state: 'ready' });
  off.forEach((unsubscribe) => unsubscribe());
  expect(renderer.listenerCount(channel)).toBe(0);
  const again = api.onStatus(receive);
  renderer.emit(channel, {}, { state: 'starting' });
  expect(receive).toHaveBeenCalledTimes(12);
  again();
  expect(renderer.listenerCount(channel)).toBe(0);
});

/**
 * Preload API ↔ IPC Handler Contract Tests
 *
 * These tests validate that every channel name used in the preload API has a
 * corresponding `ipcMain.handle()` or `ipcMain.on()` registration on the
 * main-process side, and vice versa. They also verify parameter-count
 * consistency where the handler uses positional (non-destructured) params.
 *
 * The canonical list of channel names lives in `@electron/shared/ipc-channels`.
 */

import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  INVOKE_CHANNELS,
  SEND_CHANNELS,
  ON_CHANNELS,
  PING,
  getAllChannelNames,
} from '@electron/shared/ipc-channels';
import { createChangeTrackerApi } from '@electron/preload-api/change-tracker';
import { createGitPanelApi } from '@electron/preload-api/git-panel';
import { createOriaCoreRuntimeApi } from '@electron/preload-api/oria-engine';
import { createBrowserViewApi } from '@electron/preload-api/browser-view';
import { createToolApi } from '@electron/preload-api/tool';
import { createComputerWindowApi, createSandboxApi } from '@electron/preload-api/sandbox';

describe('companion credential preload contract', () => {
  it.each([
    ['main window', createSandboxApi],
    ['computer window', createComputerWindowApi],
  ] as const)('forwards credential writes from the %s', async (_window, createApi) => {
    const invoke = vi.fn().mockResolvedValue(true);
    const api = createApi({ invoke } as never);
    const endpoint = { host: 'desk' };
    const input = { ...endpoint, password: 'test-password', remember: false };

    await expect(api.companionScreenSaveCredential(input)).resolves.toBe(true);
    await expect(api.companionScreenClearCredential(endpoint)).resolves.toBe(true);
    expect(invoke.mock.calls).toEqual([
      ['sandbox:companion-screen-save-credential', input],
      ['sandbox:companion-screen-clear-credential', endpoint],
    ]);
  });
});

const validTurnQueueSnapshot = {
  profile: 'work',
  storedSessionId: 'stored-work',
  state: 'paused-by-stop' as const,
  revision: 8,
  pauseReason: 'user-stopped',
  items: [
    {
      queueItemId: 'queue-1',
      position: 0,
      text: 'next',
      status: 'queued' as const,
      dispatchToken: null,
      turnId: null,
      createdAt: 10,
      updatedAt: 11,
    },
  ],
};

describe('workspace-scoped preload requests', () => {
  it('keeps Hermes durable session and worktree owner identity in the formal renderer contract', () => {
    const oriaCoreTypes = fs.readFileSync(
      path.resolve(process.cwd(), 'src/types/electron-api-oria-core.d.ts'),
      'utf8'
    );
    const featureTypes = fs.readFileSync(
      path.resolve(process.cwd(), 'src/types/electron-api-features.d.ts'),
      'utf8'
    );

    expect(oriaCoreTypes).toContain('storedSessionId: string;');
    expect(oriaCoreTypes).toContain('parentSessionId: string | null;');
    expect(featureTypes).toContain('owner?: { profile: string | null; storedSessionId: string };');
    expect(featureTypes).toContain('project?: { profile: string | null; projectId: string };');
  });
  it('passes strict BrowserView scope requests and exposes no evaluate escape hatch', async () => {
    const invoke = vi.fn().mockResolvedValue({ ok: true });
    const api = createBrowserViewApi({ invoke, on: vi.fn(), removeListener: vi.fn() } as never);

    await api.open({ scopeId: 'oria-core-preview:s1', url: 'https://example.com' });
    await api.close({ scopeId: 'oria-core-preview:s1' });
    await api.setBounds({
      scopeId: 'oria-core-preview:s1',
      bounds: { x: 0, y: 0, width: 800, height: 600 },
    });
    await api.read({ scopeId: 'oria-core-preview:s1', start: 0, count: 24_000 });
    const target = { scopeId: 'oria-core-preview:s1:tab', sessionId: 's1', requestId: 'request' };
    const inspect = {
      ...target,
      expectedUrl: 'https://mail.google.com/',
      operation: { action: 'inspect_page' as const },
    };
    await api.assist(inspect);
    await api.cancelAssist(target);

    expect(invoke.mock.calls).toEqual([
      ['browser-view:open', { scopeId: 'oria-core-preview:s1', url: 'https://example.com' }],
      ['browser-view:close', { scopeId: 'oria-core-preview:s1' }],
      [
        'browser-view:set-bounds',
        { scopeId: 'oria-core-preview:s1', bounds: { x: 0, y: 0, width: 800, height: 600 } },
      ],
      ['browser-view:read', { scopeId: 'oria-core-preview:s1', start: 0, count: 24_000 }],
      ['browser-view:assist', inspect],
      ['browser-view:cancel-assist', target],
    ]);
    expect(api).not.toHaveProperty('evaluate');
  });

  it('exposes only owner-gated Hermes workspace and preview reads without renderer cwd', async () => {
    const invoke = vi.fn().mockResolvedValue({ ok: true });
    const api = createOriaCoreRuntimeApi({ invoke } as never);

    await api.activateWorkspace('s1');
    await api.reassignSessionWorkspace({
      sessionId: 's1',
      target: {
        workspaceKind: 'project',
        project: { id: 'p_target', path: '/renderer/project', profile: 'work', isAuto: false },
      },
    });
    await api.resolvePreviewTarget({ sessionId: 's1', target: './report.md' });
    await api.readWorkspaceChanges('s1');
    await api.readWorkspaceFileDiff({ sessionId: 's1', filePath: 'report.md' });
    await api.updateSessionMetadata('s1', { title: 'Renamed', pinned: true });
    await api.exportSession('s1');

    expect(invoke.mock.calls).toEqual([
      ['oria-engine:activate-workspace', 's1'],
      [
        'oria-engine:reassign-session-workspace',
        {
          sessionId: 's1',
          target: {
            workspaceKind: 'project',
            project: { id: 'p_target', path: '/renderer/project', profile: 'work', isAuto: false },
          },
        },
      ],
      ['oria-engine:resolve-preview-target', { sessionId: 's1', target: './report.md' }],
      ['oria-engine:read-workspace-changes', 's1'],
      ['oria-engine:read-workspace-file-diff', { sessionId: 's1', filePath: 'report.md' }],
      [
        'oria-engine:update-session-metadata',
        { sessionId: 's1', patch: { title: 'Renamed', pinned: true } },
      ],
      ['oria-engine:export-session', 's1'],
    ]);
    expect(api).not.toHaveProperty('bindWorkspaceRoot');
    expect(api).not.toHaveProperty('readFile');
  });

  it('forwards projectless Hermes session creation without a cwd', async () => {
    const invoke = vi.fn().mockResolvedValue({
      sessionId: 'projectless-session',
      storedSessionId: 'projectless-stored',
      workspaceKind: 'projectless',
      projectId: null,
      cwd: null,
    });
    const api = createOriaCoreRuntimeApi({ invoke } as never);

    await expect(api.createSession({ workspaceKind: 'projectless' })).resolves.toEqual({
      sessionId: 'projectless-session',
      storedSessionId: 'projectless-stored',
      workspaceKind: 'projectless',
      projectId: null,
      cwd: null,
    });

    expect(invoke).toHaveBeenCalledWith('oria-engine:create-session', {
      workspaceKind: 'projectless',
    });
  });

  it('exposes a fixed Hermes branch method without accepting scope overrides', async () => {
    const invoke = vi.fn().mockResolvedValue({
      sessionId: 'branch-live',
      storedSessionId: 'branch-stored',
      workspaceKind: 'projectless',
      projectId: null,
      cwd: null,
      profile: 'work',
    });
    const api = createOriaCoreRuntimeApi({ invoke } as never);

    await expect(api.branchSession('parent-live')).resolves.toMatchObject({
      sessionId: 'branch-live',
      workspaceKind: 'projectless',
      profile: 'work',
    });
    expect(invoke).toHaveBeenCalledWith('oria-engine:branch-session', 'parent-live');
  });

  it('exposes one strict preload method per Profile lifecycle channel without filesystem inputs', async () => {
    const catalogEntry = {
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
    };
    const responses: Record<string, unknown> = {
      'oria-engine:get-profile-catalog': {
        activeProfile: null,
        profiles: [
          {
            ...catalogEntry,
            name: 'Default',
            profile: null,
            isDefault: true,
            path: '/profiles/default',
          },
          catalogEntry,
        ],
      },
      'oria-engine:create-profile': catalogEntry,
      'oria-engine:rename-profile': { ...catalogEntry, name: 'research', profile: 'research' },
      'oria-engine:delete-profile': { deletedProfile: 'research' },
      'oria-engine:get-profile-soul': { content: '# Soul', exists: true },
      'oria-engine:set-profile-soul': { ok: true },
      'oria-engine:import-profile': { cancelled: false, profile: catalogEntry },
      'oria-engine:export-profile': { cancelled: false, filePath: '/tmp/work.tar.gz' },
    };
    const invoke = vi.fn(async (channel: string) => responses[channel]);
    const api = createOriaCoreRuntimeApi({ invoke } as never);

    await api.getProfileCatalog();
    await api.createProfile({ name: 'work', cloneSource: { kind: 'none' } });
    await api.createProfile({
      name: 'work',
      cloneSource: { kind: 'profile', profile: null },
    });
    await api.createProfile({
      name: 'work',
      cloneSource: { kind: 'profile', profile: 'research' },
    });
    await api.renameProfile({ profile: 'work', newName: 'research' });
    await api.deleteProfile({ profile: 'research' });
    await api.getProfileSoul({ profile: null });
    await api.setProfileSoul({ profile: null, content: '# Soul' });
    await api.importProfile();
    await api.exportProfile({ profile: 'work' });

    expect(invoke.mock.calls).toEqual([
      ['oria-engine:get-profile-catalog'],
      ['oria-engine:create-profile', { name: 'work', cloneSource: { kind: 'none' } }],
      [
        'oria-engine:create-profile',
        { name: 'work', cloneSource: { kind: 'profile', profile: null } },
      ],
      [
        'oria-engine:create-profile',
        { name: 'work', cloneSource: { kind: 'profile', profile: 'research' } },
      ],
      ['oria-engine:rename-profile', { profile: 'work', newName: 'research' }],
      ['oria-engine:delete-profile', { profile: 'research' }],
      ['oria-engine:get-profile-soul', { profile: null }],
      ['oria-engine:set-profile-soul', { profile: null, content: '# Soul' }],
      ['oria-engine:import-profile'],
      ['oria-engine:export-profile', { profile: 'work' }],
    ]);
    expect(api).not.toHaveProperty('profilePath');
    expect(api).not.toHaveProperty('importProfileFromPath');
    expect(api).not.toHaveProperty('exportProfileToPath');

    for (const [channel, preloadParamCount] of [
      ['oria-engine:get-profile-catalog', 0],
      ['oria-engine:create-profile', 1],
      ['oria-engine:rename-profile', 1],
      ['oria-engine:delete-profile', 1],
      ['oria-engine:get-profile-soul', 1],
      ['oria-engine:set-profile-soul', 1],
      ['oria-engine:import-profile', 0],
      ['oria-engine:export-profile', 1],
    ] as const) {
      expect(INVOKE_CHANNELS[channel]).toEqual({ type: 'invoke', preloadParamCount });
    }
  });

  it('exposes and revalidates the narrow secret-free messaging inventory', async () => {
    const valid = {
      profile: 'work',
      pendingPairingCount: 1,
      platforms: [
        {
          id: 'feishu',
          name: 'Feishu / Lark',
          enabled: true,
          configured: true,
          state: 'connected',
          gatewayRunning: true,
          errorMessage: null,
          restartGeneration: null,
          fields: [
            {
              key: 'app_secret',
              label: 'App secret',
              description: 'See https://example.invalid/help',
              required: true,
              advanced: false,
              isSet: true,
            },
          ],
        },
      ],
    };
    const invoke = vi.fn(async () => valid);
    const api = createOriaCoreRuntimeApi({ invoke } as never);

    await expect(api.listMessagingPlatforms({ profile: 'work' })).resolves.toEqual(valid);
    expect(invoke).toHaveBeenCalledWith('oria-engine:list-messaging-platforms', {
      profile: 'work',
    });
    expect(INVOKE_CHANNELS['oria-engine:list-messaging-platforms']).toEqual({
      type: 'invoke',
      preloadParamCount: 1,
    });

    for (const input of [{ profile: 'default' }, { profile: 'work', extra: true }, {}]) {
      await expect(api.listMessagingPlatforms(input as never)).rejects.toThrow(
        /invalid messaging/i
      );
    }
    expect(invoke).toHaveBeenCalledTimes(1);

    for (const malformed of [
      { ...valid, unexpected: true },
      {
        ...valid,
        platforms: [{ ...valid.platforms[0], docsUrl: 'https://example.invalid' }],
      },
      {
        ...valid,
        platforms: [
          {
            ...valid.platforms[0],
            fields: [{ ...valid.platforms[0].fields[0], value: 'secret' }],
          },
        ],
      },
      {
        ...valid,
        platforms: [
          {
            ...valid.platforms[0],
            fields: [
              {
                ...valid.platforms[0].fields[0],
                description: 'Paste xoxb-private-value here',
              },
            ],
          },
        ],
      },
      {
        ...valid,
        platforms: [
          {
            ...valid.platforms[0],
            fields: [{ ...valid.platforms[0].fields[0], description: 'Read ~/private/token' }],
          },
        ],
      },
      {
        ...valid,
        platforms: [
          { ...valid.platforms[0], errorMessage: 'open(/tmp/profiles/work/.env) failed' },
        ],
      },
      {
        ...valid,
        platforms: [
          {
            ...valid.platforms[0],
            errorMessage: String.raw`path:\\server\share\profiles\work\.env`,
          },
        ],
      },
      {
        ...valid,
        platforms: [
          { ...valid.platforms[0], errorMessage: 'connection rejected for xoxb-private-value' },
        ],
      },
      {
        ...valid,
        platforms: [
          {
            ...valid.platforms[0],
            fields: [{ ...valid.platforms[0].fields[0], description: 'Use MATRIX_ACCESS_TOKEN' }],
          },
        ],
      },
      {
        ...valid,
        platforms: [
          {
            ...valid.platforms[0],
            fields: [
              {
                ...valid.platforms[0].fields[0],
                description: String.raw`path:\\server\share\private\token`,
              },
            ],
          },
        ],
      },
      {
        ...valid,
        platforms: [
          {
            ...valid.platforms[0],
            errorMessage: 'failed reading /tmp/profiles/work/.env: token=private',
          },
        ],
      },
      {
        ...valid,
        platforms: [{ ...valid.platforms[0], state: '/tmp/private-state' }],
      },
    ]) {
      const malformedApi = createOriaCoreRuntimeApi({
        invoke: vi.fn(async () => malformed),
      } as never);
      await expect(malformedApi.listMessagingPlatforms({ profile: 'work' })).rejects.toThrow(
        /invalid messaging/i
      );
    }

    const failedApi = createOriaCoreRuntimeApi({
      invoke: vi.fn(async () => {
        throw new Error('connect /tmp/hermes/work.sock failed with token=private');
      }),
    } as never);
    await expect(failedApi.listMessagingPlatforms({ profile: 'work' })).rejects.toThrow(
      'Could not load Agent channel inventory'
    );
  });

  it('exposes only strict Profile-scoped channel update, test, and pairing mutations', async () => {
    const request = {
      profile: 'work',
      platform: 'feishu',
      requestId: 'a1b2c3d4e5f60718',
      userId: 'work-user',
      userName: 'Bee',
    } as const;
    const responses: Record<string, unknown> = {
      'oria-engine:update-messaging-platform': {
        ok: true,
        profile: 'work',
        platformId: 'feishu',
        generation: '0123456789abcdef',
      },
      'oria-engine:restart-messaging-platform': {
        ok: true,
        profile: 'work',
        platformId: 'feishu',
        generation: '0123456789abcdef',
      },
      'oria-engine:test-messaging-platform': {
        ok: true,
        profile: 'work',
        platformId: 'feishu',
        state: 'connected',
        message: 'Channel is connected.',
      },
      'oria-engine:list-messaging-pairings': {
        profile: 'work',
        pending: [request],
        approved: [],
      },
      'oria-engine:approve-messaging-pairing': {
        ok: true,
        profile: 'work',
        platform: 'feishu',
        requestId: request.requestId,
        userId: request.userId,
      },
      'oria-engine:revoke-messaging-pairing': {
        ok: true,
        profile: 'work',
        platform: 'feishu',
        userId: request.userId,
      },
    };
    const invoke = vi.fn(async (channel: string) => responses[channel]);
    const api = createOriaCoreRuntimeApi({ invoke } as never);
    const update = {
      profile: 'work',
      platformId: 'feishu',
      enabled: null,
      fields: { app_secret: 'preload-secret-sentinel' },
      clearFields: [],
    } as const;

    await expect(api.updateMessagingPlatform(update)).resolves.toEqual(
      responses['oria-engine:update-messaging-platform']
    );
    const restart = {
      profile: 'work',
      platformId: 'feishu',
      generation: '0123456789abcdef',
    } as const;
    await expect(api.restartMessagingPlatform(restart)).resolves.toEqual(
      responses['oria-engine:restart-messaging-platform']
    );
    await expect(
      api.testMessagingPlatform({ profile: 'work', platformId: 'feishu' })
    ).resolves.toEqual(responses['oria-engine:test-messaging-platform']);
    await expect(api.listMessagingPairings({ profile: 'work' })).resolves.toEqual(
      responses['oria-engine:list-messaging-pairings']
    );
    await expect(api.approveMessagingPairing(request)).resolves.toEqual(
      responses['oria-engine:approve-messaging-pairing']
    );
    await expect(api.revokeMessagingPairing(request)).resolves.toEqual(
      responses['oria-engine:revoke-messaging-pairing']
    );

    expect(invoke.mock.calls).toEqual([
      ['oria-engine:update-messaging-platform', update],
      ['oria-engine:restart-messaging-platform', restart],
      ['oria-engine:test-messaging-platform', { profile: 'work', platformId: 'feishu' }],
      ['oria-engine:list-messaging-pairings', { profile: 'work' }],
      ['oria-engine:approve-messaging-pairing', request],
      ['oria-engine:revoke-messaging-pairing', request],
    ]);
    for (const channel of Object.keys(responses)) {
      expect(INVOKE_CHANNELS[channel]).toEqual({ type: 'invoke', preloadParamCount: 1 });
    }

    for (const invalid of [
      { ...update, fields: { FEISHU_APP_SECRET: 'secret' } },
      { ...update, clearFields: ['app_secret', 'app_secret'] },
      { ...update, fields: { app_secret: 'secret' }, clearFields: ['app_secret'] },
      { ...update, extra: true },
    ]) {
      await expect(api.updateMessagingPlatform(invalid as never)).rejects.toThrow(
        /invalid messaging/i
      );
    }
    expect(invoke).toHaveBeenCalledTimes(6);
  });

  it('rejects mismatched, extra, value-bearing, and sensitive messaging mutation receipts', async () => {
    const update = {
      profile: 'work',
      platformId: 'feishu',
      enabled: null,
      fields: {},
      clearFields: [],
    };
    const malformed = [
      { ok: true, profile: 'work', platformId: 'slack' },
      { ok: true, profile: 'work', platformId: 'feishu', value: 'must-not-cross' },
    ];
    for (const response of malformed) {
      const api = createOriaCoreRuntimeApi({ invoke: vi.fn(async () => response) } as never);
      await expect(api.updateMessagingPlatform(update)).rejects.toThrow(/invalid messaging/i);
    }

    const sensitiveTest = createOriaCoreRuntimeApi({
      invoke: vi.fn(async () => ({
        ok: false,
        profile: 'work',
        platformId: 'feishu',
        state: 'error',
        message: 'token=must-not-cross',
      })),
    } as never);
    await expect(
      sensitiveTest.testMessagingPlatform({ profile: 'work', platformId: 'feishu' })
    ).rejects.toThrow(/invalid messaging/i);
  });

  it('rejects malformed or unknown Profile lifecycle response fields at preload', async () => {
    const invoke = vi.fn(async () => ({
      deletedProfile: 'work',
      unexpected: true,
    }));
    const api = createOriaCoreRuntimeApi({ invoke } as never);

    await expect(api.deleteProfile({ profile: 'work' })).rejects.toThrow(
      /invalid Profile lifecycle IPC result/i
    );
  });

  it('rejects noncanonical, duplicate, ambiguous, and mismatched preload Profile catalogs', async () => {
    const defaultEntry = {
      name: 'Default',
      profile: null,
      isDefault: true,
      path: '/profiles/default',
      gatewayRunning: false,
      model: null,
      provider: null,
      skillCount: 0,
      description: '',
      descriptionAuto: false,
    };
    const workEntry = {
      ...defaultEntry,
      name: 'work',
      profile: 'work',
      isDefault: false,
      path: '/profiles/work',
    };
    const invalidCatalogs = [
      {
        label: 'runtime sentinel',
        value: {
          activeProfile: 'default',
          profiles: [defaultEntry, { ...workEntry, name: 'default', profile: 'default' }],
        },
      },
      {
        label: 'noncanonical whitespace',
        value: {
          activeProfile: ' work ',
          profiles: [defaultEntry, { ...workEntry, name: ' work ', profile: ' work ' }],
        },
      },
      {
        label: 'duplicate named identity',
        value: {
          activeProfile: null,
          profiles: [defaultEntry, workEntry, { ...workEntry, path: '/profiles/work-copy' }],
        },
      },
      {
        label: 'duplicate Default identity',
        value: {
          activeProfile: null,
          profiles: [defaultEntry, { ...defaultEntry, path: '/profiles/default-copy' }],
        },
      },
      {
        label: 'ambiguous active identity',
        value: {
          activeProfile: 'work',
          profiles: [defaultEntry, workEntry, { ...workEntry, path: '/profiles/work-copy' }],
        },
      },
      {
        label: 'mismatched active identity',
        value: { activeProfile: 'missing', profiles: [defaultEntry, workEntry] },
      },
    ];

    for (const { label, value } of invalidCatalogs) {
      const api = createOriaCoreRuntimeApi({ invoke: vi.fn(async () => value) } as never);
      await expect(api.getProfileCatalog(), label).rejects.toThrow(
        /invalid Profile lifecycle IPC result/i
      );
    }
  });

  it('exposes a parameterless Hermes window metadata read', async () => {
    const invoke = vi.fn().mockResolvedValue(null);
    const api = createOriaCoreRuntimeApi({ invoke } as never);

    await api.readWindowBelow();

    expect(invoke).toHaveBeenCalledWith('oria-engine:read-window-below');
    expect(INVOKE_CHANNELS['oria-engine:read-window-below']).toEqual({
      type: 'invoke',
      preloadParamCount: 0,
    });
  });

  it('exposes exact Hermes approval list and response methods', async () => {
    const invoke = vi.fn().mockResolvedValue({ resolved: 0 });
    const api = createOriaCoreRuntimeApi({ invoke } as never);

    await api.listApprovals('s1');
    await api.respondApproval({
      sessionId: 's1',
      approvalId: 'approval-1',
      choice: 'session',
    });

    expect(invoke.mock.calls).toEqual([
      ['oria-engine:list-approvals', 's1', 'oria:recovery-reply:v1'],
      [
        'oria-engine:respond-approval',
        { sessionId: 's1', approvalId: 'approval-1', choice: 'session' },
      ],
    ]);
  });

  it('exposes only fixed Hermes goal controls without generic command dispatch', async () => {
    const invoke = vi.fn().mockResolvedValue({
      goal: {
        sessionId: 's1',
        objective: 'ship it',
        status: 'active',
        turnsUsed: 0,
        maxTurns: 20,
        pausedReason: null,
      },
      notice: 'Goal set',
      kickoffPrompt: 'ship it',
    });
    const api = createOriaCoreRuntimeApi({ invoke } as never);

    await (api as any).setGoal({ sessionId: 's1', objective: 'ship it' });
    await (api as any).draftGoal({ sessionId: 's1', objective: 'ship it' });
    await (api as any).getGoalStatus({ sessionId: 's1' });
    await (api as any).pauseGoal({ sessionId: 's1' });
    await (api as any).resumeGoal({ sessionId: 's1' });
    await (api as any).clearGoal({ sessionId: 's1' });

    expect(invoke.mock.calls).toEqual([
      ['oria-engine:set-goal', { sessionId: 's1', objective: 'ship it' }],
      ['oria-engine:draft-goal', { sessionId: 's1', objective: 'ship it' }],
      ['oria-engine:get-goal-status', { sessionId: 's1' }],
      ['oria-engine:pause-goal', { sessionId: 's1' }],
      ['oria-engine:resume-goal', { sessionId: 's1' }],
      ['oria-engine:clear-goal', { sessionId: 's1' }],
    ]);
    expect(api).not.toHaveProperty('dispatchCommand');
    expect(api).not.toHaveProperty('commandDispatch');
  });

  it('exposes fixed Hermes permission mode controls without legacy run-mode routing', async () => {
    const invoke = vi.fn().mockResolvedValue({
      currentModeId: 'default',
      availableModes: [
        { id: 'default', name: 'Strict', description: 'Ask before edits.' },
        { id: 'accept_edits', name: 'Standard', description: 'Smart approvals.' },
        { id: 'dont_ask', name: 'Full access', description: 'Allow session.' },
      ],
    });
    const api = createOriaCoreRuntimeApi({ invoke } as never);

    await (api as any).getPermissionMode({ sessionId: 's1' });
    await (api as any).setPermissionMode({ sessionId: 's1', modeId: 'dont_ask' });

    expect(invoke.mock.calls).toEqual([
      ['oria-engine:get-permission-mode', { sessionId: 's1' }],
      ['oria-engine:set-permission-mode', { sessionId: 's1', modeId: 'dont_ask' }],
    ]);
    expect(api).not.toHaveProperty('setRunMode');
    expect(api).not.toHaveProperty('tool');
  });

  it('exposes exact semantic archive search and batch semantic archive export calls', async () => {
    const invoke = vi.fn().mockResolvedValue({ matchedSessionIds: [], failed: [] });
    const api = createOriaCoreRuntimeApi({ invoke } as never);

    await api.searchSemanticArchives({
      query: 'provider migration',
      sessionIds: ['public-a', 'public-b'],
    });
    await api.exportArchivedConversations(['public-a', 'public-b']);

    expect(invoke.mock.calls).toEqual([
      [
        'oria-engine:search-semantic-archives',
        { query: 'provider migration', sessionIds: ['public-a', 'public-b'] },
      ],
      ['oria-engine:export-archived-conversations', ['public-a', 'public-b']],
    ]);
  });

  it('maps every typed Hermes model operation one-to-one without private session ids or headers', async () => {
    const invoke = vi.fn().mockResolvedValue(undefined);
    const api = createOriaCoreRuntimeApi({ invoke } as never);
    const customProvider = {
      profile: null,
      provider: 'custom-provider',
      name: 'Custom Provider',
      baseUrl: 'https://models.example/v1',
      apiMode: 'chat_completions' as const,
      defaultModel: 'model-1',
      models: ['model-1'],
      discovery: true,
    };

    await api.listModelOptions({ profile: null, includeUnconfigured: true });
    await api.listAdvancedModelSettings({ profile: 'qa' });
    await api.setAuxiliaryModel({ profile: 'qa', task: 'vision', provider: null, model: null });
    await api.setModel({
      profile: 'qa',
      sessionId: 'public-s1',
      scope: 'once',
      provider: 'anthropic',
      model: 'claude-sonnet',
    });
    await api.setSessionModelCapability({
      profile: 'qa',
      sessionId: 'public-s1',
      capability: 'fast',
      value: true,
    });
    await api.saveModelProviderKey({
      profile: null,
      provider: 'anthropic',
      apiKey: 'provider-secret',
    });
    await api.disconnectModelProvider({ profile: null, provider: 'anthropic' });
    await api.startModelProviderAuth({ profile: null, provider: 'anthropic' });
    await api.getModelProviderAuthStatus({
      profile: null,
      provider: 'anthropic',
      attemptId: 'attempt-1',
    });
    await api.completeModelProviderAuth({
      profile: null,
      provider: 'anthropic',
      attemptId: 'attempt-1',
      authorizationCode: 'authorization-secret',
    });
    await api.cancelModelProviderAuth({
      profile: null,
      provider: 'anthropic',
      attemptId: 'attempt-1',
    });
    await api.testModelProvider({ profile: 'qa', provider: 'anthropic' });
    await api.testCustomModelProvider(customProvider);
    await api.upsertCustomModelProvider(customProvider);
    await api.preflightDeleteCustomModelProvider({ profile: null, provider: 'custom-provider' });
    await api.deleteCustomModelProvider({
      profile: null,
      provider: 'custom-provider',
      revision: 'rev-1',
      confirm: true,
    });
    await api.preflightCopyProfileModels({
      sourceProfile: null,
      targetProfile: 'qa',
      providers: ['anthropic'],
    });
    await api.copyProfileModels({
      sourceProfile: null,
      targetProfile: 'qa',
      providers: ['anthropic'],
    });
    await api.repairSessionModelIdentity({
      profile: null,
      sessionId: 'public-s1',
      provider: 'anthropic',
    });

    expect(invoke.mock.calls).toEqual([
      ['oria-engine:list-model-options', { profile: null, includeUnconfigured: true }],
      ['oria-engine:list-advanced-model-settings', { profile: 'qa' }],
      [
        'oria-engine:set-auxiliary-model',
        { profile: 'qa', task: 'vision', provider: null, model: null },
      ],
      [
        'oria-engine:set-model',
        {
          profile: 'qa',
          sessionId: 'public-s1',
          scope: 'once',
          provider: 'anthropic',
          model: 'claude-sonnet',
        },
      ],
      [
        'oria-engine:set-session-model-capability',
        {
          profile: 'qa',
          sessionId: 'public-s1',
          capability: 'fast',
          value: true,
        },
      ],
      [
        'oria-engine:save-model-provider-key',
        { profile: null, provider: 'anthropic', apiKey: 'provider-secret' },
      ],
      ['oria-engine:disconnect-model-provider', { profile: null, provider: 'anthropic' }],
      ['oria-engine:start-model-provider-auth', { profile: null, provider: 'anthropic' }],
      [
        'oria-engine:get-model-provider-auth-status',
        { profile: null, provider: 'anthropic', attemptId: 'attempt-1' },
      ],
      [
        'oria-engine:complete-model-provider-auth',
        {
          profile: null,
          provider: 'anthropic',
          attemptId: 'attempt-1',
          authorizationCode: 'authorization-secret',
        },
      ],
      [
        'oria-engine:cancel-model-provider-auth',
        { profile: null, provider: 'anthropic', attemptId: 'attempt-1' },
      ],
      ['oria-engine:test-model-provider', { profile: 'qa', provider: 'anthropic' }],
      ['oria-engine:test-custom-model-provider', customProvider],
      ['oria-engine:upsert-custom-model-provider', customProvider],
      [
        'oria-engine:preflight-delete-custom-model-provider',
        { profile: null, provider: 'custom-provider' },
      ],
      [
        'oria-engine:delete-custom-model-provider',
        { profile: null, provider: 'custom-provider', revision: 'rev-1', confirm: true },
      ],
      [
        'oria-engine:preflight-copy-profile-models',
        { sourceProfile: null, targetProfile: 'qa', providers: ['anthropic'] },
      ],
      [
        'oria-engine:copy-profile-models',
        { sourceProfile: null, targetProfile: 'qa', providers: ['anthropic'] },
      ],
      [
        'oria-engine:repair-session-model-identity',
        { profile: null, sessionId: 'public-s1', provider: 'anthropic' },
      ],
    ]);
    expect(api).not.toHaveProperty('getModelProviderKey');
    expect(api).not.toHaveProperty('requestModel');
    expect(api).not.toHaveProperty('setModelHeaders');
    expect(JSON.stringify(invoke.mock.results)).not.toContain('provider-secret');
    expect(JSON.stringify(invoke.mock.results)).not.toContain('authorization-secret');
  });

  it('exposes only the narrow profile handoff request surface', async () => {
    const invoke = vi.fn().mockResolvedValue(undefined);
    const api = createOriaCoreRuntimeApi({ invoke } as never);
    const attachmentId = `sha256:${'a'.repeat(64)}`;

    await api.prepareProfileHandoff({
      sourceSessionId: 'source-1',
      targetProfile: 'compliance',
      goal: 'Review claims',
      attachmentIds: [attachmentId],
    });
    await api.cancelProfileHandoff({ previewToken: 'handoff-1' });
    await api.commitProfileHandoff({ previewToken: 'handoff-1' });
    await api.listProfileHandoffWorkflows();
    await api.reconcileProfileHandoffs();
    await api.renameProfileHandoffWorkflow({ workflowId: 'workflow-1', title: 'Review' });
    await api.archiveProfileHandoffWorkflow({ workflowId: 'workflow-1', archived: true });
    await api.recordProfileHandoffTombstone({ sessionId: 'source-1' });

    expect(invoke.mock.calls).toEqual([
      [
        'oria-engine:prepare-profile-handoff',
        {
          sourceSessionId: 'source-1',
          targetProfile: 'compliance',
          goal: 'Review claims',
          attachmentIds: [attachmentId],
        },
      ],
      ['oria-engine:cancel-profile-handoff', { previewToken: 'handoff-1' }],
      ['oria-engine:commit-profile-handoff', { previewToken: 'handoff-1' }],
      ['oria-engine:list-profile-handoff-workflows', 'oria:recovery-reply:v1'],
      ['oria-engine:reconcile-profile-handoffs'],
      [
        'oria-engine:rename-profile-handoff-workflow',
        { workflowId: 'workflow-1', title: 'Review' },
      ],
      [
        'oria-engine:archive-profile-handoff-workflow',
        { workflowId: 'workflow-1', archived: true },
      ],
      ['oria-engine:record-profile-handoff-tombstone', { sessionId: 'source-1' }],
    ]);
    expect(api).not.toHaveProperty('setProfileHandoffTarget');
    expect(api).not.toHaveProperty('uploadProfileHandoffAttachment');
  });

  it('turn queue preload exposes all eight public operations without durable identity fields', async () => {
    const invoke = vi.fn().mockResolvedValue({ ok: true, value: validTurnQueueSnapshot });
    const api = createOriaCoreRuntimeApi({ invoke } as never);

    await api.listTurnQueue('s1');
    await api.enqueueTurn({
      sessionId: 's1',
      text: 'next',
      idempotencyKey: 'request-1',
      expectedRevision: 0,
    });
    await api.editQueuedTurn({
      sessionId: 's1',
      queueItemId: 'queue-1',
      text: 'edited',
      expectedRevision: 1,
    });
    await api.moveQueuedTurn({
      sessionId: 's1',
      queueItemId: 'queue-1',
      direction: 'up',
      expectedRevision: 2,
    });
    await api.removeQueuedTurn({ sessionId: 's1', queueItemId: 'queue-1', expectedRevision: 3 });
    await api.sendQueuedTurnNow({
      sessionId: 's1',
      queueItemId: 'queue-1',
      expectedRevision: 4,
    });
    await api.pauseTurnQueue({ sessionId: 's1', expectedRevision: 5 });
    await api.resumeTurnQueue({ sessionId: 's1', expectedRevision: 6 });

    expect(invoke.mock.calls).toEqual([
      ['oria-engine:list-turn-queue', { sessionId: 's1' }, 'oria:recovery-reply:v1'],
      [
        'oria-engine:enqueue-turn',
        {
          sessionId: 's1',
          text: 'next',
          idempotencyKey: 'request-1',
          expectedRevision: 0,
        },
      ],
      [
        'oria-engine:edit-queued-turn',
        { sessionId: 's1', queueItemId: 'queue-1', text: 'edited', expectedRevision: 1 },
      ],
      [
        'oria-engine:move-queued-turn',
        { sessionId: 's1', queueItemId: 'queue-1', direction: 'up', expectedRevision: 2 },
      ],
      [
        'oria-engine:remove-queued-turn',
        { sessionId: 's1', queueItemId: 'queue-1', expectedRevision: 3 },
      ],
      [
        'oria-engine:send-queued-turn-now',
        { sessionId: 's1', queueItemId: 'queue-1', expectedRevision: 4 },
      ],
      ['oria-engine:pause-turn-queue', { sessionId: 's1', expectedRevision: 5 }],
      ['oria-engine:resume-turn-queue', { sessionId: 's1', expectedRevision: 6 }],
    ]);
    for (const call of invoke.mock.calls) {
      expect(call[1]).not.toHaveProperty('profile');
      expect(call[1]).not.toHaveProperty('storedSessionId');
      expect(call[1]).not.toHaveProperty('dispatchToken');
    }
  });

  it('turn queue preload preserves exact success and conflict envelopes for all eight methods', async () => {
    const success = { ok: true, value: validTurnQueueSnapshot } as const;
    const conflict = {
      ok: false,
      error: {
        kind: 'turn_queue_revision_conflict',
        message: 'queue revision changed',
        queue: validTurnQueueSnapshot,
      },
    } as const;
    const invoke = vi.fn().mockResolvedValue(success);
    const api = createOriaCoreRuntimeApi({ invoke } as never);
    const invokeAll = () =>
      Promise.all([
        api.listTurnQueue('session-1'),
        api.enqueueTurn({
          sessionId: 'session-1',
          text: 'next',
          idempotencyKey: 'request-1',
          expectedRevision: 0,
        }),
        api.editQueuedTurn({
          sessionId: 'session-1',
          queueItemId: 'queue-1',
          text: 'edited',
          expectedRevision: 1,
        }),
        api.moveQueuedTurn({
          sessionId: 'session-1',
          queueItemId: 'queue-1',
          direction: 'up',
          expectedRevision: 2,
        }),
        api.removeQueuedTurn({
          sessionId: 'session-1',
          queueItemId: 'queue-1',
          expectedRevision: 3,
        }),
        api.sendQueuedTurnNow({
          sessionId: 'session-1',
          queueItemId: 'queue-1',
          expectedRevision: 4,
        }),
        api.pauseTurnQueue({ sessionId: 'session-1', expectedRevision: 5 }),
        api.resumeTurnQueue({ sessionId: 'session-1', expectedRevision: 6 }),
      ]);

    const successResults = await invokeAll();
    expect(successResults).toEqual(Array.from({ length: 8 }, () => success));
    invoke.mockResolvedValue(conflict);
    const conflictResults = await invokeAll();
    expect(conflictResults).toEqual(Array.from({ length: 8 }, () => conflict));
    expect(structuredClone(successResults)).toEqual(successResults);
    expect(structuredClone(conflictResults)).toEqual(conflictResults);
    expect(JSON.parse(JSON.stringify(successResults))).toEqual(successResults);
    expect(JSON.parse(JSON.stringify(conflictResults))).toEqual(conflictResults);
  });

  it('turn queue preload rejects malformed nested snapshots in both result branches', async () => {
    const item = validTurnQueueSnapshot.items[0];
    const { items: _missingItems, ...snapshotMissingItems } = validTurnQueueSnapshot;
    const malformedSnapshots: Array<[string, unknown]> = [
      ['null', null],
      ['array', []],
      ['empty object', {}],
      ['missing field', snapshotMissingItems],
      ['extra field', { ...validTurnQueueSnapshot, extra: true }],
      [
        'snake case',
        {
          profile: 'work',
          stored_session_id: 'stored-work',
          state: 'paused-by-stop',
          revision: 8,
          pause_reason: 'user-stopped',
          items: [],
        },
      ],
      ['invalid state', { ...validTurnQueueSnapshot, state: 'idle' }],
      ['negative revision', { ...validTurnQueueSnapshot, revision: -1 }],
      ['non-integer revision', { ...validTurnQueueSnapshot, revision: 1.5 }],
      ['wrong profile nullable', { ...validTurnQueueSnapshot, profile: 4 }],
      ['wrong pause nullable', { ...validTurnQueueSnapshot, pauseReason: false }],
      ['malformed item', { ...validTurnQueueSnapshot, items: [{}] }],
      ['extra item field', { ...validTurnQueueSnapshot, items: [{ ...item, extra: true }] }],
      [
        'snake-case item',
        {
          ...validTurnQueueSnapshot,
          items: [
            {
              queue_item_id: 'queue-1',
              position: 0,
              text: 'next',
              status: 'queued',
              dispatch_token: null,
              turn_id: null,
              created_at: 10,
              updated_at: 11,
            },
          ],
        },
      ],
      [
        'invalid item status',
        { ...validTurnQueueSnapshot, items: [{ ...item, status: 'waiting' }] },
      ],
      ['negative position', { ...validTurnQueueSnapshot, items: [{ ...item, position: -1 }] }],
      ['non-integer position', { ...validTurnQueueSnapshot, items: [{ ...item, position: 0.5 }] }],
      [
        'non-finite created timestamp',
        { ...validTurnQueueSnapshot, items: [{ ...item, createdAt: Number.NaN }] },
      ],
      [
        'non-finite updated timestamp',
        { ...validTurnQueueSnapshot, items: [{ ...item, updatedAt: Number.POSITIVE_INFINITY }] },
      ],
      [
        'wrong dispatch nullable',
        { ...validTurnQueueSnapshot, items: [{ ...item, dispatchToken: 3 }] },
      ],
      ['wrong turn nullable', { ...validTurnQueueSnapshot, items: [{ ...item, turnId: false }] }],
      ['array item', { ...validTurnQueueSnapshot, items: [[]] }],
    ];
    const invoke = vi.fn();
    const api = createOriaCoreRuntimeApi({ invoke } as never);

    for (const [name, snapshot] of malformedSnapshots) {
      invoke.mockResolvedValueOnce({ ok: true, value: snapshot });
      await expect(api.listTurnQueue('session-1'), `success: ${name}`).rejects.toThrow(
        /invalid turn queue IPC result/i
      );
      invoke.mockResolvedValueOnce({
        ok: false,
        error: {
          kind: 'turn_queue_revision_conflict',
          message: 'queue revision changed',
          queue: snapshot,
        },
      });
      await expect(api.listTurnQueue('session-1'), `conflict: ${name}`).rejects.toThrow(
        /invalid turn queue IPC result/i
      );
    }
  });

  it('turn queue preload rejects malformed and unknown top-level envelopes', async () => {
    const invoke = vi.fn();
    const api = createOriaCoreRuntimeApi({ invoke } as never);

    for (const malformed of [
      null,
      [],
      {},
      { ok: true },
      { ok: true, value: validTurnQueueSnapshot, extra: true },
      {
        ok: false,
        error: {
          kind: 'unknown_turn_queue_error',
          message: 'unknown',
          queue: validTurnQueueSnapshot,
        },
      },
      {
        ok: false,
        error: {
          kind: 'turn_queue_revision_conflict',
          message: 'queue revision changed',
          queue: validTurnQueueSnapshot,
          extra: true,
        },
      },
    ]) {
      invoke.mockResolvedValueOnce(malformed);
      await expect(
        api.pauseTurnQueue({ sessionId: 'session-1', expectedRevision: 8 })
      ).rejects.toThrow(/invalid turn queue IPC result/i);
    }
  });

  it('turn control preload preserves exact receipt values', async () => {
    const receipts = {
      'oria-engine:steer': { accepted: false, status: 'rejected', reason: 'not running' },
      'oria-engine:interrupt': { accepted: true, status: 'interrupted' },
    } as const;
    const invoke = vi.fn(async (channel: keyof typeof receipts) => receipts[channel]);
    const api = createOriaCoreRuntimeApi({ invoke } as never);

    await expect(api.steer({ sessionId: 's1', text: 'change course' })).resolves.toEqual(
      receipts['oria-engine:steer']
    );
    await expect(api.interrupt('s1')).resolves.toEqual(receipts['oria-engine:interrupt']);
  });

  it('forwards matching Hermes project API parameters through named channels', async () => {
    const invoke = vi
      .fn()
      .mockImplementation(async (channel: string) =>
        channel === 'oria-engine:open-project-folder'
          ? { ok: false, error: 'Folder application unavailable' }
          : undefined
      );
    const api = createOriaCoreRuntimeApi({ invoke } as never);
    const ref = { id: '/repo', path: '/repo', profile: null, isAuto: true };

    await api.listProjects();
    await api.listProfiles();
    await api.getProfileContext();
    await api.setActiveProfile({ profile: 'work' });
    await api.listProjects(null);
    await api.upsertProjectPath({ path: '/repo', profile: null, name: 'Repo' });
    await api.renameProject({ ...ref, name: 'Repo' });
    await api.removeProject(ref);
    await api.resolveProject(ref);
    await expect(api.openProjectFolder(ref)).resolves.toEqual({
      ok: false,
      error: 'Folder application unavailable',
    });

    expect(invoke.mock.calls).toEqual([
      ['oria-engine:list-projects', {}],
      ['oria-engine:list-profiles'],
      ['oria-engine:get-profile-context'],
      ['oria-engine:set-active-profile', { profile: 'work' }],
      ['oria-engine:list-projects', { profile: null }],
      ['oria-engine:upsert-project-path', { path: '/repo', profile: null, name: 'Repo' }],
      ['oria-engine:rename-project', { ...ref, name: 'Repo' }],
      ['oria-engine:remove-project', ref],
      ['oria-engine:resolve-project', ref],
      ['oria-engine:open-project-folder', ref],
    ]);
  });

  it('sends only a structured approval action through one preload method', async () => {
    const invoke = vi.fn().mockResolvedValue({ resolved: true });
    const api = createToolApi({ invoke } as never);

    await api.resolve('tool-call-1', 'allow-session');

    expect(invoke).toHaveBeenCalledWith('tool:approve', {
      toolCallId: 'tool-call-1',
      action: 'allow-session',
    });
    expect(api).not.toHaveProperty('approve');
    expect(api).not.toHaveProperty('reject');
  });

  it('sends canonical Run Mode and durable-grant operations through narrow channels', async () => {
    const invoke = vi.fn().mockResolvedValue(undefined);
    const api = createToolApi({ invoke } as never);

    await api.setRunMode('free');
    await api.getRunMode();
    await api.listPermissionGrants();
    await api.revokePermissionGrant('grant-1');

    expect(invoke.mock.calls).toEqual([
      ['tool:set-run-mode', 'free'],
      ['tool:get-run-mode'],
      ['tool:list-permission-grants'],
      ['tool:revoke-permission-grant', 'grant-1'],
    ]);
    expect(api).not.toHaveProperty('setPermissionPolicy');
  });
  it('sends Git operations as session-scoped object requests', async () => {
    const invoke = vi.fn().mockResolvedValue(undefined);
    const api = createGitPanelApi({ invoke } as never);
    const getSummary = api.getSummary as unknown as (request: {
      sessionId: string;
    }) => Promise<unknown>;
    const getStatus = api.getStatus as unknown as (request: {
      sessionId: string;
    }) => Promise<unknown>;
    const commit = api.commit as unknown as (request: {
      sessionId: string;
      message: string;
    }) => Promise<unknown>;

    await getSummary({ sessionId: 'task-1' });
    await getStatus({ sessionId: 'task-1' });
    await commit({ sessionId: 'task-1', message: 'Ship scoped IPC' });

    expect(invoke).toHaveBeenNthCalledWith(1, 'git-panel:get-summary', { sessionId: 'task-1' });
    expect(invoke).toHaveBeenNthCalledWith(2, 'git-panel:get-status', { sessionId: 'task-1' });
    expect(invoke).toHaveBeenNthCalledWith(3, 'git-panel:commit', {
      sessionId: 'task-1',
      message: 'Ship scoped IPC',
    });
  });

  it('surfaces scoped Git authorization failures instead of treating them as status data', async () => {
    const invoke = vi.fn().mockResolvedValue({
      ok: false,
      code: 'git_panel_access_denied',
      error: 'Unauthorized session access.',
    });
    const api = createGitPanelApi({ invoke } as never);

    await expect(api.getStatus({ sessionId: 'foreign-task' })).rejects.toThrow(
      'Unauthorized session access.'
    );
  });

  it('sends change and checkpoint operations without renderer workspace paths', async () => {
    const invoke = vi.fn().mockResolvedValue(undefined);
    const api = createChangeTrackerApi({ invoke } as never);
    const getFileDiff = api.getFileDiff as unknown as (request: {
      sessionId: string;
      filePath: string;
    }) => Promise<unknown>;
    const restoreCheckpoint = api.restoreCheckpoint as unknown as (request: {
      sessionId: string;
      id: string;
      deleteAdded?: boolean;
    }) => Promise<unknown>;

    await getFileDiff({ sessionId: 'task-1', filePath: 'src/app.ts' });
    await restoreCheckpoint({ sessionId: 'task-1', id: 'cp-1', deleteAdded: true });

    expect(invoke).toHaveBeenNthCalledWith(1, 'change-tracker:file-diff', {
      sessionId: 'task-1',
      filePath: 'src/app.ts',
    });
    expect(invoke).toHaveBeenNthCalledWith(2, 'checkpoint:restore', {
      sessionId: 'task-1',
      id: 'cp-1',
      deleteAdded: true,
    });
  });

  it('surfaces scoped change-tracker authorization failures instead of returning empty data', async () => {
    const invoke = vi.fn().mockResolvedValue({
      ok: false,
      code: 'change_tracker_access_denied',
      error: 'Unauthorized session access.',
    });
    const api = createChangeTrackerApi({ invoke } as never);

    await expect(api.listCheckpoints({ sessionId: 'foreign-task' })).rejects.toThrow(
      'Unauthorized session access.'
    );
  });
});

// ---------------------------------------------------------------------------
// Helpers: parse source files to extract actual channel usage
// ---------------------------------------------------------------------------

const ROOT = path.resolve(__dirname, '../..');
const ELECTRON_DIR = path.join(ROOT, 'electron');
const PRELOAD_DIR = path.join(ELECTRON_DIR, 'preload-api');

function walk(dir: string, ext = /\.ts$/): string[] {
  const files: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...walk(full, ext));
    } else if (ext.test(entry.name)) {
      files.push(full);
    }
  }
  return files;
}

function read(filePath: string): string {
  return fs.readFileSync(filePath, 'utf8');
}

function readPreloadSurfaceText(): string {
  const preloadText = walk(PRELOAD_DIR).map(read).join('\n');
  const quickPath = path.join(ELECTRON_DIR, 'quick-preload.ts');
  return fs.existsSync(quickPath) ? `${preloadText}\n${read(quickPath)}` : preloadText;
}

/** Collect all string-literal channel names used with `ipcRenderer.invoke()` */
function collectPreloadInvokeChannels(): Set<string> {
  const channels = new Set<string>();
  const collect = (text: string) => {
    // Accept formatting where the method call starts on the next line.
    for (const match of text.matchAll(
      /ipcRenderer\s*\.\s*invoke\(\s*(?:ch\s*\(\s*)?'([^']+)'\s*\)?|ipcRenderer\s*\.\s*invoke\(\s*(?:ch\s*\(\s*)?"([^"]+)"\s*\)?/g
    )) {
      channels.add(match[1] ?? match[2]);
    }
    // Channels referenced through a const object member, e.g. HYGIENE_CHANNELS.summary.
    for (const match of text.matchAll(
      /ipcRenderer\s*\.\s*invoke\(\s*([A-Z][A-Z0-9_]*)\.([A-Za-z0-9_]+)/g
    )) {
      const [, objectName, property] = match;
      const definition = new RegExp(
        `${objectName}\\s*=\\s*\\{[\\s\\S]*?\\b${property}\\s*:\\s*['"]([^'"]+)['"]`
      ).exec(text);
      if (definition) channels.add(definition[1]);
    }
    // Preload modules may centralize failure unwrapping in a forwarding helper.
    for (const match of text.matchAll(
      /invokeAutomation(?:<[^>]*>)?\(\s*ipcRenderer\s*,\s*(?:ch\s*\(\s*)?'([^']+)'\s*\)?|invokeAutomation(?:<[^>]*>)?\(\s*ipcRenderer\s*,\s*(?:ch\s*\(\s*)?"([^"]+)"\s*\)?/g
    )) {
      channels.add(match[1] ?? match[2]);
    }
    // Some modules wrap invoke in a timeout helper.
    for (const match of text.matchAll(
      /invokeWithTimeout\(\s*ipcRenderer\s*,\s*(?:ch\s*\(\s*)?'([^']+)'\s*\)?|invokeWithTimeout\(\s*ipcRenderer\s*,\s*(?:ch\s*\(\s*)?"([^"]+)"\s*\)?/g
    )) {
      channels.add(match[1] ?? match[2]);
    }
  };

  for (const filePath of walk(PRELOAD_DIR)) {
    const text = read(filePath);
    collect(text);
  }
  // Also include the quick-preload file if it exists
  const quickPath = path.join(ELECTRON_DIR, 'quick-preload.ts');
  if (fs.existsSync(quickPath)) {
    collect(read(quickPath));
  }
  return channels;
}

/** Collect all string-literal channel names used with `ipcRenderer.send()` */
function collectPreloadSendChannels(): Set<string> {
  const channels = new Set<string>();
  for (const filePath of walk(PRELOAD_DIR)) {
    const text = read(filePath);
    for (const match of text.matchAll(
      /ipcRenderer\.send\(\s*(?:ch\s*\(\s*)?'([^']+)'\s*\)?|ipcRenderer\.send\(\s*(?:ch\s*\(\s*)?"([^"]+)"\s*\)?/g
    )) {
      channels.add(match[1] ?? match[2]);
    }
  }
  return channels;
}

/** Collect all channel names used in `onIpcEvent()` helper calls */
function collectPreloadOnChannels(): Set<string> {
  const channels = new Set<string>();
  for (const filePath of walk(PRELOAD_DIR)) {
    const text = read(filePath);
    // onIpcEvent<T>(ipcRenderer, 'channel', ...)
    for (const match of text.matchAll(
      /onIpcEvent(?:<[^>]*>)?\(\s*ipcRenderer\s*,\s*'([^']+)'|onIpcEvent(?:<[^>]*>)?\(\s*ipcRenderer\s*,\s*"([^"]+)"/g
    )) {
      channels.add(match[1] ?? match[2]);
    }
    // ipcRenderer.on('channel', ...)
    for (const match of text.matchAll(
      /ipcRenderer\.on\(\s*'([^']+)'|ipcRenderer\.on\(\s*"([^"]+)"/g
    )) {
      // Exclude 'onIpcEvent' pattern — just the direct on() calls
      channels.add(match[1] ?? match[2]);
    }
  }
  return channels;
}

/** Collect all string-literal channel names used with `ipcMain.handle()` */
function collectMainHandleChannels(): Set<string> {
  const channels = new Set<string>();
  for (const filePath of walk(ELECTRON_DIR)) {
    const text = read(filePath);
    for (const match of text.matchAll(
      /ipcMain\.handle\(\s*(?:ch\s*\(\s*)?'([^']+)'|ipcMain\.handle\(\s*(?:ch\s*\(\s*)?"([^"]+)"/g
    )) {
      channels.add(match[1] ?? match[2]);
    }
    // Security-sensitive modules register through a schema/authentication wrapper
    // whose implementation delegates to ipcMain.handle().
    for (const match of text.matchAll(
      /registerAuthorized\(\s*'([^']+)'|registerAuthorized\(\s*"([^"]+)"/g
    )) {
      channels.add(match[1] ?? match[2]);
    }
  }
  return channels;
}

/** Collect all string-literal channel names used with `ipcMain.on()` */
function collectMainOnChannels(): Set<string> {
  const channels = new Set<string>();
  for (const filePath of walk(ELECTRON_DIR)) {
    const text = read(filePath);
    for (const match of text.matchAll(/ipcMain\.on\(\s*'([^']+)'|ipcMain\.on\(\s*"([^"]+)"/g)) {
      channels.add(match[1] ?? match[2]);
    }
  }
  return channels;
}

/**
 * Collect channel names referenced via CONSTANT variables in main-process files.
 * Many handler files declare `const CHANNEL_FOO = 'namespace:action'` and then
 * use `ipcMain.handle(CHANNEL_FOO, ...)`.  We resolve those by building a map
 * from the file's constant declarations.
 */
function collectMainHandleChannelsWithConstants(): Set<string> {
  const channels = new Set<string>();
  for (const filePath of walk(ELECTRON_DIR)) {
    const text = read(filePath);
    // Build constant map for this file
    const constants = new Map<string, string>();
    for (const match of text.matchAll(
      /const\s+([A-Z][A-Z0-9_]*)\s*=\s*'([^']+)'|const\s+([A-Z][A-Z0-9_]*)\s*=\s*"([^"]+)"/g
    )) {
      const name = match[1] ?? match[3];
      const value = match[2] ?? match[4];
      constants.set(name, value);
    }
    // Match ipcMain.handle(CHANNEL_FOO, ...) where CHANNEL_FOO is a constant
    for (const match of text.matchAll(/ipcMain\.handle\(\s*([A-Z][A-Z0-9_]*)/g)) {
      const constantName = match[1];
      const resolved = constants.get(constantName);
      if (resolved) {
        channels.add(resolved);
      }
    }
    for (const match of text.matchAll(
      /ipcMain\.handle\(\s*(?:ORIA_CORE_RUNTIME_CHANNELS|INITIALIZATION_CHANNELS)\.([A-Za-z0-9_]+)/g
    )) {
      const property = match[1];
      const definition = new RegExp(`${property}:\\s*['"]([^'"]+)['"]`).exec(text);
      if (definition) {
        channels.add(definition[1]);
      }
    }
  }
  return channels;
}

/** Collect channel names sent from main→renderer via webContents.send() or helper wrappers */
function collectMainSendChannels(): Set<string> {
  const channels = new Set<string>();
  for (const filePath of walk(ELECTRON_DIR)) {
    const text = read(filePath);
    // Pattern 1: .send('channel') — direct webContents.send / ipcRenderer.on counterpart
    for (const match of text.matchAll(/\.send\(\s*'([^']+)'|\.send\(\s*"([^"]+)"/g)) {
      const ch = match[1] ?? match[2];
      // Filter out CDP/devtools channels that aren't ours
      if (ch.includes(':') || ch === 'toggle:quick-window') {
        channels.add(ch);
      }
    }
    // Pattern 2: sendToRenderer('channel') — agent bridge and similar wrappers
    for (const match of text.matchAll(
      /sendToRenderer\(\s*'([^']+)'|sendToRenderer\(\s*"([^"]+)"/g
    )) {
      channels.add(match[1] ?? match[2]);
    }
    // Pattern 3: emitToRenderer('channel') — command executor wrapper
    for (const match of text.matchAll(
      /emitToRenderer\(\s*'([^']+)'|emitToRenderer\(\s*"([^"]+)"/g
    )) {
      channels.add(match[1] ?? match[2]);
    }
    // Pattern 4: sendToSession(sessionId, 'channel') — owner-scoped registry delivery
    for (const match of text.matchAll(
      /sendToSession(?:\?\.)?\(\s*[^,]+,\s*'([^']+)'|sendToSession(?:\?\.)?\(\s*[^,]+,\s*"([^"]+)"/g
    )) {
      channels.add(match[1] ?? match[2]);
    }
    // Pattern 5: sendToCompanionWindows(ch('channel')) — companion fan-out wrapper
    for (const match of text.matchAll(
      /sendToCompanionWindows\(\s*ch\(\s*'([^']+)'\s*\)|sendToCompanionWindows\(\s*ch\(\s*"([^"]+)"\s*\)/g
    )) {
      channels.add(match[1] ?? match[2]);
    }
  }
  return channels;
}

/** Count positional args after the channel string in a preload invoke call */
function countPreloadInvokeParams(text: string, channel: string): number | null {
  // Build a regex that matches  ipcRenderer.invoke('channel', ...args)
  // We need to count comma-separated arguments after the channel string
  const escaped = channel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(
    `ipcRenderer\\.invoke\\(\\s*['"\`]${escaped}['"\`]\\s*(?:,\\s*([^)]+))?\\s*\\)`,
    'g'
  );
  let maxCount = 0;
  let found = false;
  for (const match of text.matchAll(re)) {
    found = true;
    const args = match[1];
    if (!args || args.trim() === '') {
      maxCount = Math.max(maxCount, 0);
    } else {
      // Count top-level commas (not inside objects/arrays)
      let depth = 0;
      let commaCount = 0;
      for (const ch of args) {
        if (ch === '(' || ch === '{' || ch === '[' || ch === '<') depth++;
        if (ch === ')' || ch === '}' || ch === ']' || ch === '>') depth--;
        if (ch === ',' && depth === 0) commaCount++;
      }
      maxCount = Math.max(maxCount, commaCount + 1);
    }
  }
  return found ? maxCount : null;
}

// ===========================================================================
// Test suites
// ===========================================================================

describe('Preload API ↔ IPC Contract', () => {
  // ─── 1. Channel name registry completeness ───────────────────────────

  describe('ipc-channels.ts registry', () => {
    it('contains every invoke channel actually used in preload API', () => {
      const preloadInvoke = collectPreloadInvokeChannels();
      const registered = new Set(Object.keys(INVOKE_CHANNELS));
      registered.add(PING); // 'ping' is special

      const missing = [...preloadInvoke].filter((ch) => !registered.has(ch));
      expect(
        missing,
        `Invoke channels used in preload but missing from registry: ${missing.join(', ')}`
      ).toEqual([]);
    });

    it('contains every send channel actually used in preload API', () => {
      const preloadSend = collectPreloadSendChannels();
      const registered = new Set(Object.keys(SEND_CHANNELS));

      const missing = [...preloadSend].filter((ch) => !registered.has(ch));
      expect(
        missing,
        `Send channels used in preload but missing from registry: ${missing.join(', ')}`
      ).toEqual([]);
    });

    it('contains every on/event channel actually used in preload API', () => {
      const preloadOn = collectPreloadOnChannels();
      const registered = new Set(Object.keys(ON_CHANNELS));

      const missing = [...preloadOn].filter((ch) => !registered.has(ch));
      expect(
        missing,
        `Event channels used in preload but missing from registry: ${missing.join(', ')}`
      ).toEqual([]);
    });
  });

  describe('external adviser progressive disclosure', () => {
    it('does not expose dogfood metrics or second-opinion actions through preload IPC', () => {
      const channelNames = getAllChannelNames();
      const forbiddenChannels = channelNames.filter((channel) =>
        /dogfood|second-opinion|get-adviser-dogfood|record-adviser-dogfood/i.test(channel)
      );

      expect(forbiddenChannels).toEqual([]);
      expect(readPreloadSurfaceText()).not.toMatch(
        /dogfood|getAdviserDogfood|recordAdviserDogfood|getSecondOpinion|secondOpinion/i
      );
    });
  });

  describe('connector public surface', () => {
    it('registers only the explicit snapshot, consent, and configuration channels', () => {
      const connectorPreload = read(path.join(PRELOAD_DIR, 'connectors.ts'));
      const connectorChannels = getAllChannelNames()
        .filter((channel) => channel.startsWith('connector:'))
        .sort();

      expect(connectorChannels).toEqual([
        'connector:check-codex-apps',
        'connector:discover-local-sources',
        'connector:get-disabled-tools',
        'connector:get-hook-audit',
        'connector:get-snapshot',
        'connector:grant-hook-consent',
        'connector:load-registry-sources',
        'connector:preview-install',
        'connector:revoke-hook-consent',
        'connector:set-disabled-tools',
        'connector:snapshot-changed',
      ]);
      expect(connectorPreload).toMatch(
        /ipcRenderer\.invoke\(\s*(?:ch\(\s*)?'connector:get-snapshot/
      );
      expect(connectorPreload).toMatch(
        /ipcRenderer\.invoke\(\s*(?:ch\(\s*)?'connector:grant-hook-consent/
      );
      expect(connectorPreload).toMatch(
        /ipcRenderer\.invoke\(\s*(?:ch\(\s*)?'connector:revoke-hook-consent/
      );
      expect(connectorPreload).toMatch(
        /ipcRenderer\.invoke\(\s*(?:ch\(\s*)?'connector:get-hook-audit/
      );
      expect(connectorPreload).toMatch(/ipcRenderer\.on\(\s*'connector:snapshot-changed/);
      expect(connectorPreload).not.toMatch(/command|credentialRef|accountId|transport|client/);
    });
  });

  // ─── 2. Every preload invoke channel has a main-process handler ──────

  describe('invoke channel coverage (preload → main)', () => {
    const preloadInvoke = collectPreloadInvokeChannels();
    const mainHandle = new Set([
      ...collectMainHandleChannels(),
      ...collectMainHandleChannelsWithConstants(),
    ]);
    // 'ping' is registered in app.ipc.ts
    mainHandle.add('ping');

    for (const channel of [...preloadInvoke].sort()) {
      it(`${channel} has ipcMain.handle() registration`, () => {
        expect(mainHandle.has(channel), `No ipcMain.handle() found for channel "${channel}"`).toBe(
          true
        );
      });
    }
  });

  // ─── 3. Every preload send channel has a main-process listener ──────

  describe('send channel coverage (preload → main, fire-and-forget)', () => {
    const preloadSend = collectPreloadSendChannels();
    const mainOn = collectMainOnChannels();

    for (const channel of [...preloadSend].sort()) {
      it(`${channel} has ipcMain.on() listener`, () => {
        expect(mainOn.has(channel), `No ipcMain.on() found for channel "${channel}"`).toBe(true);
      });
    }
  });

  // ─── 4. Every preload on/event channel has a main→renderer sender ──

  describe('event channel coverage (main → renderer)', () => {
    const preloadOn = collectPreloadOnChannels();
    const mainSend = collectMainSendChannels();

    for (const channel of [...preloadOn].sort()) {
      it(`${channel} has webContents.send() emitter`, () => {
        expect(
          mainSend.has(channel),
          `No webContents.send() found for event channel "${channel}"`
        ).toBe(true);
      });
    }
  });

  // ─── 5. No orphan handlers without preload callers ──────────────────

  describe('no orphan main-process handlers', () => {
    it('every ipcMain.handle() channel is used by some preload API', () => {
      const preloadInvoke = collectPreloadInvokeChannels();
      // Some handler channels are internal-only (not called from preload)
      // We list known internal-only channels that are acceptable.
      const internalOnlyChannels = new Set([
        // Internal-only handler channels (not exposed via preload API)
        'browser:set-visibility', // Used internally by browser module
        'git-panel:blame', // Internal git-panel
        'logger:clear', // Internal logger operations
        'logger:get-config', // Internal logger operations
        'logger:get-entries', // Internal logger operations
        'preset-agents:get', // Internal preset agent handlers
        'preset-agents:list', // Internal preset agent handlers
        'settings:provider:diagnose', // Registered internally (also from preload via diagnose-draft)
        'tool:get-capabilities-registry', // Internal tool registry
        'tool:execute-plugin', // Internal plugin execution
        'tool:get-capability-handle', // Internal capability handle
        'logger:set-config', // Internal logger config
        'my-channel', // Test-only channel
        'automations:set-enabled', // Registered but uses object form
        'automations:write-memory', // Registered internally
        'change-tracker:accept-all', // Change tracker internal
        'change-tracker:accept-file',
        'change-tracker:accept-hunk',
        'change-tracker:add-comment',
        'change-tracker:delete-comment',
        'change-tracker:file-diff',
        'change-tracker:list-comments',
        'change-tracker:open-file',
        'change-tracker:parse-hunks',
        'change-tracker:resolve-comment',
        'change-tracker:revert-all',
        'change-tracker:revert-file',
        'change-tracker:revert-hunk',
        'change-tracker:stage-file',
        'change-tracker:stage-state',
        'change-tracker:unstage-file',
        'checkpoint:create',
        'checkpoint:restore',
        'code-parser:parse-directory',
        'code-review:update-finding',
        'command-executor:execute',
        'command-executor:update-config',
        'context-engine:record-tool-digest',
        'filesystem:closeWorkspace', // Internal workspace lifecycle
        'database:create-message',
        'database:create-project',
        'database:create-session',
        'database:replace-run-events',
        'database:update-message-plan-steps',
        'database:update-session',
        'git-panel:create-branch',
        'git-panel:push',
        'git-panel:switch-branch',
        'git:add-worktree',
        'git:remove-worktree',
        'inbox:add',
        'logger:write-renderer-log',
        'mcp:call-tool',
        'mcp:cancel-oauth',
        'mcp:toggle-tool-auto-approve',
        'mcp:update-server',
        'notifications:show',
        'plugins:add-marketplace-source',
        'plugins:install-local-package',
        'plugins:set-enabled',
        'proposal-ledger:apply',
        'proposal-ledger:decide',
        'provider-registry:chat-completion',
        'provider-registry:resolve',
        'sandbox:docker-run',
        'sandbox:set-config',
        'sandbox:validate-file-path',
        'session-store:export',
        'session-store:update-message',
        'settings:provider:set',
        'skill:install-from-local-path',
        'terminal:rename',
        'tool:classify-risk',
        'usage-tracker:get-records',
        'usage-tracker:get-summary',
        'usage-tracker:get-total-cost',
      ]);

      const mainHandle = new Set([
        ...collectMainHandleChannels(),
        ...collectMainHandleChannelsWithConstants(),
      ]);

      const orphans = [...mainHandle].filter(
        (ch) => !preloadInvoke.has(ch) && !internalOnlyChannels.has(ch)
      );
      // If orphans remain, they need to either be added to the preload API
      // or added to the internalOnlyChannels allowlist above.
      expect(
        orphans,
        `Handler channels without preload callers (add to internalOnlyChannels if internal): ${orphans.join(', ')}`
      ).toEqual([]);
    });
  });

  // ─── 6. Parameter count consistency ──────────────────────────────────

  describe('parameter count consistency', () => {
    const preloadDir = PRELOAD_DIR;
    const allPreloadText = walk(preloadDir).map(read).join('\n');

    // Also include quick-preload
    const quickPath = path.join(ELECTRON_DIR, 'quick-preload.ts');
    const combinedText = fs.existsSync(quickPath)
      ? allPreloadText + '\n' + read(quickPath)
      : allPreloadText;

    for (const [channel, meta] of Object.entries(INVOKE_CHANNELS)) {
      const expectedCount = meta.preloadParamCount;
      it(`${channel}: preload passes ${expectedCount} param(s)`, () => {
        const actualCount = countPreloadInvokeParams(combinedText, channel);
        // null means we couldn't parse it (e.g. multi-line call) — skip
        if (actualCount === null) return;
        expect(actualCount).toBe(expectedCount);
      });
    }
  });

  // ─── 7. Channel naming conventions ──────────────────────────────────

  describe('channel naming conventions', () => {
    it('all invoke channels use namespace:action format', () => {
      for (const channel of Object.keys(INVOKE_CHANNELS)) {
        expect(
          channel.includes(':') || channel === 'ping',
          `Channel "${channel}" doesn't follow namespace:action format`
        ).toBe(true);
      }
    });

    it('all send channels use namespace:action format', () => {
      for (const channel of Object.keys(SEND_CHANNELS)) {
        expect(
          channel.includes(':'),
          `Channel "${channel}" doesn't follow namespace:action format`
        ).toBe(true);
      }
    });

    it('all on channels use namespace:action format', () => {
      for (const channel of Object.keys(ON_CHANNELS)) {
        expect(
          channel.includes(':'),
          `Channel "${channel}" doesn't follow namespace:action format`
        ).toBe(true);
      }
    });

    it('no duplicate channel names across all registries', () => {
      const allNames = getAllChannelNames();
      const unique = new Set(allNames);
      expect(allNames.length).toBe(unique.size);
    });
  });

  // ─── 8. Registry coverage completeness ─────────────────────────────

  describe('registry coverage completeness', () => {
    it('no invoke channels in the registry are missing from preload API', () => {
      const preloadInvoke = collectPreloadInvokeChannels();
      preloadInvoke.add('ping'); // ping is in core.ts

      const registered = new Set(Object.keys(INVOKE_CHANNELS));
      const missing = [...registered].filter((ch) => !preloadInvoke.has(ch));

      // These are channels in the registry but not directly found in
      // preload invoke calls — this can happen if the registry was
      // overzealous. We allow known internal-only additions.
      expect(missing.length, `Registry channels not found in preload: ${missing.join(', ')}`).toBe(
        0
      );
    });
  });
});

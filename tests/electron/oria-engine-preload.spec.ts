import { expect, test } from '@playwright/test';

import { launchElectronApp } from './electron-launch';

test('exposes only the fixed Oria Core renderer surface', async () => {
  const launched = await launchElectronApp({
    env: { NEW_CC_RUNTIME_AUTHORITY: 'oriaCore' },
  });
  try {
    const sandboxCredentialKeys = await launched.page.evaluate(() =>
      Object.keys(window.electronAPI.sandbox ?? {})
        .filter((key) => /^companionScreen.*Credential$/.test(key))
        .sort()
    );
    expect(sandboxCredentialKeys).toEqual([
      'companionScreenClearCredential',
      'companionScreenSaveCredential',
    ]);
    const keys = await launched.page.evaluate(() =>
      Object.keys(window.electronAPI.oriaCore).sort()
    );
    expect(keys).toEqual([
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
    expect(
      await launched.page.evaluate(() => window.electronAPI.oriaCore.getIpcProtocol!())
    ).toEqual({
      version: 1,
      capabilities: {
        nullableSessionListProfile: true,
        promptReceipt: true,
        resolveUnknownPrompt: true,
      },
    });
    for (const forbidden of ['request', 'spawn', 'setExecutable', 'setEnvironment', 'setRoot']) {
      expect(keys).not.toContain(forbidden);
    }
  } finally {
    await launched.cleanup();
  }
});

test('preserves turn queue results across contextBridge and fails closed on malformed replies', async () => {
  const launched = await launchElectronApp({
    env: { NEW_CC_RUNTIME_AUTHORITY: 'oriaCore' },
  });
  const channels = [
    'oria-engine:list-turn-queue',
    'oria-engine:enqueue-turn',
    'oria-engine:edit-queued-turn',
    'oria-engine:move-queued-turn',
    'oria-engine:remove-queued-turn',
    'oria-engine:send-queued-turn-now',
    'oria-engine:pause-turn-queue',
    'oria-engine:resume-turn-queue',
  ];
  const queue = {
    profile: 'work',
    storedSessionId: 'stored-work',
    state: 'paused-by-stop',
    revision: 8,
    pauseReason: 'user-stopped',
    items: [
      {
        queueItemId: 'queue-1',
        position: 0,
        text: 'next',
        status: 'queued',
        dispatchToken: null,
        turnId: null,
        createdAt: 10,
        updatedAt: 11,
      },
    ],
  } as const;
  const setReply = async (reply: unknown) => {
    await launched.app.evaluate(
      ({ ipcMain }, input) => {
        const scope = globalThis as typeof globalThis & {
          __oriaCoreTurnQueueCalls?: Array<{ channel: string; input: unknown }>;
        };
        scope.__oriaCoreTurnQueueCalls = [];
        for (const channel of input.channels) {
          ipcMain.removeHandler(channel);
          ipcMain.handle(channel, (_event, value) => {
            scope.__oriaCoreTurnQueueCalls?.push({ channel, input: value });
            return input.reply;
          });
        }
      },
      { channels, reply }
    );
  };
  const invokeAll = () =>
    launched.page.evaluate(async () => {
      const api = window.electronAPI.oriaCore;
      return [
        await api.listTurnQueue('context-bridge-session'),
        await api.enqueueTurn({
          sessionId: 'context-bridge-session',
          text: 'next',
          idempotencyKey: 'request-1',
          expectedRevision: 0,
        }),
        await api.editQueuedTurn({
          sessionId: 'context-bridge-session',
          queueItemId: 'queue-1',
          text: 'edited',
          expectedRevision: 1,
        }),
        await api.moveQueuedTurn({
          sessionId: 'context-bridge-session',
          queueItemId: 'queue-1',
          direction: 'up',
          expectedRevision: 2,
        }),
        await api.removeQueuedTurn({
          sessionId: 'context-bridge-session',
          queueItemId: 'queue-1',
          expectedRevision: 3,
        }),
        await api.sendQueuedTurnNow({
          sessionId: 'context-bridge-session',
          queueItemId: 'queue-1',
          expectedRevision: 4,
        }),
        await api.pauseTurnQueue({
          sessionId: 'context-bridge-session',
          expectedRevision: 5,
        }),
        await api.resumeTurnQueue({
          sessionId: 'context-bridge-session',
          expectedRevision: 6,
        }),
      ];
    });
  const readCalls = () =>
    launched.app.evaluate(() => {
      const scope = globalThis as typeof globalThis & {
        __oriaCoreTurnQueueCalls?: Array<{ channel: string; input: unknown }>;
      };
      return scope.__oriaCoreTurnQueueCalls ?? [];
    });
  const expectedCalls = [
    {
      channel: 'oria-engine:list-turn-queue',
      input: { sessionId: 'context-bridge-session' },
    },
    {
      channel: 'oria-engine:enqueue-turn',
      input: {
        sessionId: 'context-bridge-session',
        text: 'next',
        idempotencyKey: 'request-1',
        expectedRevision: 0,
      },
    },
    {
      channel: 'oria-engine:edit-queued-turn',
      input: {
        sessionId: 'context-bridge-session',
        queueItemId: 'queue-1',
        text: 'edited',
        expectedRevision: 1,
      },
    },
    {
      channel: 'oria-engine:move-queued-turn',
      input: {
        sessionId: 'context-bridge-session',
        queueItemId: 'queue-1',
        direction: 'up',
        expectedRevision: 2,
      },
    },
    {
      channel: 'oria-engine:remove-queued-turn',
      input: {
        sessionId: 'context-bridge-session',
        queueItemId: 'queue-1',
        expectedRevision: 3,
      },
    },
    {
      channel: 'oria-engine:send-queued-turn-now',
      input: {
        sessionId: 'context-bridge-session',
        queueItemId: 'queue-1',
        expectedRevision: 4,
      },
    },
    {
      channel: 'oria-engine:pause-turn-queue',
      input: { sessionId: 'context-bridge-session', expectedRevision: 5 },
    },
    {
      channel: 'oria-engine:resume-turn-queue',
      input: { sessionId: 'context-bridge-session', expectedRevision: 6 },
    },
  ];

  try {
    const success = { ok: true, value: queue } as const;
    await setReply(success);
    expect(await invokeAll()).toEqual(Array.from({ length: 8 }, () => success));
    expect(await readCalls()).toEqual(expectedCalls);

    const conflict = {
      ok: false,
      error: {
        kind: 'turn_queue_revision_conflict',
        message: 'queue revision changed',
        queue,
      },
    } as const;
    await setReply(conflict);
    expect(await invokeAll()).toEqual(Array.from({ length: 8 }, () => conflict));
    expect(await readCalls()).toEqual(expectedCalls);

    for (const malformed of [
      { ok: true, value: {} },
      {
        ok: false,
        error: {
          kind: 'turn_queue_revision_conflict',
          message: 'queue revision changed',
          queue: {},
        },
      },
      null,
      {
        ok: false,
        error: { kind: 'unknown_turn_queue_error', message: 'unknown', queue },
      },
    ]) {
      await setReply(malformed);
      const message = await launched.page.evaluate(async () => {
        try {
          await window.electronAPI.oriaCore.listTurnQueue('context-bridge-session');
          return 'unexpected success';
        } catch (error) {
          return error instanceof Error ? error.message : String(error);
        }
      });
      expect(message).toMatch(/invalid turn queue IPC result/i);
    }
  } finally {
    await launched.cleanup();
  }
});

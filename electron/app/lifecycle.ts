import { hasOriaEnvFlag } from '../shared/oria-env';
import { OriaCoreShutdownError } from '../modules/oria-engine/shutdown-error';
import { stopAppProtocolInvalidations } from '../shared/app-protocol-signals';
import { sessionStore } from '../modules/session-store/service';
import { closeLocalBrowserPreviewServer } from '../modules/oria-engine/local-preview-server';
import {
  runStartupCredentialMigration,
  type StartupCredentialMigrationResult,
} from './startup-credential-migration';
import { getOriaCoreInitializationApi } from './agent-runtime-composition';
import { registerOriaCoreInitializationIpc } from '../modules/oria-engine/initialization-ipc';
import type { OriaCoreInitializationApi } from '../shared/oria-initialization';
import { configureRsiAuxiliaryModelSync } from '../modules/rsi/ipc';
import {
  app,
  autoUpdater,
  Menu,
  nativeImage,
  powerMonitor,
  powerSaveBlocker,
  session,
  Tray,
} from 'electron';
import { createOriaDockMenu, createOriaTray, type OriaTrayHandle } from './tray';
import {
  getMacOSPermissionStatus,
  getOpenAtLoginStatus,
  requestMacOSPermission,
  setOpenAtLoginEnabled,
} from './macos-permissions';
import { join } from 'node:path';
import { showNotification, showNotificationWithClick } from '../ipc/notifications.ipc';
import { installCSPHeaders } from '../shared/csp';
import {
  registerQuickWindowShortcut,
  unregisterQuickWindowShortcut,
} from '../modules/quick-window';
import {
  cancelCompanionTransitions,
  getCompanionWindow,
  hideCompanionWindow,
  interceptMainWindowClose,
  onMainWindowVisible,
  registerCompanionWindowIpc,
  restoreMainWindowFromCompanion,
  showCompanionFromMainWindowClose,
  toggleCompanionQuickPanel,
  toggleCompanionWindow,
  unregisterCompanionShortcuts,
  updateCompanionShortcut,
} from '../modules/companion-window';
import { destroyMotionOverlay } from '../modules/companion-window/flight';
import {
  onAutoDreamEnabledChanged,
  onCloseToCompanionChanged,
  onDesktopLanguageChanged,
} from '../modules/session-store/desktop-preferences';
import { ch } from '../shared/ipc-channels';
import { loggerService } from '../modules/logger/service';
import { createDreamGeneration, runDreamConsolidation } from '../modules/memory/dream';
import {
  selectDesktopCompanionBubble,
  startDesktopDreamScheduler,
  type DreamSchedulerSettings,
} from '../modules/memory/dream-scheduler';
import { getVaultConfig, listVaultNotes } from '../modules/memory/vault';
import { companionMissionBridge } from '../modules/companion-window/window';
import { autoUpdaterService } from '../modules/auto-updater';
import { browserRuntimeService } from '../modules/browser/service';
import { browserViewService } from '../modules/browser-view/service';
import { stopComputerUse } from '../modules/computer-use/service';
import { getDefaultManagedWorktreeService } from '../modules/worktree/default';
import type { OriaCoreSessionLifecycleHooks } from '../modules/oria-engine/service';
import { configureActiveProfilePluginSkills } from '../modules/oria-engine/service-profiles';
import { configureTrustedCuaRuntimeOwnership, mcpHostService } from '../modules/mcp';
import { configureMcpSettingsStorage, McpSettingsReadError } from '../modules/mcp/settings-store';
import {
  BuiltinPluginStateReadError,
  getActiveCuaMcpRuntimeOwnership,
  listBuiltinMcpCredentialRefs,
  migrateBuiltinMcpOwnershipCredentials,
  syncAllBuiltinMcpConfigs,
  updateVersionCoupledBuiltinPlugins,
} from '../modules/plugins/builtin-plugins';
import { terminalService } from '../modules/terminal';
import { companionScreenManager } from '../modules/sandbox/companion-screen';
import { closeComputerWindow } from '../modules/sandbox/computer-window';
import { sharedDesktopSandbox } from '../modules/sandbox/desktop-sandbox';
import {
  startAutomationScheduler,
  stopAutomationScheduler,
  startAutomationTriggers,
  stopAutomationTriggers,
} from '../modules/automations/service';
import { stopAppServer } from '../modules/app-server/service';
import {
  beginConnectorStartup,
  stopConnectorMutations,
} from '../modules/plugins/connector-startup';
import { createMainWindow, getMainWindow } from './main-window';
import type { OpenSettingsNavigation, ShellModeNavigation } from '../preload-api/notifications';
import { restoreWindowChromeState } from '../modules/window-chrome/ipc';
import { initSentryMain } from '../services/sentry';
import { preloadShellEnvironment } from '../modules/shell-env/service';
import { buildApplicationMenu } from '../modules/native-menu/service';
import { configureToolBuilderPorts } from './tool-builder-composition';
import {
  configureAgentRuntimePorts,
  configureRunModeWorkspacePort,
  createOriaCoreRuntimeComposition,
} from './agent-runtime-composition';
import {
  createInvalidOriaCoreRuntimeService,
  reapOriaCoreSidecarPids,
  registerOriaCoreRuntimeIpc,
  type GatedOriaCoreRuntimeService,
} from '../modules/oria-engine';
import type { RuntimeAuthority } from '../shared/runtime-authority';
import { BRAND } from '../shared/brand';
import {
  configureConnectorBroker,
  configureConnectorPersistence,
  connectorToolRegistration,
  recoverConfiguredConnectorTransaction,
  shutdownConfiguredConnectorBroker,
} from '../modules/connectors';
import { pluginRegistryService } from '../modules/plugins';
import { resolveVerifiedConnectorOwner } from '../modules/plugins/plugin-registry';
import {
  syncRunModeFromExecutionPolicy,
  toolRegistryService,
} from '../modules/tool-registry/service';
import { getSecretVaultService } from '../modules/secret-vault';
import { windowRegistryService } from '../modules/window-registry';
import { agentBridgeService } from '../modules/agent-bridge/service';
import { mcpStaticCredentialStore } from '../modules/mcp/static-credential-store';
import { databaseService } from '../services/database';
import { closePreviewWatchers } from '../modules/preview-watch/ipc';
import { RoutedBotTaskExecutor } from '../modules/bot-task-runner/routing-adapter';
import { cliAgentBotService } from '../modules/cli-agent-bot';
import { commandExecutorService } from '../modules/command-executor';
import { configureCommandOutputRedaction } from '../modules/command-executor/service';
import { BotGoalStore, BotTaskLedgerService } from '../modules/bot-task-ledger';
import { createBotNameResolver } from '../modules/bot-task-ledger/bot-names';
import { BotTaskNotifier } from '../modules/bot-task-ledger/notifications';
import { resolveBotExecutionTarget } from '../modules/bot-task-ledger/execution-target';
import {
  AgentTaskProposalStore,
  createAgentTaskPort,
  setAgentTaskPort,
} from '../modules/bot-task-ledger/agent-tasks';
import { registerBotTaskViewingIpc } from '../modules/bot-task-ledger/notifications-ipc';
import { configureBotTaskLedgerIpc } from '../modules/bot-task-ledger/ipc';
import {
  BotTaskRunnerService,
  CliBotTaskExecutor,
  OriaCoreBotTaskExecutor,
  probeOriaCoreAdmission,
} from '../modules/bot-task-runner';

const WINDOWS_APP_USER_MODEL_ID = BRAND.appId;
const CUA_DRIVER_MCP_OWNERSHIP_CONFLICT_PREFIX = 'CUA Driver MCP ownership conflict:';
const SHUTDOWN_CLEANUP_TIMEOUT_MS = 5_000;
const GRACEFUL_QUIT_FALLBACK_MS = 1_000;

const runtimeUnavailableMessage = 'Oria Core runtime is unavailable.';
const runtimeUnavailable = async () => ({ ok: false, error: runtimeUnavailableMessage });
const unavailableInitializationApi: OriaCoreInitializationApi = {
  status: async () => ({
    initialized: false,
    busy: false,
    sourceAvailable: false,
    error: runtimeUnavailableMessage,
  }),
  initialize: runtimeUnavailable,
  startGateway: runtimeUnavailable,
  cancel: async () => ({ ok: true, cancelled: false }),
  setBackupPinned: async () => ({ ok: false, code: 'INVALID' }),
};

// Renderer-owned Dream settings are persisted as trusted extras on the same store.
type DesktopDreamSettings = DreamSchedulerSettings & {
  language?: string;
  companionDreamEnabled?: boolean;
};
const readDesktopDreamSettings = () =>
  sessionStore.getSettings() as ReturnType<typeof sessionStore.getSettings> & DesktopDreamSettings;

async function waitForShutdownCleanup(
  tasks: Array<{ name: string; run: () => void | Promise<void> }>,
  onTimeout?: () => void
): Promise<void> {
  const pending = new Set(tasks.map((task) => task.name));
  const cleanup = Promise.allSettled(
    tasks.map((task) =>
      Promise.resolve()
        .then(task.run)
        .finally(() => pending.delete(task.name))
    )
  );
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<boolean>((resolve) => {
    timeout = setTimeout(() => resolve(true), SHUTDOWN_CLEANUP_TIMEOUT_MS);
  });
  const exceededDeadline = await Promise.race([cleanup.then(() => false), timedOut]);
  if (timeout) clearTimeout(timeout);
  if (exceededDeadline) {
    console.error(
      `[Lifecycle] Shutdown cleanup exceeded ${SHUTDOWN_CLEANUP_TIMEOUT_MS}ms; continuing with pending resources: ${[...pending].join(', ')}`
    );
    onTimeout?.();
    // R13-D01 F3: a cleanup that ran out of budget may never have reached the
    // sidecar's stop(). Reap the PIDs this process spawned and recorded —
    // SIGTERM, then SIGKILL after a short grace — so the quit cannot reparent
    // a live `hermes serve`. Never by name or process group.
    await reapOriaCoreSidecarPids();
  }
}

function isCuaDriverMcpOwnershipConflict(error: unknown): error is Error {
  return (
    error instanceof Error && error.message.startsWith(CUA_DRIVER_MCP_OWNERSHIP_CONFLICT_PREFIX)
  );
}

export function bootstrapElectronApp(input: { runtimeAuthority?: RuntimeAuthority } = {}) {
  const bootStartedAt = performance.now();
  const bootMilestones = new Set<string>();
  const recordBootTiming = (milestone: string) => {
    if (bootMilestones.has(milestone)) return;
    bootMilestones.add(milestone);
    console.info(`[BootTiming] ${milestone} ${Math.round(performance.now() - bootStartedAt)}ms`);
  };
  const runtimeAuthority = input.runtimeAuthority ?? 'oriaCore';
  let shutdownState: 'idle' | 'cleaning' | 'quitting' | 'exiting' = 'idle';
  const quitWithWindow = () => {
    const settings = sessionStore.getSettings();
    return (
      settings?.closeToCompanion !== true && settings?.windowCloseBehavior === 'quit_with_window'
    );
  };
  let quitRequested = false;
  let composingRuntime: Promise<GatedOriaCoreRuntimeService> | undefined;
  let gracefulQuitFallback: ReturnType<typeof setTimeout> | undefined;
  let oriaCoreRuntimeService:
    | (GatedOriaCoreRuntimeService & { sessionLifecycleHooks?: OriaCoreSessionLifecycleHooks })
    | undefined;
  let unregisterOriaCoreInitializationIpc: (() => void) | undefined;
  let unregisterOriaCoreRuntimeIpc: (() => void) | undefined;
  let unconfigureRsiAuxiliaryModelSync: (() => void) | undefined;
  let unregisterBootRuntimeStatus: (() => void) | undefined;
  let runModeHydration: Promise<void> | null = null;
  let unregisterCompanionIpc: (() => void) | undefined;
  let unsubscribeCompanionPreference: (() => void) | undefined;
  let stopDreamScheduler: (() => void) | undefined;
  let botTaskRunnerService: BotTaskRunnerService | undefined;
  let unconfigureBotTaskLedgerIpc: (() => void) | undefined;
  const stopBootRuntimeObservation = () => {
    const unsubscribe = unregisterBootRuntimeStatus;
    unregisterBootRuntimeStatus = undefined;
    unsubscribe?.();
  };
  const observeGatewayReadiness = (status?: { state: string }) => {
    if (shutdownState !== 'idle' || status?.state !== 'ready') return;
    recordBootTiming('gateway-ready');
    const runtime = oriaCoreRuntimeService;
    if (!runtime) return;
    runModeHydration ??= (async () => {
      const { activeProfile } = await runtime.getProfileContext(0);
      if (shutdownState !== 'idle') return;
      const { values } = await runtime.getSafetyConfig(0, { profile: activeProfile });
      if (shutdownState === 'idle') {
        await syncRunModeFromExecutionPolicy(values.executionPolicy ?? 'balanced');
      }
      stopBootRuntimeObservation();
    })().catch((error) => {
      runModeHydration = null;
      if (shutdownState !== 'idle' && error instanceof OriaCoreShutdownError) return;
      console.warn('[Oria Core] Could not hydrate Electron Run Mode.');
    });
    return runModeHydration;
  };
  configureToolBuilderPorts();
  const workspaceCompat = configureRunModeWorkspacePort(runtimeAuthority);
  if (runtimeAuthority === 'oriaCore') {
    configureActiveProfilePluginSkills(async () => {
      await pluginRegistryService.list();
    });
  }
  configureCommandOutputRedaction(() => getSecretVaultService().createStreamRedactor());
  if (runtimeAuthority === 'legacy-dev') configureAgentRuntimePorts();
  initSentryMain();

  if (process.platform === 'win32') {
    app.setAppUserModelId(WINDOWS_APP_USER_MODEL_ID);
  }

  app
    .whenReady()
    .then(async () => {
      if (shutdownState !== 'idle') return;
      recordBootTiming('main-ready');
      void Promise.resolve()
        .then(() => getDefaultManagedWorktreeService().reconcile())
        .catch((error) => console.warn('[Worktree] Startup reconciliation failed:', error));
      let lastDreamCompletedAt = 0;
      const desktopLanguage = (): 'zh' | 'en' => {
        const stored = readDesktopDreamSettings()?.language;
        const language = stored === 'zh' || stored === 'en' ? stored : app.getLocale();
        return language.toLowerCase().startsWith('zh') ? 'zh' : 'en';
      };
      const dreamScheduler = startDesktopDreamScheduler({
        getEnabled: () => readDesktopDreamSettings()?.autoDreamEnabled !== false,
        getSystemIdleMs: () => powerMonitor.getSystemIdleTime() * 1000,
        getSettings: () => {
          const settings = readDesktopDreamSettings();
          return {
            dreamConsolidationMode: settings?.dreamConsolidationMode,
            dreamLightModelId: settings?.dreamLightModelId,
            companionDreamDailyCap: settings?.companionDreamDailyCap,
            companionDoNotDisturb: settings?.companionDoNotDisturb,
          };
        },
        countNewMemories: async () => {
          const { vaultPath } = await getVaultConfig();
          const { notes } = await listVaultNotes(vaultPath);
          return notes.filter((note) => Date.parse(note.created_at) > lastDreamCompletedAt).length;
        },
        onSkipped: (reason) =>
          loggerService.log('info', 'Dream schedule skipped', 'memory', { reason }),
        onBriefsReady: (result) => {
          try {
            const settings = readDesktopDreamSettings();
            if (settings?.companionDreamEnabled !== true) return;
            const bubble = selectDesktopCompanionBubble({
              sparks: result.briefs,
              language: desktopLanguage(),
              idleMs: powerMonitor.getSystemIdleTime() * 1000,
              dailyLimit: settings.companionDreamDailyCap,
              doNotDisturb: settings.companionDoNotDisturb === true,
            });
            if (bubble) {
              const brief = result.briefs.find((entry) => entry.id === bubble.sparkId);
              companionMissionBridge.setDreamBubble({
                id: `dream:${bubble.sparkId}`,
                text: brief?.insight?.trim() || bubble.message,
                actionPrompt: bubble.actionPrompt,
                sparkId: bubble.sparkId,
              });
            }
          } catch {
            // Companion delivery is best-effort; a closed window must never fail Dream.
          }
        },
        runDream: async (signal, context) => {
          try {
            const { vaultPath } = await getVaultConfig();
            const generation = await createDreamGeneration(context);
            const result = await runDreamConsolidation(
              vaultPath,
              desktopLanguage(),
              signal,
              generation
            );
            // Failed model calls leave these notes eligible at the next daily opportunity.
            if (!signal.aborted && result.ok && !result.generationError)
              lastDreamCompletedAt = Date.parse(result.ranAt);
            return result;
          } catch (error) {
            loggerService.log(
              signal.aborted ? 'info' : 'warn',
              signal.aborted ? 'Dream interrupted' : 'Dream could not finish',
              'memory',
              { error: error instanceof Error ? error.name : typeof error }
            );
            throw error;
          } finally {
            // Invalidate only. The main frame fetches its own authorized, current vault snapshot.
            const win = getMainWindow();
            if (!signal.aborted && win && !win.isDestroyed() && !win.webContents.isDestroyed()) {
              win.webContents.send(ch('memory:vault-dream-changed'));
            }
          }
        },
      });
      const unsubscribeDreamPreference = onAutoDreamEnabledChanged(dreamScheduler.refresh);
      stopDreamScheduler = () => {
        unsubscribeDreamPreference();
        dreamScheduler.dispose();
      };
      void sharedDesktopSandbox.restoreTarget().catch(() => {
        console.warn('[SharedDesktop] Could not restore the previous desktop connection.');
      });
      installCSPHeaders(session.defaultSession, {
        development: process.env.NODE_ENV === 'development',
      });
      Menu.setApplicationMenu(buildApplicationMenu());
      let windowReady: (() => void) | undefined;
      if (runtimeAuthority === 'oriaCore') {
        try {
          composingRuntime = createOriaCoreRuntimeComposition({
            userDataPath: app.getPath('userData'),
            appVersion: app.isPackaged
              ? app.getVersion()
              : process.env.npm_package_version || app.getVersion(),
            windowReady: new Promise<void>((resolve) => {
              windowReady = resolve;
            }),
            appPath: app.getAppPath(),
            resourcesPath: process.resourcesPath,
            isPackaged: app.isPackaged,
            env: process.env,
          });
          oriaCoreRuntimeService = await composingRuntime;
        } catch (error) {
          oriaCoreRuntimeService = createInvalidOriaCoreRuntimeService(error);
          console.error('[Oria Core] Runtime verification failed:', error);
        }
        // Composition can finish after will-quit has already drained services.
        // Dispose the late result before publishing handlers or starting work.
        if (shutdownState !== 'idle') {
          try {
            await oriaCoreRuntimeService.shutdown();
          } catch (error) {
            console.error('[Oria Core] Late startup cleanup failed:', error);
          }
          return;
        }
        const runtime = oriaCoreRuntimeService;
        toolRegistryService.setApprovalOwnerRunCancellationPort(
          async ({ kind, sessionId, runId }) => {
            const electronCancellation =
              kind === 'subagent'
                ? agentBridgeService.cancelSubAgentRun(sessionId, runId)
                : agentBridgeService.cancelActiveRun(sessionId, runId);
            const coreCancellation = (async () => {
              for (const { webContentsId } of windowRegistryService.getAll()) {
                if (!windowRegistryService.isSessionAuthorized(webContentsId, sessionId)) continue;
                const owned = await runtime.getOwnedSessionCwd(webContentsId, sessionId).then(
                  () => true,
                  () => false
                );
                if (!owned) continue;
                const result = await runtime.interrupt(webContentsId, sessionId);
                if (!result.accepted) throw new Error('Oria Core rejected the owner interrupt.');
                return true;
              }
              return false;
            })();
            const [electron, core] = await Promise.allSettled([
              electronCancellation,
              coreCancellation,
            ]);
            if (core.status === 'rejected' || electron.status === 'rejected') {
              console.warn('[Lifecycle] An approval owner interrupt failed.');
            }
            if (core.status === 'fulfilled' && core.value) return { ok: true, cancelled: true };
            return electron.status === 'fulfilled' ? electron.value : undefined;
          }
        );
        browserViewService.setAssistanceResolver(
          (ownerId, request) =>
            oriaCoreRuntimeService?.resolveBrowserAssistance(ownerId, request) ??
            Promise.resolve(null)
        );
        const stopSessionComputerUse = (sessionId: string) => {
          browserViewService.revokeSessionAssistance(sessionId);
          stopComputerUse();
          return browserRuntimeService.abortActiveAgentAction();
        };
        oriaCoreRuntimeService.sessionLifecycleHooks?.onSessionInterrupt(stopSessionComputerUse);
        oriaCoreRuntimeService.sessionLifecycleHooks?.onSessionClosed(stopSessionComputerUse);
        oriaCoreRuntimeService.sessionLifecycleHooks?.onSessionClosed(async (sessionId) => {
          await terminalService.stopTaskSessions([sessionId]);
        });
        // Initialization may return a stopped/invalid snapshot or finish
        // before a later first-run start. Observe actual gateway readiness.
        unregisterBootRuntimeStatus = oriaCoreRuntimeService.onStatus?.(observeGatewayReadiness);
        observeGatewayReadiness(oriaCoreRuntimeService.getStatus?.());
        unregisterOriaCoreRuntimeIpc = registerOriaCoreRuntimeIpc(
          oriaCoreRuntimeService,
          workspaceCompat
        );
        unconfigureRsiAuxiliaryModelSync = configureRsiAuxiliaryModelSync(oriaCoreRuntimeService);
        unregisterOriaCoreInitializationIpc = registerOriaCoreInitializationIpc(
          getOriaCoreInitializationApi(oriaCoreRuntimeService) ?? unavailableInitializationApi,
          () => {
            app.relaunch();
            app.quit();
          }
        );
      }
      // F14 window chrome: restore the persisted keep-awake blocker
      // (powerSaveBlocker needs app ready) and re-pin the native theme —
      // official whenReady restore timing, before the first window.
      restoreWindowChromeState();
      if (shutdownState !== 'idle') return;
      const botTaskLedgerDir = join(app.getPath('userData'), 'bot-task-ledger');
      const botGoalStore = new BotGoalStore(botTaskLedgerDir);
      const botTaskLedgerService = new BotTaskLedgerService({
        rootDir: botTaskLedgerDir,
        powerSave: {
          start: () => powerSaveBlocker.start('prevent-app-suspension'),
          stop: (id) => powerSaveBlocker.stop(id),
        },
      });
      let resolveStartupPrerequisites!: () => void;
      const startupPrerequisites = new Promise<void>((resolve) => {
        resolveStartupPrerequisites = resolve;
      });
      botTaskRunnerService = new BotTaskRunnerService(
        botTaskLedgerService,
        {
          'codex-cli': new CliBotTaskExecutor({ service: cliAgentBotService, mode: 'codex-cli' }),
          'claude-code': new CliBotTaskExecutor({
            service: cliAgentBotService,
            mode: 'claude-code',
          }),
          worktree: new CliBotTaskExecutor({ service: cliAgentBotService, mode: 'worktree' }),
          ...(oriaCoreRuntimeService
            ? {
                oriaCore: new RoutedBotTaskExecutor(
                  new OriaCoreBotTaskExecutor({ service: oriaCoreRuntimeService }),
                  cliAgentBotService
                ),
              }
            : {}),
        },
        {
          waitForStartup: () => startupPrerequisites,
          ...(oriaCoreRuntimeService
            ? {
                probeAdmission: (task) => probeOriaCoreAdmission(oriaCoreRuntimeService!, task),
              }
            : {}),
          resolveExecutionTarget: (task) => resolveBotExecutionTarget(oriaCoreRuntimeService, task),
        }
      );
      const agentTaskProposals = new AgentTaskProposalStore();
      const agentTaskPort = createAgentTaskPort({
        ledger: botTaskLedgerService,
        runner: botTaskRunnerService,
        proposals: agentTaskProposals,
      });
      setAgentTaskPort(agentTaskPort);
      const unconfigureLedgerIpcBase = configureBotTaskLedgerIpc(
        botTaskLedgerService,
        botTaskRunnerService,
        botGoalStore,
        { port: agentTaskPort, proposals: agentTaskProposals }
      );
      let disposeBotTaskNotifications = (): void => undefined;
      // Notifications are best-effort: boot must never fail because they cannot initialise.
      try {
        const botNameResolver = createBotNameResolver({
          loadProfiles: async () =>
            (await oriaCoreRuntimeService?.getProfileCatalog?.(0))?.profiles,
          onProfilesChanged: (listener) =>
            oriaCoreRuntimeService?.onProfilesChanged?.(listener) ?? (() => undefined),
        });
        // Single owner of OS notifications for ledger-tracked tasks (see notifications.ts).
        const botTaskNotifier = new BotTaskNotifier({
          ledger: botTaskLedgerService,
          show: (payload, onClick) => showNotificationWithClick(payload, onClick),
          isEnabled: () => sessionStore.getSettings()?.systemNotifications !== false,
          getLanguage: () => {
            const stored = (sessionStore.getSettings() as { language?: string } | undefined)
              ?.language;
            return (stored === 'zh' || stored === 'en' ? stored : app.getLocale())
              .toLowerCase()
              .startsWith('zh')
              ? 'zh'
              : 'en';
          },
          isWindowFocused: () => {
            const win = getMainWindow();
            return Boolean(
              win && !win.isDestroyed() && win.isVisible() && !win.isMinimized() && win.isFocused()
            );
          },
          resolveBotName: (botId) => botNameResolver.resolve(botId),
          openTaskInbox: (taskId) => {
            hideCompanionWindow();
            const existing = getMainWindow();
            const win = existing ?? createMainWindow();
            if (existing) {
              if (win.isMinimized()) win.restore();
              win.show();
              win.focus();
            }
            const send = () => {
              if (!win.isDestroyed()) {
                win.webContents.send('notifications:navigate', { kind: 'open-task-inbox', taskId });
              }
            };
            if (!existing || win.webContents.isLoadingMainFrame()) {
              win.webContents.once('did-finish-load', send);
            } else {
              send();
            }
          },
        });
        botTaskNotifier.start();
        // The Agent can only propose a task start/cancel; make sure the user notices when away.
        const announcedAgentProposals = new Set<string>();
        const unsubscribeAgentProposals = agentTaskProposals.subscribe((pending) => {
          for (const proposal of pending) {
            if (announcedAgentProposals.has(proposal.id)) continue;
            announcedAgentProposals.add(proposal.id);
            const win = getMainWindow();
            const focused = Boolean(
              win && !win.isDestroyed() && win.isVisible() && !win.isMinimized() && win.isFocused()
            );
            if (focused || sessionStore.getSettings()?.systemNotifications === false) continue;
            const stored = (sessionStore.getSettings() as { language?: string } | undefined)
              ?.language;
            const zh = (stored === 'zh' || stored === 'en' ? stored : app.getLocale())
              .toLowerCase()
              .startsWith('zh');
            const subject = proposal.title ?? proposal.prompt?.slice(0, 40) ?? '';
            void showNotificationWithClick(
              {
                type: 'approval-request',
                title: zh ? 'Oria 请求你确认' : 'Oria needs your confirmation',
                body:
                  proposal.kind === 'cancel'
                    ? zh
                      ? `确认是否取消任务：${proposal.taskTitle ?? ''}`
                      : `Confirm cancelling task: ${proposal.taskTitle ?? ''}`
                    : zh
                      ? `确认是否开始托管任务：${subject}`
                      : `Confirm starting a custody task: ${subject}`,
              },
              () => {
                hideCompanionWindow();
                const existing = getMainWindow() ?? createMainWindow();
                if (existing.isMinimized()) existing.restore();
                existing.show();
                existing.focus();
              }
            ).catch(() => undefined);
          }
        });
        const unregisterBotTaskViewingIpc = registerBotTaskViewingIpc(botTaskNotifier);
        disposeBotTaskNotifications = () => {
          botTaskNotifier.dispose();
          unsubscribeAgentProposals();
          botNameResolver.dispose();
          unregisterBotTaskViewingIpc();
        };
      } catch (error) {
        console.warn('[BotTaskNotifier] Notifications unavailable:', error);
      }
      unconfigureBotTaskLedgerIpc = () => {
        disposeBotTaskNotifications();
        setAgentTaskPort(undefined);
        unconfigureLedgerIpcBase();
      };
      const finishConnectorStartup = beginConnectorStartup();
      // Publish every startup IPC surface before either background task can
      // settle, and keep the first window independent of their readiness.
      const startupServices = Promise.all([
        (async () => {
          try {
            const status = await oriaCoreRuntimeService?.initialize();
            await observeGatewayReadiness(status);
          } catch (error) {
            if (shutdownState !== 'idle' && error instanceof OriaCoreShutdownError) return;
            console.error('[Oria Core] Gateway readiness failed:', error);
          }
        })(),
        (async () => {
          try {
            const env = await preloadShellEnvironment();
            if (Object.keys(env).length > 0) {
              console.info('[ShellEnv] Preloaded shell environment variables');
            }
          } catch (error) {
            console.error('[ShellEnv] Shell environment preload failed:', error);
          } finally {
            recordBootTiming('shell-env-done');
          }
        })(),
      ]).then(resolveStartupPrerequisites);
      if (shutdownState !== 'idle') return;
      // 通用 IPC 已在 bootstrap 前注册，Oria Core IPC 已在上方就绪。
      // MCP 和 connector 的首屏允许空快照，初始化后通过既有版本化快照事件更新。
      unregisterCompanionIpc = registerCompanionWindowIpc(
        runtimeAuthority === 'oriaCore'
          ? { getOriaCoreRuntime: () => oriaCoreRuntimeService }
          : undefined
      );
      unsubscribeCompanionPreference = onCloseToCompanionChanged(updateCompanionShortcut);
      updateCompanionShortcut(sessionStore.getSettings()?.closeToCompanion === true);
      createMainWindow();
      recordBootTiming('window-created');

      const mainWindow = getMainWindow();
      if (mainWindow) {
        if (windowReady) mainWindow.once('ready-to-show', windowReady);
        void autoUpdaterService.initialize();
      }

      const quickShortcut = registerQuickWindowShortcut(() => toggleCompanionQuickPanel());

      app.on('activate', () => {
        if (shutdownState !== 'idle') return;
        const main = getMainWindow();
        if (!main) {
          hideCompanionWindow();
          createMainWindow();
        } else if (!main.isVisible()) {
          if (getCompanionWindow()?.isVisible()) {
            restoreMainWindowFromCompanion();
          } else {
            hideCompanionWindow();
            if (main.isMinimized()) main.restore();
            main.show();
            main.focus();
          }
        }
      });

      // Recovery and integrations keep their existing environment/runtime
      // prerequisites without delaying window creation or activation handling.
      await startupServices;
      if (shutdownState !== 'idle') return;
      // Recovery is asynchronous; it must not delay the shell's first window.
      // New submissions still await the runner's startup barrier.
      void botTaskRunnerService.start().catch((error) => {
        console.error(
          '[BotTaskRunner] Startup recovery failed; task execution unavailable:',
          error
        );
        unconfigureBotTaskLedgerIpc?.();
        unconfigureBotTaskLedgerIpc = undefined;
        // Retain the runner for the quit barrier, but do not hold the shell
        // window behind a failed executor's potentially slow cancellation.
        void botTaskRunnerService?.shutdownForRestart().catch((cleanupError) => {
          console.error('[BotTaskRunner] Failed startup cleanup:', cleanupError);
        });
      });

      let migrationResult: StartupCredentialMigrationResult | undefined;
      try {
        // Sync MCP configs for installed builtin plugins
        let mcpStorageReady = false;
        let connectorPersistenceReady = false;
        try {
          configureMcpSettingsStorage({
            userDataDir: app.getPath('userData'),
            legacyHomeDir: app.getPath('home'),
            migrateLegacy: !hasOriaEnvFlag('E2E'),
          });
          mcpStorageReady = true;
        } catch (error) {
          configureTrustedCuaRuntimeOwnership(undefined);
          if (error instanceof McpSettingsReadError) {
            console.error(
              '[MCP] Built-in config sync skipped because settings are unreadable:',
              error
            );
          } else {
            console.error('[MCP] 启动配置不可用；已关闭受信任所有权。');
          }
        }
        if (mcpStorageReady) {
          mcpStaticCredentialStore.setAdditionalReferenceProvider(listBuiltinMcpCredentialRefs);
          try {
            configureConnectorPersistence(app.getPath('userData'));
            recoverConfiguredConnectorTransaction(mcpHostService.getRuntimeRegistry());
            connectorPersistenceReady = true;
          } catch {
            console.error('[Connectors] 事务恢复失败；保持关闭。');
          }
          migrationResult = await runStartupCredentialMigration({
            migrate: async () => {
              await mcpHostService.migrateStoredCredentials();
              await migrateBuiltinMcpOwnershipCredentials();
            },
            failClosed: () => configureTrustedCuaRuntimeOwnership(undefined),
            log: (message) => console.error(message),
          });
          if (shutdownState !== 'idle') return;
        }
        // 底层迁移无法取消。超时后推迟运行时恢复，避免与迟到写入竞态。
        if (migrationResult && migrationResult !== 'timed-out') {
          const credentialsMigrated = migrationResult === 'succeeded';
          try {
            if (credentialsMigrated) {
              syncAllBuiltinMcpConfigs();
              configureTrustedCuaRuntimeOwnership(getActiveCuaMcpRuntimeOwnership());
            }
          } catch (error) {
            configureTrustedCuaRuntimeOwnership(undefined);
            if (error instanceof McpSettingsReadError) {
              console.error(
                '[MCP] Built-in config sync skipped because settings are unreadable:',
                error
              );
            } else if (error instanceof BuiltinPluginStateReadError) {
              console.error(
                '[Plugins] Built-in MCP config sync skipped because plugin state is unreadable:',
                error
              );
            } else if (isCuaDriverMcpOwnershipConflict(error)) {
              console.error(
                '[Plugins] Built-in MCP config sync skipped because MCP ownership changed:',
                error
              );
            } else {
              console.error('[MCP] 内建配置同步失败；已关闭受信任所有权。');
            }
          }
          try {
            await mcpHostService.initialize({ migrateCredentials: credentialsMigrated });
          } catch (error) {
            configureTrustedCuaRuntimeOwnership(undefined);
            if (!(error instanceof McpSettingsReadError)) {
              console.error('[MCP] 运行时初始化失败；继续启动。');
            } else
              console.error(
                '[MCP] Host initialization deferred because settings are unreadable:',
                error
              );
          }
          if (shutdownState !== 'idle') {
            // initialize() may have opened resources after quit cleanup ran.
            try {
              await mcpHostService.shutdown();
            } catch (error) {
              console.error('[MCP] Late startup cleanup failed:', error);
            }
            return;
          }
          if (credentialsMigrated) {
            void updateVersionCoupledBuiltinPlugins().catch(() => {
              console.error('[Plugins] 版本关联更新失败。');
            });
          }
        }
        if (connectorPersistenceReady && migrationResult !== 'timed-out') {
          const userMcpReady = mcpStorageReady && mcpHostService.isUserStorageReady();
          const connectorBroker = configureConnectorBroker({
            runtimeRegistry: mcpHostService.getRuntimeRegistry(),
            runtimeAvailable: userMcpReady,
            policy: userMcpReady ? undefined : null,
            resolveOwner: async (ownerId) => resolveVerifiedConnectorOwner(ownerId),
            toolRegistration: connectorToolRegistration(toolRegistryService),
            showHookStatusNotice: async (code) => {
              const delivered = await showNotification({
                title: BRAND.brandName,
                body:
                  code === 'connector-ready'
                    ? 'A connector is ready.'
                    : 'A connector needs attention.',
                silent: true,
              });
              if (!delivered) throw new Error('System notifications are unavailable.');
            },
          });
          try {
            await connectorBroker.rehydrate();
            finishConnectorStartup(shutdownState === 'idle');
          } catch {
            configureTrustedCuaRuntimeOwnership(undefined);
            console.error('[Connectors] 连接器恢复失败；保持关闭。');
          }
        }
        // The CDP browser (Playwright Chromium — ~1GB across its processes) is launched
        // lazily on first actual use (opening the preview, or an agent browser /
        // computer-use tool) via BrowserRuntimeService.ensureReady(), NOT at startup.
        // This keeps idle memory low and never runs a heavy Chromium for sessions that
        // don't touch the in-app browser.
      } catch {
        configureTrustedCuaRuntimeOwnership(undefined);
        console.error('[Lifecycle] MCP/连接器启动失败；继续保留主窗口。');
      } finally {
        // A successful rehydrate already resolved this one-shot promise.
        finishConnectorStartup(false);
      }
      if (shutdownState !== 'idle') return;
      if (runtimeAuthority !== 'oriaCore' && migrationResult !== 'timed-out') {
        // 调度器会立即 tick，保持在运行时恢复之后；迁移超时时同样推迟到下次启动。
        startAutomationScheduler();
        startAutomationTriggers();
      }
      let oriaTray: OriaTrayHandle | null = null;
      if (!hasOriaEnvFlag('E2E') && !process.env.VITEST) {
        const focusOrCreateMainWindow = (
          navigate?: ShellModeNavigation | OpenSettingsNavigation
        ) => {
          hideCompanionWindow();
          const existing = getMainWindow();
          const win = existing ?? createMainWindow();
          if (existing) {
            if (win.isMinimized()) win.restore();
            win.show();
            win.focus();
          }
          if (navigate) {
            const send = () => {
              if (!win.isDestroyed()) win.webContents.send('notifications:navigate', navigate);
            };
            if (!existing || win.webContents.isLoadingMainFrame()) {
              win.webContents.once('did-finish-load', send);
            } else {
              send();
            }
          }
        };

        // First-run renderer preferences may arrive before or after native menus.
        let language = desktopLanguage();
        const menuActions = {
          Menu,
          getLanguage: () => language,
          onOpen: () => focusOrCreateMainWindow(),
          onQuickWindow: () => toggleCompanionQuickPanel(),
          quickShortcut,
          onNavigateMode: (mode: ShellModeNavigation['mode']) =>
            focusOrCreateMainWindow({ kind: 'switch-mode', mode }),
        };
        oriaTray = createOriaTray({
          ...menuActions,
          Tray,
          nativeImage,
          iconPaths: [
            join(app.getAppPath(), 'build', 'icon-trayTemplate.png'),
            join(process.resourcesPath ?? '', 'tray', 'icon-trayTemplate.png'),
            join(app.getAppPath(), 'build', 'icon-tray-template.svg'),
          ],
          onToggleCompanion: toggleCompanionWindow,
          onOpenSettings: () => focusOrCreateMainWindow({ kind: 'open-settings' }),
          getOpenAtLogin: getOpenAtLoginStatus,
          onToggleOpenAtLogin: setOpenAtLoginEnabled,
          getMacOSPermissionStatus,
          onOpenPrivacyPane: (pane) => requestMacOSPermission(pane, { openSettingsFallback: true }),
          onQuit: () => app.quit(),
          log: console,
        });
        const refreshDockMenu = () => {
          if (process.platform !== 'darwin' || !app.dock?.setMenu) return;
          try {
            app.dock.setMenu(createOriaDockMenu(menuActions));
          } catch {
            // Ignore dock menu failures in headless environments.
          }
        };
        refreshDockMenu();
        const refreshTrayMenu = () => oriaTray?.refreshMenu();
        const unsubscribeLanguage = onDesktopLanguageChanged((next) => {
          if (next === language) return;
          language = next;
          refreshTrayMenu();
          refreshDockMenu();
        });
        if (process.platform === 'darwin' && oriaTray) {
          app.on('browser-window-focus', refreshTrayMenu);
        }
        app.once('before-quit', () => {
          unsubscribeLanguage();
          app.removeListener('browser-window-focus', refreshTrayMenu);
          oriaTray?.destroy();
          oriaTray = null;
        });
      }
    })
    .catch((error) => {
      console.error('[Lifecycle] Fatal error during app initialization:', error);
    });

  const markQuitRequested = () => {
    quitRequested = true;
    stopDreamScheduler?.();
    stopDreamScheduler = undefined;
    cancelCompanionTransitions();
    destroyMotionOverlay();
    unsubscribeCompanionPreference?.();
    unsubscribeCompanionPreference = undefined;
    unregisterCompanionShortcuts();
  };
  // The native updater closes windows before Electron emits app.before-quit.
  autoUpdater?.on('before-quit-for-update', markQuitRequested);
  app.on('before-quit', () => {
    markQuitRequested();
    closeComputerWindow();
  });
  // Auxiliary windows (including Quick Entry) may outlive the main window.
  app.on('browser-window-created', (_event, win) => {
    let closingMain = false;
    const onMainVisible = () => {
      // macOS can deliver a delayed show after a rapid restore → minimize.
      if (win === getMainWindow() && !win.isMinimized() && win.isVisible()) onMainWindowVisible();
    };
    win.on('show', onMainVisible);
    win.on('restore', onMainVisible);
    win.on('close', (event) => {
      closingMain = win === getMainWindow();
      if (closingMain) interceptMainWindowClose(event, win, quitRequested);
    });
    win.on('minimize', () => {
      if (quitRequested || win !== getMainWindow()) return;
      if (sessionStore.getSettings()?.closeToCompanion !== true) return;
      void showCompanionFromMainWindowClose(win).catch((error: unknown) => {
        console.warn('[DesktopCompanion] Could not show the companion on minimize:', error);
      });
    });
    win.once('closed', () => {
      if (closingMain && !quitRequested && quitWithWindow()) app.quit();
    });
  });
  app.on('will-quit', (event) => {
    if (shutdownState === 'exiting') return;
    if (shutdownState === 'quitting') {
      shutdownState = 'exiting';
      if (gracefulQuitFallback) clearTimeout(gracefulQuitFallback);
      return;
    }
    event.preventDefault();
    if (shutdownState === 'cleaning') return;
    shutdownState = 'cleaning';
    stopConnectorMutations();
    const snapshotsDrained = stopAppProtocolInvalidations();
    stopDreamScheduler?.();
    stopDreamScheduler = undefined;
    const stopDaemon = quitWithWindow();
    stopBootRuntimeObservation();
    unregisterQuickWindowShortcut();
    unregisterCompanionShortcuts();
    unsubscribeCompanionPreference?.();
    unregisterCompanionIpc?.();
    stopAutomationTriggers();
    stopAutomationScheduler();
    // Both backends must stay available until task checkpoints are durable and
    // their execution handles have been interrupted. Share the same barrier.
    const botTaskShutdown = (botTaskRunnerService?.shutdownForRestart() ?? Promise.resolve()).catch(
      (error) => console.error('[BotTaskRunner] Restart checkpoint cleanup failed:', error)
    );
    void waitForShutdownCleanup(
      [
        { name: 'app-protocol-snapshots', run: () => snapshotsDrained },
        {
          name: 'companion-screen',
          run: async () => {
            await companionScreenManager.disconnect();
          },
        },
        { name: 'terminal', run: () => terminalService.killAll() },
        {
          name: 'shared-desktop',
          run: async () => {
            await botTaskShutdown;
            await sharedDesktopSandbox.stopIfStarted();
          },
        },
        { name: 'command-executor', run: () => commandExecutorService.shutdown() },
        {
          name: 'bot-task-runner-and-cli-agent-bot',
          run: async () => {
            await botTaskShutdown;
            unconfigureBotTaskLedgerIpc?.();
            await cliAgentBotService.shutdown();
          },
        },
        { name: 'app-server', run: stopAppServer },
        {
          name: 'connector-broker-and-mcp-host',
          run: async () => {
            await shutdownConfiguredConnectorBroker();
            await mcpHostService.shutdown();
          },
        },
        { name: 'browser-runtime', run: () => browserRuntimeService.shutdown() },
        { name: 'browser-view', run: () => browserViewService.shutdown() },
        {
          name: 'oria-core-runtime',
          run: async () => {
            await botTaskShutdown;
            unregisterOriaCoreInitializationIpc?.();
            unregisterOriaCoreRuntimeIpc?.();
            unconfigureRsiAuxiliaryModelSync?.();
            try {
              await oriaCoreRuntimeService?.shutdown();
            } finally {
              await closeLocalBrowserPreviewServer();
            }
          },
        },
        { name: 'preview-watch', run: () => closePreviewWatchers() },
      ],
      () => {
        // A hung startup handle must not prevent owned-process termination once
        // the existing shutdown deadline expires. Closing services also fences
        // backend submissions that finish preparing after this point.
        unconfigureBotTaskLedgerIpc?.();
        void cliAgentBotService
          .shutdown()
          .catch((error) => console.error('[BotTaskRunner] CLI emergency shutdown failed:', error));
        void oriaCoreRuntimeService
          ?.shutdown()
          .catch((error) =>
            console.error('[BotTaskRunner] Oria Core emergency shutdown failed:', error)
          );
      }
    ).finally(async () => {
      // The detached owner's verified drain has its own bounded deadline.
      // Keep the desktop alive for it even when ordinary cleanup times out.
      if (stopDaemon) {
        try {
          const runtime = oriaCoreRuntimeService ?? (await composingRuntime);
          await runtime?.stopLocalDaemon?.();
        } catch {
          console.error('[Oria Core] Could not confirm local gateway shutdown.');
        }
      }
      if (shutdownState !== 'cleaning') return;
      // Close after the other cleanup tasks settle so a request that was in
      // flight before quit can still await database readiness without racing
      // handle disposal.
      try {
        databaseService.close();
      } catch (err) {
        console.error('[Lifecycle] databaseService.close failed:', err);
      }
      shutdownState = 'quitting';
      app.quit();
      if (shutdownState === 'quitting') {
        gracefulQuitFallback = setTimeout(() => {
          // Last reap attempt before the hard exit (R13-D01 F3): never exit
          // while a recorded sidecar child is still alive without signalling
          // it first. No-op when the registry is empty.
          void reapOriaCoreSidecarPids().finally(() => {
            shutdownState = 'exiting';
            app.exit(0);
          });
        }, GRACEFUL_QUIT_FALLBACK_MS);
      }
    });
  });

  app.on('window-all-closed', () => {
    if (!quitRequested && quitWithWindow()) {
      app.quit();
    }
  });
}

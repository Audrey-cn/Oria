import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readOriaCoreSource } from '../helpers/oria-core-source';
import { ORIA_CORE_ROUND_1_PRODUCT_SHELL_CAPABILITIES } from '../../src/modules/oria-shell/model/oriaCoreProductShellCapabilities';
import {
  projectOriaCoreProductProjects,
  resolveOriaCoreQuoteRow,
} from '../../src/modules/oria-shell/model/projectOriaCoreProductShell';
import { projectOriaCoreProductSessions } from '../../src/modules/oria-shell/model/projectOriaCoreProductShell';
import { splitDirectiveText } from '../../src/modules/chat-shell/components/remarkDirectiveChips';

const shellSource = readOriaCoreSource('src/modules/oria-shell/components/OriaCoreChatShell.tsx');
const hookSource = readOriaCoreSource('src/modules/oria-shell/hooks/useOriaCoreChat.ts');
const profileHandoffSource = readFileSync(
  resolve(process.cwd(), 'src/modules/oria-shell/hooks/useOriaCoreProfileHandoff.ts'),
  'utf8'
);
const turnQueueSource = readFileSync(
  resolve(process.cwd(), 'src/modules/oria-shell/hooks/useOriaCoreTurnQueue.ts'),
  'utf8'
);
const desktopHookSource = readFileSync(
  resolve(process.cwd(), 'src/modules/oria-shell/hooks/useOriaCoreDesktopSurface.ts'),
  'utf8'
);
const desktopWorkspaceSource = readFileSync(
  resolve(process.cwd(), 'src/modules/oria-shell/components/OriaCoreDesktopWorkspace.tsx'),
  'utf8'
);

describe('Hermes product shell contract', () => {
  it('uses the persisted row for a live quote and rejects an ambiguous match', () => {
    const reply = { role: 'assistant' as const, content: 'Same reply' };
    const history = [
      { ...reply, rowId: 8 },
      { ...reply, rowId: 20 },
    ];
    expect(resolveOriaCoreQuoteRow(reply.content, history, 10, undefined)).toBe(20);
    expect(resolveOriaCoreQuoteRow(reply.content, history, undefined, 15)).toBe(8);
    expect(resolveOriaCoreQuoteRow(reply.content, history, undefined, undefined)).toBeUndefined();
  });

  it('keeps prose punctuation outside an exact message link', () => {
    expect(splitDirectiveText('请看 @session:default/thread-1#20。')).toEqual([
      '请看 ',
      { kind: 'session', value: 'default/thread-1#20', display: '@session:default/thread-1#20' },
      '。',
    ]);
  });
  it('projects authoritative zero-session Hermes projects without losing profile or automatic identity', () => {
    const projects = projectOriaCoreProductProjects([
      {
        id: 'p_empty',
        path: '/repo/empty',
        profile: 'work',
        isAuto: false,
        name: 'Empty repository',
        sessionCount: 0,
        lastActive: null,
      },
      {
        id: '/repo/automatic',
        path: '/repo/automatic',
        profile: null,
        isAuto: true,
        name: 'Automatic repository',
        sessionCount: 2,
        lastActive: '2026-08-13T01:00:00.000Z',
      },
    ]);

    expect(projects).toEqual([
      expect.objectContaining({
        id: 'oria-core-logical-project:local%00%2Frepo%2Fempty',
        oriaCoreProjectId: 'p_empty',
        rootPath: '/repo/empty',
        profile: 'work',
        isAuto: false,
      }),
      expect.objectContaining({
        id: 'oria-core-logical-project:local%00%2Frepo%2Fautomatic',
        oriaCoreProjectId: '/repo/automatic',
        rootPath: '/repo/automatic',
        profile: null,
        isAuto: true,
      }),
    ]);
    expect(projects[0].updatedAt.toISOString()).toBe('1970-01-01T00:00:00.000Z');
    expect(projects[1].updatedAt.toISOString()).toBe('2026-08-13T01:00:00.000Z');
  });

  it('groups same-path launch and work automatic projects while retaining both authority bindings', () => {
    const projects = projectOriaCoreProductProjects([
      {
        id: '/repo/shared',
        path: '/repo/shared',
        profile: null,
        isAuto: true,
        name: 'Launch shared',
        sessionCount: 1,
        lastActive: null,
      },
      {
        id: '/repo/shared',
        path: '/repo/shared',
        profile: 'work',
        isAuto: true,
        name: 'Work shared',
        sessionCount: 1,
        lastActive: null,
      },
    ]);

    expect(projects).toEqual([
      expect.objectContaining({
        id: 'oria-core-logical-project:local%00%2Frepo%2Fshared',
        bindings: [
          expect.objectContaining({ projectId: '/repo/shared', profile: null }),
          expect.objectContaining({ projectId: '/repo/shared', profile: 'work' }),
        ],
      }),
    ]);
  });

  it('maps reconciled durable owners only onto matching root Hermes tasks', () => {
    const sessions = projectOriaCoreProductSessions(
      {
        status: {
          state: 'ready',
          version: 'fixture-version',
          commit: 'fixture-commit',
        },
        sessions: [
          {
            sessionId: 'public-root',
            storedSessionId: 'stored-root',
            parentSessionId: null,
            title: 'Root',
            cwd: '/managed/root',
            profile: 'work',
            updatedAt: null,
            pinned: false,
            semanticArchive: null,
          },
          {
            sessionId: 'public-child',
            storedSessionId: 'stored-child',
            title: 'Branch',
            cwd: '/managed/root',
            profile: 'work',
            updatedAt: null,
            pinned: false,
            semanticArchive: null,
            parentSessionId: 'stored-root',
          },
        ],
        activeSessionId: null,
        messages: [],
        streamingText: '',
        pendingPrompt: null,
        tools: [],
        activeTurnStatus: 'idle',
      },
      [
        {
          bindingId: 'binding-root',
          owner: { profile: 'work', storedSessionId: 'stored-root' },
        },
        {
          bindingId: 'binding-wrong-profile',
          owner: { profile: null, storedSessionId: 'stored-root' },
        },
      ]
    );

    expect(sessions[0]).toMatchObject({
      id: 'public-root',
      kind: 'root',
      worktreeBindingId: 'binding-root',
    });
    expect(sessions[1]).toMatchObject({
      id: 'public-child',
      kind: 'root',
      parentSessionId: 'stored-root',
    });
    expect(sessions[1].worktreeBindingId).toBeUndefined();
  });

  it('consumes no session workspace root while building the Hermes project sidebar', () => {
    expect(shellSource).toContain('useOriaCoreProjects(');
    expect(shellSource).not.toContain('const roots = new Map<string, ProjectItem>();');
    expect(shellSource).not.toContain('roots.set(rootPath');
  });

  it('enables durable Hermes rename and session delete', () => {
    expect(ORIA_CORE_ROUND_1_PRODUCT_SHELL_CAPABILITIES.sidebar).toMatchObject({
      sessionRename: true,
      sessionDelete: true,
    });
  });
  it('mounts Hermes through the established product frame', () => {
    expect(shellSource).toContain('<ChatShellSidebarPane');
    expect(shellSource).toContain('<ChatShellHeaderLayer');
    expect(shellSource).toContain('useShellLayoutController({');
    expect(shellSource).toContain("enabled: projection.status.state === 'ready'");
    expect(shellSource).toContain('defaultSidebarOpen: true');
    expect(shellSource).toContain('ORIA_CORE_ROUND_1_PRODUCT_SHELL_CAPABILITIES');
    expect(shellSource).toContain(
      "data-oria-core-active-session-id={projection.activeSessionId ?? ''}"
    );
    expect(shellSource).not.toMatch(/<CodexSidebar(?:\s|\/?>)/);
    expect(shellSource).not.toMatch(/<CodexHeader(?:\s|\/?>)/);
    expect(shellSource).not.toContain("gridTemplateColumns: isSidebarOpen ? '240px");
  });

  it('mounts the source-backed Hermes desktop workspace without legacy orchestration', () => {
    expect(shellSource).toContain('<OriaCoreDesktopWorkspace');
    expect(shellSource).toContain(': activeSession!.id');
    expect(shellSource).toContain('workspaceVisible={isRightSurfaceExpanded}');
    expect(shellSource).toContain('data-shell-right-surface-row');
    expect(shellSource).toContain('onToggleWorkspace={handleToggleWorkspace}');
    expect(shellSource).not.toContain('useChatShellOrchestrator');
    expect(shellSource).not.toContain('window.electronAPI.agent');
    expect(shellSource.match(/window\.electronAPI\.gitPanel[^;\n]*/g)).toEqual([
      'window.electronAPI.gitPanel?.createPr',
    ]);
    expect(shellSource).toContain('await createPr({ sessionId })');
    expect(shellSource).not.toContain('window.electronAPI.changeTracker');
  });

  it('keeps tool activity and full run logs without a radar surface', () => {
    expect(shellSource).toContain('buildOriaCoreActivitySnapshot(');
    expect(shellSource.replace(/\s+/g, ' ')).toContain(
      "runBlocks={activity?.runBlocks?.filter( (block) => !( block.kind === 'approval' && block.status !== 'running' && block.status !== 'pending' ) )}"
    );
    expect(shellSource).toContain('runThreadView={activity?.threadView}');
    expect(shellSource).toContain('<CodexRunLogModal');
    expect(shellSource).toContain("id: 'view-run-log'");
    expect(shellSource).toContain('isProgressDockOpen: false');
    expect(shellSource).not.toContain('<CodexProgressPopover');
    expect(shellSource).not.toContain('<CodexProgressDock');
    expect(shellSource).not.toContain('resolveSummaryPanelContentInset(');
    expect(shellSource).not.toContain('readSummaryPanelPinned(');
  });

  it('shares one Hermes terminal authority with the workspace and environment summary', () => {
    expect(shellSource).toContain('useTerminalSessions(');
    expect(shellSource).toContain('terminalSessions={terminalSessions}');
    expect(shellSource).toContain('const runningProcesses = summaryProcesses.filter(');
    expect(shellSource).toContain("process.status === 'running'");
    expect(shellSource).toContain('openWorkspaceProcess(process.id)');
    expect(desktopWorkspaceSource).not.toContain('useTerminalSessions(');
  });

  it('bounds both shell columns so their inner content scrolls without growing the page', () => {
    expect(shellSource).toContain('className="grid h-full min-h-0 grid-rows-[minmax(0,1fr)]');
    expect(shellSource).toContain(
      'className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"'
    );
    expect(shellSource).toContain('data-shell-stack');
    expect(shellSource).toContain(
      'className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"'
    );
    expect(shellSource).toContain(
      'className="grid h-full min-h-0 min-w-0 flex-1 grid-rows-[minmax(0,1fr)] overflow-hidden transition-[grid-template-columns]"'
    );
    // b2（契约 b2 §4）：全宽态 main cell 收 0 宽 + inert；
    // Both platforms keep the canvas in its own bounded surface beneath the header.
    // b2 全宽态 main cell 收 0 宽 + inert。用缩进无关的 token 序列断言，
    // 避免 prettier 属性缩进变化导致脆断（prettier 标准为属性相对标签 +2）。
    expect(shellSource).toMatch(
      /<div\s+inert=\{isRightPanelFullWidth\}\s+className="flex h-full min-h-0 min-w-0 overflow-hidden"\s*>/
    );
    expect(shellSource).toContain('data-shell-main-surface');
    // The takeover PiP shares the bounded canvas with the conversation.
    expect(shellSource).toMatch(/\{mainSurface\}\s*<WorkspaceTakeoverPiPSlot\b[^>]*\/>\s*<\/div>/);
    // headerLayer 行 + 右栏槽（允许中间注释与缩进差异）。源码已用 !isMac 分支。
    expect(shellSource).toMatch(
      /\{!isMac \? threadHeaderLayer : null\}[\s\S]*data-shell-right-surface-row/
    );
    expect(shellSource).toMatch(
      /data-shell-right-surface-slot\s+className=\{`h-full min-h-0 min-w-0 \$\{/
    );
    expect(shellSource).toContain("stripPlacement={isMac ? 'header' : 'panel'}");
    expect(shellSource).toContain('rounded-tl-[12px] rounded-tr-[12px]');
    expect(shellSource).not.toContain('pt-[52px]');
  });

  it('embeds capability hubs in Settings without mounting the retired overlay', () => {
    expect(shellSource).not.toContain('loadSkillsAndPluginsHub');
    expect(shellSource).not.toContain('OriaCoreCapabilitySurface');
    expect(shellSource).not.toContain('onOpenSkillsAndPlugins');
    expect(shellSource).not.toContain('isCapabilityCenterOpen');
    expect(shellSource).toContain('settingsCapabilitySection');
    expect(shellSource).toContain('onOpenCapabilityHub={openSettingsCapability}');
    expect(shellSource).toContain('renderCapabilitySection={(page) =>');
    expect(shellSource).toContain('controller={capabilityHubs}');
    // Capability-kind nav rows open the embedded Settings sections, not an overlay.
    expect(shellSource).toContain("onOpenAutomations={() => openSettings('automations')}");
    expect(shellSource).toContain("onOpenPlugins={() => openSettings('skills-plugins')}");
  });

  it('exposes typed capability hub mutations on the renderer bridge', () => {
    const preloadSource = readFileSync(
      resolve(process.cwd(), 'electron/preload-api/oria-engine.ts'),
      'utf8'
    );
    const bridgeTypesSource = readFileSync(
      resolve(process.cwd(), 'src/types/electron-api-oria-core.d.ts'),
      'utf8'
    );
    for (const method of [
      'toggleHubSkill',
      'triggerHubCronJob',
      'redeliverHubCronJob',
      'installHubMcpEntry',
      'resetHubMemory',
    ]) {
      expect(preloadSource).toContain(method);
      expect(bridgeTypesSource).toContain(`${method}:`);
    }
    expect(preloadSource).toContain("'oria-engine:toggle-hub-skill'");
    expect(preloadSource).toContain("'oria-engine:trigger-hub-cron-job'");
    expect(preloadSource).toContain("'oria-engine:redeliver-hub-cron-job'");
    expect(preloadSource).toContain('runOncePausedHubCronJob');
    expect(preloadSource).toContain("'oria-engine:run-once-paused-hub-cron-job'");
    expect(bridgeTypesSource).toContain('runOncePausedHubCronJob:');
    expect(preloadSource).toContain("'oria-engine:install-hub-mcp-catalog-entry'");
    expect(preloadSource).toContain("'oria-engine:reset-hub-memory'");
  });

  it('keeps capability hub mutations fail-closed at the runtime boundary', () => {
    const serviceSource = readFileSync(
      resolve(process.cwd(), 'electron/modules/oria-engine/service-unavailable.ts'),
      'utf8'
    );
    const mockSource = readFileSync(
      resolve(process.cwd(), 'src/dev/mock-data/handlers.ts'),
      'utf8'
    );
    const preloadSource = readFileSync(
      resolve(process.cwd(), 'electron/preload-api/oria-engine.ts'),
      'utf8'
    );
    for (const method of [
      'toggleHubSkill',
      'triggerHubCronJob',
      'redeliverHubCronJob',
      'installHubMcpEntry',
      'resetHubMemory',
    ]) {
      expect(serviceSource).toContain(`${method}: unavailable`);
      expect(mockSource).toContain(`${method}: async () => {`);
      expect(mockSource).toContain('Capability hubs require the Oria desktop app.');
    }
    expect(serviceSource).toContain('runOncePausedHubCronJob: unavailable');
    expect(mockSource).toContain('runOncePausedHubCronJob: async () => {');
    expect(preloadSource).not.toContain('ipcRenderer.invoke(channel)');
    expect(preloadSource).not.toContain('ipcRenderer.invoke(name)');
    expect(preloadSource).not.toContain('invoke:');
  });

  it('passes goal capabilities into legacy runtime snapshot consumers only without Hermes injection', () => {
    const headerSource = readFileSync(
      resolve(process.cwd(), 'src/widgets/codex-shell/ui/CodexHeader.tsx'),
      'utf8'
    );
    const toolbarSource = readFileSync(
      resolve(process.cwd(), 'src/widgets/composer/ui/InputToolbar.tsx'),
      'utf8'
    );
    expect(headerSource).toContain('useThreadRuntimeSnapshot(threadId, headerControls.goal)');
    expect(toolbarSource).toContain(
      'useThreadRuntimeSnapshot(sessionId, controls.goal && !goalControl)'
    );
  });

  it('wires Hermes native goal controller into the composer instead of legacy Agent goal IPC', () => {
    expect(shellSource).toContain(
      "import { isLikelyGoalIntent, type useOriaCoreGoal } from '../hooks/useOriaCoreGoal'"
    );
    expect(shellSource).toContain("import { GoalControl } from './GoalControl'");
    expect(shellSource).toContain('const goalController = useOriaCoreGoal(');
    expect(shellSource).toContain('<GoalControl');
    expect(shellSource).toContain('goalControl={');
    expect(shellSource).toContain('await chat.submitPrompt(kickoffPrompt)');
    expect(shellSource).not.toContain('window.electronAPI.agent');
  });

  it('contains no disconnected callbacks or fabricated shell data', () => {
    expect(shellSource).not.toContain('=> undefined');
    expect(shellSource).not.toContain('archivedSessions={[]}');
    expect(shellSource).not.toContain('onOpenHelp={() => setIsSettingsOpen(true)}');
    expect(shellSource).not.toContain('onOpenFileExplorer={() => void chooseWorkspace()}');
    // 波 2 勘误：onToggleProgress 保留且为真接线（打开 digest tab），仅禁 no-op 形式
    expect(shellSource).not.toContain('onToggleProgress={() => undefined}');
    expect(shellSource).not.toContain('onToggleWorkspace={() =>');
  });

  it('keeps Hermes as the only mounted Agent execution path', () => {
    expect(shellSource).toContain('chat.submitPrompt');
    expect(shellSource).toContain('chat.steer');
    expect(shellSource).toContain('chat.interrupt');
    expect(shellSource).toContain('chat.deleteArchivedSession');
    expect(readOriaCoreSource('src/workbench-entry.tsx')).toContain(
      'hydrateSettings({ syncRunMode: false })'
    );
    expect(shellSource).not.toContain('hydrateSettings(');
    expect(shellSource).toContain('showRunModeSelector={false}');
    expect(shellSource).not.toContain('window.electronAPI.agent');
    expect(shellSource).not.toContain('<LegacyChatShell');
    expect(hookSource).toContain('window.electronAPI.oriaCore.closeSession');
    expect(hookSource).toContain('enterNewConversationDraft');
    expect(hookSource).toContain('startConversation');
    expect(shellSource).toContain('chat.startConversation');
  });

  it('keeps the actual Shell and handoff hook free of obsolete provisional draft APIs', () => {
    for (const obsoleteApi of [
      'OriaCoreDraftIdentityAuthority',
      'useOriaCoreNewConversationProfile',
      'useOriaCoreNewConversationWorkspace',
      'submitOriaCoreConversationDraft',
    ]) {
      expect(shellSource).not.toContain(obsoleteApi);
      expect(profileHandoffSource).not.toContain(obsoleteApi);
    }
    expect(hookSource).not.toContain('addOriaCoreTransientSession');
    expect(turnQueueSource).not.toContain('isNewConversationDraft');
  });

  it('binds Files and Changes to Hermes ownership before exposing the workspace', () => {
    expect(desktopHookSource).toContain(
      'activateWorkspace: (sessionId) => window.electronAPI.oriaCore.activateWorkspace(sessionId)'
    );
    expect(desktopHookSource).toContain('boundSessionId === activeSessionId');
    expect(desktopHookSource).toContain('workspaceReady');
    expect(desktopHookSource).not.toContain('filesystem.activateSessionWorkspace');
  });

  it('uses Hermes archive membership for active and archived shell surfaces', () => {
    expect(hookSource).toContain('listOriaCoreProfileScopes()');
    expect(hookSource).toContain("readOriaCoreSessionPage(api, 'exclude', profile)");
    expect(hookSource).toContain("readOriaCoreSessionPage(api, 'only', profile)");
    expect(hookSource).toContain('setSessionArchived(sessionId, true)');
    expect(hookSource).toContain('setSessionArchived(sessionId, false)');
    expect(shellSource).toContain(
      'onArchiveSessions={(sessionIds) => chat.archiveSessions(sessionIds)}'
    );
    expect(shellSource).toContain('onOpenArchivedSessions={() => openSettings');
    expect(shellSource).toContain('archivedSessions={archivedSessions}');
    expect(shellSource).toContain('onRestoreArchivedSession={chat.restoreSession}');
    expect(shellSource).toContain('onDeleteArchivedSession={chat.deleteArchivedSession}');
    expect(shellSource).not.toContain('onDeleteThread=');
  });
});

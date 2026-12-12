/**
 * Browser runtime mock — shared types, state persistence, and constants.
 * Dev-only module; not included in production builds.
 */

import type { RsiReviewSnapshot } from '../../types/electron-api-features';

export type ElectronApi = Window['electronAPI'];
export type MockManagedWorktree = ManagedWorktreeBinding &
  Pick<PublicWorktreeBindingSnapshot, 'owner' | 'project'>;
export type MockSshConnection = Awaited<
  ReturnType<NonNullable<ElectronApi['ssh']>['list']>
>['connections'][number];
export type AgentApi = NonNullable<ElectronApi['agent']>;
export type AgentRunEvent = Parameters<Parameters<AgentApi['onRunEvent']>[0]>[0];
export type OriaCoreApi = NonNullable<ElectronApi['oriaCore']>;
export type OriaCoreHistoryMessage = Awaited<ReturnType<OriaCoreApi['getHistory']>>[number];
export type MockOriaCoreHostEvent = Parameters<Parameters<OriaCoreApi['onEvent']>[0]>[0];
export type MockContextItem = NonNullable<
  NonNullable<AgentRunEvent['contextPack']>['items']
>[number];
export type StreamStartEvent = Parameters<Parameters<NonNullable<AgentApi['onStart']>>[0]>[0];
export type StreamDeltaEvent = Parameters<Parameters<NonNullable<AgentApi['onDelta']>>[0]>[0];
export type StreamFinishEvent = Parameters<Parameters<NonNullable<AgentApi['onFinish']>>[0]>[0];
export type StreamErrorEvent = Parameters<Parameters<NonNullable<AgentApi['onError']>>[0]>[0];
export type StreamTextEvent = Parameters<Parameters<NonNullable<AgentApi['onStreamText']>>[0]>[0];
export type StreamEndEvent = Parameters<Parameters<NonNullable<AgentApi['onStreamEnd']>>[0]>[0];
export type ToolApi = NonNullable<ElectronApi['tool']>;
export type ToolApprovalEvent = Parameters<Parameters<ToolApi['onRequestApproval']>[0]>[0];
export type TerminalApi = NonNullable<ElectronApi['terminal']>;
export type TerminalDataEvent = Parameters<Parameters<TerminalApi['onData']>[0]>[0];
export type TerminalExitEvent = Parameters<Parameters<TerminalApi['onExit']>[0]>[0];
export type DatabaseApi = NonNullable<ElectronApi['database']>;
export type DatabaseSession = Awaited<ReturnType<DatabaseApi['getAllSessions']>>[number];
export type DatabaseMessage = Awaited<ReturnType<DatabaseApi['getMessages']>>[number];
export type DatabaseProject = Awaited<ReturnType<DatabaseApi['getProjects']>>[number];
export type DatabaseRunEvent = Awaited<ReturnType<DatabaseApi['getRunEvents']>>[number];
export type FilesystemNode = Awaited<
  ReturnType<NonNullable<ElectronApi['filesystem']>['readDirectory']>
>[number];
export type AutomationsApi = NonNullable<ElectronApi['automations']>;
export type AutomationItem = Awaited<ReturnType<AutomationsApi['list']>>['automations'][number];
export type PluginsApi = NonNullable<ElectronApi['plugins']>;
export type PluginItem = Awaited<ReturnType<PluginsApi['list']>>['plugins'][number];
export type MarketplacePluginItem = Awaited<ReturnType<PluginsApi['listMarketplace']>>[number];
export type MarketplaceSourceItem = NonNullable<
  Awaited<ReturnType<NonNullable<PluginsApi['listMarketplaceSources']>>>
>[number];
export type SkillApi = NonNullable<ElectronApi['skill']>;
export type SkillMarketplaceItem = Awaited<
  ReturnType<NonNullable<SkillApi['listMarketplace']>>
>['skills'][number];
export type InstalledSkillRecord = Awaited<
  ReturnType<NonNullable<SkillApi['listInstalledRecords']>>
>[number];

export interface BrowserRuntimeState {
  sessions: DatabaseSession[];
  oriaCoreWorktrees?: MockManagedWorktree[];
  rsiReview?: RsiReviewSnapshot;
  sshConnections?: MockSshConnection[];
  messages: DatabaseMessage[];
  projects: DatabaseProject[];
  runEvents: DatabaseRunEvent[];
  automations: AutomationItem[];
  plugins: PluginItem[];
  marketplaceSources: MarketplaceSourceItem[];
  installedSkillRecords: InstalledSkillRecord[];
  modelSettings: Record<string, unknown>;
  providers: Record<
    string,
    {
      providerId: string;
      providerType?: string;
      displayName?: string;
      baseUrl?: string;
      modelListPath?: string;
      chatCompletionPath?: string;
      contextWindowOverride?: number;
      temperature?: number;
      maxTokens?: number;
      apiKeyConfigured: boolean;
      updatedAt?: string;
      models?: ProviderModelDescriptor[];
    }
  >;
  files: Record<string, string>;
}

export const STORAGE_KEY = 'new-cc-browser-runtime-mock-v1';
export const MOCK_WORKSPACE = 'C:\\Users\\Preview\\NewCCMock';
export const TERMINAL_DONE_MARKER = '__NEW_CC_TERMINAL_DONE__';
export const TERMINAL_DONE_MARKER_PATTERN = /__NEW_CC_TERMINAL_DONE__:([a-zA-Z0-9_-]+):/;
export const now = () => new Date().toISOString();
export const delay = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));

/**
 * `?mockSession=1` seeds one projectless session in the dev preview so the
 * chat shell has an active session (a precondition for the summary panel's
 * environment/git section to render). Paired with `?mockGit=ready`.
 */
export function resolveBrowserPreviewSession(search: string): boolean {
  return new URLSearchParams(search).get('mockSession') === '1';
}

/**
 * `?mockHistory=1` pairs with `?mockSession=1&sessionId=preview-session-001`
 * so the floating user-message navigation rail is reachable in browser preview.
 * Pair with `?mockSummary=0` at 1440px, where the default pinned summary would
 * otherwise make the rail's Codex 48px layout gate hide it.
 */
export function resolveBrowserPreviewHistory(search: string, sessionId: string): boolean {
  return (
    resolveBrowserPreviewSession(search) &&
    new URLSearchParams(search).get('mockHistory') === '1' &&
    sessionId === 'preview-session-001'
  );
}

export function previewHistoryMessages(): OriaCoreHistoryMessage[] {
  const message = (role: 'user' | 'assistant', content: string): OriaCoreHistoryMessage => ({
    role,
    content,
    timestamp: now(),
  });

  const railGeometryRecap = [
    '我们把轨道做成浮层，是为了让用户消息像书签一样留在左侧，而不打断消息流本身。',
    ' Codex 镜像里的安全规则很保守：内容列必须给左侧留出至少 48px 车道，否则轨道会主动隐藏，避免压住气泡或误触。',
    ' 这也解释了 1440px 预览里那次“消失”：置顶摘要面板占掉右侧空间后，760px 消息列被挤到左侧车道边缘，只剩 44.5px。',
    ' 所以问题不是组件被删除，而是预览默认布局触发了镜像契约中的保护逻辑。',
    ' 现在 mockSummary=0 会把这条预览会话的摘要面板收起，让几何门控在标准桌面宽度下重新通过。',
    ' 接下来可以悬停这些标记查看原文，也可以按住上下滑动，快速回到任何一次提问。',
  ].join('');

  return [
    message('user', '帮我梳理一下 Oria 的导航轨道设计'),
    message(
      'assistant',
      `B7 契约定义了纵向用户消息轨道、悬浮预览和按住滑动跳转。${railGeometryRecap}`
    ),
    message('user', 'Codex 原版什么时候隐藏它？'),
    message(
      'assistant',
      `少于四条用户消息，或者内容列覆盖左侧 48px 轨道区域时隐藏。${railGeometryRecap}`
    ),
    message('user', '预览里为什么没有显示？'),
    message(
      'assistant',
      `这份预览默认是新会话；没有用户消息就没有可跳转的目标。${railGeometryRecap}`
    ),
    message('user', '好，用这条种子会话验证轨道交互'),
    message(
      'assistant',
      `验证记录：1440px 下内容列左缘恢复到 202.5px，四个轨道按钮都出现，悬浮预览正常。${railGeometryRecap}`
    ),
  ];
}

function previewSession(): DatabaseSession {
  return {
    id: 'preview-session-001',
    title: '预览环境 · 活动会话',
    description: '',
    updated_at: now(),
    mode: 'auto',
    project_id: null,
    workspace_root: null,
    workspace_kind: 'projectless',
    session_kind: 'root',
    parent_session_id: null,
    archived_at: null,
    pinned: 0,
  };
}

import {
  defaultAutomations,
  defaultFiles,
  defaultMarketplaceSources,
  defaultModelSettings,
  defaultPlugins,
  defaultProviders,
} from './defaults';

export function shouldInstallMock() {
  if (typeof window === 'undefined') return false;
  if (window.electronAPI) return false;
  const host = window.location.hostname;
  return (
    import.meta.env.DEV ||
    host === 'localhost' ||
    host === '127.0.0.1' ||
    window.location.search.includes('mockElectron=1')
  );
}

export function resolveBrowserMockAuthority(_search: string): 'oriaCore' {
  return 'oriaCore';
}

export function resolveBrowserSidebarProjectMode(search: string): 'ready' | 'loading' | 'error' {
  const params = new URLSearchParams(search);
  if (params.get('mockOriaCore') !== '1') return 'ready';
  const requested = params.get('sidebarProjects');
  return requested === 'loading' || requested === 'error' ? requested : 'ready';
}

export function readState(): BrowserRuntimeState {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    if (stored) {
      const parsed = JSON.parse(stored) as Partial<BrowserRuntimeState>;
      return {
        sessions: parsed.sessions ?? [],
        oriaCoreWorktrees: parsed.oriaCoreWorktrees,
        rsiReview: parsed.rsiReview,
        sshConnections: parsed.sshConnections,
        messages: parsed.messages ?? [],
        projects: parsed.projects ?? [],
        runEvents: parsed.runEvents ?? [],
        automations: parsed.automations ?? defaultAutomations(),
        plugins: parsed.plugins ?? defaultPlugins(),
        marketplaceSources: parsed.marketplaceSources ?? defaultMarketplaceSources(),
        installedSkillRecords: parsed.installedSkillRecords ?? [],
        modelSettings: parsed.modelSettings ?? defaultModelSettings(),
        providers: parsed.providers ?? defaultProviders(),
        files: parsed.files ?? defaultFiles(),
      };
    }
  } catch {
    // Use a fresh in-memory state when localStorage contains incompatible data.
  }

  return {
    sessions: resolveBrowserPreviewSession(window.location.search) ? [previewSession()] : [],
    messages: [],
    projects: [],
    runEvents: [],
    automations: defaultAutomations(),
    plugins: defaultPlugins(),
    marketplaceSources: defaultMarketplaceSources(),
    installedSkillRecords: [],
    modelSettings: defaultModelSettings(),
    providers: defaultProviders(),
    files: defaultFiles(),
  };
}

export function saveState(state: BrowserRuntimeState) {
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
}

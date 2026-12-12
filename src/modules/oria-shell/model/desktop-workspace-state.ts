import type { OriaCoreProposalReview } from './oriaCoreProposalPreview';

export interface BrowserViewReadResult {
  kind: 'url';
  requested_url: string;
  current_url: string;
  url: string;
  title: string;
  text: string;
  start: number;
  end: number;
  total_chars: number;
}

export type OriaCoreResolvedPreviewTarget =
  | { kind: 'url'; source: string; label: string; url: string }
  | {
      kind: 'file';
      source: string;
      label: string;
      path: string;
      previewKind: 'text' | 'binary';
      language: string;
      content: string;
      byteSize: number;
      truncated: boolean;
      /** Verified main-read bytes are valid UTF-8; false previews stay read-only. */
      utf8Valid?: boolean;
      /** Documents supplied by a dedicated reader stay read-only. */
      virtual?: boolean;
      skillName?: string;
    }
  | {
      kind: 'artifact';
      source: string;
      label: string;
      artifactId: string;
    };

export interface PreviewReadOptions {
  start?: number;
  count?: number;
}

export interface OriaCoreFilePreviewReadResult {
  kind: 'file';
  path: string;
  title: string;
  url: string;
  text: '';
  start: 0;
  end: 0;
  total_chars: 0;
  note: 'File preview — read the file itself with read_file.';
}

export type OriaCorePreviewReadResult = BrowserViewReadResult | OriaCoreFilePreviewReadResult;

export interface OriaCoreDesktopWorkspaceSessionState {
  activeView: 'files' | 'changes' | 'terminal' | 'preview';
  previewTabs: Array<{
    id: string;
    target: OriaCoreResolvedPreviewTarget;
    label: string;
    proposalReview?: OriaCoreProposalReview;
  }>;
  activePreviewId: string | null;
  agentTerminals: Array<{
    processId: string;
    chunks: string[];
  }>;
  activeTerminalId: string | null;
}

export type OriaCoreDesktopWorkspaceState = Readonly<
  Record<string, OriaCoreDesktopWorkspaceSessionState>
>;

export type OriaCoreDesktopWorkspaceAction =
  | { type: 'session.release'; sessionId: string }
  | {
      type: 'view.select';
      sessionId: string;
      view: OriaCoreDesktopWorkspaceSessionState['activeView'];
    }
  | { type: 'terminal.select'; sessionId: string; terminalId: string }
  | { type: 'preview.select'; sessionId: string; tabId: string | null }
  | {
      type: 'preview.open';
      sessionId: string;
      target: OriaCoreResolvedPreviewTarget;
      label?: string;
      focus: boolean;
      /** 来源=浏览器 tab 内导航（地址栏/快捷链路）：镜像层在激活的 preview tab 原地更新 */
      origin?: 'tab-nav';
      /** Identity of an existing tab being restored or navigated. */
      tabId?: string;
      proposalReview?: OriaCoreProposalReview;
    }
  | {
      type: 'preview.close';
      sessionId: string;
      /** 定点关闭：按 topology tab id 精确移除对应 previewTab（缺省=旧的 active/last 语义） */
      tabId?: string;
    }
  | {
      type: 'pane.reveal';
      sessionId: string;
      pane: 'chat' | 'files' | 'terminal' | 'review' | 'sessions';
      focus: boolean;
    }
  | { type: 'agent.terminal.output'; sessionId: string; processId: string; chunk: string }
  | { type: 'terminal.close'; sessionId: string; processId: string };

const MAX_AGENT_TERMINAL_CHUNKS = 400;

function emptySession(): OriaCoreDesktopWorkspaceSessionState {
  return {
    activeView: 'files',
    previewTabs: [],
    activePreviewId: null,
    agentTerminals: [],
    activeTerminalId: null,
  };
}

export function emptyOriaCoreDesktopWorkspaceState(): OriaCoreDesktopWorkspaceState {
  return {};
}

function previewId(target: OriaCoreResolvedPreviewTarget): string {
  if (target.kind === 'url') return `url:${target.url}`;
  if (target.kind === 'artifact') return `artifact:${target.artifactId}`;
  return `file:${target.path}`;
}

function paneView(
  pane: Extract<OriaCoreDesktopWorkspaceAction, { type: 'pane.reveal' }>['pane']
): OriaCoreDesktopWorkspaceSessionState['activeView'] | null {
  if (pane === 'files') return 'files';
  if (pane === 'terminal') return 'terminal';
  if (pane === 'review') return 'changes';
  return null;
}

export function reduceOriaCoreDesktopWorkspaceState(
  state: OriaCoreDesktopWorkspaceState,
  action: OriaCoreDesktopWorkspaceAction
): OriaCoreDesktopWorkspaceState {
  if (action.type === 'session.release') {
    if (!state[action.sessionId]) return state;
    const next = { ...state };
    delete next[action.sessionId];
    return next;
  }

  const current = state[action.sessionId] ?? emptySession();

  if (action.type === 'view.select') {
    if (state[action.sessionId] && current.activeView === action.view) return state;
    return { ...state, [action.sessionId]: { ...current, activeView: action.view } };
  }

  if (action.type === 'terminal.select') {
    if (state[action.sessionId] && current.activeTerminalId === action.terminalId) return state;
    return {
      ...state,
      [action.sessionId]: { ...current, activeTerminalId: action.terminalId },
    };
  }

  if (action.type === 'preview.open') {
    const id = action.tabId ?? previewId(action.target);
    const existing = current.previewTabs.findIndex((candidate) => candidate.id === id);
    const tab = {
      id,
      target: action.target,
      label: action.label?.trim() || action.target.label,
      ...(action.proposalReview ? { proposalReview: action.proposalReview } : {}),
    };
    const previewTabs = [...current.previewTabs];
    if (existing >= 0) previewTabs[existing] = tab;
    else previewTabs.push(tab);
    return {
      ...state,
      [action.sessionId]: {
        ...current,
        activeView: action.focus ? 'preview' : current.activeView,
        previewTabs,
        activePreviewId:
          action.origin === 'tab-nav' && !action.focus ? current.activePreviewId : id,
      },
    };
  }

  if (action.type === 'preview.select') {
    const activePreviewId = current.previewTabs.some((tab) => tab.id === action.tabId)
      ? action.tabId
      : null;
    return { ...state, [action.sessionId]: { ...current, activeView: 'preview', activePreviewId } };
  }

  if (action.type === 'preview.close') {
    // 定点关闭：strip 关闭某 url tab 时按 id 精确移除对应 previewTab，不再残留
    // payload（2026-08-27 用户实测勘误 #1：关 tab 后重开新浏览器仍接上次网址 =
    // reducer previewTabs 残留未被清理）。
    if (action.tabId) {
      if (!current.previewTabs.some((tab) => tab.id === action.tabId)) return state;
      const previewTabs = current.previewTabs.filter((tab) => tab.id !== action.tabId);
      return {
        ...state,
        [action.sessionId]: {
          ...current,
          activeView:
            current.activeView === 'preview' && previewTabs.length === 0
              ? 'files'
              : current.activeView,
          previewTabs,
          activePreviewId:
            current.activePreviewId === action.tabId
              ? (previewTabs.at(-1)?.id ?? null)
              : current.activePreviewId,
        },
      };
    }
    // Close the preview the rail is actually showing: the active tab, falling
    // back to the last tab — exactly the selectedPreview resolution used by
    // the workspace component. Remaining tabs stay open like browser tabs.
    const selectedTab =
      current.previewTabs.find((tab) => tab.id === current.activePreviewId) ??
      current.previewTabs.at(-1);
    if (!selectedTab) return state;
    const previewTabs = current.previewTabs.filter((tab) => tab.id !== selectedTab.id);
    return {
      ...state,
      [action.sessionId]: {
        ...current,
        activeView:
          current.activeView === 'preview' && previewTabs.length === 0
            ? 'files'
            : current.activeView,
        previewTabs,
        activePreviewId: previewTabs.at(-1)?.id ?? null,
      },
    };
  }

  if (action.type === 'pane.reveal') {
    const activeView = action.focus ? paneView(action.pane) : null;
    if (!activeView) {
      if (state[action.sessionId] || action.pane === 'chat' || action.pane === 'sessions') {
        return state;
      }
      return { ...state, [action.sessionId]: current };
    }
    if (state[action.sessionId] && current.activeView === activeView) return state;
    return { ...state, [action.sessionId]: { ...current, activeView } };
  }

  if (action.type === 'agent.terminal.output') {
    const existing = current.agentTerminals.findIndex(
      (terminal) => terminal.processId === action.processId
    );
    const agentTerminals = [...current.agentTerminals];
    if (existing >= 0) {
      const terminal = agentTerminals[existing];
      agentTerminals[existing] = {
        ...terminal,
        chunks: [...terminal.chunks, action.chunk].slice(-MAX_AGENT_TERMINAL_CHUNKS),
      };
    } else {
      agentTerminals.push({ processId: action.processId, chunks: [action.chunk] });
    }
    return {
      ...state,
      [action.sessionId]: {
        ...current,
        agentTerminals,
        activeTerminalId: action.processId,
      },
    };
  }

  const agentTerminals = current.agentTerminals.filter(
    (terminal) => terminal.processId !== action.processId
  );
  if (agentTerminals.length === current.agentTerminals.length) return state;
  return {
    ...state,
    [action.sessionId]: {
      ...current,
      agentTerminals,
      activeTerminalId:
        current.activeTerminalId === action.processId
          ? (agentTerminals.at(-1)?.processId ?? null)
          : current.activeTerminalId,
    },
  };
}

export async function readWorkspacePreview(
  state: OriaCoreDesktopWorkspaceState,
  sessionId: string,
  options: PreviewReadOptions,
  readUrl: (
    sessionId: string,
    /** 被读 tab 的 strip id —— B1 宿主化后 scope 按 tab 隔离，读页须按 tab 寻址 */
    tabId: string,
    expectedUrl: string,
    options: PreviewReadOptions
  ) => Promise<BrowserViewReadResult | null>
): Promise<OriaCorePreviewReadResult | null> {
  const session = state[sessionId];
  const tab = session?.previewTabs.find((candidate) => candidate.id === session.activePreviewId);
  if (!tab) return null;
  if (tab.target.kind === 'url') {
    return readUrl(sessionId, tab.id, tab.target.url, options);
  }
  if (tab.target.kind === 'artifact') return null;
  return {
    kind: 'file',
    path: tab.target.path,
    title: tab.target.label,
    url: `file://${tab.target.path}`,
    text: '',
    start: 0,
    end: 0,
    total_chars: 0,
    note: 'File preview — read the file itself with read_file.',
  };
}

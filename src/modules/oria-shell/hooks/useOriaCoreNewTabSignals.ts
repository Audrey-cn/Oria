// 空态新标签页信号（对齐 Legacy WorkspaceHome 的 workspaceCues / fallback 信号）。
// 数据源均来自 Oria Core 现有信号：会话预览与开发服务器网址、
// readWorkspaceChanges（变更数）、terminalSessions + state.agentTerminals（终端会话）。
// 缺信号时以合法空值降级（0 / [] / undefined），不伪造。
import { useEffect, useMemo, useState } from 'react';
import type { AgentRunEvent } from '../../../entities/run';
import type { UseTerminalSessionsReturn } from '../../chat-shell';
import {
  sidePanelNewTabCopy,
  type OriaCoreNewTabLauncherMeta,
  type OriaCoreNewTabSuggestion,
  type OriaCoreSidePanelAddKind,
} from '../components/NewTabPage';

export interface OriaCoreNewTabSignalsInput {
  /** Shared live workspace snapshot from useOriaCoreDesktopChanges, including an explicit zero. */
  changedFileCount?: number;
  sessionId: string;
  language: 'zh' | 'en';
  runEvents: AgentRunEvent[];
  terminalSessions: UseTerminalSessionsReturn;
  agentTerminals: readonly { processId: string }[];
  previewTabs: readonly {
    label?: string;
    target: { kind: string; url?: string; label?: string };
  }[];
  devServerUrl?: string | null;
}

export interface OriaCoreNewTabSignalsResult {
  /** 当前工作区变更文件数（readWorkspaceChanges；不可得时 0）。 */
  changedFileCount: number;
  /** 当前会话的预览及开发服务器网址。 */
  detectedUrls: OriaCoreNewTabSuggestion[];
  /** 「建议」块信号（网址 / 变更 / 终端，带类型标签由页面按 cueKind 生成）。 */
  signals: OriaCoreNewTabSuggestion[];
  /** 动作行 launcher 徽标/状态（changes=变更数，terminal=会话数 + Running）。 */
  launcherMeta: Partial<Record<OriaCoreSidePanelAddKind, OriaCoreNewTabLauncherMeta>>;
}

/**
 * 读取 Oria Core 工作区变更快照得到当前变更文件数。空态页不依赖 changes tab 激活，
 * 因此在启用态之外也读取一次；readWorkspaceChanges 不可得或失败时降级为 0。
 */
function useOriaCoreChangedFileCount(sessionId: string, enabled: boolean): number {
  const [count, setCount] = useState(0);
  useEffect(() => {
    setCount(0);
    if (!enabled) return;
    const read = window.electronAPI?.oriaCore?.readWorkspaceChanges;
    if (!read) return undefined;
    let cancelled = false;
    void read(sessionId)
      .then((value) => {
        if (cancelled) return;
        setCount(value?.changedFiles?.length ?? 0);
      })
      .catch(() => {
        if (!cancelled) setCount(0);
      });
    return () => {
      cancelled = true;
    };
  }, [sessionId, enabled]);
  return count;
}

const PREVIEW_URL_CANDIDATE =
  /(?<![\w./:@-])(?:https?:\/\/(?:\[[^\]\s]+\])?|localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|(?:[\w-]+\.)+local)[^\s<>"'\x60，。；、）)\]}]*/gi;

function isLocalPreviewHost(hostname: string) {
  return (
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname === '0.0.0.0' ||
    hostname === '[::1]' ||
    hostname.endsWith('.local')
  );
}

function parsePreviewUrl(url: string): URL | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed : null;
  } catch {
    return null;
  }
}

export function useOriaCoreNewTabSignals(
  input: OriaCoreNewTabSignalsInput
): OriaCoreNewTabSignalsResult {
  const {
    sessionId,
    language,
    runEvents,
    terminalSessions,
    agentTerminals,
    previewTabs,
    devServerUrl,
  } = input;
  const t = sidePanelNewTabCopy[language];

  const fallbackCount = useOriaCoreChangedFileCount(
    sessionId,
    input.changedFileCount === undefined
  );
  const changedFileCount = input.changedFileCount ?? fallbackCount;

  const detectedUrls = useMemo(() => {
    const urls = new Map<string, OriaCoreNewTabSuggestion>();
    const addUrl = (url: string, title?: string, localOnly = false) => {
      if (urls.size >= 6) return;
      const parsed = parsePreviewUrl(url);
      if (!parsed || (localOnly && !isLocalPreviewHost(parsed.hostname)) || urls.has(parsed.href)) {
        return;
      }
      urls.set(parsed.href, {
        id: 'url:' + parsed.href,
        title:
          title && title !== url && title !== parsed.href ? title : parsed.host + parsed.pathname,
        description: url,
        url,
        cueKind: 'url',
        tone: 'success',
        source: 'artifact',
      });
    };
    for (const { label, target } of previewTabs) {
      if (target.kind === 'url' && target.url)
        addUrl(target.url, label?.trim() || target.label?.trim());
    }
    if (devServerUrl) addUrl(devServerUrl);

    const localToolEvents = runEvents.filter((event) => {
      const tool = event.toolName ?? (event.kind === 'tool' ? event.title : event.kind);
      return event.sessionId === sessionId && /^(?:terminal$|browser(?:$|[._-]))/i.test(tool);
    });
    for (const event of localToolEvents.slice(-8).reverse()) {
      const sources = [
        event.title,
        event.summary,
        event.detail,
        event.result,
        JSON.stringify(event.input),
      ];
      for (const source of sources) {
        for (const [match] of source?.matchAll(PREVIEW_URL_CANDIDATE) ?? []) {
          const candidate = match.replace(/[.,;:!?]+$/, '');
          addUrl(
            /^https?:\/\//i.test(candidate) ? candidate : 'http://' + candidate,
            undefined,
            true
          );
          if (urls.size >= 6) return [...urls.values()];
        }
      }
    }
    return [...urls.values()];
  }, [devServerUrl, previewTabs, runEvents, sessionId]);

  // Only count interactive terminals that actually have user/command output (skip untouched ghost shells).
  const activeInteractiveTerminals = terminalSessions.sessions.filter(
    (session) => session.lines.length > 0
  );
  const terminalSessionCount = activeInteractiveTerminals.length + agentTerminals.length;
  const isTerminalActive = activeInteractiveTerminals.some(
    (session) => session.status === 'running' || session.status === 'starting'
  );
  const terminalCwd = activeInteractiveTerminals[0]?.cwd ?? terminalSessions.activeSession?.cwd;

  // 「建议」块 = 变更/终端等 workspace 信号；检测到的网址单独进 detectedUrls 块，
  // 避免与「检测到网址」块重复渲染（Legacy 将 URL 折叠进 signals，此处为 Hermes 拆分）。
  const signals = useMemo<OriaCoreNewTabSuggestion[]>(() => {
    const list: OriaCoreNewTabSuggestion[] = [];
    if (changedFileCount > 0) {
      list.push({
        id: 'changes',
        title: t.changedFiles,
        description: String(changedFileCount),
        cueKind: 'changes',
        tone: 'success',
        source: 'diff',
      });
    }
    if (terminalSessionCount > 0) {
      list.push({
        id: 'terminal',
        title: t.activeTerminal,
        description: terminalCwd || `${terminalSessionCount} ${t.terminalCount}`,
        cueKind: 'terminal',
        tone: isTerminalActive ? 'success' : 'muted',
        source: 'terminal',
      });
    }
    return list.slice(0, 4);
  }, [changedFileCount, terminalSessionCount, terminalCwd, isTerminalActive, t]);

  const launcherMeta = useMemo<
    Partial<Record<OriaCoreSidePanelAddKind, OriaCoreNewTabLauncherMeta>>
  >(() => {
    const meta: Partial<Record<OriaCoreSidePanelAddKind, OriaCoreNewTabLauncherMeta>> = {};
    if (changedFileCount > 0) {
      meta.changes = { badge: String(changedFileCount) };
    }
    if (terminalSessionCount > 0) {
      meta.terminal = {
        badge: String(terminalSessionCount),
        ...(isTerminalActive
          ? { status: { label: t.terminalLive, tone: 'success' as const, value: terminalCwd } }
          : {}),
      };
    }
    return meta;
  }, [changedFileCount, terminalSessionCount, isTerminalActive, terminalCwd, t]);

  return { changedFileCount, detectedUrls, signals, launcherMeta };
}

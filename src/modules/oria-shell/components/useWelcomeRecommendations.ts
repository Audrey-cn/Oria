import { useEffect, useState } from 'react';
import { canonicalWorkspaceRoot } from '../../../shared/utils/canonicalWorkspaceRoot';
import type { OriaCoreSessionView } from '../model/types';
import type { OriaCoreLogicalProject } from '../model/oriaCoreLogicalProjects';
import { prefetchWorkbenchHistory, workbenchHistoryKey } from '../model/workbenchHistoryPrefetch';
import {
  buildWelcomeRecommendations,
  isWelcomeEvidencePath,
  type WelcomeRecommendation,
} from '../model/welcomeRecommendations';

const WEEK = 7 * 86400000;
const empty: WelcomeRecommendation[] = [];
type Evidence = Parameters<typeof buildWelcomeRecommendations>[0];
function messageText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (!Array.isArray(value)) return '';
  return value
    .flatMap((part) => (part?.type === 'text' && typeof part.text === 'string' ? [part.text] : []))
    .join('\n');
}

async function recentMessages(
  sessionId: string,
  historyKey: string
): Promise<Evidence['messages']> {
  const api = window.electronAPI?.oriaCore;
  if (!api) return [];
  // The prefetch path reads the latest stored page without opening a session or changing its owner.
  const messages = api.prefetchHistoryWindow
    ? (await prefetchWorkbenchHistory(api, sessionId, historyKey))?.messages
    : api.getHistoryWindow
      ? (await api.getHistoryWindow({ sessionId })).messages
      : await api.getHistory?.(sessionId);
  return (messages ?? [])
    .filter((m) => !m.is_error && (m.role === 'user' || m.role === 'assistant'))
    .map((m) => ({ role: m.role, content: messageText(m.content).trim().slice(-2400) }))
    .filter((m) => m.content)
    .slice(-6);
}

async function changes(
  sessionId: string,
  alive: () => boolean
): Promise<Pick<Evidence, 'files' | 'commits' | 'diff'>> {
  const git = window.electronAPI?.gitPanel;
  const status = await git?.getStatus?.({ sessionId, includeRecent: true });
  if (!status) return { files: [], commits: [] };
  const paths = [
    ...new Set(
      [...status.changedFiles, ...status.stagedFiles]
        .map((file) => file.filePath)
        .filter(isWelcomeEvidencePath)
    ),
  ];
  const commits = status.recentCommits?.slice(0, 6) ?? [];
  const changed = new Set(paths);
  const files = [
    ...new Set([...commits.flatMap((c) => c.files.filter((f) => changed.has(f))), ...paths]),
  ].slice(0, 200);
  const filePath = files.find(
    (path) =>
      /\.(?:[cm]?[jt]sx?|py|rs|go|css|html?|md|txt|sql|java|swift|vue)$/i.test(path) &&
      !status.changedFiles.some((file) => file.filePath === path && file.status === 'untracked')
  );
  if (!filePath || !alive() || !git?.getDiff) return { files, commits };
  const staged = !status.changedFiles.some((file) => file.filePath === filePath);
  try {
    const result = await git.getDiff({ sessionId, staged, filePath, patch: true });
    if (result.ok && result.diff && result.diff.length <= 24000)
      return {
        files: [filePath, ...files.filter((p) => p !== filePath)],
        commits,
        diff: result.diff,
      };
  } catch {
    /* A deleted or concurrently staged file can lose its patch. */
  }
  return { files, commits };
}

async function limited<T>(request: Promise<T>, fallback: T): Promise<T> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      request,
      new Promise<T>((resolve) => {
        timeout = setTimeout(() => resolve(fallback), 5000);
      }),
    ]);
  } catch {
    return fallback;
  } finally {
    clearTimeout(timeout);
  }
}

export function useWelcomeRecommendations(
  language: 'zh' | 'en',
  sessions: readonly OriaCoreSessionView[],
  projects: readonly OriaCoreLogicalProject[],
  workspacePath?: string
) {
  // Input is already in current-profile, workbench-only, newest-first order.
  const selected = workspacePath && canonicalWorkspaceRoot(workspacePath);
  const latest = sessions.find(
    (session) =>
      !selected ||
      (session.workspaceKind === 'project' &&
        session.cwd &&
        canonicalWorkspaceRoot(session.cwd) === selected)
  );
  const root = latest?.workspaceKind === 'project' ? latest.cwd : null;
  const project = root
    ? projects.find((p) => canonicalWorkspaceRoot(p.rootPath) === canonicalWorkspaceRoot(root))
    : undefined;
  const name =
    project?.bindings.find((b) => (b.profile || 'default') === (latest?.profile || 'default'))
      ?.name ??
    root?.split(/[\\/]/).filter(Boolean).at(-1) ??
    '';
  const stamp = Date.parse(latest?.updatedAt ?? '');
  const api = window.electronAPI?.oriaCore;
  const available = Boolean(api) || Boolean(root && window.electronAPI?.gitPanel);
  const sessionId =
    available &&
    latest &&
    !latest.running &&
    Number.isFinite(stamp) &&
    stamp <= Date.now() + 60000 &&
    Date.now() - stamp < WEEK
      ? latest.sessionId
      : undefined;
  const historyKey = latest && sessionId ? workbenchHistoryKey(latest) : undefined;
  const key = JSON.stringify([language, historyKey, root, name]);
  const [state, setState] = useState<{
    key: string;
    api: typeof api;
    items: WelcomeRecommendation[];
  }>();
  useEffect(() => {
    if (!sessionId || !historyKey) {
      setState(undefined);
      return;
    }
    let disposed = false;
    let loading = false;
    const refresh = async () => {
      if (loading || disposed || window.electronAPI?.oriaCore !== api) return;
      loading = true;
      // Join the shared prefetch immediately. Wait one microtask before Git
      // and legacy owner-only reads so a discarded effect never issues them.
      const read = () => limited(recentMessages(sessionId, historyKey), []);
      const pending = api?.prefetchHistoryWindow ? read() : undefined;
      await Promise.resolve();
      if (disposed || window.electronAPI?.oriaCore !== api) return;
      const [messages, git] = await Promise.all([
        pending ?? read(),
        root
          ? limited(
              changes(sessionId, () => !disposed),
              { files: [], commits: [] }
            )
          : { files: [], commits: [] },
      ]);
      loading = false;
      if (disposed || window.electronAPI?.oriaCore !== api) return;
      const items = buildWelcomeRecommendations({ language, projectName: name, messages, ...git });
      setState({ key, api, items });
    };
    const expire = window.setTimeout(
      () => {
        disposed = true;
        setState({ key, api, items: empty });
      },
      Math.max(0, stamp + WEEK - Date.now())
    );
    void refresh();
    window.addEventListener('focus', refresh);
    return () => {
      disposed = true;
      window.clearTimeout(expire);
      window.removeEventListener('focus', refresh);
    };
  }, [key, sessionId, historyKey, root, name, language, stamp, api]);
  const current = state?.key === key && state.api === api;
  return {
    latest,
    items: current ? state.items : empty,
    pending: !!sessionId && !current,
    projectName: name,
    target: root ? { workspacePath: root, workspaceName: name } : undefined,
  };
}

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type {
  ChatSession,
  ConversationProfileHandoffWorkflow,
  ProjectItem,
} from '../../../entities/session';
import { tLang } from '../../../shared/i18n';
import type { AppSettings } from '../../../shared/types/app-settings';
import type { SidebarAgentScope } from '../../../widgets/codex-shell';
import { isSessionVisibleInWorkbench } from '../model/coreTurnContract';
import { isOriaCoreTurnCompletion } from '../model/projectOriaCoreEvent';
import { projectOriaCoreAgentWorkspace } from '../model/oriaCoreAgentWorkspace';
import {
  projectOriaCoreArchivedSessions,
  projectOriaCoreProductMessages,
  projectOriaCoreProductSessions,
  projectOriaCoreSemanticArchiveOperation,
} from '../model/projectOriaCoreProductShell';
import type { useOriaCoreChat } from './useOriaCoreChat';
import {
  consumeOriaCoreWorktreeReconcile,
  useOriaCoreManagedWorktreeTasks,
} from './useOriaCoreManagedWorktreeTasks';
import type { useOriaCoreProfiles } from './useOriaCoreProfiles';
import type { useOriaCoreProjects } from './useOriaCoreProjects';

type Chat = ReturnType<typeof useOriaCoreChat>;

interface ShellSessions {
  sessions: ChatSession[];
  workbenchSessions: ChatSession[];
  archivedSessions: ReturnType<typeof projectOriaCoreArchivedSessions>;
  semanticArchiveOperation: ReturnType<typeof projectOriaCoreSemanticArchiveOperation>;
  activeSession: ChatSession | undefined;
  managedWorktrees: ReturnType<typeof useOriaCoreManagedWorktreeTasks>;
}

export function projectOriaCoreWorkbenchSessions(
  sessions: readonly ChatSession[],
  inspectedBotSessionId: string | null,
  activeSessionId: string | null = null,
  workflows: readonly ConversationProfileHandoffWorkflow[] = []
) {
  // A committed handoff is an explicit workbench route. Without its named
  // stages the sidebar incorrectly reports those Profiles as unavailable
  // whenever a fresh launch starts on a blank draft.
  const stages = new Map<
    string,
    ConversationProfileHandoffWorkflow['segments'][number]['durable']
  >();
  for (const workflow of workflows) {
    if (workflow.archivedAt || workflow.root.profile !== null) continue;
    for (const segment of workflow.segments) {
      if (segment.sessionId && segment.handoffId && !segment.deleted && segment.profileAvailable) {
        stages.set(segment.sessionId, segment.durable);
      }
    }
  }
  return sessions.filter((session) => {
    const stage = stages.get(session.id);
    if (
      stage &&
      session.discoveryOwner !== 'bot' &&
      session.oriaCoreProfile === stage.profile &&
      session.storedSessionId === stage.storedSessionId
    )
      return true;
    return isSessionVisibleInWorkbench(
      // Preserve this product projection's legacy empty/default classification.
      // It intentionally consumes only id/profile, not runtime Bot metadata.
      {
        id: session.id,
        profile: !session.oriaCoreProfile || session.oriaCoreProfile === 'default' ? null : 'named',
      },
      { inspectedBotSessionId, activeSessionId }
    );
  });
}

const UNREAD_SESSION_STORAGE_KEY = 'oria:unread-sessions:v1';

function readUnreadSessionIds(): Set<string> | undefined {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(UNREAD_SESSION_STORAGE_KEY) ?? '[]');
    return new Set(
      Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string' && !!id) : []
    );
  } catch {
    return undefined;
  }
}

export function useOriaCoreUnreadSessions(
  activeSessionId: Chat['projection']['activeSessionId'],
  subscribeHostEvents: Chat['subscribeHostEvents']
) {
  const [unreadSessionIds, setUnreadSessionIds] = useState(
    () => readUnreadSessionIds() ?? new Set<string>()
  );
  const unreadRef = useRef(unreadSessionIds);
  const updateUnread = useCallback((id: string, unread?: boolean) => {
    const ids = readUnreadSessionIds() ?? new Set(unreadRef.current);
    const shouldMarkUnread = unread ?? !ids.has(id);
    if (ids.has(id) === shouldMarkUnread) return;
    if (shouldMarkUnread) ids.add(id);
    else ids.delete(id);
    try {
      localStorage.setItem(UNREAD_SESSION_STORAGE_KEY, JSON.stringify([...ids]));
    } catch {
      // Keep unread flags in memory when storage is unavailable.
    }
    unreadRef.current = ids;
    setUnreadSessionIds(ids);
  }, []);
  const toggleSessionUnread = useCallback((id: string) => updateUnread(id), [updateUnread]);

  useLayoutEffect(() => {
    if (activeSessionId) updateUnread(activeSessionId, false);
    return subscribeHostEvents?.((event) => {
      if (
        event.session_id &&
        event.session_id !== activeSessionId &&
        isOriaCoreTurnCompletion(event.type)
      ) {
        updateUnread(event.session_id, true);
      }
    });
  }, [activeSessionId, subscribeHostEvents, updateUnread]);

  useEffect(() => {
    const syncUnread = (event: StorageEvent) => {
      if (event.key !== UNREAD_SESSION_STORAGE_KEY && event.key !== null) return;
      const ids = readUnreadSessionIds();
      if (!ids) return;
      unreadRef.current = ids;
      setUnreadSessionIds(ids);
    };
    window.addEventListener('storage', syncUnread);
    return () => window.removeEventListener('storage', syncUnread);
  }, []);

  const isUnreadBySessionId = useMemo(
    () => Object.fromEntries([...unreadSessionIds].map((id) => [id, true])),
    [unreadSessionIds]
  );
  return { toggleSessionUnread, isUnreadBySessionId };
}

export function useOriaCoreShellSessions(
  chat: Chat,
  projectsController: ReturnType<typeof useOriaCoreProjects>,
  oriaCoreProfiles: ReturnType<typeof useOriaCoreProfiles>,
  inspectedBotSessionId: string | null,
  settings: Pick<AppSettings, 'language'>
): ShellSessions {
  const { projection } = chat;
  const reportOriaCoreError = chat.reportError;
  const [managedBindings, setManagedBindings] = useState<
    Array<{
      bindingId: string;
      owner: { profile: string | null; storedSessionId: string };
    }>
  >([]);
  const refreshManagedBindings = useCallback(async () => {
    const result = await window.electronAPI.worktree?.oriaCore?.reconcile();
    if (!result) {
      reportOriaCoreError('Oria Core worktree reconcile is unavailable.');
      return;
    }
    setManagedBindings(consumeOriaCoreWorktreeReconcile(result, reportOriaCoreError));
  }, [reportOriaCoreError]);
  const managedWorktrees = useOriaCoreManagedWorktreeTasks({
    refreshSessions: chat.reloadSessions,
    refreshProjects: async () => {
      await Promise.all([projectsController.refresh(), refreshManagedBindings()]);
    },
    activateSession: chat.activateSession,
    reportError: chat.reportError,
  });
  useEffect(() => {
    void refreshManagedBindings();
  }, [refreshManagedBindings]);
  const agentNameByProfile = useMemo(
    () => new Map(oriaCoreProfiles.profiles.map((profile) => [profile.profile, profile.name])),
    [oriaCoreProfiles.profiles]
  );
  const sessions = useMemo(
    () =>
      projectOriaCoreProductSessions(
        projection,
        managedBindings,
        projectsController.projects.map((project) => ({
          id: project.oriaCoreProjectId ?? project.id,
          path: project.rootPath,
          profile: project.profile ?? null,
          isAuto: project.isAuto ?? false,
          name: project.name,
          sessionCount: 0,
          lastActive: null,
        })),
        settings.language
      ).map((session) => ({
        ...session,
        oriaCoreProfileLabel: agentNameByProfile.get(session.oriaCoreProfile ?? null),
      })),
    [
      agentNameByProfile,
      managedBindings,
      projection,
      projectsController.projects,
      settings.language,
    ]
  );
  const workbenchSessions = useMemo(
    () =>
      projectOriaCoreWorkbenchSessions(
        sessions,
        inspectedBotSessionId,
        projection.activeSessionId,
        chat.profileHandoffWorkflows
      ),
    [sessions, inspectedBotSessionId, projection.activeSessionId, chat.profileHandoffWorkflows]
  );
  const archivedSessions = useMemo(
    () => projectOriaCoreArchivedSessions(chat.archivedSessions, settings.language),
    [chat.archivedSessions, settings.language]
  );
  const semanticArchiveOperation = useMemo(
    () => projectOriaCoreSemanticArchiveOperation(chat.semanticArchiveOperation),
    [chat.semanticArchiveOperation]
  );
  const activeSession = useMemo(() => {
    const activeId = projection.activeSessionId;
    if (!activeId) return undefined;
    // Hydrated history is not present before the first hydrate completes.
    const history = projection.messages ?? [];
    const found =
      sessions.find((session) => session.id === activeId) ??
      archivedSessions.find((session) => session.id === activeId);
    if (!found) {
      // The active session is in neither partition (e.g. a deny-listed tool
      // session opened through ?sessionId=): present the hydrated history with
      // a minimal identity so the conversation view still renders.
      return {
        id: activeId,
        storedSessionId: activeId,
        title: tLang(settings.language, 'shell.session.defaultTitle'),
        description: '',
        updatedAt: new Date(0),
        messages: projectOriaCoreProductMessages(history, new Date(0)),
        mode: 'auto' as const,
        pinned: false,
        oriaCoreProfile: null,
        kind: 'root' as const,
        workspaceKind: 'projectless' as const,
      };
    }
    // Archived rows carry no message list; the hydrated history of the active
    // session lives in projection.messages (same semantics as recent rows).
    return found.messages.length === 0 && history.length > 0
      ? { ...found, messages: projectOriaCoreProductMessages(history, found.updatedAt) }
      : found;
  }, [
    archivedSessions,
    projection.activeSessionId,
    projection.messages,
    sessions,
    settings.language,
  ]);

  return {
    sessions,
    workbenchSessions,
    archivedSessions,
    semanticArchiveOperation,
    activeSession,
    managedWorktrees,
  };
}

export function useOriaCoreSidebarWorkspace(
  workbenchSessions: ChatSession[],
  projects: ProjectItem[],
  sidebarAgentScope: SidebarAgentScope,
  inspectedBotSessionId: string | null,
  profileHandoffWorkflows: Chat['profileHandoffWorkflows']
) {
  return useMemo(() => {
    const workspace = projectOriaCoreAgentWorkspace(
      workbenchSessions,
      projects,
      sidebarAgentScope,
      profileHandoffWorkflows
    );
    const inspectedSession = workbenchSessions.find(
      (session) => session.id === inspectedBotSessionId
    );
    if (inspectedSession && !workspace.sessions.includes(inspectedSession)) {
      workspace.sessions.push(inspectedSession);
    }
    return workspace;
  }, [
    profileHandoffWorkflows,
    projects,
    workbenchSessions,
    sidebarAgentScope,
    inspectedBotSessionId,
  ]);
}

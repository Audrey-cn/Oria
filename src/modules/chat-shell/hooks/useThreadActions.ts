import { useCallback } from 'react';
import { i18n } from '@/shared/i18n';
import type { AppSettings } from '../../../types';
import type { ChatSession } from '../../../entities/session';
import { copyText } from '../../../shared/utils';
import {
  renderConversationMarkdown,
  downloadMarkdownFile,
} from '../../../features/conversation-export';

interface UseThreadActionsOptions {
  sessions: ChatSession[];
  currentSession: ChatSession;
  language: AppSettings['language'];
  duplicateSession: (id: string, options?: { titleSuffix?: string }) => void | Promise<void>;
  branchSession: (
    id: string,
    messageId: string,
    options?: { titleSuffix?: string }
  ) => void | Promise<boolean>;
}

function threadContent(session: ChatSession, exportLanguage?: 'zh' | 'en') {
  return renderConversationMarkdown(session.messages, {
    title: session.title,
    language: exportLanguage,
  });
}

export function useThreadActions({
  sessions,
  currentSession,
  language,
  duplicateSession,
  branchSession,
}: UseThreadActionsOptions) {
  const copySessionId = useCallback((id: string) => {
    void copyText(id);
  }, []);

  const copyWorkingDirectory = useCallback(
    (id: string) => {
      const session = sessions.find((item) => item.id === id);
      if (session?.workspaceRoot) void copyText(session.workspaceRoot);
    },
    [sessions]
  );

  const copySessionMarkdown = useCallback(
    (id: string) => {
      const session = sessions.find((item) => item.id === id);
      if (!session) return;
      void copyText(`# ${session.title}\n\n${threadContent(session)}`.trim());
    },
    [sessions]
  );

  const copySessionDeeplink = useCallback((id: string) => {
    void copyText(`oria://threads/${encodeURIComponent(id)}`);
  }, []);

  const openSessionInNewWindow = useCallback(
    async (sessionId?: string) => {
      const targetSessionId = sessionId ?? currentSession.id;
      if (!targetSessionId) return;

      const result = await window.electronAPI?.openThreadWindow?.(targetSessionId);
      if (result && !result.ok) {
        console.error('[ChatShell] Failed to open thread window:', result.error);
      }
    },
    [currentSession.id]
  );

  const duplicateThread = useCallback(
    (id: string) => {
      void duplicateSession(id, {
        titleSuffix: i18n.t('chat.threadactions.copySuffix'),
      });
    },
    [duplicateSession]
  );

  // Codex "branch to new chat" 同构：从指定消息分叉出新会话（含该消息前的历史）。
  const branchThread = useCallback(
    (id: string, messageId: string) => {
      void branchSession(id, messageId, {
        titleSuffix: i18n.t('chat.threadactions.branchSuffix'),
      });
    },
    [branchSession]
  );

  // T-7 fork: full session fork (duplicate) or message-level fork (branch).
  const forkThread = useCallback(
    (id: string, fromMessageId?: string) => {
      if (fromMessageId) {
        void branchSession(id, fromMessageId, {
          titleSuffix: i18n.t('chat.threadactions.branchSuffix'),
        });
      } else {
        void duplicateSession(id, {
          titleSuffix: i18n.t('chat.threadactions.copySuffix'),
        });
      }
    },
    [duplicateSession, branchSession]
  );

  const copyCurrentTitle = useCallback(() => {
    void copyText(currentSession.title);
  }, [currentSession.title]);

  const copyCurrentThreadId = useCallback(() => {
    void copyText(currentSession.id);
  }, [currentSession.id]);

  const copyCurrentContent = useCallback(() => {
    void copyText(threadContent(currentSession));
  }, [currentSession]);

  const exportCurrentThread = useCallback(async () => {
    const threadActionCopy = { locale: language === 'zh' ? ('zh' as const) : ('en' as const) };
    const content = threadContent(currentSession, threadActionCopy.locale);
    const defaultPath = `${currentSession.title || 'thread'}.md`;

    if (window.electronAPI?.filesystem?.saveFile) {
      await window.electronAPI.filesystem.saveFile(defaultPath, content);
      return;
    }

    downloadMarkdownFile(content, defaultPath);
  }, [currentSession, language]);

  return {
    copySessionId,
    copyWorkingDirectory,
    copySessionMarkdown,
    copySessionDeeplink,
    openSessionInNewWindow,
    duplicateThread,
    branchThread,
    forkThread,
    copyCurrentTitle,
    copyCurrentThreadId,
    copyCurrentContent,
    exportCurrentThread,
  };
}

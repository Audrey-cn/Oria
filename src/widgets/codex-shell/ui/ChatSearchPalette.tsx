// 镜像自 Codex v26.818.41509 · 逻辑重写 / 文案逐字转录
import { useCallback, useMemo, useState } from 'react';
import { CommandPalette, type CommandItem } from '../../../shared/ui/CommandPalette';
import type { ChatSession, ProjectItem } from '../../../entities/session';
import { workbenchDiscoverySessions } from '../../../shared/lib/sessionOwnership';
import type { TaskStatus } from '../model/sidebar-types';
import { buildChatSearchCommands } from './chat-search-commands';
import { shellCopy } from './shell.utils';

export interface ChatSearchPaletteProps {
  isOpen: boolean;
  onClose: () => void;
  sessions: ChatSession[];
  projects: ProjectItem[];
  language: string;
  taskStatusBySessionId?: Readonly<Record<string, TaskStatus>>;
  queuedTurnCountBySessionId?: Readonly<Record<string, number>>;
  isResponding?: boolean;
  currentSessionId?: string;
  /** Codex settings-command-menu-section-items：直跳设置 section 的预构建条目。 */
  settingsCommands?: CommandItem[];
  onSelectProject?: (project: ProjectItem) => void;
  onSelectSession: (sessionId: string, options?: { inspectAttention?: boolean }) => void;
  onCreateChat: () => void;
  onStopCurrentTask: () => void;
}

/** The shell and sidebar share one centered search dialog and query state. */
export function ChatSearchPalette({
  isOpen,
  onClose,
  sessions,
  projects,
  language,
  taskStatusBySessionId,
  queuedTurnCountBySessionId,
  isResponding,
  currentSessionId,
  settingsCommands,
  onSelectProject,
  onSelectSession,
  onCreateChat,
  onStopCurrentTask,
}: ChatSearchPaletteProps) {
  const t = shellCopy[language === 'zh' ? 'zh' : 'en'];
  const [query, setQuery] = useState('');
  const hasQuery = query.trim().length > 0;
  const discoverySessions = useMemo(() => workbenchDiscoverySessions(sessions), [sessions]);

  const options = useMemo(
    () => ({
      sessions: discoverySessions,
      projects,
      language,
      settingsCommands,
      taskStatusBySessionId,
      queuedTurnCountBySessionId,
      isResponding,
      currentSessionId,
      onSelectProject,
      onSelectSession,
      onCreateChat,
      onStopCurrentTask,
    }),
    [
      discoverySessions,
      projects,
      language,
      settingsCommands,
      taskStatusBySessionId,
      queuedTurnCountBySessionId,
      isResponding,
      currentSessionId,
      onSelectProject,
      onSelectSession,
      onCreateChat,
      onStopCurrentTask,
    ]
  );
  const commands = useMemo(() => buildChatSearchCommands(options, query), [options, query]);

  // Codex recentThreadSelectionAnnouncement applies to chat rows only; quick
  // actions stay silent.
  const formatAnnouncement = useCallback(
    ({
      command,
      position,
      count,
    }: {
      command: { id: string; label: string };
      position: number;
      count: number;
    }) => {
      if (!command.id.startsWith('chat-search:')) return undefined;
      return t.recentThreadSelectionAnnouncement
        .replace('{title}', command.label)
        .replace('{position}', String(position))
        .replace('{count}', String(count));
    },
    [t]
  );

  return (
    <div data-chat-search-palette>
      <CommandPalette
        isOpen={isOpen}
        onClose={onClose}
        commands={commands}
        query={query}
        onQueryChange={setQuery}
        description={t.commandMenuDescription}
        placeholder={hasQuery ? t.chatSearchPlaceholder : t.unifiedSearchPlaceholder}
        emptyLabel={discoverySessions.length === 0 ? t.noChatsEmptyState : t.chatSearchNoResults}
        ariaLabel={t.commandMenuTitle}
        announcement={formatAnnouncement}
      />
    </div>
  );
}

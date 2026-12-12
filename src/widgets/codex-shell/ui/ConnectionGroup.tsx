import { ChevronRight, Monitor } from 'lucide-react';
import { useSidebarStore } from '../model/useSidebarStore';
import { ThreadRow } from './ThreadRow';
import { sidebarRail } from './sidebarRail';
import { shellCopy } from './shell.utils';
import type { ChatSession } from '../../../entities/session';
import type { AppSettings } from '../../../types';
import type { SidebarConnection, SidebarSubagentSummary, TaskStatus } from '../model/sidebar-types';
import type { ConversationSelectionProps } from '../model/conversation-management';

interface ConnectionGroupProps extends ConversationSelectionProps {
  connection: SidebarConnection;
  sessions: ChatSession[];
  currentSessionId: string;
  settings: AppSettings;
  taskStatusBySessionId?: Readonly<Record<string, TaskStatus>>;
  subagentSummaryBySessionId?: Readonly<Record<string, SidebarSubagentSummary>>;
  queuedTurnCountBySessionId?: Readonly<Record<string, number>>;
  pausedTurnQueueBySessionId?: Readonly<Record<string, boolean>>;
  onSelect: (id: string) => void;
  onContextMenu: (event: React.MouseEvent, sessionId: string) => void;
}

const statusDot: Record<string, string> = {
  connected: 'bg-success',
  disconnected: 'bg-text-500',
  error: 'bg-danger',
};

export function ConnectionGroup({
  connection,
  sessions,
  currentSessionId,
  settings,
  taskStatusBySessionId = {},
  subagentSummaryBySessionId = {},
  queuedTurnCountBySessionId = {},
  pausedTurnQueueBySessionId = {},
  isManagingConversations = false,
  selectedSessionIds,
  onToggleConversationSelection,
  onSelect,
  onContextMenu,
}: ConnectionGroupProps) {
  const collapsedGroups = useSidebarStore((s) => s.collapsedGroups);
  const toggleGroupCollapsed = useSidebarStore((s) => s.toggleGroupCollapsed);
  const isCollapsed = collapsedGroups[connection.id] ?? false;
  const t = shellCopy[settings.language === 'zh' ? 'zh' : 'en'];

  return (
    <div data-sidebar-connection-group={connection.id}>
      <div className={`${sidebarRail.row} ${sidebarRail.rowIdle}`}>
        <button
          type="button"
          onClick={() => toggleGroupCollapsed(connection.id)}
          className={sidebarRail.iconButton}
        >
          <ChevronRight
            size={12}
            className={`transition-transform ${isCollapsed ? '' : 'rotate-90'}`}
          />
        </button>
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <span className={`h-1 w-1 shrink-0 rounded-full ${statusDot[connection.status]}`} />
          <Monitor size={16} className="shrink-0 text-text-500" />
          <span className={`truncate font-medium text-text-200 ${sidebarRail.title}`}>
            {connection.name}
          </span>
          <span className="truncate text-[11px] leading-4 text-text-500">{connection.host}</span>
        </div>
      </div>
      {!isCollapsed && sessions.length > 0 && (
        <div className="mt-0.5 space-y-0.5">
          {sessions.map((session) => (
            <ThreadRow
              key={session.id}
              session={session}
              currentSessionId={currentSessionId}
              taskStatus={taskStatusBySessionId[session.id] ?? 'idle'}
              subagentSummary={subagentSummaryBySessionId[session.id]}
              queuedTurnCount={queuedTurnCountBySessionId[session.id] ?? 0}
              queuePaused={pausedTurnQueueBySessionId[session.id] ?? false}
              language={settings.language}
              nested
              selectionLabel={t.selectConversation}
              isManaging={isManagingConversations}
              isSelected={selectedSessionIds?.has(session.id)}
              onSelect={onSelect}
              onToggleSelection={onToggleConversationSelection}
              onContextMenu={onContextMenu}
            />
          ))}
        </div>
      )}
    </div>
  );
}

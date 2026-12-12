import { ChevronRight, GitBranch, ShieldAlert, Trash2 } from 'lucide-react';
import { tLang } from '../../../shared/i18n';
import { useEffect } from 'react';
import type { AppSettings } from '../../../types';
import type { SidebarSubagentSummary, TaskStatus } from '../model/sidebar-types';
import type { SidebarWorkflowGroup } from '../model/sidebar-projection';
import {
  isSidebarWorkflowSegmentSelectable,
  profileHandoffCollapseKey,
} from '../model/sidebar-projection';
import { useSidebarStore } from '../model/useSidebarStore';
import { ProfileHandoffWorkflowMenu } from './ProfileHandoffWorkflowMenu';
import { sidebarRail } from './sidebarRail';
import { ThreadRow } from './ThreadRow';

interface ProfileHandoffWorkflowGroupProps {
  group: SidebarWorkflowGroup;
  currentSessionId: string;
  language: AppSettings['language'];
  taskStatusBySessionId?: Readonly<Record<string, TaskStatus>>;
  subagentSummaryBySessionId?: Readonly<Record<string, SidebarSubagentSummary>>;
  queuedTurnCountBySessionId?: Readonly<Record<string, number>>;
  pausedTurnQueueBySessionId?: Readonly<Record<string, boolean>>;
  isManagingConversations?: boolean;
  selectedSessionIds?: ReadonlySet<string>;
  onToggleConversationSelection?: (id: string) => void;
  onSelect: (id: string) => void;
  onContextMenu: (event: React.MouseEvent, sessionId: string) => void;
  onRenameWorkflow?: (workflowId: string, title: string) => void;
  onArchiveWorkflow?: (workflowId: string) => void;
}

function profileLabel(profile: string | null, language: AppSettings['language']): string {
  if (profile === null) return tLang(language, 'profile.mainAgent');
  const normalized = profile
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
  return `${normalized || profile} Agent`;
}

export function ProfileHandoffWorkflowGroup({
  group,
  currentSessionId,
  language,
  taskStatusBySessionId = {},
  subagentSummaryBySessionId = {},
  queuedTurnCountBySessionId = {},
  pausedTurnQueueBySessionId = {},
  isManagingConversations = false,
  selectedSessionIds,
  onToggleConversationSelection,
  onSelect,
  onContextMenu,
  onRenameWorkflow,
  onArchiveWorkflow,
}: ProfileHandoffWorkflowGroupProps) {
  const collapseKey = profileHandoffCollapseKey(group.workflow.workflowId);
  const collapsedGroups = useSidebarStore((state) => state.collapsedGroups);
  const toggleGroupCollapsed = useSidebarStore((state) => state.toggleGroupCollapsed);
  const containsActive = group.segments.some((item) => item.session?.id === currentSessionId);
  const isCollapsed = Boolean(collapsedGroups[collapseKey]);
  const copy =
    language === 'zh'
      ? {
          segments: '个阶段',
          from: '来自',
          unavailable: 'Profile 不可用',
          deleted: '源对话已删除',
        }
      : {
          segments: 'segments',
          from: 'From',
          unavailable: 'Profile unavailable',
          deleted: 'Source conversation deleted',
        };

  useEffect(() => {
    if (containsActive && collapsedGroups[collapseKey]) toggleGroupCollapsed(collapseKey);
  }, [collapseKey, collapsedGroups, containsActive, toggleGroupCollapsed]);

  return (
    <div data-profile-handoff-workflow={group.workflow.workflowId}>
      <div className={`${sidebarRail.row} min-h-9 h-auto py-1`}>
        <button
          type="button"
          aria-expanded={!isCollapsed}
          onClick={() => toggleGroupCollapsed(collapseKey)}
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
        >
          <ChevronRight
            size={12}
            aria-hidden="true"
            className={`shrink-0 transition-transform ${isCollapsed ? '' : 'rotate-90'}`}
          />
          <GitBranch size={16} aria-hidden="true" className="shrink-0 text-text-500" />
          <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-text-200">
            {group.workflow.title}
          </span>
          <span className="shrink-0 text-[10px] text-text-500">
            {group.segments.length} {copy.segments}
          </span>
        </button>
        {!isManagingConversations ? (
          <ProfileHandoffWorkflowMenu
            workflowId={group.workflow.workflowId}
            title={group.workflow.title}
            language={language === 'zh' ? 'zh' : 'en'}
            archiveProfileGroups={group.segments.reduce<
              Array<{ profile: string | null; sessionIds: string[] }>
            >((profiles, item) => {
              if (!isSidebarWorkflowSegmentSelectable(item) || !item.session) return profiles;
              const existing = profiles.find(
                (candidate) => candidate.profile === item.segment.durable.profile
              );
              if (existing) existing.sessionIds.push(item.session.id);
              else
                profiles.push({
                  profile: item.segment.durable.profile,
                  sessionIds: [item.session.id],
                });
              return profiles;
            }, [])}
            onRename={onRenameWorkflow}
            onArchive={onArchiveWorkflow}
          />
        ) : null}
      </div>
      {!isCollapsed ? (
        <div className="space-y-0.5">
          {group.segments.map(({ segment, session, sourceOrdinal }) => {
            const agentLabel = profileLabel(segment.durable.profile, language);
            const sourceLabel =
              sourceOrdinal === null ? undefined : `${copy.from} ${sourceOrdinal + 1}`;
            const unavailable = segment.deleted || !segment.profileAvailable || !session;
            if (unavailable) {
              const unavailableLabel = segment.deleted ? copy.deleted : copy.unavailable;
              return (
                <div
                  key={`${segment.durable.profile ?? 'default'}:${segment.durable.storedSessionId}`}
                  data-testid="profile-handoff-segment"
                  data-depth="1"
                  className={`${sidebarRail.row} min-h-11 h-auto items-start py-1.5 text-text-500`}
                >
                  <span aria-hidden="true" className="w-6 shrink-0 self-center" />
                  <button
                    type="button"
                    disabled
                    data-profile-handoff-unavailable={segment.deleted ? 'deleted' : 'profile'}
                    className="flex min-w-0 flex-1 cursor-not-allowed flex-col text-left"
                  >
                    <span className="flex min-w-0 items-center gap-1.5 text-[13px] leading-5">
                      {segment.deleted ? (
                        <Trash2 size={12} aria-hidden="true" className="shrink-0" />
                      ) : (
                        <ShieldAlert size={12} aria-hidden="true" className="shrink-0" />
                      )}
                      <span className="truncate">
                        {segment.deleted ? unavailableLabel : segment.title}
                      </span>
                    </span>
                    <span className="mt-0.5 flex min-w-0 gap-1.5 text-[10px] leading-4">
                      <span>{agentLabel}</span>
                      {!segment.deleted ? <span>{unavailableLabel}</span> : null}
                      {sourceLabel ? <span>{sourceLabel}</span> : null}
                    </span>
                  </button>
                </div>
              );
            }
            return (
              <div key={session.id} data-testid="profile-handoff-segment" data-depth="1">
                <ThreadRow
                  session={session}
                  currentSessionId={currentSessionId}
                  depth={1}
                  taskStatus={taskStatusBySessionId[session.id] ?? 'idle'}
                  subagentSummary={subagentSummaryBySessionId[session.id]}
                  queuedTurnCount={queuedTurnCountBySessionId[session.id] ?? 0}
                  queuePaused={pausedTurnQueueBySessionId[session.id] ?? false}
                  language={language}
                  profileLabel={agentLabel}
                  sourceLabel={sourceLabel}
                  isManaging={isManagingConversations}
                  isSelected={selectedSessionIds?.has(session.id)}
                  onSelect={onSelect}
                  onToggleSelection={onToggleConversationSelection}
                  onContextMenu={onContextMenu}
                />
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

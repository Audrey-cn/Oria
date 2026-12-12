import { tLang } from '../../../shared/i18n';
import type { CommandItem } from '../../../shared/ui/CommandPalette';
import type { ChatSession, ProjectItem } from '../../../entities/session';
import type { TaskStatus } from '../model/sidebar-types';
import { shellCopy } from './shell.utils';
import { requestGatewayRestartManagement } from './GatewayStatusDot';

/** Build quick actions, conversations and project navigation for unified search. */

export interface ChatSearchCommandOptions {
  sessions: ChatSession[];
  projects: ProjectItem[];
  language: string;
  taskStatusBySessionId?: Readonly<Record<string, TaskStatus>>;
  queuedTurnCountBySessionId?: Readonly<Record<string, number>>;
  isResponding?: boolean;
  currentSessionId?: string;
  /** Codex settings-command-menu-section-items：命令面板直跳设置 section 的条目。 */
  settingsCommands?: CommandItem[];
  onSelectProject?: (project: ProjectItem) => void;
  onSelectSession: (sessionId: string, options?: { inspectAttention?: boolean }) => void;
  onCreateChat: () => void;
  onStopCurrentTask: () => void;
}

const NEEDS_ATTENTION: ReadonlySet<TaskStatus> = new Set([
  'needs-input',
  'needs-approval',
  'failed',
]);

export const RECENT_CHATS_LIMIT = 25;
const MESSAGE_KEYWORD_LIMIT = 4000;
const SNIPPET_BEFORE = 36;
const SNIPPET_AFTER = 72;
/** Kept in sync with the task switcher dictionary it replaces (LegacyChatShell batch-1). */
const STATUS_LABELS: Record<string, Record<TaskStatus, string>> = {
  zh: {
    idle: '空闲',
    queued: '排队中',
    running: '运行中',
    'needs-input': '需要输入',
    'needs-approval': '需要批准',
    failed: '失败',
    completed: '已完成',
  },
  en: {
    idle: 'Idle',
    queued: 'Queued',
    running: 'Running',
    'needs-input': 'Needs input',
    'needs-approval': 'Needs approval',
    failed: 'Failed',
    completed: 'Completed',
  },
};

export function buildQueueLabel(language: string, count: number): string {
  return language === 'zh' ? `队列 ${count}` : `Queue ${count}`;
}

interface MessageMatch {
  snippet: string;
}

function matchQuery(session: ChatSession, query: string): MessageMatch | null {
  const message = session.messages.find((m) => m.content.toLowerCase().includes(query));
  if (!message) return null;
  const content = message.content.replace(/\s+/g, ' ').trim();
  const index = content.toLowerCase().indexOf(query);
  const start = Math.max(0, index - SNIPPET_BEFORE);
  const end = Math.min(content.length, index + query.length + SNIPPET_AFTER);
  const snippet = `${start > 0 ? '…' : ''}${content.slice(start, end)}${
    end < content.length ? '…' : ''
  }`;
  return { snippet };
}

function buildRow(
  options: ChatSearchCommandOptions,
  session: ChatSession,
  category: string,
  snippet?: string
): CommandItem {
  const t = shellCopy[options.language === 'zh' ? 'zh' : 'en'];
  const status = options.taskStatusBySessionId?.[session.id] ?? 'idle';
  const queuedCount = options.queuedTurnCountBySessionId?.[session.id] ?? 0;
  const statusLabel = STATUS_LABELS[options.language === 'zh' ? 'zh' : 'en'][status];
  const projectName = session.projectId
    ? options.projects.find((project) => project.id === session.projectId)?.name
    : undefined;
  const secondaryParts = [projectName, status !== 'idle' ? statusLabel : undefined];
  if (queuedCount > 0) secondaryParts.push(buildQueueLabel(options.language, queuedCount));
  if (snippet) secondaryParts.push(snippet);
  const secondary = secondaryParts.filter(Boolean).join(' · ');
  const messageKeywords = session.messages
    .map((message) => message.content)
    .join(' ')
    .slice(0, MESSAGE_KEYWORD_LIMIT);
  return {
    id: `chat-search:${session.id}`,
    label: session.title || t.untitledThread,
    category,
    secondary: secondary || undefined,
    keywords: [session.description, messageKeywords, 'task', '任务'].filter(Boolean),
    handler: () =>
      options.onSelectSession(
        session.id,
        NEEDS_ATTENTION.has(status) ? { inspectAttention: true } : undefined
      ),
  };
}

export function buildChatSearchCommands(
  options: ChatSearchCommandOptions,
  query: string
): CommandItem[] {
  const t = shellCopy[options.language === 'zh' ? 'zh' : 'en'];
  const suggested: CommandItem[] = [
    {
      id: 'quick:create-chat',
      label: t.createChat,
      category: t.suggestedGroup,
      handler: options.onCreateChat,
    },
  ];
  if (options.isResponding && options.currentSessionId) {
    suggested.push({
      id: 'quick:stop-task',
      label: tLang(options.language, 'chat.stopCurrentTask'),
      category: t.suggestedGroup,
      keywords: ['stop', 'cancel', '停止'],
      handler: options.onStopCurrentTask,
    });
  }
  suggested.push({
    id: 'quick:restart-oria-core-gateway',
    label: options.language === 'zh' ? '重启 Oria Core 网关' : 'Restart Oria Core gateway',
    category: t.suggestedGroup,
    keywords: ['Oria', 'Oria Core', 'gateway', 'restart', '重启网关', '重启 网关'],
    handler: requestGatewayRestartManagement,
  });

  const trimmed = query.trim().toLowerCase();
  const byRecent = [...options.sessions].sort(
    (a, b) => b.updatedAt.getTime() - a.updatedAt.getTime()
  );

  const settingsMatches = (options.settingsCommands ?? []).filter((command) => {
    if (!trimmed) return false;
    return [command.label, ...(command.keywords ?? [])].join(' ').toLowerCase().includes(trimmed);
  });

  const selectProject = options.onSelectProject;
  const projectCommands: CommandItem[] = selectProject
    ? options.projects
        .filter(
          (project) =>
            !trimmed || `${project.name} ${project.rootPath}`.toLowerCase().includes(trimmed)
        )
        .map((project) => ({
          id: `project-search:${project.id}`,
          label: project.name,
          category: t.projectsGroup,
          secondary: project.rootPath,
          keywords: [project.name, project.rootPath],
          handler: () => selectProject(project),
        }))
    : [];

  if (!trimmed) {
    const pinned = byRecent
      .filter((session) => session.pinned)
      .map((session) => buildRow(options, session, t.conversationsGroup));
    const recent = byRecent
      .filter((session) => !session.pinned)
      .slice(0, RECENT_CHATS_LIMIT)
      .map((session) => buildRow(options, session, t.conversationsGroup));
    return [...suggested, ...pinned, ...recent, ...projectCommands];
  }

  const matched = byRecent.flatMap((session) => {
    const titleHit = session.title.toLowerCase().includes(trimmed);
    const descriptionHit = session.description.toLowerCase().includes(trimmed);
    if (titleHit || descriptionHit) return [buildRow(options, session, t.conversationsGroup)];
    const match = matchQuery(session, trimmed);
    return match ? [buildRow(options, session, t.conversationsGroup, match.snippet)] : [];
  });
  return [...suggested, ...settingsMatches, ...matched, ...projectCommands];
}

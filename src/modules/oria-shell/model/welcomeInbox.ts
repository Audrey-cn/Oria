import type { BotTaskRecord } from '../../../../electron/modules/bot-task-ledger/types';
import type { WelcomePromptWorkspace } from '../../../features/usage-tracking';
import { hasPendingApproval } from '../../bot-shell';
import type {
  OriaCoreApprovalCollection,
  OriaCoreApprovalView,
  OriaCorePendingPrompt,
  OriaCoreSessionView,
} from './types';

export const INBOX_DELIVERY_HOME_TTL_MS = 48 * 60 * 60 * 1000;
export const INBOX_DELIVERY_DROP_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export type WelcomeInboxCategory = 'confirm' | 'delivery';

interface WelcomeInboxItemBase {
  id: string;
  category: WelcomeInboxCategory;
  timestamp: number;
  title: string;
  summary: string;
  sourceLabel: string;
  workspace?: WelcomePromptWorkspace;
}

export interface WelcomeInboxApprovalItem extends WelcomeInboxItemBase {
  category: 'confirm';
  kind: 'approval';
  approval: OriaCoreApprovalView;
  session: OriaCoreSessionView;
}

export interface WelcomeInboxPromptItem extends WelcomeInboxItemBase {
  category: 'confirm';
  kind: 'prompt';
  prompt: OriaCorePendingPrompt;
  session: OriaCoreSessionView;
}

export interface WelcomeInboxTaskApprovalItem extends WelcomeInboxItemBase {
  category: 'confirm';
  kind: 'task-approval';
  task: BotTaskRecord;
}

export interface WelcomeInboxTaskDeliveryItem extends WelcomeInboxItemBase {
  category: 'delivery';
  kind: 'task-delivery';
  cooledFromHome: boolean;
  task: BotTaskRecord;
}

export type WelcomeInboxItem =
  | WelcomeInboxApprovalItem
  | WelcomeInboxPromptItem
  | WelcomeInboxTaskApprovalItem
  | WelcomeInboxTaskDeliveryItem;

export interface BuildWelcomeInboxInput {
  language: 'zh' | 'en';
  now: number;
  sessions: readonly OriaCoreSessionView[];
  approvals?: OriaCoreApprovalCollection;
  prompts?: Record<string, OriaCorePendingPrompt>;
  tasks: readonly BotTaskRecord[];
}

export interface WelcomeInboxSnapshot {
  items: readonly WelcomeInboxItem[];
  homeItems: readonly WelcomeInboxItem[];
  primary: WelcomeInboxItem | null;
  homeCount: number;
  nextTransitionAt: number;
}

function basename(path?: string | null): string | undefined {
  const cleaned = path?.trim().replace(/[\\/]+$/, '');
  if (!cleaned) return undefined;
  return cleaned.split(/[\\/]/).filter(Boolean).at(-1);
}

function normalizeTimestamp(raw: number | undefined, fallback = 0): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return fallback;
  // Normalize Unix seconds (< 1e11) to milliseconds.
  return raw < 100_000_000_000 ? raw * 1000 : raw;
}

function sessionTimestamp(session: OriaCoreSessionView): number {
  const parsed = Date.parse(session.updatedAt ?? '');
  return Number.isFinite(parsed) ? parsed : 0;
}

function sessionWorkspace(
  session?: OriaCoreSessionView | null
): WelcomePromptWorkspace | undefined {
  if (!session) return undefined;
  const workspacePath = session.cwd?.trim() || undefined;
  const projectId = session.projectId?.trim() || undefined;
  const workspaceName = basename(workspacePath);
  if (!workspacePath && !projectId) return undefined;
  return {
    projectId,
    workspacePath,
    workspaceName,
    title: session.title ?? undefined,
  };
}

function taskWorkspace(
  task: BotTaskRecord,
  sessionById: ReadonlyMap<string, OriaCoreSessionView>
): WelcomePromptWorkspace | undefined {
  const linkedSession = task.sessionId ? sessionById.get(task.sessionId) : undefined;
  const workspacePath = task.cwd?.trim() || linkedSession?.cwd?.trim() || undefined;
  const projectId = linkedSession?.projectId?.trim() || undefined;
  const workspaceName = basename(workspacePath);
  if (!workspacePath && !projectId) return undefined;
  return {
    projectId,
    workspacePath,
    workspaceName,
    title: task.title || undefined,
  };
}

function extractPromptText(prompt: OriaCorePendingPrompt): string {
  const payload = prompt.payload;
  const direct = [payload.question, payload.message, payload.summary, payload.prompt, payload.title]
    .find((v): v is string => typeof v === 'string' && v.trim().length > 0)
    ?.trim();
  if (direct) return direct;
  if (Array.isArray(payload.questions)) {
    for (const q of payload.questions) {
      if (q && typeof q === 'object') {
        const text =
          (q as Record<string, unknown>).question ?? (q as Record<string, unknown>).prompt;
        if (typeof text === 'string' && text.trim()) return text.trim();
      }
    }
  }
  return '';
}

/**
 * Matches the routine identity strategy used by electron/modules/bot-task-runner/service.ts
 * so recurring/overnight deliveries replace stale unacknowledged runs from the same source.
 */
function recurringDeliveryKey(task: BotTaskRecord): string | null {
  const metadata = task.metadata;
  const scheduled = ['cron_interval', 'scheduled', 'routine'].includes(
    String(metadata?.triggerType ?? '')
  );
  const explicitId = [
    metadata?.routineId,
    metadata?.scheduleId,
    metadata?.automationId,
    ...(scheduled || task.tier === 'overnight' ? [metadata?.triggerKey] : []),
  ].find((value): value is string => typeof value === 'string' && value.trim().length > 0);
  if (explicitId) return `routine:${explicitId.trim()}`;
  if (scheduled || task.tier === 'overnight') {
    const normalizedTitle = (task.title || task.prompt || '').trim().toLowerCase();
    if (normalizedTitle) {
      return `scheduled:${task.botId}:${task.groupId ?? ''}:${normalizedTitle}`;
    }
  }
  return null;
}

export function buildWelcomeInbox({
  language,
  now,
  sessions,
  approvals,
  prompts,
  tasks,
}: BuildWelcomeInboxInput): WelcomeInboxSnapshot {
  const zh = language === 'zh';
  const untitled = zh ? '未命名对话' : 'Untitled conversation';
  const workbenchLabel = zh ? '工作台对话' : 'Workbench';
  const companionLabel = zh ? '伙伴任务' : 'Companion task';
  const overnightLabel = zh ? '夜间任务' : 'Overnight task';

  const sessionById = new Map(sessions.map((session) => [session.sessionId, session]));
  let nextTransitionAt = Infinity;
  const trackTransition = (at: number) => {
    if (Number.isFinite(at) && at > now && at < nextTransitionAt) {
      nextTransitionAt = at;
    }
  };

  const confirmItems: (
    WelcomeInboxApprovalItem | WelcomeInboxPromptItem | WelcomeInboxTaskApprovalItem
  )[] = [];

  for (const session of sessions) {
    const sessionName = basename(session.cwd);
    const sourceBase = sessionName ? `${sessionName} · ${workbenchLabel}` : workbenchLabel;

    const pendingPrompt = prompts?.[session.sessionId];
    if (pendingPrompt) {
      const promptText = extractPromptText(pendingPrompt);
      confirmItems.push({
        id: JSON.stringify(['prompt', pendingPrompt.sessionId, pendingPrompt.requestId]),
        category: 'confirm',
        kind: 'prompt',
        timestamp: sessionTimestamp(session),
        title: session.title?.trim() || promptText || untitled,
        summary:
          promptText ||
          (zh ? '需要你的补充确认后才能继续。' : 'Waiting for your input to continue.'),
        sourceLabel: sourceBase,
        workspace: sessionWorkspace(session),
        prompt: pendingPrompt,
        session,
      });
    }

    const sessionApprovals = Object.values(approvals?.[session.sessionId] ?? {});
    for (const approval of sessionApprovals) {
      if (approval.status !== 'pending' || approval.submittingChoice) continue;
      const expiresMs = normalizeTimestamp(approval.expiresAt);
      if (expiresMs <= now) continue;
      trackTransition(expiresMs);

      confirmItems.push({
        id: JSON.stringify(['approval', approval.sessionId, approval.approvalId]),
        category: 'confirm',
        kind: 'approval',
        timestamp: normalizeTimestamp(approval.createdAt, sessionTimestamp(session)),
        title:
          session.title?.trim() ||
          approval.description?.trim() ||
          approval.command?.trim() ||
          untitled,
        summary: approval.description?.trim() || approval.command?.trim() || '',
        sourceLabel: sourceBase,
        workspace: sessionWorkspace(session),
        approval,
        session,
      });
    }
  }

  const rawDeliveries: {
    task: BotTaskRecord;
    deliveredAt: number;
    cooledFromHome: boolean;
    dedupeKey: string | null;
  }[] = [];

  for (const task of tasks) {
    const taskWs = taskWorkspace(task, sessionById);
    const taskKindLabel = task.tier === 'overnight' ? overnightLabel : companionLabel;
    const sourceLabel = taskWs?.workspaceName
      ? `${taskWs.workspaceName} · ${taskKindLabel}`
      : taskKindLabel;

    if (hasPendingApproval(task)) {
      const pendingApprovals = task.approvals.filter((a) => !a.decision);
      const latestApprovalAt = pendingApprovals.reduce(
        (latest, item) => Math.max(latest, normalizeTimestamp(item.requestedAt)),
        0
      );
      const firstPendingSummary = pendingApprovals[0]?.summary?.trim() || '';
      confirmItems.push({
        id: `task:${task.id}`,
        category: 'confirm',
        kind: 'task-approval',
        timestamp: Math.max(latestApprovalAt, normalizeTimestamp(task.updatedAt)),
        title: task.title?.trim() || task.prompt?.trim() || untitled,
        summary: firstPendingSummary || task.prompt?.trim() || '',
        sourceLabel,
        workspace: taskWs,
        task,
      });
      continue;
    }

    if (task.delivery && task.delivery.acknowledgedAt == null) {
      const deliveredAt = normalizeTimestamp(
        task.delivery.deliveredAt,
        normalizeTimestamp(task.updatedAt, now)
      );
      const age = now - deliveredAt;
      // Silently drop deliveries older than 7 days — no stale backlog pileup.
      if (age >= INBOX_DELIVERY_DROP_TTL_MS) continue;

      const cooledFromHome = age >= INBOX_DELIVERY_HOME_TTL_MS;
      if (!cooledFromHome) {
        trackTransition(deliveredAt + INBOX_DELIVERY_HOME_TTL_MS);
      }
      trackTransition(deliveredAt + INBOX_DELIVERY_DROP_TTL_MS);

      rawDeliveries.push({
        task,
        deliveredAt,
        cooledFromHome,
        dedupeKey: recurringDeliveryKey(task),
      });
    }
  }

  // Sort newest-first before deduplicating recurring sources so only the latest run survives.
  rawDeliveries.sort((a, b) => b.deliveredAt - a.deliveredAt);
  const seenRecurring = new Set<string>();
  const deliveryItems: WelcomeInboxTaskDeliveryItem[] = [];

  for (const entry of rawDeliveries) {
    if (entry.dedupeKey) {
      if (seenRecurring.has(entry.dedupeKey)) continue;
      seenRecurring.add(entry.dedupeKey);
    }
    const task = entry.task;
    const taskWs = taskWorkspace(task, sessionById);
    const taskKindLabel = task.tier === 'overnight' ? overnightLabel : companionLabel;
    const sourceLabel = taskWs?.workspaceName
      ? `${taskWs.workspaceName} · ${taskKindLabel}`
      : taskKindLabel;

    deliveryItems.push({
      id: `task:${task.id}`,
      category: 'delivery',
      kind: 'task-delivery',
      timestamp: entry.deliveredAt,
      cooledFromHome: entry.cooledFromHome,
      title: task.title?.trim() || task.prompt?.trim() || untitled,
      summary: task.delivery?.summary?.trim() || '',
      sourceLabel,
      workspace: taskWs,
      task,
    });
  }

  // Blocking confirmations first (newest-first), then active deliveries (newest-first).
  confirmItems.sort((a, b) => b.timestamp - a.timestamp);
  const items: WelcomeInboxItem[] = [...confirmItems, ...deliveryItems];
  const homeItems = items.filter((item) => item.category === 'confirm' || !item.cooledFromHome);

  return {
    items,
    homeItems,
    primary: homeItems[0] ?? null,
    homeCount: homeItems.length,
    nextTransitionAt,
  };
}

export function buildInboxFollowUpPrompt(item: WelcomeInboxItem, language: 'zh' | 'en'): string {
  const zh = language === 'zh';
  const artifacts =
    item.kind === 'task-delivery' && item.task.delivery?.artifacts?.length
      ? item.task.delivery.artifacts.slice(0, 4).join(', ')
      : '';
  const summary = item.summary.trim();

  if (zh) {
    const header = artifacts
      ? `基于「${item.title}」（相关文件：${artifacts}）：`
      : `基于「${item.title}」：`;
    const body = summary
      ? `\n${summary}\n\n请帮我继续处理这项内容：`
      : '\n请帮我继续处理这项内容：';
    return `${header}${body}`;
  }
  const header = artifacts
    ? `Following up on "${item.title}" (${artifacts}):`
    : `Following up on "${item.title}":`;
  const body = summary
    ? `\n${summary}\n\nHelp me continue working on this:`
    : '\nHelp me continue working on this:';
  return `${header}${body}`;
}

export function formatInboxRelativeTime(
  timestamp: number,
  now: number,
  language: 'zh' | 'en'
): string {
  const zh = language === 'zh';
  if (!timestamp || !Number.isFinite(timestamp)) return '';
  const diffMs = Math.max(0, now - timestamp);
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return zh ? '刚刚' : 'Just now';
  if (mins < 60) return zh ? `${mins} 分钟前` : `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return zh ? `${hours} 小时前` : `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return zh ? `${days} 天前` : `${days}d ago`;
}

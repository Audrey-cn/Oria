import type {
  BotTaskRecord,
  BotTaskStatus,
} from '../../../../electron/modules/bot-task-ledger/types';
import type { BotAttachment } from './botAttachments';
import type { BotCustodyIntent } from './botPromptRouter';
import type { BotCardView, BotLanguage } from './types';

export interface PendingCustodyLaunch {
  id: string;
  rawPrompt: string;
  goalPrompt: string;
  attachments: BotAttachment[];
  intent: BotCustodyIntent;
  createdAt: number;
}

export interface CustodyLaunchDecision {
  tier: 'long-running' | 'overnight';
  acceptanceCriteria: string;
  targetBotId: string;
  targetProfile: string | null;
  targetDisplayName: string;
  delegated: boolean;
}

export interface CustodyLaunchReceipt {
  id: string;
  label: string;
  targetProfile?: string | null;
  targetBotId?: string;
  delegated?: boolean;
}

const LIVE_CUSTODY_STATUSES: readonly BotTaskStatus[] = [
  'running',
  'retrying',
  'awaiting_approval',
  'queued',
];

const TERMINAL_CUSTODY_STATUSES: readonly BotTaskStatus[] = ['completed', 'failed', 'cancelled'];

export function isBotCustodyTask(task: BotTaskRecord): boolean {
  if (task.groupId) return false;
  return task.metadata?.custodyMode === true;
}

/**
 * Pick the active (or paused) custody task owned by the selected direct Bot.
 * Live statuses take priority over paused tasks so the composer accurately reflects
 * whether the Bot is actively locked in exclusive autonomous execution.
 */
export function selectActiveCustodyTask(
  tasks: readonly BotTaskRecord[],
  bot: Pick<BotCardView, 'id' | 'profile' | 'kind'> | null | undefined
): BotTaskRecord | null {
  if (!bot || bot.kind !== 'direct') return null;
  const custody = tasks.filter(isBotCustodyTask);
  const live = custody.find((task) => LIVE_CUSTODY_STATUSES.includes(task.status));
  if (live) return live;
  return custody.find((task) => task.status === 'paused') ?? null;
}

/**
 * Pick the most recent unacknowledged terminal custody task to present as an
 * inline closing report card directly in the conversation timeline.
 */
export function selectCustodyReportTask(
  tasks: readonly BotTaskRecord[],
  bot: Pick<BotCardView, 'id' | 'profile' | 'kind'> | null | undefined,
  dismissedIds: ReadonlySet<string>
): BotTaskRecord | null {
  if (!bot || bot.kind !== 'direct') return null;
  return (
    tasks.find(
      (task) =>
        isBotCustodyTask(task) &&
        TERMINAL_CUSTODY_STATUSES.includes(task.status) &&
        !dismissedIds.has(task.id) &&
        task.delivery?.acknowledgedAt == null
    ) ?? null
  );
}

export function isLiveCustodyStatus(status: BotTaskStatus | undefined): boolean {
  return Boolean(status && LIVE_CUSTODY_STATUSES.includes(status));
}

export function custodyGuardLabel(
  tier: 'long-running' | 'overnight',
  language: BotLanguage
): string {
  if (language === 'zh') {
    return tier === 'overnight' ? '过夜托管' : '标准托管';
  }
  return tier === 'overnight' ? 'Overnight custody' : 'Standard custody';
}

export function buildCustodyTaskPrompt(
  goalPrompt: string,
  acceptanceCriteria: string,
  language: BotLanguage
): string {
  const trimmedGoal = goalPrompt.trim();
  const trimmedCriteria = acceptanceCriteria.trim();
  if (!trimmedCriteria) return trimmedGoal;
  const label = language === 'zh' ? '验收标准' : 'Acceptance criteria';
  return `${trimmedGoal}\n\n${label}：${trimmedCriteria}`;
}

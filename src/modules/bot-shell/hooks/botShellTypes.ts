import type { CliBotThread } from '../model/cliBotRuntime';
import type { BotBackendConfig } from '../model/botBackendConfig';
import type { BotMotionState } from '../model/botMotion';
import type {
  BotApprovalRequest,
  BotInteractiveRuntimeState,
  BotTaskRecovery,
} from '../model/botInteractiveCards';
import type { BotAttachment } from '../model/botAttachments';
import type { BotCustomAppearance } from '../model/botAppearance';
import type {
  BotCardView,
  BotInfoState,
  BotInfoTab,
  BotMessage,
  BotSession,
  BotScope,
  BotThread,
  BotModelState,
  BotCreateInput,
} from '../model/types';

export interface BotShellCardView extends BotCardView {
  unread?: boolean;
}

export interface BotShellController {
  cards: BotShellCardView[];
  allCards: BotShellCardView[];
  totalBots: number;
  selectedBot: BotCardView | null;
  selectedProfile: string | null | undefined;
  selectProfile: (profile: string | null) => void;
  selectBot: (card: BotCardView) => void;
  scope: BotScope;
  setScope: (scope: BotScope) => void;
  activeSessionId: string | null;
  activeDurableSessionId?: string | null;
  activeHistoryPrefetched: boolean;
  activeSessionEpoch: number | null;
  workspace?: string | null;
  thread: BotThread & Partial<Pick<CliBotThread, 'stopping' | 'engine' | 'runId'>>;
  search: string;
  setSearch: (value: string) => void;
  loading: boolean;
  error: string | null;
  refresh: (options?: { silent?: boolean }) => Promise<void>;
  retryConversation: () => void;
  onAnswer?: ElectronAPI['oriaCore']['respond'];
  sendPrompt: (text: string, attachments?: readonly BotAttachment[]) => Promise<boolean>;
  sendHandoff?: (
    botId: string,
    text: string,
    receiptId: string,
    sessionOverride?: string
  ) => Promise<boolean>;
  pendingSteerCount?: number;
  clearContext?: () => Promise<boolean>;
  deleteMessage?: (messageId: string, archivedId?: string) => void;
  archivedContexts?: Array<{
    id: string;
    sessionId?: string;
    workspace?: string | null;
    messages: BotMessage[];
  }>;
  stopTurn: () => Promise<boolean | void>;
  createBot: (
    input: string | BotCreateInput,
    options?: {
      select?: boolean;
      onCreated?: (profile: string | null) => void;
      /** Reject with a localized message when the initiating form owns the error. */
      throwOnError?: boolean;
    }
  ) => Promise<boolean>;
  pendingApprovals?: BotApprovalRequest[];
  taskRecoveries?: BotTaskRecovery[];
  interactiveState?: BotInteractiveRuntimeState;
  resolveApproval?: (id: string) => void;
  resolveSessionIdForBot?: (card: BotCardView) => string | undefined;
  deleteBot?: (card?: BotCardView) => Promise<boolean>;
  creating: boolean;
  canCreateBot: boolean;
  running: boolean;
  motionState?: BotMotionState;
  drawerTab: BotInfoTab | null;
  setDrawerTab: (tab: BotInfoTab | null) => void;
  info: BotInfoState;
  refreshInfo?: () => void;
  archives: BotSession[];
  updateBotAppearance: (patch: Partial<BotCustomAppearance>) => void;
  randomizeBotAppearance: () => void;
  modelState: BotModelState;
  setBotModel: (
    provider: string,
    model: string,
    confirmExpensiveModel?: boolean
  ) => Promise<boolean>;
  toggleRoutine?: (routineId: string, enabled: boolean) => Promise<boolean>;
}

export type BotPromptTarget = {
  key: string;
  profile: string | null;
  direct: boolean;
  backend: BotBackendConfig;
  sessionId?: string;
};

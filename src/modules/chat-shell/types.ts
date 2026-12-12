import type { ChatMessage as SessionChatMessage } from '../../entities/session';

export interface ChatMessage extends SessionChatMessage {
  metadata?: Record<string, unknown>;
}

export type { AgentMode, ChatSession, MessageRole, ProjectItem } from '../../entities/session';

export type {
  AgentRunEvent,
  AgentRunEventStatus,
  DetailPanelView,
  DiffSummary,
  DiffSummaryFile,
  PlanStep,
  RunBlock,
  RunBlockKind,
  RunBlockStatus,
  RunState,
  RunStateStatus,
  RunStep,
  RunStepType,
  TerminalLine,
  TerminalLineStream,
  TerminalStatus,
  ToolCallData,
} from '../../entities/run';

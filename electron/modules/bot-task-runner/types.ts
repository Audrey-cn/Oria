import type {
  BotBackendMode,
  BotNativeInput,
  BotTaskApprovalInput,
  BotTaskCheckpointInput,
  BotTaskDeliveryInput,
  BotTaskRecord,
  BotTaskRpeSession,
  BotTaskTokenUsage,
} from '../bot-task-ledger/types';

export interface BotTaskExecutor {
  readonly mode: BotBackendMode;
  start(task: BotTaskRecord, sink: BotTaskExecutorSink): Promise<BotTaskExecutionHandle>;
  resume(task: BotTaskRecord, sink: BotTaskExecutorSink): Promise<BotTaskExecutionHandle | null>;
}

export interface BotTaskExecutionHandle {
  cancel(): Promise<void>;
  pause?(): Promise<void>;
  steer?(text: string): Promise<boolean>;
}

export interface BotTaskExecutorSink {
  output(chunk: { text: string; stream: 'assistant' | 'stderr' }): void;
  checkpoint(input: BotTaskCheckpointInput): void;
  usage(delta: Partial<BotTaskTokenUsage>): void;
  approval(input: BotTaskApprovalInput): Promise<'approved' | 'rejected'>;
  approvalResolved?(approvalId: string, decision: 'approved' | 'rejected', note?: string): void;
  settled(
    result:
      | { ok: true; briefing: Omit<BotTaskDeliveryInput, 'oracleReceipt' | 'oracleCheck'> }
      | { ok: false; error: unknown }
  ): void;
  session?(sessionId: string): void;
  prepareCli?(text: string): Promise<{ id: string; text: string }>;
  cliNotStarted?(id: string): Promise<void>;
  preparePrompt?(sessionId: string, text: string, attachmentIds: string[]): Promise<BotNativeInput>;
  acceptPrompt?(submissionId: string, admissionId?: string): void;
  rpeSession?(session: BotTaskRpeSession): void;
  event?(event: { type: string; payload?: unknown }): void;
}

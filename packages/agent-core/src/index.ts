/**
 * @oria/agent-core — New CC's owned agent harness core (M1).
 *
 * Pure / hexagonal: contracts + ports + loop only. NO electron, GUI, provider,
 * or persistence imports — those live in Electron-side adapters that implement
 * these ports and are wired at the composition root.
 */

export * from './contracts';
export * from './ports';
export * from './attachments';
export * from './safety';
export * from './workspace';
export * from './telemetry';
export * from './delegation';
export { AgentLoop, itemsToMessages, DEFAULT_MAX_STEPS } from './loop';
export type { AgentLoopDeps } from './loop';
export { InflightTracker, ToolStormBreaker } from './loop';
export type { ToolStormBreakerOptions, StormInspection } from './loop';
export {
  DEFAULT_MAX_TOOL_CONCURRENCY,
  isConcurrencySafeTool,
  partitionToolCallsIntoBatches,
  mapWithBoundedConcurrency,
  repairToolInput,
  repairToolInputWithSchema,
  coerceToolArgsText,
  capText,
  applyHistoryHygiene,
  DEFAULT_MAX_TOOL_RESULT_CHARS,
} from './loop';
export type {
  CapResult,
  HistoryHygieneOptions,
  JsonSchemaLike,
  ToolCallRepairResult,
} from './loop';
export {
  shouldCompact,
  compactMessages,
  SteeringQueue,
  GoalResumeCoordinator,
  evaluateGoal,
  HookEngine,
  computePromptPrefix,
  healHistory,
  resolveModelContextProfile,
  normalizeApiWireFormat,
  resolveModelCapabilityProfile,
  selectProgressiveTools,
  selectProgressiveToolsWithJudge,
  validateFocusUpdate,
  validateStepsUpdate,
  validateClarificationQuestions,
  UsageAccumulator,
  createDesignQualityHook,
  detectDesignIssues,
  renderDesignFindings,
  isFrontendFile,
  estimateTextTokens,
  estimateMessageTokens,
  estimateMessagesTokens,
  estimateRequestOverheadTokens,
  CompactionHistory,
  compactionTrigger,
  RuntimeEventRecorder,
  detectVolatileTokens,
  detectPrefixVolatility,
  parseReviewFindings,
  sortFindings,
  summarizeFindings,
  buildReviewResult,
  renderReviewReport,
  buildPromptCacheProof,
} from './loop';
export type {
  CompactionOptions,
  GoalResumeOptions,
  PromptCacheProofInput,
  PromptCacheProofSnapshot,
  GoalEvaluation,
  TurnOutcome,
  ResumeDecision,
  AgentHooks,
  HookContext,
  BeforeToolEvent,
  AfterToolEvent,
  BeforeToolDecision,
  PromptPrefix,
  HealReport,
  ModelContextProfile,
  ApiWireFormat,
  ToolCallingReliabilityTier,
  DeclaredModelCapabilities,
  RuntimeRepairFeedback,
  ModelCapabilityProfile,
  ProgressiveToolSelectionInput,
  ProgressiveToolSelectionResult,
  ProgressStepStatus,
  ProgressStepItem,
  ProgressFocusState,
  ProgressStepsSnapshot,
  ClarificationQuestionItem,
  ClarificationPromptPayload,
} from './loop';

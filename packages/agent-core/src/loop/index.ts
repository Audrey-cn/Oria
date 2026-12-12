export { AgentLoop, itemsToMessages, DEFAULT_MAX_STEPS } from './agent-loop';
export type { AgentLoopDeps } from './agent-loop';
export { InflightTracker } from './inflight-tracker';
export { ToolStormBreaker } from './tool-storm-breaker';
export type { ToolStormBreakerOptions, StormInspection } from './tool-storm-breaker';
export {
  DEFAULT_MAX_TOOL_CONCURRENCY,
  isConcurrencySafeTool,
  partitionToolCallsIntoBatches,
  mapWithBoundedConcurrency,
} from './tool-concurrency';
export type { ToolExecutionBatch } from './tool-concurrency';
export { repairToolInput, repairToolInputWithSchema, coerceToolArgsText } from './tool-call-repair';
export type { JsonSchemaLike, ToolCallRepairResult } from './tool-call-repair';
export { capText, DEFAULT_MAX_TOOL_RESULT_CHARS } from './token-economy';
export type { CapResult } from './token-economy';
export { applyHistoryHygiene } from './request-history-hygiene';
export type { HistoryHygieneOptions } from './request-history-hygiene';
export {
  shouldCompact,
  compactionTrigger,
  compactMessages,
  CompactionHistory,
  DEFAULT_MAX_MESSAGES_BEFORE_COMPACT,
  DEFAULT_KEEP_RECENT_MESSAGES,
} from './context-compactor';
export type {
  CompactionOptions,
  CompactionTrigger,
  CompactionMarker,
  CompactionResult,
} from './context-compactor';
export {
  estimateTextTokens,
  estimateMessageTokens,
  estimateMessagesTokens,
  estimateRequestOverheadTokens,
  CJK_TOKENS_PER_CHAR,
  LATIN_CHARS_PER_TOKEN,
  EMOJI_TOKENS_PER_CHAR,
} from './context-estimator';
export { fnv1a } from './hash';
export { RuntimeEventRecorder } from './runtime-event-recorder';
export { detectVolatileTokens, detectPrefixVolatility } from './prefix-volatility';
export type {
  VolatilityKind,
  VolatilityFinding,
  PrefixVolatilityReport,
} from './prefix-volatility';
export {
  parseReviewFindings,
  sortFindings,
  summarizeFindings,
  buildReviewResult,
  renderReviewReport,
} from './review-normalizer';
export { SteeringQueue } from './steering-queue';
export { GoalResumeCoordinator } from './goal-resume-coordinator';
export type { GoalResumeOptions, TurnOutcome, ResumeDecision } from './goal-resume-coordinator';
export { evaluateGoal } from './goal-evaluator';
export type { GoalEvaluation } from './goal-evaluator';
export { HookEngine } from './hook-engine';
export type {
  AgentHooks,
  HookContext,
  BeforeToolEvent,
  AfterToolEvent,
  BeforeToolDecision,
  AfterToolDecision,
} from './hook-engine';
export { detectDesignIssues, renderDesignFindings, isFrontendFile } from './design-quality';
export type { DesignFinding, DesignSeverity } from './design-quality';
export { createDesignQualityHook } from './design-quality-hook';
export { computePromptPrefix } from './immutable-prefix';
export type { PromptPrefix } from './immutable-prefix';
export { healHistory } from './history-healing';
export type { HealReport } from './history-healing';
export { resolveModelContextProfile } from './model-context-profile';
export type { ModelContextProfile } from './model-context-profile';
export { normalizeApiWireFormat, resolveModelCapabilityProfile } from './model-capability-profile';
export type {
  ApiWireFormat,
  ToolCallingReliabilityTier,
  DeclaredModelCapabilities,
  RuntimeRepairFeedback,
  ModelCapabilityProfile,
} from './model-capability-profile';
export {
  selectProgressiveTools,
  selectProgressiveToolsWithJudge,
} from './progressive-tool-selector';
export type {
  ProgressiveToolSelectionInput,
  ProgressiveToolSelectionResult,
} from './progressive-tool-selector';
export {
  validateFocusUpdate,
  validateStepsUpdate,
  validateClarificationQuestions,
} from './progress-primitives';
export type {
  ProgressStepStatus,
  ProgressStepItem,
  ProgressFocusState,
  ProgressStepsSnapshot,
  ClarificationQuestionItem,
  ClarificationPromptPayload,
} from './progress-primitives';
export { UsageAccumulator } from './usage-accumulator';
export { buildPromptCacheProof } from './cache-telemetry';
export type { PromptCacheProofInput, PromptCacheProofSnapshot } from './cache-telemetry';
export { extractFileReferences, ContentHashReadCache } from './speculative-prefetch';
export type {
  ExtractedFileRef,
  ContentHashReadCacheOptions,
  ContentHashReadCacheStats,
} from './speculative-prefetch';
export { normalizeIntentFingerprint, IntentRouteCache } from './intent-route-cache';
export type {
  IntentRouteDecision,
  IntentRouteCacheOptions,
  IntentRouteCacheStats,
} from './intent-route-cache';

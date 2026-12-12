export { registerAgentBridgeIpc } from './ipc';
export { AgentBridgeService, agentBridgeService } from './service';
export { subscribeAgentRunEvents } from './runEventSignals';
export type { AgentAutomationSignal } from './runEventSignals';
export type * from './types';
export {
  LOOP_DETECTION_SOFT_THRESHOLD,
  LOOP_DETECTION_HARD_THRESHOLD,
  IGNORED_PARAMS,
  toolCallSignature,
  checkRepeatedToolCall,
  createInitialLoopDetectionState,
} from './loop-detection';
export type { LoopDetectionState, LoopDetectionResult } from './loop-detection';
export { shouldAutoApprove, DEFAULT_AUTO_APPROVE_CONFIG } from './auto-approve';
export type { AutoApproveConfig } from './auto-approve';
export { registerSubAgentFailClosedIpc, registerSubAgentIpc } from './sub-agent/ipc';
export { SubAgentCoordinator, subAgentCoordinator } from './sub-agent/coordinator';
export type { SubAgentRole, SubAgentTask, SubAgentConfig } from './sub-agent/types';
export type {
  TeamSubtask,
  TeamStatus,
  TeamRunBudget,
  TeamRunBudgetUsage,
  SubtaskResult,
  TeamResult,
  TeamFanOutRequest,
} from './sub-agent/types';
export { DEFAULT_SUB_AGENT_CONFIG } from './sub-agent/types';

export { registerToolRegistryIpc } from './ipc';
export { toolRegistryService, ToolRegistryService } from './service';
export type { PendingToolCall } from './types';

// Extracted sub-modules — available for direct import when only a specific
// concern is needed (e.g. unit testing risk rules in isolation).
export { classifyRisk, shouldAutoApprove, approvalTimeoutMs } from './risk-classification';
export { ApprovalManager } from './approval-manager';
export { CapabilityRegistry, PluginCapabilityStore } from './capability-registry';
export { createTools } from './tool-builder';

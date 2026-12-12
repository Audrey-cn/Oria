export { registerRpeWorkflowIpc } from './ipc';
export { precheckLocalAttachment, preflightLocalAttachments } from './attachment-precheck';
export type {
  LocalAttachmentInput,
  LocalAttachmentPreflightResult,
  LocalAttachmentStatus,
} from './attachment-precheck';
export { createRpeWorkflowService } from './service';
export type { RpeWorkflowService } from './service';
export { createRpeHostCliRunner, RpeHostUnavailableError } from './runner';
export type { RpeHostCliRunnerPort, RpeHostCliRunnerOptions } from './runner';
export type * from './types';
export {
  assertRpeMcpToolBoundary,
  buildRpeMcpServerConfig,
  RPE_MCP_FORBIDDEN_MODEL_TOOLS,
  RPE_MCP_SAFE_TOOLS,
  RPE_MCP_SERVER_ID,
} from './mcp-connector';
export type { RpeMcpServerConfig, RpeMcpServerOptions } from './mcp-connector';

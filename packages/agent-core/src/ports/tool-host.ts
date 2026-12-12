/**
 * ToolHost port — the tool-execution boundary. The Electron adapter wraps New
 * CC's existing tool-registry (createTools / executeToolCall). M1 has no
 * approval gating here (M2).
 */

import type {
  AgentToolCall,
  AgentToolDefinition,
  AgentToolExecutionContext,
  AgentToolResult,
} from '../contracts/tools';

export type ToolHostContext = Partial<AgentToolExecutionContext>;

export type ToolHostCall = AgentToolCall;

export type ToolHostResult = AgentToolResult<string>;

export interface ToolHost {
  listTools(context?: ToolHostContext): Promise<AgentToolDefinition[]>;
  execute(call: ToolHostCall, context?: ToolHostContext): Promise<ToolHostResult>;
}

import type { AgentTool, AgentToolContext } from '@oria/agent-core';

/** Narrow construction boundary shared by independent tool providers. */
export function makeTool(config: {
  name: string;
  description: string;
  inputSchema: AgentTool['inputSchema'];
  execute: (input: Record<string, unknown>, context: AgentToolContext) => Promise<unknown>;
}): AgentTool {
  return config as AgentTool;
}

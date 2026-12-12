const CUA_DRIVER_TOOL_PREFIXES = ['cua_', 'mcp_cua-driver_', 'mcp_computer-use_'] as const;

export interface CuaDriverToolName {
  rawName: string;
  prefix: (typeof CUA_DRIVER_TOOL_PREFIXES)[number];
}

/**
 * Recognize both the role-minted CUA names and the legacy user-configured MCP
 * aliases. This is a routing/risk classification only; it does not grant the
 * legacy MCP connection trusted-runtime privileges.
 */
export function parseCuaDriverToolName(toolName: string): CuaDriverToolName | undefined {
  const normalized = toolName.trim().toLowerCase();
  const prefix = CUA_DRIVER_TOOL_PREFIXES.find((candidate) => normalized.startsWith(candidate));
  if (!prefix) return undefined;
  return { rawName: normalized.slice(prefix.length), prefix };
}

export function isCuaDriverToolName(toolName: string): boolean {
  return parseCuaDriverToolName(toolName) !== undefined;
}

export { CUA_DRIVER_TOOL_PREFIXES };

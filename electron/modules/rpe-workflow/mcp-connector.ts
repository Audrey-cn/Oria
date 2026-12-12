import path from 'node:path';
import type { RuntimeKey, StdioConfig } from '../mcp/types';
import {
  isRpeHostIdentifier,
  RPE_PYTHON_FLAGS,
  rpePythonEnvironment,
  rpePythonRuntime,
} from './runner';

export const RPE_MCP_SERVER_ID = 'oria-rpe-harness';
export const RPE_MCP_SAFE_TOOLS = Object.freeze([
  'rpe_capabilities',
  'rpe_start',
  'rpe_show',
  'rpe_reconcile',
] as const);
export const RPE_MCP_FORBIDDEN_MODEL_TOOLS = Object.freeze([
  'confirm',
  'execute',
  'cancel',
  'handoff',
] as const);

// Existing RPE releases advertise these spellings for the same model-safe tools.
const safeDiscoveryNames = new Set<string>([
  ...RPE_MCP_SAFE_TOOLS,
  'rpe_start_task',
  'rpe_show_task',
  'rpe_reconcile_task',
]);
export interface RpeMcpServerOptions {
  /** Managed database path supplied by the main process. */
  dbPath: string;
  workspaceRoot: string;
  owner: string;
  sessionId: string;
  /** Trusted main-process overrides. */
  pythonPath?: string;
  sourceRoot?: string | null;
}

export interface RpeMcpServerConfig extends StdioConfig {
  key: RuntimeKey;
  displayName: string;
  trustedBuiltin: true;
  args: string[];
  env: Record<string, string>;
  workflowRules?: string[];
  workflowHints?: string[];
  clarify?: 'json-style' | 'csv-keys' | 'filter-column';
}

export function assertRpeMcpToolBoundary(toolNames: readonly string[]): void {
  for (const name of toolNames) {
    if (!safeDiscoveryNames.has(name)) {
      throw new Error('RPE MCP tool boundary rejected an unexpected tool.');
    }
  }
}

/** Tool completion is a discovery hint. The Host re-read authorizes the operation separately. */
export function rpeOperationFromToolCompletion(payload: Record<string, unknown>): string | null {
  const tool = payload.name ?? payload.tool_name;
  if (
    (tool !== 'mcp__oria_rpe_harness__rpe_start_task' &&
      tool !== 'mcp__oria_rpe_harness__rpe_start') ||
    payload.is_error === true
  )
    return null;
  if (isRpeHostIdentifier(payload.oria_rpe_operation_id)) return payload.oria_rpe_operation_id;
  const decode = (value: unknown): Record<string, unknown> => {
    try {
      const parsed = typeof value === 'string' ? JSON.parse(value) : value;
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  };
  const envelope = decode(payload.result);
  const result = decode(envelope.structuredContent ?? envelope.result);
  const id = result.operation_id ?? envelope.operation_id;
  return isRpeHostIdentifier(id) ? id : null;
}

function absolutePath(value: string, field: string): string {
  if (typeof value !== 'string' || !path.isAbsolute(value) || /\p{Cc}/u.test(value)) {
    throw new Error(`RPE MCP ${field} must be an absolute path without control characters.`);
  }
  return path.resolve(value);
}

export async function buildRpeMcpServerConfig(
  options: RpeMcpServerOptions
): Promise<RpeMcpServerConfig> {
  const dbPath = absolutePath(options.dbPath, 'dbPath');
  const workspaceRoot = absolutePath(options.workspaceRoot, 'workspaceRoot');
  const { pythonPath, sourceRoot } = rpePythonRuntime(options);
  if (sourceRoot !== undefined) absolutePath(sourceRoot, 'sourceRoot');
  if (options.sourceRoot === '') throw new Error('Invalid RPE MCP sourceRoot.');
  const command = pythonPath === 'python3' ? pythonPath : absolutePath(pythonPath, 'pythonPath');
  if (!isRpeHostIdentifier(options.owner)) throw new Error('Invalid RPE MCP owner.');
  if (!isRpeHostIdentifier(options.sessionId)) throw new Error('Invalid RPE MCP sessionId.');

  const env = rpePythonEnvironment();
  return {
    key: { sourceKind: 'connector', sourceId: RPE_MCP_SERVER_ID },
    displayName: 'RPE Harness',
    trustedBuiltin: true,
    type: 'stdio',
    command,
    // The CLI dispatches the stdio server. mcp_server.py itself has no module entry point.
    args: [
      ...RPE_PYTHON_FLAGS,
      '-m',
      'rpe_harness',
      'mcp',
      '--db',
      dbPath,
      '--owner',
      options.owner,
      '--session-id',
      options.sessionId,
      '--workspace',
      workspaceRoot,
    ],
    env,
  };
}

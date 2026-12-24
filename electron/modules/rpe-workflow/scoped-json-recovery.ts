import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import type { RpeMcpServerConfig } from './mcp-connector';
import type { TrustedRpeJsonPlan } from './proposal-scope';
import { isRpeHostIdentifier } from './runner';

export function hasExactRpePlanScope(
  config: Pick<RpeMcpServerConfig, 'args'>,
  plan: TrustedRpeJsonPlan
) {
  const index = config.args.indexOf('--proposal-scope');
  return (
    index >= 0 &&
    index === config.args.lastIndexOf('--proposal-scope') &&
    config.args[index + 1] === plan.scope
  );
}

/** The scoped built-in stdio server validates the committed plan again. Never retry. */
export async function callScopedRpeJsonPlan(
  config: RpeMcpServerConfig,
  plan: TrustedRpeJsonPlan,
  revalidate: () => void | Promise<void>,
  onDispatch: () => void
): Promise<{ kind: 'preview'; text: string } | { kind: 'proposal'; operationId: string } | null> {
  if (!config.trustedBuiltin || config.type !== 'stdio' || !hasExactRpePlanScope(config, plan))
    return null;
  const name = plan.kind === 'read' ? 'rpe_preview_json' : 'rpe_start_task';
  const client = new Client({ name: 'oria-scoped-json-recovery', version: '1.0.0' });
  const transport = new StdioClientTransport({
    command: config.command,
    args: config.args,
    env: config.env,
    stderr: 'ignore',
  });
  const options = { timeout: 8_000 };
  try {
    await revalidate();
    await client.connect(transport, options);
    const list = await client.listTools(undefined, options);
    const toolDefinition = list.tools[0];
    if (list.nextCursor || list.tools.length !== 1 || toolDefinition?.name !== name) return null;
    await revalidate();
    onDispatch();
    const response = await client.callTool(
      { name, arguments: { ...plan.parameters } },
      { ...options, toolDefinition }
    );
    if (response.isError !== false) return null;
    const payload = response.structuredContent;
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
    const content = payload as Record<string, unknown>;
    if (plan.kind === 'read') {
      const json = content.untrusted_json;
      return typeof json === 'string' && Buffer.byteLength(json, 'utf8') <= 8192
        ? { kind: 'preview', text: json }
        : null;
    }
    const operationId = content.operation_id;
    return content.status === 'awaiting_confirmation' && isRpeHostIdentifier(operationId)
      ? { kind: 'proposal', operationId }
      : null;
  } finally {
    await client.close();
  }
}

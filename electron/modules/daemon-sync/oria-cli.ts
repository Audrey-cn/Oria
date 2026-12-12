import { createInterface } from 'node:readline';
import type { createDaemonAutoStartManager, DaemonAutoStartOptions } from './daemon-autostart';
import type { GatewayStartupDecision } from './daemon-probe';
import type { DaemonEventLog } from './event-log';

export interface OriaMemoryMatch {
  id: string;
  text: string;
  score?: number;
  metadata?: Record<string, unknown>;
}

/** Ports are supplied by the host; importing this module starts no services. */
export interface OriaCliDeps {
  getMode: () => GatewayStartupDecision['mode'] | Promise<GatewayStartupDecision['mode']>;
  autoStart: ReturnType<typeof createDaemonAutoStartManager>;
  autoStartOptions: DaemonAutoStartOptions;
  eventLog: Pick<DaemonEventLog, 'catchUp'>;
  memorySearch: (
    query: string,
    limit: number
  ) => readonly OriaMemoryMatch[] | Promise<readonly OriaMemoryMatch[]>;
  stdin?: NodeJS.ReadableStream;
  stdout?: (text: string) => void | Promise<void>;
  stderr?: (text: string) => void | Promise<void>;
}

const USAGE = `Usage:
  oria status [--json]
  oria daemon status|enable|disable
  oria sync catch-up [--since <seq>] [--limit <n>] [--json]
  oria mcp serve
  oria --help
`;

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function onlyKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).every((key) => keys.includes(key));
}

function integer(value: unknown, minimum = 0): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum;
}

async function status(deps: OriaCliDeps) {
  const { latestSeq, unreadBySession } = deps.eventLog.catchUp({ sinceSeq: 0, limit: 0 });
  return {
    mode: await deps.getMode(),
    autostartEnabled: deps.autoStart.getStatus().enabled,
    latestSeq,
    unreadTotal: Object.values(unreadBySession).reduce((total, count) => total + count, 0),
  };
}

function parseOptions(args: readonly string[], catchUp: boolean) {
  let json = false;
  let sinceSeq = 0;
  let limit = 200;
  const seen = new Set<string>();
  for (let index = 0; index < args.length; index += 1) {
    const flag = args[index];
    if (seen.has(flag)) return null;
    seen.add(flag);
    if (flag === '--json') {
      json = true;
    } else if (catchUp && (flag === '--since' || flag === '--limit')) {
      const raw = args[++index];
      if (raw === undefined || !/^\d+$/.test(raw) || !integer(Number(raw))) return null;
      if (flag === '--since') sinceSeq = Number(raw);
      else limit = Number(raw);
    } else return null;
  }
  return { json, sinceSeq, limit };
}

/** argv contains command arguments only (no executable or script path). */
export async function runOriaCli(argv: readonly string[], deps: OriaCliDeps): Promise<number> {
  const stdout =
    deps.stdout ??
    ((text: string) => {
      process.stdout.write(text);
    });
  const stderr =
    deps.stderr ??
    ((text: string) => {
      process.stderr.write(text);
    });
  const emit = async (value: unknown, json: boolean) => {
    const text = json
      ? JSON.stringify(value)
      : record(value)
        ? Object.entries(value)
            .map(
              ([key, entry]) =>
                `${key}: ${typeof entry === 'object' ? JSON.stringify(entry) : String(entry)}`
            )
            .join('\n')
        : String(value);
    await stdout(`${text}\n`);
  };
  try {
    if (argv.length === 0 || (argv.length === 1 && argv[0] === '--help')) {
      await stdout(USAGE);
      return 0;
    }
    if (argv[0] === 'status') {
      const options = parseOptions(argv.slice(1), false);
      if (options) {
        await emit(await status(deps), options.json);
        return 0;
      }
    } else if (argv[0] === 'daemon' && argv.length === 2) {
      const action = argv[1];
      if (action === 'status' || action === 'enable' || action === 'disable') {
        if (action === 'enable') await deps.autoStart.enable(deps.autoStartOptions);
        if (action === 'disable') await deps.autoStart.disable();
        await emit(deps.autoStart.getStatus(), false);
        return 0;
      }
    } else if (argv[0] === 'sync' && argv[1] === 'catch-up') {
      const options = parseOptions(argv.slice(2), true);
      if (options) {
        await emit(
          deps.eventLog.catchUp({ sinceSeq: options.sinceSeq, limit: options.limit }),
          options.json
        );
        return 0;
      }
    } else if (argv.length === 2 && argv[0] === 'mcp' && argv[1] === 'serve') {
      const lines = createInterface({ input: deps.stdin ?? process.stdin, crlfDelay: Infinity });
      try {
        for await (const line of lines) {
          let request: unknown;
          try {
            request = JSON.parse(line);
          } catch {
            await stdout(`${JSON.stringify(rpcError(null, -32700, 'Parse error'))}\n`);
            continue;
          }
          const response = await handleOriaMcpRequest(request, deps);
          if (response !== null) await stdout(`${JSON.stringify(response)}\n`);
        }
      } finally {
        lines.close();
      }
      return 0;
    }
    await stderr(USAGE);
    return 2;
  } catch (error) {
    await stderr(`Oria: ${error instanceof Error ? error.message : 'Command failed'}\n`);
    return 1;
  }
}

type RpcId = string | number | null;
export type OriaMcpResponse =
  | { jsonrpc: '2.0'; id: RpcId; result: unknown }
  | { jsonrpc: '2.0'; id: RpcId; error: { code: number; message: string } };

function rpcError(id: RpcId, code: number, message: string): OriaMcpResponse {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

const TOOLS = [
  {
    name: 'oria_daemon_status',
    description: 'Read daemon startup health, autostart status and unread IM counts.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'oria_sync_catch_up',
    description:
      'Read cross-channel session events after a sequence cursor without marking them read.',
    inputSchema: {
      type: 'object',
      properties: {
        sinceSeq: { type: 'integer', minimum: 0, default: 0 },
        limit: { type: 'integer', minimum: 0, default: 200 },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'oria_memory_search',
    description: 'Search Oria memory and return structured matches.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', minLength: 1 },
        limit: { type: 'integer', minimum: 1, default: 20 },
      },
      required: ['query'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
];

/** JSON-RPC dispatcher. Notifications return null and never produce protocol output. */
export async function handleOriaMcpRequest(
  request: unknown,
  deps: OriaCliDeps
): Promise<OriaMcpResponse | null> {
  if (
    !record(request) ||
    request.jsonrpc !== '2.0' ||
    typeof request.method !== 'string' ||
    ('id' in request &&
      request.id !== null &&
      typeof request.id !== 'string' &&
      !(typeof request.id === 'number' && Number.isFinite(request.id)))
  ) {
    return rpcError(null, -32600, 'Invalid Request');
  }
  const notification = !('id' in request);
  const id = (request.id ?? null) as RpcId;
  const ok = (result: unknown): OriaMcpResponse | null =>
    notification ? null : { jsonrpc: '2.0', id, result };
  const invalid = () => (notification ? null : rpcError(id, -32602, 'Invalid params'));
  const params = request.params;
  if (params !== undefined && !record(params)) return invalid();
  if (request.method === 'initialize') {
    if (
      !record(params) ||
      !onlyKeys(params, ['protocolVersion', 'capabilities', 'clientInfo', '_meta']) ||
      typeof params.protocolVersion !== 'string' ||
      !record(params.capabilities) ||
      !record(params.clientInfo) ||
      typeof params.clientInfo.name !== 'string' ||
      typeof params.clientInfo.version !== 'string'
    )
      return invalid();
    return ok({
      protocolVersion: '2024-11-05',
      capabilities: { tools: {} },
      serverInfo: { name: 'oria', version: '1.0.0' },
    });
  }
  if (request.method === 'tools/list') {
    if (record(params) && !onlyKeys(params, ['_meta'])) return invalid();
    // Return fresh schemas so callers cannot mutate subsequent tool listings.
    return ok({ tools: JSON.parse(JSON.stringify(TOOLS)) as unknown });
  }
  if (request.method !== 'tools/call')
    return notification ? null : rpcError(id, -32601, 'Method not found');
  if (
    !record(params) ||
    !onlyKeys(params, ['name', 'arguments', '_meta']) ||
    typeof params.name !== 'string'
  )
    return invalid();
  const args = params.arguments === undefined ? {} : params.arguments;
  if (!record(args)) return invalid();
  let execute: () => unknown | Promise<unknown>;
  switch (params.name) {
    case 'oria_daemon_status':
      if (!onlyKeys(args, [])) return invalid();
      execute = () => status(deps);
      break;
    case 'oria_sync_catch_up': {
      if (
        !onlyKeys(args, ['sinceSeq', 'limit']) ||
        (args.sinceSeq !== undefined && !integer(args.sinceSeq)) ||
        (args.limit !== undefined && !integer(args.limit))
      )
        return invalid();
      const sinceSeq = (args.sinceSeq as number | undefined) ?? 0;
      const limit = (args.limit as number | undefined) ?? 200;
      execute = () => deps.eventLog.catchUp({ sinceSeq, limit });
      break;
    }
    case 'oria_memory_search': {
      if (
        !onlyKeys(args, ['query', 'limit']) ||
        typeof args.query !== 'string' ||
        !args.query.trim() ||
        (args.limit !== undefined && !integer(args.limit, 1))
      )
        return invalid();
      const query = args.query;
      const limit = (args.limit as number | undefined) ?? 20;
      execute = async () => ({ matches: await deps.memorySearch(query, limit) });
      break;
    }
    default:
      return invalid();
  }
  // A notification must not trigger tools (including an injected search port).
  if (notification) return null;
  try {
    const structuredContent = await execute();
    return ok({
      content: [{ type: 'text', text: JSON.stringify(structuredContent) }],
      structuredContent,
    });
  } catch {
    return ok({ isError: true, content: [{ type: 'text', text: 'Oria tool failed' }] });
  }
}

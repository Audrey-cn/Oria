import { parse } from 'smol-toml';
import { parse as parseYaml } from 'yaml';
import {
  LOCAL_CONNECTOR_SOURCES,
  type LocalConnectorSourceId,
  type LocalSourceItem,
  type LocalSourceResult,
} from '../../../shared/local-connectors';
import { codexManifests, readConfig } from './files';
import { serverService, serviceName } from './services';

interface DiscoveryInput {
  home: string;
  sources: readonly LocalConnectorSourceId[];
  platform?: NodeJS.Platform;
  appData?: string;
}

type Config = Record<string, unknown>;
type Candidate = LocalSourceItem | undefined;

function record(value: unknown): value is Config {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function entries(value: unknown) {
  if (value === undefined) return [];
  if (!record(value) || Object.keys(value).length > 512) throw new Error('Invalid source table');
  return Object.entries(value);
}

function candidate(
  kind: LocalSourceItem['kind'],
  service: string | undefined,
  config: Config,
  disabled = false
): Candidate {
  if (
    !service ||
    (config.enabled !== undefined && typeof config.enabled !== 'boolean') ||
    (config.disabled !== undefined && typeof config.disabled !== 'boolean')
  )
    return undefined;
  return {
    kind,
    service,
    disabled: disabled || config.disabled === true || config.enabled === false,
  };
}

function servers(config: Config, key = 'mcpServers'): Candidate[] {
  const names = config.disabledMcpServers ?? [];
  if (
    !Array.isArray(names) ||
    names.length > 512 ||
    !names.every((name) => typeof name === 'string')
  ) {
    throw new Error('Invalid disabled server list');
  }
  const disabled = new Set(names);
  return entries(config[key]).map(([name, server]) =>
    record(server)
      ? candidate('mcp', serverService(name, server), server, disabled.has(name))
      : undefined
  );
}

function codexApps(config: Config, plugin: string, disabled: boolean): Candidate[] {
  // Some cached apps only declare an opaque ID. The allowlisted key identifies the service.
  const apps = config.apps ?? (typeof config.id === 'string' ? { [plugin]: config } : config);
  return entries(apps).map(([name, app]) =>
    record(app) && typeof app.id === 'string' && app.id.trim()
      ? candidate('host', serviceName(name), app, disabled)
      : undefined
  );
}

type Read = (
  root: string,
  file: string,
  extract?: (config: Config) => Candidate[]
) => Promise<void>;
type Reader = (input: DiscoveryInput, read: Read) => Promise<void>;

const readers: Record<LocalConnectorSourceId, Reader> = {
  codex: async ({ home }, read) => {
    const disabled = new Set<string>();
    await read(home, '.codex/config.toml', (config) => {
      const apps = entries(config.plugins).map(([name, plugin]) => {
        if (!record(plugin)) return undefined;
        if (plugin.enabled === false || plugin.disabled === true) disabled.add(name);
        return candidate('host', serviceName(name.split('@')[0]), plugin);
      });
      return [...servers(config, 'mcp_servers'), ...apps];
    });
    for await (const { marketplace, plugin, file } of codexManifests(home)) {
      const off = disabled.has(plugin) || disabled.has(`${plugin}@${marketplace}`);
      await read(home, file, (config) => codexApps(config, plugin, off));
    }
  },
  'claude-code': async ({ home }, read) => {
    await read(home, '.claude.json');
    await read(home, '.claude/mcp.json');
  },
  'claude-desktop': async ({ home, appData, platform = process.platform }, read) => {
    const directory =
      platform === 'darwin'
        ? 'Library/Application Support'
        : platform === 'win32'
          ? 'AppData/Roaming'
          : '.config';
    const file = 'Claude/claude_desktop_config.json';
    await read(appData ?? home, appData === undefined ? `${directory}/${file}` : file);
  },
  antigravity: async ({ home }, read) => {
    await read(home, '.gemini/config/mcp_config.json');
    await read(home, '.gemini/antigravity/mcp_config.json');
    await read(home, '.gemini/antigravity-ide/mcp_config.json');
    await read(home, '.gemini/antigravity-cli/settings.json');
  },
  cursor: ({ home }, read) => read(home, '.cursor/mcp.json'),
  hermes: ({ home }, read) =>
    read(home, '.hermes/config.yaml', (config) => servers(config, 'mcp_servers')),
};

function decode(file: string, text: string): Config {
  const value: unknown = file.endsWith('.toml')
    ? parse(text, { unsafeKeyBehaviour: 'throw', maxDepth: 64 })
    : file.endsWith('.yaml')
      ? parseYaml(text, { maxAliasCount: 0, logLevel: 'error', prettyErrors: false })
      : JSON.parse(text);
  if (!record(value)) throw new Error('Invalid source');
  return value;
}

async function discover(input: DiscoveryInput, source: LocalConnectorSourceId) {
  const result: LocalSourceResult = { source, status: 'missing', items: [], skipped: 0 };
  let failures = 0;
  function failed(error: unknown) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return;
    failures++;
  }
  const read: Read = async (root, file, extract = servers) => {
    try {
      const items = extract(decode(file, await readConfig(root, file)));
      result.status = 'ok';
      for (const item of items) {
        if (!item) {
          result.skipped++;
          continue;
        }
        // Config is read before cache. A stale manifest must never re-enable a disabled app.
        if (
          !result.items.some(({ kind, service }) => kind === item.kind && service === item.service)
        ) {
          result.items.push(item);
        }
      }
    } catch (error) {
      failed(error);
    }
  };
  try {
    await readers[source](input, read);
  } catch (error) {
    failed(error);
  }
  if (result.status === 'ok') result.skipped += failures;
  else if (failures) result.status = 'invalid';
  return result;
}

/** Read only explicitly selected sources. Neither raw configuration nor parser errors cross IPC. */
export function discoverLocalSources(input: DiscoveryInput): Promise<LocalSourceResult[]> {
  return Promise.all(
    [...new Set(input.sources)]
      .filter((source) => LOCAL_CONNECTOR_SOURCES.includes(source))
      .map((source) => discover(input, source))
  );
}

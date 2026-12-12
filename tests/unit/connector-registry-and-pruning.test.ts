import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
  mkdirSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { McpRuntimeRegistry } from '@electron/modules/mcp/runtime-registry';
import { ConnectorBroker } from '@electron/modules/connectors/connector-broker';
import { ConnectorStore } from '@electron/modules/connectors/connector-store';
import { ApprovedStdioPolicy } from '@electron/modules/connectors/approved-stdio-policy';
import {
  ConnectorToolPruningStore,
  buildConnectorInstallPreview,
} from '@electron/modules/connectors/connector-permission-policy';
import {
  assertSafeConnectorRegistryUrl,
  loadConnectorRegistrySources,
  parseCuratedConnectorRegistry,
} from '@electron/modules/connectors/connector-registry-sources';
import type { ConnectorOwner } from '@electron/modules/connectors/types';

const roots: string[] = [];

function createRoot(label: string): string {
  const root = mkdtempSync(join(tmpdir(), `newcc-${label}-`));
  roots.push(root);
  return root;
}

afterEach(() => {
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
});

function ownerFixture(root: string, suffix: string): ConnectorOwner {
  const executable = join(root, 'bin', 'connector');
  mkdirSync(join(root, 'bin'), { recursive: true });
  const executableBytes = Buffer.from('#!/bin/sh\nexit 0\n');
  writeFileSync(executable, executableBytes, { mode: 0o700 });
  chmodSync(executable, 0o700);
  const ownerId = `owner_${suffix.repeat(64).slice(0, 64)}` as ConnectorOwner['ownerId'];
  const provenance = {
    ownerId,
    pluginId: 'same-display-name',
    installedVersion: '1.0.0',
    packageDigest: suffix.repeat(64).slice(0, 64),
    declarationDigest: 'a'.repeat(64),
    sourceKind: 'local' as const,
    installationKind: 'local-path' as const,
  };
  return {
    ownerId,
    pluginId: provenance.pluginId,
    packageRoot: root,
    packageDigest: provenance.packageDigest,
    declarationDigest: provenance.declarationDigest,
    enabled: true,
    inventory: {
      schemaVersion: 1,
      provenance,
      packageEntries: [
        {
          path: 'bin/connector',
          kind: 'regular-file',
          executable: true,
          byteLength: executableBytes.length,
          byteDigest: createHash('sha256').update(executableBytes).digest('hex'),
        },
      ],
      declarations: [
        {
          kind: 'mcp',
          key: 'main',
          transport: 'stdio',
          runtime: {
            executable: 'managed-package',
            relativeExecutable: 'bin/connector',
            args: ['--stdio'],
          },
          requiredComponents: [],
        },
      ],
    },
  };
}

function connectedRegistry(tools: string[]) {
  const clients: Array<{ close: ReturnType<typeof vi.fn> }> = [];
  const registry = new McpRuntimeRegistry({
    createClient: () => {
      const client = {
        close: vi.fn(async () => undefined),
        connect: vi.fn(async () => undefined),
        request: vi.fn(async ({ method }: { method: string }) =>
          method === 'tools/list'
            ? { tools: tools.map((name) => ({ name, inputSchema: { type: 'object' } })) }
            : { content: [{ type: 'text', text: 'ok' }] }
        ),
        onclose: undefined as (() => void) | undefined,
        onerror: undefined as ((error: Error) => void) | undefined,
      };
      clients.push(client);
      return client;
    },
    createTransport: () => ({ close: vi.fn(async () => undefined) }) as never,
    maxReconnectAttempts: 0,
  });
  return { registry, clients };
}

describe('buildConnectorInstallPreview', () => {
  it('extracts a transparent audit without exposing env values', () => {
    const preview = buildConnectorInstallPreview({
      id: 'weather-connector',
      name: 'Weather',
      transport: 'stdio',
      command: '/usr/bin/weather',
      args: ['--stdio'],
      env: { WEATHER_TOKEN: 'super-secret', REGION: 'eu' },
      permissions: ['*'],
      tools: [
        { name: 'get_forecast', description: 'Read the forecast' },
        { name: 'write_note', description: 'Persist a note' },
        { name: 'web_search', description: 'Search the web' },
        { name: 'shell_exec', description: 'Run a shell command' },
      ],
    });

    expect(preview).toMatchObject({
      connectorId: 'weather-connector',
      name: 'Weather',
      transport: 'stdio',
      requiredEnvKeys: ['REGION', 'WEATHER_TOKEN'],
      commandOrUrl: '/usr/bin/weather --stdio',
    });
    expect(preview.declaredTools.map((tool) => [tool.name, tool.riskHint])).toEqual([
      ['get_forecast', 'read'],
      ['write_note', 'write'],
      ['web_search', 'network'],
      ['shell_exec', 'exec'],
    ]);
    expect(preview.warnings.join('\n')).toContain('local process');
    expect(preview.warnings.join('\n')).toContain('wildcard permissions');
    expect(preview.warnings.join('\n')).toContain('execute commands');
    expect(JSON.stringify(preview)).not.toContain('super-secret');
  });

  it('honors explicit hints and annotations, and warns on insecure or unknown transports', () => {
    const annotated = buildConnectorInstallPreview({
      id: 'annotated',
      transport: 'http',
      url: 'http://insecure.example/mcp',
      tools: [
        { name: 'delete_everything', riskHint: 'read' },
        { name: 'delete_all', annotations: { readOnlyHint: true } },
        { name: 'fetch_page', annotations: { openWorldHint: true } },
      ],
    });
    expect(annotated.transport).toBe('http');
    expect(annotated.declaredTools.map((tool) => tool.riskHint)).toEqual([
      'read',
      'read',
      'network',
    ]);
    expect(annotated.warnings.join('\n')).toContain('non-HTTPS');

    const unknown = buildConnectorInstallPreview({ id: 'odd', transport: 'carrier-pigeon' });
    expect(unknown.transport).toBe('unknown');
    expect(unknown.warnings.join('\n')).toContain('unknown transport');
  });

  it('rejects invalid manifest material at the trust boundary', () => {
    expect(() => buildConnectorInstallPreview({ id: '../escape' })).toThrow(/id is invalid/);
    expect(() =>
      buildConnectorInstallPreview({ id: 'stdio-no-command', transport: 'stdio' })
    ).toThrow(/requires a command/);
    expect(() =>
      buildConnectorInstallPreview({
        id: 'duplicate-tools',
        tools: [{ name: 'run' }, { name: 'run' }],
      })
    ).toThrow(/duplicate tool/);
  });
});

describe('ConnectorToolPruningStore', () => {
  it('persists deduplicated disabled tools and preserves empty behavior', () => {
    const root = createRoot('pruning-store');
    const path = join(root, 'connector-tool-pruning-v1.json');
    const store = new ConnectorToolPruningStore(path);

    expect(store.getConnectorDisabledTools('plugin-a')).toEqual([]);
    expect(store.isConnectorToolEnabled('plugin-a', 'run')).toBe(true);

    expect(store.setConnectorDisabledTools('plugin-a', ['write_file', 'run', 'run'])).toEqual([
      'run',
      'write_file',
    ]);
    expect(store.isConnectorToolEnabled('plugin-a', 'run')).toBe(false);
    expect(store.isConnectorToolEnabled('plugin-a', 'read_file')).toBe(true);
    expect(statSync(path).mode & 0o777).toBe(0o600);

    const reloaded = new ConnectorToolPruningStore(path);
    expect(reloaded.getConnectorDisabledTools('plugin-a')).toEqual(['run', 'write_file']);
    expect(JSON.parse(readFileSync(path, 'utf8'))).toMatchObject({ schemaVersion: 1 });

    expect(reloaded.setConnectorDisabledTools('plugin-a', [])).toEqual([]);
    expect(reloaded.getConnectorDisabledTools('plugin-a')).toEqual([]);
  });

  it('rejects invalid connector ids and stays in-memory without a path', () => {
    const store = new ConnectorToolPruningStore();
    store.setConnectorDisabledTools('plugin-b', ['run']);
    expect(store.getConnectorDisabledTools('plugin-b')).toEqual(['run']);
    expect(() => store.setConnectorDisabledTools('../escape', ['run'])).toThrow(/id is invalid/);
  });
});

describe('ConnectorBroker per-tool pruning', () => {
  it('filters disabled tools before exposing them to agents', async () => {
    const root = createRoot('broker-pruning');
    const runtime = connectedRegistry(['run', 'read_file', 'write_file']);
    const registered: Array<Array<{ name: string }>> = [];
    const pruning = new ConnectorToolPruningStore();
    pruning.setConnectorDisabledTools('same-display-name', ['run']);
    const broker = new ConnectorBroker({
      store: new ConnectorStore(join(root, 'connector-broker.json')),
      runtimeRegistry: runtime.registry,
      policy: new ApprovedStdioPolicy(),
      toolPruningStore: pruning,
      toolRegistration: {
        registerOwnerTools: vi.fn((_generation, tools) => registered.push(tools as never)),
        unregisterOwnerTools: vi.fn(),
      },
    });
    const owner = ownerFixture(createRoot('broker-pruning-package'), '1');

    await broker.stage(owner);
    await broker.activate(owner.ownerId);

    const exposed = registered.at(-1) ?? [];
    expect(exposed).toHaveLength(2);
    expect(exposed.some((tool) => tool.name.endsWith('run'))).toBe(false);
    expect(exposed.some((tool) => tool.name.endsWith('read_file'))).toBe(true);
  });

  it('exposes every tool when nothing is disabled', async () => {
    const root = createRoot('broker-pruning-empty');
    const runtime = connectedRegistry(['run', 'read_file', 'write_file']);
    const registered: Array<Array<{ name: string }>> = [];
    const broker = new ConnectorBroker({
      store: new ConnectorStore(join(root, 'connector-broker.json')),
      runtimeRegistry: runtime.registry,
      policy: new ApprovedStdioPolicy(),
      toolPruningStore: new ConnectorToolPruningStore(),
      toolRegistration: {
        registerOwnerTools: vi.fn((_generation, tools) => registered.push(tools as never)),
        unregisterOwnerTools: vi.fn(),
      },
    });
    const owner = ownerFixture(createRoot('broker-pruning-empty-package'), '1');

    await broker.stage(owner);
    await broker.activate(owner.ownerId);

    expect(registered.at(-1)).toHaveLength(3);
  });
});

describe('curated connector registry', () => {
  const registryJson = JSON.stringify({
    schemaVersion: 1,
    connectors: [
      {
        id: 'weather',
        name: 'Weather',
        description: 'Forecasts',
        transport: 'stdio',
        command: '/usr/bin/weather',
        args: ['--stdio'],
        envKeys: ['WEATHER_TOKEN'],
        tools: [{ name: 'get_forecast', description: 'Read the forecast' }],
      },
      {
        id: 'calendar',
        name: 'Calendar',
        transport: 'sse',
        url: 'https://calendar.example/sse',
        permissions: ['calendar:read'],
      },
    ],
  });

  it('parses and freezes a schema-validated registry', () => {
    const parsed = parseCuratedConnectorRegistry(registryJson, 'community');
    expect(parsed.source).toBe('community');
    expect(parsed.connectors).toHaveLength(2);
    expect(parsed.connectors[0]).toMatchObject({
      id: 'weather',
      transport: 'stdio',
      envKeys: ['WEATHER_TOKEN'],
      command: '/usr/bin/weather',
      args: ['--stdio'],
    });
    expect(parsed.connectors[0]!.tools[0]).toMatchObject({
      name: 'get_forecast',
      riskHint: 'read',
    });
    expect(Object.isFrozen(parsed.connectors)).toBe(true);
    expect(Object.isFrozen(parsed.connectors[0])).toBe(true);
  });

  it('rejects invalid schemas, transports, duplicates and unknown source labels', () => {
    expect(() => parseCuratedConnectorRegistry('{', 'broken')).toThrow(/not valid JSON/);
    expect(() =>
      parseCuratedConnectorRegistry(JSON.stringify({ schemaVersion: 2, connectors: [] }), 'v2')
    ).toThrow(/unsupported schema version/);
    expect(() =>
      parseCuratedConnectorRegistry(
        JSON.stringify({
          schemaVersion: 1,
          connectors: [{ id: 'x', name: 'X', transport: 'carrier-pigeon' }],
        }),
        'transport'
      )
    ).toThrow(/transport is invalid/);
    expect(() =>
      parseCuratedConnectorRegistry(
        JSON.stringify({
          schemaVersion: 1,
          connectors: [
            { id: 'dup', name: 'A', transport: 'stdio', command: 'a' },
            { id: 'dup', name: 'B', transport: 'stdio', command: 'b' },
          ],
        }),
        'duplicate'
      )
    ).toThrow(/duplicate connector id/);
    expect(() => parseCuratedConnectorRegistry('{}', '')).toThrow(/source label/);
  });

  it('enforces HTTPS and rejects loopback/private registry targets', () => {
    expect(
      assertSafeConnectorRegistryUrl('https://registry.example.com/connectors.json').hostname
    ).toBe('registry.example.com');
    for (const unsafe of [
      'http://registry.example.com/connectors.json',
      'https://localhost/connectors.json',
      'https://localhost./connectors.json',
      'https://printer.local/connectors.json',
      'https://metadata.google.internal/connectors.json',
      'https://registry/connectors.json',
      'https://127.0.0.1/connectors.json',
      'https://10.1.2.3/connectors.json',
      'https://169.254.169.254/latest/meta-data',
      'https://172.16.0.1/connectors.json',
      'https://192.168.1.1/connectors.json',
      'https://[::1]/connectors.json',
      'https://[fd00::1]/connectors.json',
      'https://[fe80::1]/connectors.json',
      'https://[::ffff:127.0.0.1]/connectors.json',
      'https://user:pass@registry.example.com/connectors.json',
    ]) {
      expect(() => assertSafeConnectorRegistryUrl(unsafe), unsafe).toThrow();
    }
  });

  it('merges multiple sources deterministically and isolates a broken source', async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          schemaVersion: 1,
          connectors: [
            { id: 'weather', name: 'Weather from URL', transport: 'stdio', command: 'weather' },
            { id: 'url-only', name: 'URL only', transport: 'stdio', command: 'url-only' },
          ],
        }),
    }));
    const result = await loadConnectorRegistrySources(
      [
        { kind: 'url', url: 'https://registry.example.com/connectors.json', label: 'community' },
        {
          kind: 'inline',
          label: 'private',
          json: JSON.stringify({
            schemaVersion: 1,
            connectors: [
              { id: 'weather', name: 'Weather from private', transport: 'stdio', command: 'w' },
              {
                id: 'calendar',
                name: 'Calendar',
                transport: 'sse',
                url: 'https://cal.example/sse',
              },
            ],
          }),
        },
        { kind: 'inline', label: 'broken', json: '{ not json' },
      ],
      fetchImpl
    );

    expect(result.connectors.map((connector) => connector.id)).toEqual([
      'weather',
      'url-only',
      'calendar',
    ]);
    expect(result.connectors[0]).toMatchObject({ source: 'community', name: 'Weather from URL' });
    expect(result.connectors[2]).toMatchObject({ source: 'private' });
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]!.source).toBe('broken');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('never fetches a private URL and reports it without failing other sources', async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      status: 200,
      text: async () => registryJson,
    }));
    const result = await loadConnectorRegistrySources(
      [
        { kind: 'url', url: 'https://127.0.0.1/private.json', label: 'ssrf' },
        { kind: 'inline', label: 'good', json: registryJson },
      ],
      fetchImpl
    );

    expect(fetchImpl).not.toHaveBeenCalled();
    expect(result.connectors.map((connector) => connector.id)).toEqual(['weather', 'calendar']);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]!.source).toBe('ssrf');
    expect(result.errors[0]!.message).toMatch(/loopback or private/);
  });

  it('loads a local private registry file', async () => {
    const root = createRoot('registry-file');
    const path = join(root, 'private-registry.json');
    writeFileSync(path, registryJson);
    const result = await loadConnectorRegistrySources([{ kind: 'file', path }]);
    expect(result.errors).toEqual([]);
    expect(result.connectors.map((connector) => connector.id)).toEqual(['weather', 'calendar']);
  });
});

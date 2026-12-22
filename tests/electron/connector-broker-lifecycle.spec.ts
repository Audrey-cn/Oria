import { randomUUID } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ElectronApplication, Page } from 'playwright';
import { expect, test } from '@playwright/test';
import { launchElectronApp } from './electron-launch';

type FixtureBehavior = 'ready' | 'empty' | 'failed';

type ConnectorSnapshot = {
  epoch: string;
  revision: number;
  entries: Array<{
    entryId: string;
    pluginId: string;
    kind: 'mcp' | 'app' | 'hook';
    status: string;
    toolCount?: number;
    errorCode?: string;
    requiredComponents: string[];
    accountState: string;
  }>;
};

type ElectronTestWindow = Window & {
  __connectorStatuses?: string[];
  electronAPI: NonNullable<Window['electronAPI']>;
};

function fixtureProgram(
  behavior: FixtureBehavior,
  closeLabel?: string,
  tracePath?: string,
  pidFile?: string
): string {
  // The MCP SDK uses cross-spawn on Windows. Name the native interpreter explicitly
  // so the managed executable and its approved argument vector stay unchanged.
  return `#!/usr/bin/env ${process.platform === 'win32' ? 'node.exe' : 'node'}
const fs = require('node:fs');
fs.appendFileSync(${JSON.stringify(pidFile)}, String(process.pid)+'\\n');
const behavior = ${JSON.stringify(behavior)};
const closeLabel = ${JSON.stringify(closeLabel ?? '')};
const tracePath = ${JSON.stringify(tracePath ?? '')};
let input = '';
let closed = false;
function recordClose() {
  if (closed || !closeLabel || !tracePath) return;
  closed = true;
  fs.appendFileSync(tracePath, closeLabel + '\\n', 'utf8');
}
function send(value, delay = 0) {
  setTimeout(() => process.stdout.write(JSON.stringify(value) + '\\n'), delay);
}
function handle(message) {
  if (message.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: message.id,
      result: {
        protocolVersion: message.params?.protocolVersion ?? '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'newcc-connector-e2e', version: '1.0.0' }
      }
    }, 80);
    return;
  }
  if (message.method === 'tools/list') {
    if (behavior === 'failed') {
      send({ jsonrpc: '2.0', id: message.id, error: { code: -32001, message: 'fixture discovery failed' } }, 180);
      return;
    }
    send({
      jsonrpc: '2.0',
      id: message.id,
      result: {
        tools: behavior === 'empty' ? [] : [{
          name: 'fixture_echo',
          description: 'Connector lifecycle fixture',
          inputSchema: { type: 'object', properties: { text: { type: 'string' } } }
        }]
      }
    }, 180);
    return;
  }
  if (message.method === 'tools/call') {
    send({
      jsonrpc: '2.0',
      id: message.id,
      result: { content: [{ type: 'text', text: String(message.params?.arguments?.text ?? '') }] }
    });
  }
}
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  input += chunk;
  for (;;) {
    const newline = input.indexOf('\\n');
    if (newline < 0) break;
    const line = input.slice(0, newline).replace(/\\r$/, '');
    input = input.slice(newline + 1);
    if (!line.trim()) continue;
    handle(JSON.parse(line));
  }
});
process.stdin.on('end', () => { recordClose(); process.exit(0); });
process.on('SIGTERM', () => { recordClose(); process.exit(0); });
`;
}

async function expectFixturesStopped(root: string) {
  const ids = (await readFile(join(root, 'fixture-pids'), 'utf8'))
    .trim()
    .split(/\r?\n/)
    .map(Number);
  expect(ids.every((pid) => Number.isSafeInteger(pid) && pid > 0)).toBe(true);
  await expect
    .poll(() =>
      ids.filter((pid) => {
        try {
          process.kill(pid, 0);
          return true;
        } catch (error) {
          return (error as NodeJS.ErrnoException).code !== 'ESRCH';
        }
      })
    )
    .toEqual([]);
}

async function writeMcpFixture(
  root: string,
  pluginId: string,
  behavior: FixtureBehavior,
  options: { closeLabel?: string; tracePath?: string } = {}
): Promise<string> {
  const pluginRoot = join(root, pluginId);
  await mkdir(join(pluginRoot, '.codex-plugin'), { recursive: true });
  await mkdir(join(pluginRoot, 'bin'), { recursive: true });
  await writeFile(
    join(pluginRoot, '.codex-plugin', 'plugin.json'),
    JSON.stringify({
      name: pluginId,
      version: '1.0.0',
      description: 'Isolated ConnectorBroker Electron fixture.',
      mcpServers: './.mcp.json',
    })
  );
  await writeFile(
    join(pluginRoot, '.mcp.json'),
    JSON.stringify({
      schemaVersion: 1,
      mcpServers: [
        {
          id: 'fixture-server',
          transport: 'stdio',
          runtime: {
            executable: 'managed-package',
            relativeExecutable: 'bin/connector',
            args: ['--stdio'],
          },
          requiredComponents: [],
        },
      ],
    })
  );
  const executable = join(pluginRoot, 'bin', 'connector');
  await writeFile(
    executable,
    fixtureProgram(
      behavior,
      options.closeLabel,
      options.tracePath,
      join(root, '..', 'fixture-pids')
    ),
    'utf8'
  );
  await chmod(executable, 0o755);
  return pluginRoot;
}

async function writeUserMcpFixture(
  root: string,
  displayName: string,
  tracePath?: string
): Promise<void> {
  const executable = join(root, 'user-mcp-fixture');
  await writeFile(
    executable,
    fixtureProgram('ready', 'user-mcp-closed', tracePath, join(root, 'fixture-pids')),
    'utf8'
  );
  await chmod(executable, 0o755);
  const settingsPath = join(root, 'user-data', 'mcp-settings.json');
  await writeFile(
    settingsPath,
    JSON.stringify({
      mcpServers: {
        [displayName]: {
          type: 'stdio',
          command: executable,
          args: ['--stdio'],
        },
      },
    }),
    'utf8'
  );
  await chmod(settingsPath, 0o600);
}

async function writeSharedAccountFixture(userDataDir: string): Promise<{
  accountId: string;
  credentialRef: string;
}> {
  const accountId = randomUUID();
  const credentialRef = randomUUID();
  const filePath = join(userDataDir, 'connector-accounts.json');
  await writeFile(
    filePath,
    JSON.stringify({
      schemaVersion: 2,
      storeVersion: 1,
      accounts: [
        {
          accountId,
          providerKey: 'fixture-provider',
          resource: 'https://api.fixture.test/',
          issuer: 'https://auth.fixture.test/',
          grantedScopes: ['profile.read'],
          credentialRef,
          state: 'authorized',
        },
      ],
      bindings: [],
    }),
    'utf8'
  );
  await chmod(filePath, 0o600);
  return { accountId, credentialRef };
}

async function subscribeToConnectorStatuses(page: Page): Promise<void> {
  await page.evaluate(() => {
    const target = window as ElectronTestWindow;
    target.__connectorStatuses = [];
    target.electronAPI.connectors?.onSnapshotChanged((snapshot) => {
      for (const entry of snapshot.entries) {
        target.__connectorStatuses!.push(`${entry.pluginId}:${entry.status}`);
      }
    });
  });
}

async function connectorSnapshot(page: Page): Promise<ConnectorSnapshot> {
  return page.evaluate(async () => {
    const target = window as ElectronTestWindow;
    return target.electronAPI.connectors!.getSnapshot();
  }) as Promise<ConnectorSnapshot>;
}

async function installFixture(page: Page, path: string): Promise<void> {
  await page.evaluate(async (fixturePath) => {
    const target = window as ElectronTestWindow;
    await target.electronAPI.plugins.installLocalPackage({ path: fixturePath });
  }, path);
}

async function waitForStatus(page: Page, pluginId: string, status: string): Promise<void> {
  await expect
    .poll(async () => {
      const snapshot = await connectorSnapshot(page);
      return snapshot.entries.find((entry) => entry.pluginId === pluginId)?.status;
    })
    .toBe(status);
}

async function openUnauthorizedThreadWindow(
  app: ElectronApplication,
  mainPage: Page
): Promise<Page> {
  const sessionId = `connector-thread-${randomUUID()}`;
  await mainPage.evaluate(async (id) => {
    const target = window as ElectronTestWindow;
    await target.electronAPI.database.createSession({
      id,
      title: 'Connector IPC denial fixture',
      description: '',
      mode: 'default',
    });
  }, sessionId);
  const opened = app.waitForEvent('window');
  expect(
    await mainPage.evaluate(async (id) => {
      const target = window as ElectronTestWindow;
      return target.electronAPI.openThreadWindow(id);
    }, sessionId)
  ).toEqual({ ok: true });
  const page = await opened;
  await page.waitForLoadState('domcontentloaded');
  await page.waitForFunction(
    () => typeof (window as ElectronTestWindow).electronAPI?.connectors === 'object'
  );
  return page;
}

test('main-window connector lifecycle is truthful, owner-scoped and secret-free', async () => {
  test.setTimeout(90_000);
  const root = await mkdtemp(join(tmpdir(), 'Oria connector electron-'));
  const userDataDir = join(root, 'user-data');
  const fixtureRoot = join(root, 'fixtures');
  await mkdir(userDataDir, { recursive: true });
  await mkdir(fixtureRoot, { recursive: true });
  const userDisplayName = 'ready-connector:fixture-server';
  await writeUserMcpFixture(root, userDisplayName);
  const sharedAccount = await writeSharedAccountFixture(userDataDir);
  const ready = await writeMcpFixture(fixtureRoot, 'ready-connector', 'ready');
  const empty = await writeMcpFixture(fixtureRoot, 'empty-connector', 'empty');
  const failed = await writeMcpFixture(fixtureRoot, 'failed-connector', 'failed');
  const launched = await launchElectronApp({ userDataDir });

  try {
    await expect
      .poll(async () => {
        const connections = await launched.page.evaluate(async () => {
          const target = window as ElectronTestWindow;
          return target.electronAPI.mcp.getConnections();
        });
        return connections.connections?.find(
          (connection: { server: { name: string } }) => connection.server.name === userDisplayName
        )?.server.status;
      })
      .toBe('connected');
    // The connection is reported before the user server's tools are published.
    // Include its tool in the baseline so the diff measures only the new owner.
    await expect
      .poll(async () =>
        launched.page.evaluate(async () => {
          const target = window as ElectronTestWindow;
          const tools = await target.electronAPI.tool.getCapabilities();
          return tools.filter((item) => item.name.endsWith('fixture_echo')).length;
        })
      )
      .toBe(1);
    const baselineCapabilityNames = new Set(
      (
        await launched.page.evaluate(async () => {
          const target = window as ElectronTestWindow;
          return target.electronAPI.tool.getCapabilities();
        })
      ).map((capability) => capability.name)
    );
    await subscribeToConnectorStatuses(launched.page);
    await installFixture(launched.page, ready);
    await waitForStatus(launched.page, 'ready-connector', 'ready');

    const statuses = await launched.page.evaluate(
      () => (window as ElectronTestWindow).__connectorStatuses ?? []
    );
    const readyStatuses = statuses
      .filter((value) => value.startsWith('ready-connector:'))
      .map((value) => value.split(':').at(-1));
    expect(readyStatuses).toEqual(expect.arrayContaining(['connecting', 'discovering', 'ready']));
    expect(readyStatuses.indexOf('connecting')).toBeLessThan(readyStatuses.indexOf('discovering'));
    expect(readyStatuses.indexOf('discovering')).toBeLessThan(readyStatuses.indexOf('ready'));

    const readySnapshot = await connectorSnapshot(launched.page);
    expect(
      readySnapshot.entries.find((entry) => entry.pluginId === 'ready-connector')
    ).toMatchObject({ kind: 'mcp', status: 'ready', toolCount: 1, accountState: 'not-required' });
    const publicJson = JSON.stringify(readySnapshot);
    expect(publicJson).not.toContain(sharedAccount.accountId);
    expect(publicJson).not.toContain(sharedAccount.credentialRef);
    expect(publicJson).not.toMatch(/command|executable|packageDigest|declarationDigest|ownerId/);

    const readyCapabilities = await launched.page.evaluate(async () => {
      const target = window as ElectronTestWindow;
      return target.electronAPI.tool.getCapabilities();
    });
    expect(readyCapabilities.some((capability) => capability.name.includes('fixture_echo'))).toBe(
      true
    );
    const connectorCapabilityNames = readyCapabilities
      .map((capability) => capability.name)
      .filter((name) => !baselineCapabilityNames.has(name));
    expect(connectorCapabilityNames).toHaveLength(1);

    await installFixture(launched.page, empty);
    await waitForStatus(launched.page, 'empty-connector', 'ready');
    expect(
      (await connectorSnapshot(launched.page)).entries.find(
        (entry) => entry.pluginId === 'empty-connector'
      )
    ).toMatchObject({ status: 'ready', toolCount: 0 });

    await installFixture(launched.page, failed);
    await waitForStatus(launched.page, 'failed-connector', 'degraded');
    expect(
      (await connectorSnapshot(launched.page)).entries.find(
        (entry) => entry.pluginId === 'failed-connector'
      )
    ).toMatchObject({ status: 'degraded', errorCode: 'discovery_failed' });

    const thread = await openUnauthorizedThreadWindow(launched.app, launched.page);
    try {
      const denied = await thread.evaluate(async () => {
        const target = window as ElectronTestWindow;
        const calls = [
          target.electronAPI.plugins.list(),
          target.electronAPI.connectors!.getSnapshot(),
          target.electronAPI.connectors!.grantHookConsent('not-an-entry', 'not-a-hook'),
          target.electronAPI.connectors!.getHookAudit({ limit: 1 }),
        ];
        return Promise.allSettled(calls);
      });
      expect(denied).toHaveLength(4);
      expect(denied.every((result) => result.status === 'rejected')).toBe(true);
      expect(JSON.stringify(denied)).not.toContain(sharedAccount.accountId);
      expect(JSON.stringify(denied)).not.toContain(sharedAccount.credentialRef);
    } finally {
      await thread.close();
    }

    await launched.page.evaluate(async () => {
      const target = window as ElectronTestWindow;
      await target.electronAPI.plugins.setEnabled('ready-connector', false);
    });
    await waitForStatus(launched.page, 'ready-connector', 'disabled');
    await expect
      .poll(async () => {
        const capabilities = await launched.page.evaluate(async () => {
          const target = window as ElectronTestWindow;
          return target.electronAPI.tool.getCapabilities();
        });
        return capabilities.some((capability) =>
          connectorCapabilityNames.includes(capability.name)
        );
      })
      .toBe(false);

    await launched.page.evaluate(async () => {
      const target = window as ElectronTestWindow;
      await target.electronAPI.plugins.remove('ready-connector');
    });
    await expect
      .poll(async () =>
        (await connectorSnapshot(launched.page)).entries.some(
          (entry) => entry.pluginId === 'ready-connector'
        )
      )
      .toBe(false);

    const settings = JSON.parse(await readFile(join(userDataDir, 'mcp-settings.json'), 'utf8')) as {
      mcpServers: Record<string, unknown>;
    };
    expect(settings.mcpServers).toHaveProperty(userDisplayName);
    const accounts = JSON.parse(
      await readFile(join(userDataDir, 'connector-accounts.json'), 'utf8')
    ) as { accounts: Array<{ accountId: string }>; bindings: unknown[] };
    expect(accounts.accounts.map((account) => account.accountId)).toContain(
      sharedAccount.accountId
    );
    expect(accounts.bindings).toEqual([]);
  } finally {
    await launched.cleanup();
    await expectFixturesStopped(root);
    await rm(root, { recursive: true, force: true });
  }
});

test('fresh Electron startup rejects a stale installed owner and does not restore its tool', async () => {
  const root = await mkdtemp(join(tmpdir(), 'Oria connector rehydrate-'));
  const userDataDir = join(root, 'user-data');
  const fixtureRoot = join(root, 'fixtures');
  await mkdir(userDataDir, { recursive: true });
  const source = await writeMcpFixture(fixtureRoot, 'stale-owner', 'ready');
  let first: Awaited<ReturnType<typeof launchElectronApp>> | undefined;
  let restarted: Awaited<ReturnType<typeof launchElectronApp>> | undefined;
  try {
    first = await launchElectronApp({ userDataDir });
    await installFixture(first.page, source);
    await waitForStatus(first.page, 'stale-owner', 'ready');
    await first.cleanup();
    first = undefined;

    await rm(join(userDataDir, 'plugins', 'stale-owner'), { recursive: true, force: true });
    restarted = await launchElectronApp({ userDataDir });
    await waitForStatus(restarted.page, 'stale-owner', 'degraded');
    expect(
      (await connectorSnapshot(restarted.page)).entries.find(
        (entry) => entry.pluginId === 'stale-owner'
      )
    ).toMatchObject({ status: 'degraded', errorCode: 'integrity_mismatch' });
    const capabilities = await restarted.page.evaluate(async () => {
      const target = window as ElectronTestWindow;
      return target.electronAPI.tool.getCapabilities();
    });
    expect(capabilities.some((capability) => capability.name.includes('fixture_echo'))).toBe(false);
  } finally {
    await first?.cleanup();
    await restarted?.cleanup();
    await expectFixturesStopped(root);
    await rm(root, { recursive: true, force: true });
  }
});

for (const [label, bytes] of [
  ['corrupt', '{not-json'],
  ['future', JSON.stringify({ schemaVersion: 99, storeVersion: 1, owners: [] })],
] as const) {
  test(`fresh Electron startup preserves ${label} broker evidence and fails closed`, async () => {
    const root = await mkdtemp(join(tmpdir(), 'Oria connector corrupt-'));
    const userDataDir = join(root, 'user-data');
    await mkdir(userDataDir, { recursive: true });
    const storePath = join(userDataDir, 'connector-broker.json');
    await writeFile(storePath, bytes, 'utf8');
    await chmod(storePath, 0o600);
    const launched = await launchElectronApp({ userDataDir });
    try {
      expect(await connectorSnapshot(launched.page)).toMatchObject({ entries: [] });
      expect(await readFile(storePath, 'utf8')).toBe(bytes);
    } finally {
      await launched.cleanup();
      await rm(root, { recursive: true, force: true });
    }
  });
}

test('Electron shutdown closes the connector runtime before the same-name user MCP runtime', async () => {
  const root = await mkdtemp(join(tmpdir(), 'Oria connector shutdown-'));
  const userDataDir = join(root, 'user-data');
  const fixtureRoot = join(root, 'fixtures');
  const tracePath = join(root, 'shutdown-order.log');
  await mkdir(userDataDir, { recursive: true });
  await writeFile(tracePath, '', 'utf8');
  const displayName = 'shutdown-connector:fixture-server';
  await writeUserMcpFixture(root, displayName, tracePath);
  const source = await writeMcpFixture(fixtureRoot, 'shutdown-connector', 'ready', {
    closeLabel: 'connector-closed',
    tracePath,
  });
  const launched = await launchElectronApp({ userDataDir });
  let closed = false;
  try {
    await installFixture(launched.page, source);
    await waitForStatus(launched.page, 'shutdown-connector', 'ready');
    await expect
      .poll(async () => {
        const connections = await launched.page.evaluate(async () => {
          const target = window as ElectronTestWindow;
          return target.electronAPI.mcp.getConnections();
        });
        return connections.connections?.find(
          (connection: { server: { name: string } }) => connection.server.name === displayName
        )?.server.status;
      })
      .toBe('connected');

    const closeEvent = launched.app.waitForEvent('close');
    await launched.app.evaluate(({ app }) => app.quit());
    await closeEvent;
    closed = true;
    await expect
      .poll(async () => (await readFile(tracePath, 'utf8')).trim().split('\n').filter(Boolean))
      .toEqual(['connector-closed', 'user-mcp-closed']);
  } finally {
    if (!closed) await launched.cleanup();
    await unlink(tracePath).catch(() => undefined);
    await expectFixturesStopped(root);
    await rm(root, { recursive: true, force: true });
  }
});

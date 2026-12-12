import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from 'playwright';
import { expect, test } from '@playwright/test';
import { launchPackagedRenderer, stopIsolatedStandardGateway } from './electron-launch';
import { packagedSkipReason, resolvePackagedExecutable } from './packaged-test-gate';

type PackagedTestWindow = Window & {
  __packagedConnectorStatuses?: string[];
  electronAPI: NonNullable<Window['electronAPI']>;
};

async function writePackagedFixture(root: string): Promise<string> {
  const pluginRoot = join(root, 'packaged-connector');
  await mkdir(join(pluginRoot, '.codex-plugin'), { recursive: true });
  await mkdir(join(pluginRoot, 'bin'), { recursive: true });
  await writeFile(
    join(pluginRoot, '.codex-plugin', 'plugin.json'),
    JSON.stringify({
      name: 'packaged-connector',
      version: '1.0.0',
      description: 'Packaged ConnectorBroker fixture.',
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
    `#!/usr/bin/env node
let input = '';
function send(value, delay = 0) {
  setTimeout(() => process.stdout.write(JSON.stringify(value) + '\\n'), delay);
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
    const message = JSON.parse(line);
    if (message.method === 'initialize') {
      send({
        jsonrpc: '2.0',
        id: message.id,
        result: {
          protocolVersion: message.params?.protocolVersion ?? '2025-06-18',
          capabilities: { tools: {} },
          serverInfo: { name: 'packaged-connector', version: '1.0.0' }
        }
      }, 60);
    } else if (message.method === 'tools/list') {
      send({
        jsonrpc: '2.0',
        id: message.id,
        result: {
          tools: [{
            name: 'packaged_echo',
            description: 'Packaged connector fixture',
            inputSchema: { type: 'object', properties: {} }
          }]
        }
      }, 120);
    } else if (message.method === 'tools/call') {
      send({
        jsonrpc: '2.0',
        id: message.id,
        result: { content: [{ type: 'text', text: 'packaged-ok' }] }
      });
    }
  }
});
`,
    'utf8'
  );
  if (process.platform !== 'win32') await chmod(executable, 0o755);
  return pluginRoot;
}

async function snapshot(page: Page): Promise<{
  entries: Array<{ pluginId: string; status: string; toolCount?: number }>;
}> {
  return page.evaluate(async () => {
    const target = window as PackagedTestWindow;
    return target.electronAPI.connectors!.getSnapshot();
  });
}

test('packaged app installs, rehydrates, disables and removes the approved connector fixture', async () => {
  const executablePath = resolvePackagedExecutable();
  const skipReason = packagedSkipReason({ executablePath });
  test.skip(Boolean(skipReason), skipReason ?? 'Packaged Electron E2E is enabled.');
  test.setTimeout(120_000);
  const root = await mkdtemp(join(tmpdir(), 'newcc-connector-packaged-'));
  const userDataDir = join(root, 'user-data');
  const source = await writePackagedFixture(join(root, 'fixtures'));
  let first: Awaited<ReturnType<typeof launchPackagedRenderer>> | undefined;
  let restarted: Awaited<ReturnType<typeof launchPackagedRenderer>> | undefined;
  try {
    first = await launchPackagedRenderer(executablePath, userDataDir);
    await first.page.evaluate(() => {
      const target = window as PackagedTestWindow;
      target.__packagedConnectorStatuses = [];
      target.electronAPI.connectors!.onSnapshotChanged((next) => {
        for (const entry of next.entries) {
          if (entry.pluginId === 'packaged-connector') {
            target.__packagedConnectorStatuses!.push(entry.status);
          }
        }
      });
    });
    await first.page.evaluate(async (path) => {
      const target = window as PackagedTestWindow;
      await target.electronAPI.plugins.installLocalPackage({ path });
    }, source);
    await expect
      .poll(async () => {
        return (await snapshot(first!.page)).entries.find(
          (entry) => entry.pluginId === 'packaged-connector'
        )?.status;
      })
      .toBe('ready');
    expect(
      (await snapshot(first.page)).entries.find((entry) => entry.pluginId === 'packaged-connector')
    ).toMatchObject({ status: 'ready', toolCount: 1 });
    expect(
      await first.page.evaluate(
        () => (window as PackagedTestWindow).__packagedConnectorStatuses ?? []
      )
    ).toEqual(expect.arrayContaining(['connecting', 'discovering', 'ready']));
    expect(
      await first.page.evaluate(async () => {
        const target = window as PackagedTestWindow;
        return (await target.electronAPI.tool.getCapabilities()).some((capability) =>
          capability.name.includes('packaged_echo')
        );
      })
    ).toBe(true);

    await first.cleanup();
    first = undefined;
    restarted = await launchPackagedRenderer(executablePath, userDataDir);
    await expect
      .poll(async () => {
        return (await snapshot(restarted!.page)).entries.find(
          (entry) => entry.pluginId === 'packaged-connector'
        )?.status;
      })
      .toBe('ready');

    await restarted.page.evaluate(async () => {
      const target = window as PackagedTestWindow;
      await target.electronAPI.plugins.setEnabled('packaged-connector', false);
    });
    await expect
      .poll(async () => {
        return (await snapshot(restarted!.page)).entries.find(
          (entry) => entry.pluginId === 'packaged-connector'
        )?.status;
      })
      .toBe('disabled');
    await expect
      .poll(async () => {
        return restarted!.page.evaluate(async () => {
          const target = window as PackagedTestWindow;
          return (await target.electronAPI.tool.getCapabilities()).some((capability) =>
            capability.name.includes('packaged_echo')
          );
        });
      })
      .toBe(false);

    await restarted.page.evaluate(async () => {
      const target = window as PackagedTestWindow;
      await target.electronAPI.plugins.remove('packaged-connector');
    });
    await expect
      .poll(async () =>
        (await snapshot(restarted!.page)).entries.some(
          (entry) => entry.pluginId === 'packaged-connector'
        )
      )
      .toBe(false);
  } finally {
    await first?.cleanup();
    await restarted?.cleanup();
    try {
      await stopIsolatedStandardGateway(join(userDataDir, 'oria-core'), executablePath);
    } finally {
      await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    }
  }
});

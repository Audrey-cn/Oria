import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, test, type Page } from '@playwright/test';

import {
  launchPackagedRenderer,
  stopIsolatedStandardGateway,
  usesStandardGatewayForE2E,
} from './electron-launch';
import { completeOriaCoreFirstRun } from './oria-core-first-run';
import { packagedSkipReason, resolvePackagedExecutable } from './packaged-test-gate';

const server = { profile: null, name: 'packaged-stdio' };
const secret = 'oria-local-fixture-secret';
const toolName = 'packaged_stdio_echo';

// The tool exists only if the packaged runtime supplies the configured environment.
async function writeFixture(path: string) {
  await writeFile(
    path,
    `import { createInterface } from 'node:readline';
const tool = {
  name: ${JSON.stringify(toolName)},
  description: 'Local Oria Core credential probe',
  inputSchema: { type: 'object', properties: {} }
};
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) continue;
  let result = {};
  if (method === 'initialize') {
    result = {
      protocolVersion: params.protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: ${JSON.stringify(server.name)}, version: '1.0.0' }
    };
  } else if (method === 'tools/list') {
    result = { tools: process.env.ORIA_FIXTURE_SECRET === ${JSON.stringify(secret)} ? [tool] : [] };
  }
  console.log(JSON.stringify({ jsonrpc: '2.0', id, result }));
}
`
  );
}

async function readServer(page: Page) {
  const catalog = await page.evaluate(() =>
    window.electronAPI.oriaCore.getHubMcpCatalog({ profile: null })
  );
  expect(JSON.stringify(catalog)).not.toContain(secret);
  const entry = catalog.servers.find((item) => item.name === server.name);
  if (entry) expect(entry).not.toHaveProperty('env');
  return entry;
}

async function verifyProbe(page: Page) {
  const probe = await page.evaluate(
    (input) => window.electronAPI.oriaCore.testMcpServer(input),
    server
  );
  expect(JSON.stringify(probe)).not.toContain(secret);
  expect(probe).toMatchObject({ ok: true, tools: [{ name: toolName }] });
}

test('packaged Oria Core probes a credentialed MCP server, persists disablement and removes it', async () => {
  const executablePath = resolvePackagedExecutable();
  const skipReason = packagedSkipReason({ executablePath });
  test.skip(Boolean(skipReason), skipReason ?? 'Packaged Electron E2E is enabled.');
  test.setTimeout(180_000);
  const userDataDir = await mkdtemp(join(tmpdir(), 'oria-mcp-'));
  const fixture = join(userDataDir, 'local-mcp.mjs');
  const home = join(userDataDir, 'oria-core');
  const withRenderer = async (run: (page: Page) => Promise<void>) => {
    const launched = await launchPackagedRenderer(executablePath, userDataDir, {
      NEW_CC_ORIA_CORE_REQUIRE_REAL: '1',
    });
    try {
      const { page } = launched;
      await completeOriaCoreFirstRun(page, { waitReady: true });
      expect(await page.evaluate(() => window.electronAPI.oriaCore.getAuthority())).toBe(
        'oriaCore'
      );
      await run(page);
    } finally {
      await launched.cleanup();
    }
  };
  const toggle = async (page: Page, enabled: boolean) => {
    const input = { ...server, enabled };
    expect(
      await page.evaluate((value) => window.electronAPI.oriaCore.setMcpServerEnabled(value), input)
    ).toMatchObject({ ok: true, name: server.name, enabled });
  };
  const expected = {
    name: server.name,
    transport: 'stdio',
    command: process.execPath,
    args: [fixture],
  };
  try {
    await writeFixture(fixture);
    await withRenderer(async (page) => {
      expect(await readServer(page)).toBeUndefined();
      await page.evaluate((input) => window.electronAPI.oriaCore.addHubMcpServer(input), {
        ...server,
        command: expected.command,
        args: expected.args,
        env: { ORIA_FIXTURE_SECRET: secret },
      });
      expect(await readServer(page)).toMatchObject({ ...expected, enabled: true });
      await verifyProbe(page);
      await expect(
        page.evaluate((input) => window.electronAPI.oriaCore.authMcpServer(input), server)
      ).rejects.toThrow(/stdio servers authenticate via env keys, not OAuth/i);
      await toggle(page, false);
      expect(await readServer(page)).toMatchObject({ ...expected, enabled: false });
    });

    // Stop the detached gateway as well, so the next launch must read persisted config.
    if (usesStandardGatewayForE2E()) await stopIsolatedStandardGateway(home, executablePath);
    await withRenderer(async (page) => {
      expect(await readServer(page)).toMatchObject({ ...expected, enabled: false });
      await toggle(page, true);
      expect(await readServer(page)).toMatchObject({ ...expected, enabled: true });
      await verifyProbe(page);
      expect(
        await page.evaluate(
          (input) => window.electronAPI.oriaCore.removeHubMcpServer(input),
          server
        )
      ).toEqual({ ok: true });
      expect(await readServer(page)).toBeUndefined();
      const config = await readFile(join(home, 'config.yaml'), 'utf8');
      expect(config.includes(server.name)).toBe(false);
      expect(config.includes(secret)).toBe(false);
    });
  } finally {
    if (usesStandardGatewayForE2E()) await stopIsolatedStandardGateway(home, executablePath);
    await rm(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

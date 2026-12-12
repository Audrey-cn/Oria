import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ElectronApplication, Page } from 'playwright';
import { expect, test } from '@playwright/test';
import { launchElectronApp } from './electron-launch';

const STATIC_SERVER = 'static-lifecycle';
const CUA_SERVER = 'cua-driver';
const STATIC_ENVIRONMENT = 'STATIC_LIFECYCLE_SECRET';
const CUA_ENVIRONMENT = 'CUA_DRIVER_LIFECYCLE_SECRET';
const STATIC_SECRET = 'static-lifecycle-legacy-secret';
const CUA_SECRET = 'cua-driver-legacy-secret';
const STATIC_TOOL = 'static_lifecycle_echo';
const CUA_TOOL = 'cua_lifecycle_echo';

type PersistedConfig = {
  credentials?: { kind: string; credentialRef: string; migration?: string };
  env?: Record<string, string>;
};

type PersistedProfile = {
  settings: { mcpServers: Record<string, PersistedConfig> };
  ownership: {
    [CUA_SERVER]: {
      mcpOwnership: {
        managedCuaDriver: PersistedConfig;
        previousCuaDriver?: PersistedConfig;
      };
    };
  };
  vault: { records: Record<string, { encrypted: string }> };
  raw: { settings: string; ownership: string; vault: string };
};

async function writeStdioFixture(
  userDataDir: string,
  name: string,
  environmentName: string,
  expectedSecret: string,
  toolName: string
): Promise<string> {
  const fixtureDirectory = join(userDataDir, 'fixtures');
  await mkdir(fixtureDirectory, { recursive: true });
  const executable = join(fixtureDirectory, `${name}.mjs`);
  await writeFile(
    executable,
    `#!/usr/bin/env node
const environmentName = ${JSON.stringify(environmentName)};
const expectedSecret = ${JSON.stringify(expectedSecret)};
const toolName = ${JSON.stringify(toolName)};
let input = '';
function send(value) {
  process.stdout.write(JSON.stringify(value) + '\\n');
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
          serverInfo: { name: ${JSON.stringify(name)}, version: '1.0.0' }
        }
      });
    } else if (message.method === 'tools/list') {
      const authorized = process.env[environmentName] === expectedSecret;
      send({
        jsonrpc: '2.0',
        id: message.id,
        result: {
          tools: authorized ? [{
            name: toolName,
            description: 'Static credential fixture tool',
            inputSchema: { type: 'object', properties: {} }
          }] : []
        }
      });
    }
  }
});
`,
    'utf8'
  );
  if (process.platform !== 'win32') await chmod(executable, 0o755);
  return executable;
}

async function seedLegacyProfile(userDataDir: string): Promise<void> {
  const staticFixture = await writeStdioFixture(
    userDataDir,
    STATIC_SERVER,
    STATIC_ENVIRONMENT,
    STATIC_SECRET,
    STATIC_TOOL
  );
  const cuaFixture = await writeStdioFixture(
    userDataDir,
    CUA_SERVER,
    CUA_ENVIRONMENT,
    CUA_SECRET,
    CUA_TOOL
  );
  const staticConfig = {
    type: 'stdio',
    command: process.execPath,
    args: [staticFixture],
    env: { [STATIC_ENVIRONMENT]: STATIC_SECRET },
  };
  const legacyCuaConfig = {
    type: 'stdio',
    command: process.execPath,
    args: [cuaFixture],
    env: { [CUA_ENVIRONMENT]: CUA_SECRET },
  };
  const managedCuaDriver = {
    type: 'stdio',
    command: process.execPath,
    args: [cuaFixture],
  };

  await writeFile(
    join(userDataDir, 'mcp-settings.json'),
    JSON.stringify({
      mcpServers: {
        [STATIC_SERVER]: staticConfig,
        [CUA_SERVER]: legacyCuaConfig,
      },
    })
  );
  await writeFile(
    join(userDataDir, 'builtin-plugins.json'),
    JSON.stringify({
      [CUA_SERVER]: {
        enabled: false,
        installed: false,
        mcpOwnership: {
          active: false,
          managedCuaDriver,
          hadPreviousCuaDriver: true,
          previousCuaDriver: legacyCuaConfig,
          hadPreviousComputerUse: false,
        },
      },
    })
  );
}

async function readProfile(userDataDir: string): Promise<PersistedProfile> {
  const [settings, ownership, vault] = await Promise.all([
    readFile(join(userDataDir, 'mcp-settings.json'), 'utf8'),
    readFile(join(userDataDir, 'builtin-plugins.json'), 'utf8'),
    readFile(join(userDataDir, 'mcp-oauth-vault.json'), 'utf8'),
  ]);
  return {
    settings: JSON.parse(settings) as PersistedProfile['settings'],
    ownership: JSON.parse(ownership) as PersistedProfile['ownership'],
    vault: JSON.parse(vault) as PersistedProfile['vault'],
    raw: { settings, ownership, vault },
  };
}

function credentialRef(config: PersistedConfig | undefined, label: string): string {
  const reference = config?.credentials?.credentialRef;
  if (!reference) throw new Error(`${label} does not have a static credential reference.`);
  return reference;
}

function assertProfileIsRedacted(profile: PersistedProfile): void {
  for (const raw of Object.values(profile.raw)) {
    expect(raw).not.toContain(STATIC_SECRET);
    expect(raw).not.toContain(CUA_SECRET);
  }
  expect(profile.settings.mcpServers[STATIC_SERVER]?.env).toBeUndefined();
  expect(profile.settings.mcpServers[CUA_SERVER]?.env).toBeUndefined();
  expect(profile.ownership[CUA_SERVER].mcpOwnership.previousCuaDriver).not.toHaveProperty('env');
  expect(profile.ownership[CUA_SERVER].mcpOwnership.managedCuaDriver).not.toHaveProperty('env');
}

async function decryptedRecord(
  app: ElectronApplication,
  profile: PersistedProfile,
  reference: string
): Promise<unknown> {
  const encrypted = profile.vault.records[reference]?.encrypted;
  if (!encrypted) throw new Error(`Credential vault record ${reference} is absent.`);
  return app.evaluate(async ({ safeStorage }, ciphertext) => {
    const decrypted = await safeStorage.decryptStringAsync(Buffer.from(ciphertext, 'base64'));
    return JSON.parse(decrypted.result);
  }, encrypted);
}

async function connection(page: Page, serverName: string) {
  const snapshot = await page.evaluate(async () => window.electronAPI?.mcp?.getConnections());
  return snapshot?.connections.find((entry) => entry.server.name === serverName);
}

async function expectConnectedTool(
  page: Page,
  serverName: string,
  toolName: string
): Promise<void> {
  await expect.poll(async () => (await connection(page, serverName))?.status).toBe('connected');
  await expect
    .poll(async () => (await connection(page, serverName))?.server.tools?.map((tool) => tool.name))
    .toContain(toolName);
}

// This vault and its IPC are only installed by the source compatibility runtime.
// Keep the upgrade and redaction checks on that boundary, outside the release package.
test('legacy source static credentials migrate, recover, and clean up without exposing plaintext', async () => {
  test.setTimeout(120_000);
  const root = await mkdtemp(join(tmpdir(), 'newcc-packaged-static-credentials-'));
  const userDataDir = join(root, 'user-data');
  await mkdir(userDataDir, { recursive: true });
  await seedLegacyProfile(userDataDir);
  let first: Awaited<ReturnType<typeof launchElectronApp>> | undefined;
  let restarted: Awaited<ReturnType<typeof launchElectronApp>> | undefined;
  try {
    first = await launchElectronApp({ userDataDir });
    expect(await first.app.evaluate(({ app }) => app.isPackaged)).toBe(false);
    await expectConnectedTool(first.page, STATIC_SERVER, STATIC_TOOL);
    await expectConnectedTool(first.page, CUA_SERVER, CUA_TOOL);

    const initial = await readProfile(userDataDir);
    assertProfileIsRedacted(initial);
    const staticReference = credentialRef(
      initial.settings.mcpServers[STATIC_SERVER],
      STATIC_SERVER
    );
    const cuaReference = credentialRef(initial.settings.mcpServers[CUA_SERVER], CUA_SERVER);
    expect(cuaReference).toBe(
      credentialRef(initial.ownership[CUA_SERVER].mcpOwnership.previousCuaDriver, 'CUA ownership')
    );
    expect(staticReference).not.toBe(cuaReference);
    expect(initial.ownership[CUA_SERVER].mcpOwnership.managedCuaDriver.credentials).toBeUndefined();
    expect(await decryptedRecord(first.app, initial, staticReference)).toEqual({
      version: 1,
      kind: 'mcp-static',
      credentialRef: staticReference,
      env: { [STATIC_ENVIRONMENT]: STATIC_SECRET },
      updatedAt: expect.any(String),
    });
    expect(await decryptedRecord(first.app, initial, cuaReference)).toEqual({
      version: 1,
      kind: 'mcp-static',
      credentialRef: cuaReference,
      env: { [CUA_ENVIRONMENT]: CUA_SECRET },
      updatedAt: expect.any(String),
    });
    const rendererJson = await first.page.evaluate(async () =>
      JSON.stringify(await window.electronAPI?.mcp?.getConnections())
    );
    expect(rendererJson).not.toContain(STATIC_SECRET);
    expect(rendererJson).not.toContain(CUA_SECRET);
    expect(rendererJson).not.toContain(staticReference);
    expect(rendererJson).not.toContain(cuaReference);

    expect(
      await first.page.evaluate(
        async (name) => window.electronAPI?.mcp?.toggleServerDisabled(name, true),
        STATIC_SERVER
      )
    ).toEqual({ ok: true });
    await expect
      .poll(async () => (await connection(first!.page, STATIC_SERVER))?.status)
      .toBe('disconnected');
    const disabled = await readProfile(userDataDir);
    assertProfileIsRedacted(disabled);
    expect(credentialRef(disabled.settings.mcpServers[STATIC_SERVER], STATIC_SERVER)).toBe(
      staticReference
    );

    expect(
      await first.page.evaluate(
        async (name) => window.electronAPI?.mcp?.toggleServerDisabled(name, false),
        STATIC_SERVER
      )
    ).toEqual({ ok: true });
    await expectConnectedTool(first.page, STATIC_SERVER, STATIC_TOOL);
    const reenabled = await readProfile(userDataDir);
    assertProfileIsRedacted(reenabled);
    expect(credentialRef(reenabled.settings.mcpServers[STATIC_SERVER], STATIC_SERVER)).toBe(
      staticReference
    );

    const firstProcess = first.app.process();
    await first.app.close();
    await expect
      .poll(() => firstProcess.exitCode !== null || firstProcess.signalCode !== null)
      .toBe(true);
    first = undefined;
    restarted = await launchElectronApp({ userDataDir });
    expect(await restarted.app.evaluate(({ app }) => app.isPackaged)).toBe(false);
    await expectConnectedTool(restarted.page, STATIC_SERVER, STATIC_TOOL);
    await expectConnectedTool(restarted.page, CUA_SERVER, CUA_TOOL);
    const recovered = await readProfile(userDataDir);
    assertProfileIsRedacted(recovered);
    expect(credentialRef(recovered.settings.mcpServers[STATIC_SERVER], STATIC_SERVER)).toBe(
      staticReference
    );
    expect(credentialRef(recovered.settings.mcpServers[CUA_SERVER], CUA_SERVER)).toBe(cuaReference);
    expect(
      credentialRef(
        recovered.ownership[CUA_SERVER].mcpOwnership.previousCuaDriver,
        'recovered CUA ownership'
      )
    ).toBe(cuaReference);
    expect(
      recovered.ownership[CUA_SERVER].mcpOwnership.managedCuaDriver.credentials
    ).toBeUndefined();

    expect(
      await restarted.page.evaluate(
        async (name) => window.electronAPI?.mcp?.removeServer(name),
        STATIC_SERVER
      )
    ).toEqual({ ok: true, localDeleted: true, remoteRevoked: false });
    await expect
      .poll(async () => (await connection(restarted!.page, STATIC_SERVER)) === undefined)
      .toBe(true);
    const removed = await readProfile(userDataDir);
    assertProfileIsRedacted(removed);
    expect(removed.settings.mcpServers[STATIC_SERVER]).toBeUndefined();
    expect(removed.vault.records[staticReference]).toBeUndefined();
    expect(Object.keys(removed.vault.records)).toEqual([cuaReference]);
    expect(await decryptedRecord(restarted.app, removed, cuaReference)).toEqual({
      version: 1,
      kind: 'mcp-static',
      credentialRef: cuaReference,
      env: { [CUA_ENVIRONMENT]: CUA_SECRET },
      updatedAt: expect.any(String),
    });
    await expectConnectedTool(restarted.page, CUA_SERVER, CUA_TOOL);
  } finally {
    await first?.cleanup();
    await restarted?.cleanup();
    await rm(root, { recursive: true, force: true });
  }
});

import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { startSshLoopback } from '../../tools/ssh-loopback-fixture.mjs';
import { join } from 'node:path';

import { launchElectronApp, stopIsolatedStandardGateway } from './electron-launch';
import { completeOriaCoreFirstRun } from './oria-core-first-run';

async function verifyWorkspaceSettings(
  page: Page,
  app: ElectronApplication,
  {
    host,
    port,
    username,
    key,
    remote,
  }: {
    host: string;
    port: number;
    username: string;
    key: string;
    remote: string;
  }
) {
  await completeOriaCoreFirstRun(page);
  await page.locator('.shell-dock-user-button:visible').click();
  const settings = page.locator('[data-settings-shell]');
  await settings.locator('[data-settings-nav-item="projects-workspaces"]').click();
  await settings.locator('[data-settings-tab="ssh"]').click();
  const enabled = settings.locator('[data-ssh-capability]').getByRole('switch');
  if ((await enabled.getAttribute('aria-checked')) === 'false') await enabled.click();
  await expect(enabled).toHaveAttribute('aria-checked', 'true');
  await settings.locator('[data-ssh-add-connection]').click();
  await settings.getByLabel(/^(Name|名称)$/u).fill('SSH workspace fixture');
  await settings.getByLabel(/^(Host|主机)$/u).fill(host);
  await settings.getByLabel(/^(Port|端口)$/u).fill(String(port));
  await settings.getByLabel(/^(Username|用户名)$/u).fill(username);
  await settings
    .locator('select')
    .filter({ has: page.locator('option[value="key"]') })
    .selectOption('key');
  await app.evaluate(({ dialog }, keyPath) => {
    const original = dialog.showOpenDialog;
    dialog.showOpenDialog = async () => {
      dialog.showOpenDialog = original;
      return { canceled: false, filePaths: [keyPath] };
    };
  }, key);
  await settings.locator('[data-settings-path-picker="ssh-private-key"]').click();
  await expect(settings.getByPlaceholder('~/.ssh/id_ed25519')).toHaveValue(key);
  await settings.getByPlaceholder('/srv/project').fill(remote);
  await settings
    .getByRole('button', { name: /^(Add manually|手动添加)$/u })
    .and(page.locator('button:not([data-ssh-add-connection])'))
    .click();
  await expect(settings.getByText('SSH workspace fixture', { exact: true })).toBeVisible();
  if (host === '127.0.0.1' && process.platform === 'darwin') {
    const searchPath = await app.evaluate(() => process.env.PATH?.split(':')[0]);
    expect(searchPath).toBe(await app.evaluate(() => process.env.ZDOTDIR));
  }
  await settings.getByRole('button', { name: /^(Connect|连接)$/u }).click();
  const list = settings.getByRole('button', { name: /^(List remote directory|查看远端目录)$/u });
  await expect(list).toBeVisible({ timeout: 20_000 });
  // Simulate the capability probe racing the first directory request.
  // Both receipts must reach the right caller on the same SSH connection.
  const [probe, listing] = await page.evaluate(async () => {
    const ssh = window.electronAPI.ssh!;
    const { connections } = await ssh.list();
    const current = connections.find((item) => item.name === 'SSH workspace fixture');
    if (!current || current.status !== 'connected') throw new Error('No active SSH fixture');
    return Promise.all([ssh.runWorkspaceCommand(current.id, ':'), ssh.listWorkspace(current.id)]);
  });
  expect(probe).toMatchObject({ exitCode: 0, outcome: 'exited', output: '' });
  expect(listing.directory).toBe(remote);
  expect(listing.entries).toEqual(
    expect.arrayContaining(['.fixture-hidden', "fixture with 'quotes'.txt"])
  );
  await list.click();
  await expect(settings.getByText('.fixture-hidden', { exact: true })).toBeVisible();
  await expect(settings.getByText("fixture with 'quotes'.txt", { exact: true })).toBeVisible();
  await settings.getByRole('button', { name: "fixture with 'quotes'.txt", exact: true }).click();
  const preview = settings.locator('[data-ssh-workspace-preview]');
  await expect(preview).toHaveText('SSH preview fixture');
  const create = settings.getByRole('button', {
    name: /^(Create remote text file|新建远端文本文件)$/u,
  });
  await create.click();
  await settings.getByRole('textbox', { name: /^(File name|文件名)$/u }).fill('New SSH note.txt');
  await settings
    .getByRole('textbox', { name: /^(File contents|文件内容)$/u })
    .fill('Created by SSH Settings');
  await create.click();
  await settings.getByRole('button', { name: 'New SSH note.txt', exact: true }).click();
  await expect(preview).toHaveText('Created by SSH Settings');
  await settings.getByRole('button', { name: /^(Edit remote file|编辑远端文件)$/u }).click();
  await settings
    .getByRole('textbox', { name: /^(File contents|文件内容)$/u })
    .fill('Updated by SSH Settings');
  await settings.getByRole('button', { name: /^(Save remote file|保存远端文件)$/u }).click();
  await expect(preview).toHaveText('Updated by SSH Settings');
  await settings.getByRole('button', { name: 'New SSH note.txt', exact: true }).click();
  await expect(preview).toHaveText('Updated by SSH Settings');

  const run = settings.getByRole('button', { name: /^(Run remote command|运行远端命令)$/u });
  await run.click();
  await settings
    .getByRole('textbox', { name: /^(Remote command|远端命令)$/u })
    .fill("pwd; printf 'SSH command fixture'; exit 7");
  await run.click();
  const command = settings.locator('[data-ssh-command-result]');
  await expect(command).toContainText(remote);
  await expect(command).toContainText('SSH command fixture');
  await expect(command).toContainText(/(?:Exit code|退出代码) 7/u);
  await settings.getByRole('button', { name: /^(Disconnect|断开)$/u }).click();
  await expect(list).toHaveCount(0);
  await expect(preview).toHaveCount(0);
  await expect(settings.getByText('.fixture-hidden', { exact: true })).toHaveCount(0);
}

test('lists a remote directory from installed Windows SSH Settings', async () => {
  const fixture = process.env.NEW_CC_E2E_SSH_WINDOWS_FIXTURE;
  const executable = process.env.NEW_CC_SSH_E2E_EXECUTABLE;
  test.skip(
    process.platform !== 'win32' || !fixture || !executable,
    'Requires an isolated Windows fixture and installed executable'
  );
  test.setTimeout(180_000);
  const target = JSON.parse(await readFile(fixture!, 'utf8'));
  const userDataDir = await mkdtemp(join(tmpdir(), 'newcc-ssh-installed-'));
  let desktop: Awaited<ReturnType<typeof launchElectronApp>> | undefined;
  try {
    desktop = await launchElectronApp({
      executablePath: executable,
      userDataDir,
      env: { NEW_CC_RUNTIME_AUTHORITY: 'oriaCore' },
    });
    await verifyWorkspaceSettings(desktop.page, desktop.app, {
      host: target.host,
      port: target.port,
      username: target.username,
      key: target.keyPath,
      remote: target.remoteDirectory,
    });
  } finally {
    try {
      await desktop?.cleanup();
      await stopIsolatedStandardGateway(join(userDataDir, 'oria-core'), executable);
    } finally {
      await rm(userDataDir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    }
  }
});

test('lists a verified remote directory through SSH Settings', async () => {
  test.skip(
    process.platform !== 'darwin' || process.env.NEW_CC_E2E_SSH_LOOPBACK !== '1',
    'Requires opt-in macOS loopback OpenSSH fixture'
  );
  test.setTimeout(120_000);
  const fixture = await startSshLoopback();
  const { root, key, port, username } = fixture;
  const remote = join(root, 'remote workspace');
  let desktop: Awaited<ReturnType<typeof launchElectronApp>> | undefined;
  try {
    await mkdir(remote);
    await writeFile(join(remote, '.fixture-hidden'), '');
    await writeFile(join(remote, "fixture with 'quotes'.txt"), 'SSH preview fixture');
    desktop = await launchElectronApp({
      executablePath: process.env.NEW_CC_SSH_E2E_EXECUTABLE,
      userDataDir: join(root, 'desktop'),
      env: {
        ...Object.fromEntries(Object.keys(process.env).map((key) => [key, undefined])),
        PATH: `${root}:/usr/bin:/bin:/usr/sbin:/sbin`,
        HOME: root,
        USERPROFILE: root,
        SHELL: '/bin/zsh',
        ZDOTDIR: root,
        TMPDIR: root,
        ORIA_CORE_HOME: join(root, 'desktop', 'oria-core'),
        NODE_ENV: 'test',
        NEW_CC_E2E: '1',
        NEW_CC_RUNTIME_AUTHORITY: 'oriaCore',
      },
    });
    await verifyWorkspaceSettings(desktop.page, desktop.app, {
      host: '127.0.0.1',
      port,
      username,
      key,
      remote,
    });
    // The login shell must retain the fixture wrapper and its isolated known_hosts.
    expect(await readFile(join(root, 'ssh-used'), 'utf8')).toBe('');
  } finally {
    try {
      await desktop?.cleanup();
      if (process.env.NEW_CC_SSH_E2E_EXECUTABLE) {
        await stopIsolatedStandardGateway(join(root, 'desktop', 'oria-core'));
      }
    } finally {
      await fixture.close();
    }
  }
});

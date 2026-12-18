import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, test, type Page } from '@playwright/test';
import {
  launchElectronApp,
  launchPackagedRenderer,
  stopIsolatedStandardGateway,
  usesStandardGatewayForE2E,
} from './electron-launch';
import { completeOriaCoreFirstRun } from './oria-core-first-run';
import {
  archiveFixtureSecret,
  archiveFixtureSudo,
  startSemanticArchiveProvider,
} from '../fixtures/oria-core/semantic-archive-provider';

test('reviews, retains, purges, and continues an archive on the standard Gateway', async () => {
  test.skip(!usesStandardGatewayForE2E(), 'requires standard Gateway');
  test.setTimeout(process.platform === 'win32' ? 300_000 : 180_000);
  const temporary = process.platform === 'darwin' ? '/private/tmp' : await realpath(tmpdir());
  const root = await mkdtemp(path.join(temporary, 'nc-archive-'));
  const home = path.join(root, 'oria-core');
  const workspace = path.join(root, 'archive-workspace');
  const output = path.join(workspace, 'outputs');
  const guarded = path.join(workspace, 'approval-owned-fixture');
  const source = path.resolve('runtime/oria-engine');
  const python = path.resolve(
    'runtime/python',
    `${process.platform}-${process.arch}`,
    'python',
    process.platform === 'win32' ? 'python.exe' : 'bin/python3.14'
  );
  let launched: { page: Page; cleanup(): Promise<void> } | undefined;
  const executable = process.env.NEW_CC_FIRST_MODEL_E2E_EXECUTABLE;
  let needsGatewayCleanup = false;
  const testSudo = process.platform !== 'win32' && process.env.NEW_CC_TEST_SUDO_STUB === '1';
  const fixtureBin = path.join(root, 'bin');
  const sudo = path.join(fixtureBin, 'sudo');
  const peer = await startSemanticArchiveProvider(
    () => 'rm -rf approval-owned-fixture',
    testSudo ? `${sudo} fixture-marker` : undefined
  );
  try {
    await mkdir(home, { recursive: true });
    await mkdir(output, { recursive: true });
    await mkdir(guarded);
    if (testSudo) {
      await mkdir(fixtureBin);
      await writeFile(
        sudo,
        String.raw`#!/bin/sh
case "$1" in
  -n) exit 1 ;;
  -S)
    IFS= read -r value
    [ "$value" = '${archiveFixtureSudo}' ] || exit 1
    printf '%s\n' fixture-sudo-received-input ;;
  *) exit 1 ;;
esac
`
      );
      await chmod(sudo, 0o700);
    }
    await writeFile(
      path.join(home, '.oria-initialized.json'),
      JSON.stringify({
        formatVersion: 1,
        transactionId: randomUUID(),
        mode: 'fresh',
      })
    );
    await writeFile(
      path.join(home, 'config.yaml'),
      JSON.stringify({
        model: { ...peer.provider, default: peer.provider.model },
        auxiliary: { compression: peer.provider, title_generation: { enabled: false } },
        approvals: { mode: 'manual' },
        model_catalog: { enabled: false },
      })
    );
    await writeFile(path.join(home, '.env'), 'OPENAI_API_KEY=local-fixture\n');
    const fixtureSkill = path.join(home, 'skills', 'local-secret-fixture');
    await mkdir(fixtureSkill, { recursive: true });
    await writeFile(
      path.join(fixtureSkill, 'SKILL.md'),
      `---
name: local-secret-fixture
description: Exercise masked Gateway secret entry.
required_environment_variables:
  - name: NEWCC_E2E_LOCAL_SKILL_TOKEN
    prompt: Enter the fixture token
---

Exercise the local skill setup prompt.
`
    );
    const seed = `
import sys
from pathlib import Path
sys.path.insert(0, sys.argv[1])
from oria_core_state import SessionDB

home, workspace, output = map(Path, sys.argv[2:])
sid = "archived-desktop-fixture"
with SessionDB(home / "state.db") as db:
    db.create_session(sid, source="desktop", cwd=str(workspace), model="archive-fixture",
                      workspace_kind="projectless", projectless_output_directory=str(output))
    db.set_session_title(sid, "Desktop archive fixture")
    db.append_message(sid, "user", "Original transcript sentinel")
    db.end_session(sid, "completed")
    db.set_session_archived(sid, True)
`;
    await promisify(execFile)(python, ['-I', '-B', '-c', seed, source, home, workspace, output], {
      env: { ...process.env, ORIA_CORE_HOME: home },
    });
    const env = {
      HOME: root,
      USERPROFILE: root,
      ORIA_CORE_HOME: home,
      ...(testSudo ? { PATH: [fixtureBin, process.env.PATH].join(path.delimiter) } : {}),
      NEW_CC_PROJECTLESS_ROOT: path.join(root, 'managed'),
      NEW_CC_RUNTIME_AUTHORITY: 'oriaCore',
      NEW_CC_E2E: '0',
      NEW_CC_ORIA_CORE_REQUIRE_REAL: '1',
      NEW_CC_ORIA_CORE_GATEWAY_TRANSPORT: process.env.NEW_CC_ORIA_CORE_GATEWAY_TRANSPORT,
    };
    const launch = (launchEnv: NodeJS.ProcessEnv) =>
      process.platform === 'win32' && executable
        ? launchPackagedRenderer(executable, root, launchEnv)
        : launchElectronApp({ userDataDir: root, executablePath: executable, env: launchEnv });
    const ownerPid = async () => {
      const { stdout } = await promisify(execFile)(
        python,
        [
          '-I',
          '-B',
          '-c',
          'import sys; sys.path.insert(0, sys.argv[1]); from pathlib import Path; ' +
            'from gateway.control_socket import identify_gateway; ' +
            'owner = identify_gateway(Path(sys.argv[2]), timeout=2); print(owner["pid"] if owner else 0)',
          source,
          home,
        ],
        { env: { ...process.env, ORIA_CORE_HOME: home } }
      );
      return Number(stdout.trim());
    };
    needsGatewayCleanup = true;
    launched = await launch(env);
    const { page } = launched;
    await completeOriaCoreFirstRun(page, { waitReady: true, timeoutMs: 85_000 });
    await expect
      .poll(
        () =>
          page.evaluate(async () => {
            const rows = await window.electronAPI.oriaCore.listSessions({ archived: 'only' });
            return rows.map((row) => row.title);
          }),
        { timeout: 35_000 }
      )
      .toContain('Desktop archive fixture');
    await page.locator('.shell-dock-user-button:visible').click();
    await page.locator('[data-settings-nav-item="archived-chats"]').click();
    const settings = page.locator('[data-settings-shell]');
    await expect(settings.getByText('Desktop archive fixture', { exact: true })).toBeVisible();
    await settings.getByRole('button', { name: /(?:精炼并清理|Refine and clean up)/ }).click();
    const review = settings.locator('[data-semantic-archive-review]');
    await expect(review.getByText('Generated through the loopback provider')).toBeVisible({
      timeout: 35_000,
    });
    expect(peer.requests).toBe(1);
    await review.getByRole('button', { name: /(?:接受档案|Accept archive)/ }).click();
    await review
      .getByRole('button', { name: /(?:永久保留原文|Keep original indefinitely)/ })
      .click();
    await expect(settings).toContainText(/(?:原文永久保留|Original retained indefinitely)/);
    await review.getByRole('button', { name: /(?:恢复 30 天清理|Resume 30-day cleanup)/ }).click();
    await review.getByRole('button', { name: /(?:立即清理原文|Purge original now)/ }).click();
    await page
      .getByRole('alertdialog')
      .getByRole('button', { name: /(?:立即清理原文|Purge original now)/ })
      .click();
    await expect(settings).toContainText(/(?:仅语义档案|Semantic archive only)/);
    await settings
      .getByRole('button', { name: /(?:从档案继续|Continue from archive)/ })
      .first()
      .click();
    await expect(settings).toHaveCount(0);
    await expect(
      page
        .locator('[data-sidebar-thread-row]')
        .filter({ hasText: 'Desktop archive fixture — from archive' })
    ).toBeVisible();
    await expect(page.getByText('Original transcript sentinel')).toHaveCount(0);
    await expect(page.getByText('Generated through the loopback provider')).toHaveCount(0);
    const composer = page.locator('[data-composer-input]');
    await expect(composer).toBeEditable();
    const send = async (message: string) => {
      // Final text can be visible while the desktop still considers the turn active.
      await expect(page.locator('[data-live-assistant-turn]')).toHaveCount(0);
      await composer.fill(message);
      await composer.press('Enter');
    };
    await test.step('answer both clarification questions from the desktop', async () => {
      await send('Run the clarification fixture');
      const prompt = page.locator('[data-oria-core-prompt="clarify"]');
      await expect(prompt).toContainText('Choose a verification color', { timeout: 45_000 });
      await prompt.getByRole('button', { name: 'Blue', exact: true }).click();
      await prompt.locator('button[type="submit"]').click();
      await expect(prompt).toContainText('Enter the verification label');
      await prompt.getByRole('textbox').fill('round-trip-label');
      await prompt.locator('button[type="submit"]').click();
      await expect(prompt).toHaveCount(0);
      await expect(
        page
          .getByRole('paragraph')
          .filter({ hasText: /^Clarification fixture received both answers$/ })
      ).toBeVisible();
    });
    await test.step('apply permission modes to a real terminal approval', async () => {
      const permission = page.locator('[data-oria-core-permission-mode-trigger]');
      // The fixture explicitly sets approvals.mode=manual. Exercise both
      // reversible tiers before asking the real gateway to guard the command.
      await expect(permission).toContainText(/(?:Ask for approval|请求批准)/u);
      await permission.click();
      const strict = page.locator('[data-oria-core-permission-mode="default"]');
      const balanced = page.locator('[data-oria-core-permission-mode="accept_edits"]');
      await expect(strict).toBeDisabled();
      await balanced.click();
      await expect(permission).toContainText(/(?:Approve for me|帮我批准)/u);
      await permission.click();
      await expect(balanced).toBeDisabled();
      await strict.click();
      await expect(permission).toContainText(/(?:Ask for approval|请求批准)/u);
      await send('Run the guarded fixture');
      const pending = page.locator(
        '[data-oria-core-approval-card][data-oria-core-approval-status="pending"]'
      );
      await expect(pending).toBeVisible({ timeout: 45_000 });
      await expect(pending).toContainText('rm -rf approval-owned-fixture', { timeout: 45_000 });
      expect(existsSync(guarded)).toBe(true);
      await pending.getByRole('button', { name: /^(?:Deny|拒绝)$/u }).click();
      await expect(pending).toHaveCount(0);
      await expect(
        page.getByRole('paragraph').filter({ hasText: /^Guarded fixture finished$/ })
      ).toBeVisible();
      expect(existsSync(guarded)).toBe(true);
      await permission.click();
      await page.locator('[data-oria-core-permission-mode="dont_ask"]').click();
      await expect(page.locator('[data-oria-core-full-access-confirm]')).toBeVisible();
      await page.locator('[data-oria-core-full-access-confirm-submit]').click();
      await expect(permission).toContainText(/(?:Full access|完全访问)/u);
      await send('Run the guarded fixture');
      await expect.poll(() => existsSync(guarded), { timeout: 45_000 }).toBe(false);
      await expect(pending).toHaveCount(0);
    });
    await test.step('save a masked fixture secret without sending it to the model', async () => {
      await send('Run the secret fixture');
      const prompt = page.locator('[data-oria-core-prompt="secret"]');
      await expect(prompt).toContainText('Enter the fixture token', { timeout: 45_000 });
      await prompt.locator('input[type="password"]').fill(archiveFixtureSecret);
      await prompt.locator('button[type="submit"]').click();
      await expect(prompt).toHaveCount(0);
      await expect(
        page.getByRole('paragraph').filter({
          hasText: /^Secret fixture finished without seeing its value$/,
        })
      ).toBeVisible();
      const credential = await page.evaluate(async () =>
        (await window.electronAPI.vault.listSecrets()).find(
          (entry) => entry.envVar === 'NEWCC_E2E_LOCAL_SKILL_TOKEN'
        )
      );
      expect(credential?.maskedHint).toBe(`••••${archiveFixtureSecret.slice(-4)}`);
      expect((await readFile(path.join(home, '.env'), 'utf8')).includes(archiveFixtureSecret)).toBe(
        false
      );
      await expect(page.getByText(archiveFixtureSecret, { exact: false })).toHaveCount(0);
    });
    await test.step('dispatch a composer-style enqueue after the prior turn settled', async () => {
      await expect(page.locator('[data-live-assistant-turn]')).toHaveCount(0);
      const text = 'Run the guarded fixture after settlement';
      const sessionId = await page.evaluate(async () => {
        const sessions = await window.electronAPI.oriaCore.listSessions();
        const session = sessions.find(
          (item) => item.title === 'Desktop archive fixture — from archive'
        );
        if (!session) throw new Error('Missing continued archive session');
        return session.sessionId;
      });
      await page.evaluate(
        async ({ sessionId, text, idempotencyKey }) => {
          const api = window.electronAPI.oriaCore;
          const queue = await api.listTurnQueue(sessionId);
          if (!queue.ok) throw new Error(queue.error.kind);
          const enqueue = await api.enqueueTurn({
            sessionId,
            expectedRevision: queue.value.revision,
            text,
            idempotencyKey,
            dispatchWhenIdle: true,
          });
          if (!enqueue.ok) throw new Error(enqueue.error.kind);
        },
        { sessionId, text, idempotencyKey: randomUUID() }
      );
      await expect
        .poll(
          async () =>
            page.evaluate(
              async ({ sessionId, text }) => {
                const history = await window.electronAPI.oriaCore.getHistory(sessionId);
                return history.filter((item) => item.role === 'user' && item.content === text)
                  .length;
              },
              { sessionId, text }
            ),
          { timeout: 45_000 }
        )
        .toBe(1);
      await expect
        .poll(async () =>
          page.evaluate(async (id) => {
            const result = await window.electronAPI.oriaCore.listTurnQueue(id);
            return result.ok ? result.value.items.length : -1;
          }, sessionId)
        )
        .toBe(0);
    });
    if (testSudo) {
      await test.step('send a masked sudo value only to the isolated terminal stub', async () => {
        await send('Run the sudo fixture');
        const prompt = page.locator('[data-oria-core-prompt="sudo"]');
        await expect(prompt).toContainText('fixture-marker', { timeout: 45_000 });
        await prompt.locator('input[type="password"]').fill(archiveFixtureSudo);
        await prompt.locator('button[type="submit"]').click();
        await expect(prompt).toHaveCount(0);
        await expect(
          page.getByRole('paragraph').filter({
            hasText: /^Sudo fixture received masked input$/,
          })
        ).toBeVisible();
        await expect(page.getByText(archiveFixtureSudo, { exact: false })).toHaveCount(0);
      });
    }
    await test.step('switch back to stdio on the same instance after the detached owner exits', async () => {
      const before = await ownerPid();
      expect(before).toBeGreaterThan(0);
      await launched?.cleanup();
      launched = undefined;
      expect(await ownerPid()).toBe(before);
      // A detached gateway outlives its viewer. Stdio must never take over
      // a live owner's instance, so request a shutdown through the test socket.
      await stopIsolatedStandardGateway(home, executable);
      await expect.poll(ownerPid).toBe(0);
      // A stopped gateway leaves its launch log behind. Repeating the cold-start
      // identity wait for the subsequent stdio owner would mask test failures.
      needsGatewayCleanup = false;
      launched = await launch({ ...env, NEW_CC_ORIA_CORE_GATEWAY_TRANSPORT: 'stdio' });
      await completeOriaCoreFirstRun(launched.page, { waitReady: true, timeoutMs: 85_000 });
      const unexpectedOwner = await ownerPid();
      needsGatewayCleanup = unexpectedOwner > 0;
      expect(unexpectedOwner).toBe(0);
      const titles = await launched.page.evaluate(async () =>
        (await window.electronAPI.oriaCore.listSessions()).map((item) => item.title)
      );
      expect(titles).toContain('Desktop archive fixture — from archive');
    });
  } finally {
    try {
      if (needsGatewayCleanup) await stopIsolatedStandardGateway(home, executable);
    } finally {
      await launched?.cleanup();
      await peer.close();
      await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 300 });
    }
  }
});

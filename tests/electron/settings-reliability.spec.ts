import { expect, test as base } from '@playwright/test';
import { mkdir, rmdir } from 'node:fs/promises';
import { join } from 'node:path';

import { openDesktopSettings } from './desktop-settings';
import { launchInitializedApp } from './electron-launch';

const env = { NEW_CC_RUNTIME_AUTHORITY: 'oriaCore', NEW_CC_E2E_ORIA_CORE_MODE: 'composer-parity' };

type Desktop = Awaited<ReturnType<typeof launchInitializedApp>>;
type DesktopOwner = { launch?: Promise<Desktop> };

// Cold startup must not consume the UI's 60 s. A timed Playwright fixture
// shares its own budget with teardown, so keep cleanup in a separate owner
// that can also collect a launch that resolves after the setup deadline.
const test = base.extend<{ desktop: Desktop; owner: DesktopOwner }>({
  // eslint-disable-next-line no-empty-pattern -- Playwright requires destructuring for fixture discovery.
  owner: async ({}, runTest) => {
    const owner: DesktopOwner = {};
    try {
      await runTest(owner);
    } finally {
      // launchInitializedApp reports and cleans up its own startup errors.
      const desktop = await owner.launch?.catch(() => undefined);
      if (desktop)
        await base.step('Quit Electron and remove the isolated profile', desktop.cleanup);
    }
  },
  desktop: [
    async ({ owner }, runTest) => {
      const desktop = await base.step('Launch and initialize Oria', () => {
        owner.launch = launchInitializedApp({ env });
        return owner.launch;
      });
      await runTest(desktop);
    },
    { timeout: 60_000 },
  ],
});

test('project directory changes cross IPC only on Save and persist when reopening Settings', async ({
  desktop,
}) => {
  const { app, page, userDataDir } = desktop;
  const picked = join(userDataDir, 'draft-folder');
  await app.evaluate(({ dialog }, candidate) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [candidate] });
  }, picked);
  const settings = await test.step('Open settings', () => openDesktopSettings(page));
  const workspace = settings.locator('[data-settings-nav-item="projects-workspaces"]');
  const block = settings.locator('[data-default-project-dir="block"]');
  const value = block.locator('[data-default-project-dir="value"]');
  const stored = () =>
    page.evaluate(
      async () => (await window.electronAPI.modelSettings!.getDefaultProjectDir!()).dir
    );
  const click = (name: RegExp) => block.getByRole('button', { name }).click();
  await test.step('Keep the draft through navigation and discard it on Cancel', async () => {
    await workspace.click();
    await click(/^(Choose|选择)$/);
    await expect(value).toHaveText(picked);
    expect(await stored()).toBeNull();
    await settings.locator('[data-settings-nav-item="general"]').click();
    await expect(page.getByRole('alertdialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await expect(value).toHaveText(picked);
    await click(/^(Cancel|取消)$/);
    expect(await stored()).toBeNull();
  });
  await test.step('Save, read back and reopen the selected directory', async () => {
    await click(/^(Choose|选择)$/);
    await click(/^(Save|保存)$/);
    await expect(block.getByRole('status')).toBeVisible();
    expect(await stored()).toBe(picked);
    await settings.locator('[data-settings-nav-item="general"]').click();
    await workspace.click();
    await expect(value).toHaveText(picked);
  });
  await test.step('Retain the saved value on write failure and retry clearing', async () => {
    await click(/^(Clear|清除)$/);
    expect(await stored()).toBe(picked);
    // On Windows the launcher and the Electron process that writes the file can have different PIDs.
    const writerPid = await app.evaluate(() => process.pid);
    const blocked = join(userDataDir, `.project-dir.json.${writerPid}.tmp`);
    await mkdir(blocked);
    await click(/^(Save|保存)$/);
    await expect(block.getByRole('alert')).toBeVisible();
    await expect(block.getByRole('status')).toHaveCount(0);
    expect(await stored()).toBe(picked);
    await rmdir(blocked);
    await click(/^(Save|保存)$/);
    await expect(block.getByRole('status')).toBeVisible();
    expect(await stored()).toBeNull();
  });
});

test('leaving Voice before capture resolves stops the late synthetic track without recording', async ({
  desktop,
}) => {
  const { page } = desktop;
  const settings = await openDesktopSettings(page);
  // A local silent stream exercises Chromium's real recorder without device access.
  const probe = await page.evaluateHandle(() => {
    const context = new AudioContext();
    const stream = context.createMediaStreamDestination().stream;
    let release!: () => void;
    const probe = {
      starts: 0,
      requested: false,
      deliver: () => release(),
      track: stream.getAudioTracks()[0],
    };
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        enumerateDevices: async () => [],
        getUserMedia: () =>
          new Promise<MediaStream>((resolve) => {
            probe.requested = true;
            release = () => resolve(stream);
          }),
      },
    });
    const start = MediaRecorder.prototype.start;
    MediaRecorder.prototype.start = function (...args) {
      probe.starts++;
      return start.apply(this, args);
    };
    return probe;
  });
  await settings.locator('[data-settings-nav-item="voice"]').click();
  await settings.locator('[data-voice-test-start]').click();
  await expect.poll(() => probe.evaluate((p) => p.requested)).toBe(true);
  await settings.locator('[data-settings-nav-item="general"]').click();
  await expect(settings.locator('[data-settings-row-id="voice.mic-test"]')).toHaveCount(0);
  await probe.evaluate((p) => p.deliver());
  await expect.poll(() => probe.evaluate((p) => p.track.readyState)).toBe('ended');
  expect(await probe.evaluate((p) => p.starts)).toBe(0);
});

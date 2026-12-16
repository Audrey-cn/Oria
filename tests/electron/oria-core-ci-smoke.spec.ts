import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';

import {
  launchElectronApp,
  stopIsolatedStandardGateway,
  usesStandardGatewayForE2E,
} from './electron-launch';
import { completeOriaCoreFirstRun } from './oria-core-first-run';

/**
 * CI smoke against the prepared Oria Core Python gateway.
 * Forces a real gateway (not the NEW_CC_E2E fake) and requires no model API keys.
 */
test('Oria Core authority boots a ready gateway without model credentials', async () => {
  const userDataDir = await mkdtemp(path.join(tmpdir(), 'oria-core-smoke-'));
  let launched: Awaited<ReturnType<typeof launchElectronApp>> | undefined;
  try {
    launched = await launchElectronApp({
      userDataDir,
      env: {
        NEW_CC_RUNTIME_AUTHORITY: 'oriaCore',
        NEW_CC_E2E: '0',
        NEW_CC_ORIA_CORE_REQUIRE_REAL: '1',
        ORIA_CORE_HOME: path.join(userDataDir, 'oria-core'),
        OPENAI_API_KEY: undefined,
        ANTHROPIC_API_KEY: undefined,
        DEEPSEEK_API_KEY: undefined,
        GEMINI_API_KEY: undefined,
        GOOGLE_API_KEY: undefined,
        XAI_API_KEY: undefined,
        OPENROUTER_API_KEY: undefined,
        MISTRAL_API_KEY: undefined,
        TOGETHER_API_KEY: undefined,
        GROQ_API_KEY: undefined,
        AZURE_OPENAI_API_KEY: undefined,
      },
    });
    // 全新 userData 需先走真实首启 IPC，并等真实 gateway 就绪
    //（NEW_CC_E2E=0 + REQUIRE_REAL=1 是真实 gateway，60s 轮询上限见 helper）。
    await completeOriaCoreFirstRun(launched.page, { waitReady: true });
    const result = await launched.page.evaluate(async () => {
      const authority = await window.electronAPI.oriaCore.getAuthority();
      const status = await window.electronAPI.oriaCore.getStatus();
      return { authority, status };
    });
    expect(result.authority).toBe('oriaCore');
    expect(result.status.state).toBe('ready');
    expect(result.status.version).toBeTruthy();
  } finally {
    try {
      await launched?.cleanup();
    } finally {
      if (usesStandardGatewayForE2E())
        await stopIsolatedStandardGateway(path.join(userDataDir, 'oria-core'));
      await rm(userDataDir, { recursive: true, force: true });
    }
  }
});

test('reloads settings and quits while real Core reads are pending', async () => {
  test.setTimeout(150_000);
  const userDataDir = await mkdtemp(path.join(tmpdir(), 'oria-core-quit-'));
  let launched: Awaited<ReturnType<typeof launchElectronApp>> | undefined;
  try {
    launched = await launchElectronApp({
      userDataDir,
      env: {
        NEW_CC_RUNTIME_AUTHORITY: 'oriaCore',
        NEW_CC_ORIA_CORE_REQUIRE_REAL: '1',
        ORIA_CORE_HOME: path.join(userDataDir, 'oria-core'),
      },
    });
    const { app, page } = launched;
    // Playwright drops the application handle on close. Keep the actual child
    // to check its exit and diagnostics, including Electron's IPC error output.
    const child = app.process();
    const stderr: string[] = [];
    child.stderr?.on('data', (chunk) => stderr.push(chunk.toString()));
    await completeOriaCoreFirstRun(page, { waitReady: true, timeoutMs: 90_000 });
    const showSettings = async () => {
      await page.locator('.shell-dock-user-button:visible').click();
      const settings = page.locator('[data-settings-shell]');
      await settings.locator('[data-settings-nav-item="projects-workspaces"]').click();
      await settings.locator('[data-settings-tab="ssh"]').click();
      await expect(settings.locator('[data-ssh-capability]')).toBeVisible();
    };
    await showSettings();
    await page.reload();
    await showSettings();
    await page.evaluate(() => {
      const api = window.electronAPI.oriaCore;
      // Dispatch synchronously and close before waiting for the replies.
      void Promise.allSettled([
        api.getWorkspaceConfig({ profile: null }),
        api.getHubMemoryStatus({ profile: null }),
        api.listHubCronJobs({ profile: null }),
      ]);
    });
    await app.close();
    expect(child.exitCode).toBe(0);
    expect(stderr.join('')).not.toMatch(
      /Shutdown cleanup exceeded|Error occurred in handler|Unhandled rejection|Frame property was accessed|GPU process exited unexpectedly|authority was invalidated|backend stopped during endpoint resolution/i
    );
    expect(launched.rendererErrors).toEqual([]);
  } finally {
    try {
      await launched?.cleanup();
    } finally {
      if (usesStandardGatewayForE2E()) {
        await stopIsolatedStandardGateway(path.join(userDataDir, 'oria-core'));
      }
      await rm(userDataDir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    }
  }
});

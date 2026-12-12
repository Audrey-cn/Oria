import { expect, test } from '@playwright/test';
import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { launchInitializedApp } from './electron-launch';

async function waitForFile(filePath: string): Promise<void> {
  await expect
    .poll(
      async () =>
        access(filePath).then(
          () => true,
          () => false
        ),
      { timeout: 5_000 }
    )
    .toBe(true);
}

test('starts Oria Engine and shuts it down with the application', async () => {
  const temp = await mkdtemp(path.join(tmpdir(), 'oria-core-lifecycle-'));
  const marker = path.join(temp, 'gateway-exit.txt');
  const launched = await launchInitializedApp({
    env: {
      NEW_CC_RUNTIME_AUTHORITY: 'oriaCore',
      NEW_CC_E2E_ORIA_CORE_EXIT_MARKER: marker,
    },
  });
  try {
    const result = await launched.page.evaluate(async () => {
      const authority = await window.electronAPI.oriaCore.getAuthority();
      const status = await window.electronAPI.oriaCore.getStatus();
      const receipt = await window.electronAPI.agent?.sendMessage({
        sessionId: 'must-not-run',
        message: 'must not run',
        mode: 'chat',
        modelProvider: 'none',
        modelName: 'none',
      });
      return { authority, status, receipt };
    });

    expect(result.authority).toBe('oriaCore');
    expect(result.status.state).toBe('ready');
    expect(result.receipt).toMatchObject({ source: 'oria-core-compat', role: 'assistant' });
    expect(result.receipt).not.toHaveProperty('accepted', true);
  } finally {
    await launched.cleanup();
  }
  await waitForFile(marker);
  expect(await readFile(marker, 'utf8')).toBe('0');
  await rm(temp, { recursive: true, force: true });
});

test('keeps a repairable window open after readiness failure without legacy fallback', async () => {
  const launched = await launchInitializedApp({
    env: {
      NEW_CC_RUNTIME_AUTHORITY: 'oriaCore',
      NEW_CC_E2E_ORIA_CORE_MODE: 'no-ready',
      NEW_CC_E2E_ORIA_CORE_READY_TIMEOUT_MS: '200',
    },
  });
  try {
    const result = await launched.page.evaluate(async () => {
      const status = await window.electronAPI.oriaCore.getStatus();
      const receipt = await window.electronAPI.agent?.sendMessage({
        sessionId: 'must-not-run',
        message: 'must not run',
        mode: 'chat',
        modelProvider: 'none',
        modelName: 'none',
      });
      return { status, receipt, body: document.body.textContent };
    });

    expect(result.status.state).toBe('invalid');
    expect(result.status.failure?.code).toBe('ORIA_CORE_READY_TIMEOUT');
    expect(result.receipt).toMatchObject({ source: 'oria-core-compat', role: 'assistant' });
    expect(result.receipt).not.toHaveProperty('accepted', true);
    expect(result.body).toBeTruthy();
  } finally {
    await launched.cleanup();
  }
});

import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { _electron as electron } from 'playwright';
import { waitForMainRenderer } from './verify-electron-contract.mjs';

const appRoot = process.cwd();
const userDataDir = await mkdtemp(path.join(os.tmpdir(), 'newcc-primary-instance-'));

function launchOptions() {
  return {
    args: [
      ...(process.platform === 'darwin' ? ['--use-mock-keychain'] : []),
      `--user-data-dir=${userDataDir}`,
      appRoot,
    ],
    env: {
      ...process.env,
      NODE_ENV: 'production',
      NEW_CC_E2E: '1',
    },
    timeout: 15_000,
  };
}

async function launchPrimary(label) {
  const application = await electron.launch(launchOptions());
  try {
    const page = await waitForMainRenderer(application);
    await page.waitForLoadState('domcontentloaded', { timeout: 15_000 });
    const title = await page.title();
    if (title !== 'Oria' || (await waitForMainRenderer(application, 0)) !== page) {
      throw new Error(`${label} did not open one healthy production renderer: ${title}`);
    }
    return { application, page };
  } catch (error) {
    await application.close().catch(() => undefined);
    throw error;
  }
}

async function launchSecondaryAndExpectExit() {
  let secondary;
  try {
    secondary = await electron.launch({ ...launchOptions(), timeout: 10_000 });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/Target page, context or browser has been closed/.test(message)) return;
    throw error;
  }
  await secondary.close().catch(() => undefined);
  throw new Error('Secondary Electron instance remained alive instead of yielding to the primary.');
}

let primary;
let relaunch;
try {
  primary = await launchPrimary('primary');
  await launchSecondaryAndExpectExit();
  await primary.page.waitForTimeout(250);
  if ((await waitForMainRenderer(primary.application, 0)) !== primary.page) {
    throw new Error('Primary instance changed or opened a duplicate window after collision.');
  }
  console.log('PRIMARY_INSTANCE_COLLISION_OK');

  const primaryClosed = primary.application.waitForEvent('close');
  if (!primary.application.process().kill('SIGKILL')) {
    throw new Error('Failed to hard-kill the primary Electron process.');
  }
  await primaryClosed;
  primary = undefined;

  relaunch = await launchPrimary('relaunch');
  console.log('PRIMARY_INSTANCE_HARD_KILL_RELAUNCH_OK');
} finally {
  await relaunch?.application.close().catch(() => undefined);
  await primary?.application.close().catch(() => undefined);
  await rm(userDataDir, { recursive: true, force: true });
}

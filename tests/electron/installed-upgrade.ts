import { join } from 'node:path';
import { expect } from '@playwright/test';
import { completeOriaCoreFirstRun } from './oria-core-first-run';
import { launchPackagedRenderer, stopIsolatedStandardGateway } from './electron-launch';

// Only called by the opt-in installer rehearsal on a disposable runner.
// Only the initial install can seed data. Beta.15 and Beta.16 restore an offline copy on every platform.
export async function verifyInstalledUpgrade(
  executable: string,
  profile: string,
  version: string,
  first: boolean,
  onEndpoint?: (elapsedMs: number) => void,
  onInitialized?: () => void
) {
  const started = performance.now();
  const stage = (label: string) => {
    if (process.env.ORIA_UPGRADE_TRANSLATED_COLD === '1')
      console.log('Installed Mac', label, Math.round(performance.now() - started), 'ms');
  };
  const launched = await launchPackagedRenderer(
    executable,
    profile,
    {
      NEW_CC_ORIA_CORE_REQUIRE_REAL: '1',
    },
    onEndpoint
  );
  const { page } = launched;
  try {
    expect(await page.evaluate(() => window.electronAPI.getAppVersion!())).toBe(version);
    stage('version');
    if (!first) {
      expect(
        await page.evaluate(() => window.electronAPI.oriaCoreInitialization.status())
      ).toMatchObject({ initialized: true });
    }
    stage('initializing');
    await completeOriaCoreFirstRun(page, {
      waitReady: true,
      onInitialized: () => {
        stage('initialized before reload');
        onInitialized?.();
      },
    });
    stage('gateway ready');
    await expect(page.locator('[data-oria-core-chat-shell]')).toBeVisible({ timeout: 60000 });
    stage('shell visible');
    const component = await page.evaluate(() =>
      window.electronAPI.rpeWorkflow!.component!({ type: 'state' })
    );
    const usesDesktopV1 =
      ['1.0.0-beta.15', '1.0.0-beta.16'].includes(version) ||
      process.env.ORIA_UPGRADE_CANDIDATE === 'true';
    expect(component.current).toMatchObject({
      version: usesDesktopV1 ? '2.5.0' : '2.4.2',
      track: 'bundled',
    });
    expect(component.problem).not.toBe('review-required');
    stage('component checked');
    const state = await page.evaluate(async (seed) => {
      const core = window.electronAPI.oriaCore;
      const name = 'Upgrade rehearsal';
      if (seed)
        await core.createHubCronJob({
          profile: null,
          payload: {
            name,
            prompt: 'Synthetic migration marker',
            schedule: '0 0 29 2 *',
            approval_policy: 'deny',
          },
        });
      const records = (await core.listHubCronJobs({ profile: null })).filter(
        (item) => item.name === name
      );
      return {
        authority: await core.getAuthority(),
        status: (await core.getStatus()).state,
        policies: records.map((record) => record.approvalPolicy),
        sessions: Array.isArray(await core.listSessions()),
      };
    }, first);
    expect(state).toEqual({
      authority: 'oriaCore',
      status: 'ready',
      policies: ['deny'],
      sessions: true,
    });
    console.log(
      'Installed desktop, Gateway, session list and retained approval policy verified',
      process.platform,
      version
    );
  } finally {
    stage('cleanup');
    await launched.cleanup();
    stage('gateway shutdown');
    await stopIsolatedStandardGateway(join(profile, 'oria-core'), executable);
  }
}

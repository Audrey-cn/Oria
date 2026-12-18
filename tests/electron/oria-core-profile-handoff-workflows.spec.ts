import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { launchInitializedApp } from './electron-launch';

interface FixtureSession {
  session_id: string;
  title: string;
  profile: string | null;
  messages?: Array<{ role: string; content: string }>;
  workflow_id?: string;
  handoff_id?: string;
  handoff_from?: { profile: string | null; stored_session_id: string };
  handoff_ordinal?: number;
  handoff_context?: {
    attachments: Array<{ id: string; filename: string }>;
  };
  attachment_ids?: string[];
  attachment_payloads?: Array<{
    id: string;
    filename: string;
    mime: string;
    bytes_base64: string;
  }>;
}

interface FixtureReceipt {
  handoff_id: string;
  workflow_id: string;
  source: { profile: string | null; stored_session_id: string };
  target_profile: string | null;
  target: { profile: string | null; stored_session_id: string } | null;
  handoff_ordinal: number;
  package_hash: string;
  status: string;
  package_json: {
    attachments: Array<{ id: string; filename: string }>;
  };
  staged_attachments?: Array<{
    id: string;
    filename: string;
    mime: string;
    bytes_base64: string;
  }>;
}

interface FixtureState {
  sessions: FixtureSession[];
  profileHandoffs: FixtureReceipt[];
  profileHandoffTombstones: Array<{
    profile: string | null;
    stored_session_id: string;
    title: string | null;
  }>;
  profileHandoffCrashEvents: Array<{
    handoff_id: string;
    phase: string;
    target_stored_session_id: string;
  }>;
}

async function fixtureState(statePath: string): Promise<FixtureState> {
  return JSON.parse(await readFile(statePath, 'utf8')) as FixtureState;
}

async function installFilePicker(app: ElectronApplication, selectedPaths: string[]): Promise<void> {
  await app.evaluate(({ dialog }, filePaths) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths });
  }, selectedPaths);
}

function workflow(page: Page): Locator {
  return page.locator('[data-profile-handoff-workflow]');
}

function segmentByAgent(page: Page, agent: string): Locator {
  return workflow(page)
    .locator('[data-testid="profile-handoff-segment"]')
    .filter({ hasText: agent });
}

async function requireHandoffDialog(page: Page): Promise<Locator> {
  const dialog = page.locator('[data-oria-core-profile-handoff-dialog]');
  const shellError = page.locator('[data-oria-shell-error]');
  await expect
    .poll(async () => {
      if (await dialog.isVisible()) return 'dialog';
      if (await shellError.isVisible()) return 'error';
      return 'pending';
    })
    .not.toBe('pending');
  if (await shellError.isVisible()) {
    throw new Error(`Profile handoff failed before review: ${await shellError.innerText()}`);
  }
  return dialog;
}

async function openArchivedSettings(page: Page): Promise<Locator> {
  await page.locator('.shell-dock-user-button:visible').click();
  await page.locator('[data-settings-nav-item="archived-chats"]').click();
  const overlay = page.locator('[data-settings-shell]');
  await expect(overlay).toBeVisible();
  return overlay;
}

async function archiveSegment(page: Page, row: Locator): Promise<void> {
  await row.hover();
  await row.getByRole('button', { name: /^(Thread actions|对话操作)$/ }).click();
  await page.getByRole('menuitem', { name: /^(Archive thread|归档对话)$/ }).click();
}

// Playwright's trace transform requires object destructuring for the fixture argument.
// eslint-disable-next-line no-empty-pattern
test('hands one visible workflow across isolated Hermes Profiles and preserves lineage lifecycle', async ({}, testInfo) => {
  const statePath = testInfo.outputPath('profile-handoff-state.json');
  const crashMarkerPath = testInfo.outputPath('profile-handoff-crash-marker.json');
  const userDataDir = testInfo.outputPath('profile-handoff-user-data');
  const selectedPath = testInfo.outputPath('approved-claims.txt');
  const unselectedPath = testInfo.outputPath('unselected-private-notes.txt');
  const selectedBytes = 'approved claims attachment\n';
  const unselectedBytes = 'unselected private attachment\n';
  const selectedAttachmentId = `sha256:${createHash('sha256').update(selectedBytes).digest('hex')}`;
  const unselectedAttachmentId = `sha256:${createHash('sha256').update(unselectedBytes).digest('hex')}`;
  const unselectedTranscript = 'UNSELECTED_TRANSCRIPT_SENTINEL must remain in the source Profile';
  await writeFile(selectedPath, selectedBytes, 'utf8');
  await writeFile(unselectedPath, unselectedBytes, 'utf8');
  await writeFile(crashMarkerPath, '{"armed":false}\n', 'utf8');

  const env = {
    NEW_CC_RUNTIME_AUTHORITY: 'oriaCore',
    NEW_CC_E2E_ORIA_CORE_MODE: 'profile-handoff-workflows',
    NEW_CC_E2E_ORIA_CORE_STATE_PATH: statePath,
    NEW_CC_E2E_ORIA_CORE_HANDOFF_CRASH_MARKER_PATH: crashMarkerPath,
  };
  let launched = await launchInitializedApp({ env, userDataDir });
  try {
    let { page } = launched;
    const composer = page.locator('[data-composer-input]');
    await expect(page.locator('[data-oria-core-chat-shell]')).toBeVisible();

    await composer.fill(unselectedTranscript);
    await composer.press('Enter');
    await expect(page.locator('[data-message-role="user"]').last()).toContainText(
      unselectedTranscript
    );

    await composer.fill('/profile compliance');
    await composer.press('Enter');
    let dialog = await requireHandoffDialog(page);
    await expect(dialog).toContainText('Default Agent');
    await expect(dialog).toContainText('Compliance Agent');

    await installFilePicker(launched.app, [selectedPath, unselectedPath]);
    await dialog.locator('[data-oria-core-handoff-add-attachments]').click();
    await expect(dialog).toContainText(path.basename(selectedPath));
    await expect(dialog).toContainText(path.basename(unselectedPath));
    await dialog
      .getByRole('button', {
        name: /^(Remove attachment|移除附件): unselected-private-notes\.txt$/,
      })
      .click();
    await expect(dialog).toContainText(path.basename(selectedPath));
    await expect(dialog).not.toContainText(path.basename(unselectedPath));

    const reviewed = await fixtureState(statePath);
    const cancelledCandidate = reviewed.profileHandoffs.find(
      (handoff) =>
        handoff.status === 'cancelled' &&
        handoff.target_profile === 'compliance' &&
        handoff.package_json.attachments.length === 2
    );
    expect(cancelledCandidate?.package_json.attachments).toEqual([
      { id: selectedAttachmentId, filename: path.basename(selectedPath) },
      { id: unselectedAttachmentId, filename: path.basename(unselectedPath) },
    ]);
    const reviewedPreview = reviewed.profileHandoffs.find(
      (handoff) => handoff.status === 'prepared' && handoff.target_profile === 'compliance'
    );
    expect(reviewedPreview?.package_json.attachments).toEqual([
      { id: selectedAttachmentId, filename: path.basename(selectedPath) },
    ]);
    expect(reviewedPreview?.staged_attachments).toEqual([
      expect.objectContaining({
        id: selectedAttachmentId,
        filename: path.basename(selectedPath),
        bytes_base64: Buffer.from(selectedBytes).toString('base64'),
      }),
    ]);
    expect(JSON.stringify(reviewedPreview)).not.toContain(unselectedAttachmentId);
    expect(JSON.stringify(reviewedPreview)).not.toContain(
      Buffer.from(unselectedBytes).toString('base64')
    );
    await dialog.getByRole('button', { name: /^(Confirm handoff|确认转交)$/ }).click();

    await expect(workflow(page)).toHaveCount(1);
    await expect(workflow(page).locator('[data-testid="profile-handoff-segment"]')).toHaveCount(2);
    await expect(page.locator('[data-oria-core-chat-shell]')).toHaveAttribute(
      'data-oria-core-active-session-id',
      /oria-core-profile:compliance:/
    );
    await expect(page.locator('[data-oria-core-handoff-context]')).toBeVisible();
    await expect(page.locator('[data-oria-core-handoff-context]')).toContainText(
      path.basename(selectedPath)
    );
    await expect(segmentByAgent(page, 'Compliance Agent')).toHaveAttribute('data-depth', '1');
    await composer.fill('/profile qa');
    await composer.press('Enter');
    dialog = await requireHandoffDialog(page);
    await expect(dialog).toContainText('Compliance Agent');
    await expect(dialog).toContainText('Qa Agent');
    await writeFile(crashMarkerPath, '{"armed":true}\n', 'utf8');
    await dialog.getByRole('button', { name: /^(Confirm handoff|确认转交)$/ }).click();

    await expect
      .poll(async () => (await fixtureState(statePath)).profileHandoffCrashEvents.length)
      .toBe(1);
    await expect(dialog).toBeVisible();
    await expect(page.locator('[data-oria-shell-error]')).toContainText(
      /操作失败，请重试或运行诊断。|Operation failed/i
    );
    await dialog.getByRole('button', { name: /^(Confirm handoff|确认转交)$/ }).click();

    await expect(workflow(page).locator('[data-testid="profile-handoff-segment"]')).toHaveCount(3);
    await expect(page.locator('[data-oria-core-chat-shell]')).toHaveAttribute(
      'data-oria-core-active-session-id',
      /oria-core-profile:qa:/
    );
    await expect(page.locator('[data-oria-core-handoff-context]')).toContainText(
      /Compliance Agent/
    );

    const beforeRelaunch = await fixtureState(statePath);
    const committedBeforeRelaunch = beforeRelaunch.profileHandoffs.filter(
      (handoff) => handoff.status === 'committed'
    );
    const qaReceipt = committedBeforeRelaunch.find((handoff) => handoff.target_profile === 'qa');
    expect(qaReceipt?.target).not.toBeNull();
    expect(
      beforeRelaunch.sessions.filter(
        (session) =>
          session.profile === 'qa' && session.session_id === qaReceipt?.target?.stored_session_id
      )
    ).toHaveLength(1);
    expect(beforeRelaunch.profileHandoffCrashEvents[0]).toMatchObject({
      handoff_id: qaReceipt?.handoff_id,
      phase: 'after-target-row',
      target_stored_session_id: qaReceipt?.target?.stored_session_id,
    });

    for (const name of ['qa', 'compliance'])
      await mkdir(path.join(userDataDir, 'oria-core', 'profiles', name), { recursive: true });
    await launched.cleanup();
    launched = await launchInitializedApp({ env, userDataDir });
    page = launched.page;
    await expect(workflow(page)).toHaveCount(1);
    const relaunchedSegments = workflow(page).locator('[data-testid="profile-handoff-segment"]');
    await expect(relaunchedSegments).toHaveCount(3);
    await relaunchedSegments.nth(2).locator('[data-sidebar-thread-row] > button').first().click();
    await expect(page.locator('[data-oria-core-chat-shell]')).toHaveAttribute(
      'data-oria-core-active-session-id',
      /oria-core-profile:qa:/
    );
    const rootSession = beforeRelaunch.sessions.find((session) => session.profile === null)!;
    await expect(relaunchedSegments.nth(0)).toContainText(rootSession.title);
    await expect(relaunchedSegments.nth(0).locator('[data-sidebar-agent-badge]')).toHaveCount(0);
    await expect(relaunchedSegments.nth(1)).toContainText('Compliance Agent');
    await expect(relaunchedSegments.nth(1)).toContainText(/From 1|来自 1/);
    await expect(relaunchedSegments.nth(2)).toContainText('Qa Agent');
    await expect(relaunchedSegments.nth(2)).toContainText(/From 2|来自 2/);
    expect(
      await relaunchedSegments.evaluateAll((rows) => rows.map((row) => row.dataset.depth))
    ).toEqual(['1', '1', '1']);

    const durable = await fixtureState(statePath);
    const committed = durable.profileHandoffs.filter((handoff) => handoff.status === 'committed');
    expect(committed.map((handoff) => handoff.handoff_ordinal)).toEqual([1, 2]);
    expect(new Set(committed.map((handoff) => handoff.package_hash)).size).toBe(2);
    const complianceReceipt = committed.find((handoff) => handoff.target_profile === 'compliance')!;
    const complianceStore = durable.sessions.find(
      (session) => session.session_id === complianceReceipt.target?.stored_session_id
    )!;
    const qaStore = durable.sessions.find(
      (session) => session.session_id === qaReceipt?.target?.stored_session_id
    )!;
    const sourceStore = durable.sessions.find(
      (session) => session.session_id === complianceReceipt.source.stored_session_id
    )!;
    expect(complianceStore).toMatchObject({
      profile: 'compliance',
      workflow_id: complianceReceipt.workflow_id,
      handoff_id: complianceReceipt.handoff_id,
      handoff_from: complianceReceipt.source,
      handoff_ordinal: 1,
    });
    expect(qaStore).toMatchObject({
      profile: 'qa',
      workflow_id: qaReceipt?.workflow_id,
      handoff_id: qaReceipt?.handoff_id,
      handoff_from: qaReceipt?.source,
      handoff_ordinal: 2,
    });
    expect(JSON.stringify([complianceStore, qaStore])).not.toContain(unselectedTranscript);
    expect(JSON.stringify([complianceStore, qaStore])).not.toContain(unselectedAttachmentId);
    expect(JSON.stringify(sourceStore)).toContain(unselectedTranscript);
    expect(complianceStore.attachment_ids).toEqual([selectedAttachmentId]);
    expect(complianceStore.handoff_context?.attachments).toEqual([
      expect.objectContaining({ filename: path.basename(selectedPath) }),
    ]);
    expect(qaStore.attachment_ids).toEqual([]);
    expect(complianceStore.attachment_payloads).toEqual([
      expect.objectContaining({
        id: selectedAttachmentId,
        filename: path.basename(selectedPath),
        bytes_base64: Buffer.from(selectedBytes).toString('base64'),
      }),
    ]);
    expect(qaStore.attachment_payloads).toEqual([]);
    expect(JSON.stringify([complianceStore, qaStore])).not.toContain(
      Buffer.from(unselectedBytes).toString('base64')
    );
    expect(complianceReceipt.package_hash).toBe(
      createHash('sha256').update(JSON.stringify(complianceStore.handoff_context)).digest('hex')
    );
    expect(qaReceipt?.package_hash).toBe(
      createHash('sha256').update(JSON.stringify(qaStore.handoff_context)).digest('hex')
    );

    // Navigation uses the public identifier returned by the service. The
    // handoff receipt instead records the durable id inside its Profile.
    const rows = await page.evaluate(() =>
      window.electronAPI.oriaCore.listSessions({ archived: 'exclude' })
    );
    const idFor = (ref: FixtureReceipt['source']) => {
      const matches = rows.filter(
        (row) => row.profile === ref.profile && row.storedSessionId === ref.stored_session_id
      );
      expect(matches).toHaveLength(1);
      return matches[0]!.sessionId;
    };
    const shell = page.locator('[data-oria-core-chat-shell]');
    await relaunchedSegments.nth(0).locator('[data-sidebar-thread-row] > button').first().click();
    await expect(shell).toHaveAttribute(
      'data-oria-core-active-session-id',
      idFor(complianceReceipt.source)
    );
    await expect(page.locator('[data-message-role="user"]')).toContainText(unselectedTranscript);
    await expect(page.locator('[data-oria-core-handoff-context]')).toHaveCount(0);

    await relaunchedSegments.nth(1).locator('[data-sidebar-thread-row] > button').first().click();
    await expect(shell).toHaveAttribute(
      'data-oria-core-active-session-id',
      idFor(complianceReceipt.target!)
    );
    await expect(page.locator('[data-message-role="user"]')).toHaveCount(0);
    await expect(page.locator('[data-oria-core-handoff-context]')).toContainText('Default Agent');
    await expect(page.locator('[data-oria-core-handoff-context]')).toContainText(
      path.basename(selectedPath)
    );

    await relaunchedSegments.nth(2).locator('[data-sidebar-thread-row] > button').first().click();
    await expect(shell).toHaveAttribute(
      'data-oria-core-active-session-id',
      idFor(qaReceipt!.target!)
    );
    await expect(page.locator('[data-message-role="user"]')).toHaveCount(0);
    await expect(page.locator('[data-oria-core-handoff-context]')).toContainText(
      'Compliance Agent'
    );
    await expect(page.locator('[data-oria-core-handoff-context]')).not.toContainText(
      path.basename(selectedPath)
    );

    const complianceRow = segmentByAgent(page, 'Compliance Agent');
    await archiveSegment(page, complianceRow);
    let settings = await openArchivedSettings(page);
    await expect(settings.getByText('Compliance review', { exact: true })).toBeVisible();
    await settings
      .getByRole('button', { name: /^(Restore archived thread|恢复) Compliance review$/ })
      .click();
    await expect(settings.getByText('Compliance review', { exact: true })).toHaveCount(0);
    await page.locator('[data-settings-back-button]').click();
    await expect(segmentByAgent(page, 'Compliance Agent')).toBeVisible();

    await archiveSegment(page, segmentByAgent(page, 'Compliance Agent'));
    settings = await openArchivedSettings(page);
    await settings
      .getByRole('button', {
        name: /^(Permanently delete everything|永久删除全部) Compliance review$/,
      })
      .click();
    await page
      .getByRole('alertdialog')
      .getByRole('button', { name: /^(Permanently delete everything|永久删除全部)$/ })
      .click();
    await expect(settings.getByText('Compliance review', { exact: true })).toHaveCount(0);
    await page.locator('[data-settings-back-button]').click();

    await expect(workflow(page).locator('[data-testid="profile-handoff-segment"]')).toHaveCount(3);
    await expect(workflow(page)).toContainText(/Source conversation deleted|源对话已删除/);
    await expect(segmentByAgent(page, 'Qa Agent')).toBeVisible();
    const afterDelete = await fixtureState(statePath);
    expect(
      afterDelete.sessions.some(
        (session) => session.session_id === complianceReceipt.target?.stored_session_id
      )
    ).toBe(false);
    expect(
      afterDelete.sessions.some(
        (session) => session.session_id === qaReceipt?.target?.stored_session_id
      )
    ).toBe(true);
    expect(afterDelete.profileHandoffTombstones).toContainEqual(
      expect.objectContaining({
        profile: 'compliance',
        stored_session_id: complianceReceipt.target?.stored_session_id,
      })
    );
  } finally {
    await launched.cleanup();
  }
});

import { expect, test, type Page } from '@playwright/test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { launchInitializedApp } from './electron-launch';

async function deleteFromSidebar(page: Page, title: string) {
  const row = page.locator('[data-sidebar-thread-row]').filter({ hasText: title });
  await row.click({ button: 'right' });
  await page.getByRole('menuitem', { name: /^(Delete thread|删除对话)$/u }).click();
  await page
    .getByRole('alertdialog')
    .getByRole('button', { name: /^(Delete thread|删除对话)$/u })
    .click();
}

// Playwright requires an object destructuring pattern for its fixture argument.
// eslint-disable-next-line no-empty-pattern
test('deletes the open conversation with 24 tool calls and shows Chinese refusal feedback', async ({}, testInfo) => {
  const root = await mkdtemp(path.join(tmpdir(), 'newcc-session-delete-'));
  const statePath = path.join(root, 'fixture-state.json');
  const home = path.join(root, 'hermes-home');
  const userDataDir = path.join(root, 'user-data');
  const shots = process.env.NEW_CC_DELETE_SHOTS ?? testInfo.outputPath('shots');
  await Promise.all([mkdir(home), mkdir(userDataDir), mkdir(shots, { recursive: true })]);
  const title = '删除验证：含24次工具调用的当前对话';
  const messages = [
    { role: 'user', content: '请分析内存占用并整理工具结果。' },
    ...Array.from({ length: 24 }, (_, index) => [
      {
        role: 'assistant',
        content: '',
        tool_calls: [
          {
            id: `call-${index}`,
            type: 'function',
            function: { name: 'terminal', arguments: '{}' },
          },
        ],
      },
      {
        role: 'tool',
        content: `工具 ${index + 1} 已完成`,
        tool_call_id: `call-${index}`,
        tool_name: 'terminal',
      },
    ]).flat(),
    { role: 'assistant', content: '24 次工具调用已完成，可以删除此对话。' },
  ];
  const session = (id: string, sessionTitle: string, history = messages) => ({
    session_id: id,
    title: sessionTitle,
    workspace_kind: 'projectless',
    project_id: null,
    cwd: null,
    profile: null,
    updated_at: new Date().toISOString(),
    archived: false,
    pinned: false,
    messages: history,
    semanticArchive: null,
  });
  await writeFile(
    statePath,
    JSON.stringify({
      projects: [],
      sessions: [
        session('delete-tools24', title),
        session('delete-refusal', 'Delete refusal fixture', [
          { role: 'assistant', content: '拒绝删除的测试会话。' },
        ]),
      ],
    })
  );
  const launched = await launchInitializedApp({
    userDataDir,
    env: {
      NEW_CC_RUNTIME_AUTHORITY: 'oriaCore',
      NEW_CC_E2E_ORIA_CORE_STATE_PATH: statePath,
      ORIA_CORE_HOME: home,
    },
  });
  try {
    const { app, page } = launched;
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]!.setContentSize(1440, 900);
    });
    const row = page.locator('[data-sidebar-thread-row]').filter({ hasText: title });
    await row.locator('button').first().click();
    await expect(row).toHaveAttribute('data-sidebar-thread-active', 'true');
    await expect(
      page.getByText('24 次工具调用已完成，可以删除此对话。', { exact: true })
    ).toBeVisible();
    await page.screenshot({ path: path.join(shots, '01-before-delete.png'), fullPage: true });
    await deleteFromSidebar(page, title);
    await expect(row).toHaveCount(0);
    await expect(page.locator('[data-sidebar-thread-active="true"]')).toHaveCount(0);
    await expect(page.locator('[data-oria-shell-error]')).toHaveCount(0);
    const state = JSON.parse(await readFile(statePath, 'utf8'));
    expect(
      state.sessions.some(
        (candidate: { session_id: string }) => candidate.session_id === 'delete-tools24'
      )
    ).toBe(false);
    const calls = state.rpcCalls.map((call: { method: string }) => call.method);
    const deletion = calls.lastIndexOf('session.delete');
    expect(calls.slice(0, deletion).lastIndexOf('session.close')).toBeGreaterThan(-1);
    await page.screenshot({ path: path.join(shots, '02-after-delete.png'), fullPage: true });
    await page.reload();
    await expect(page.locator('[data-oria-core-chat-shell]')).toBeVisible();
    await expect(page.locator('[data-sidebar-thread-row]').filter({ hasText: title })).toHaveCount(
      0
    );

    await deleteFromSidebar(page, 'Delete refusal fixture');
    const dialog = page.getByRole('dialog', { name: '删除对话失败' });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('删除对话失败。请稍后重试');
    await expect(page.locator('[data-oria-shell-error]')).toHaveCount(0);
    await expect(page.locator('body')).not.toContainText('Refusing synthetic');
    await expect(page.locator('body')).not.toContainText('Error invoking remote method');
    await expect(
      page.locator('[data-sidebar-thread-row]').filter({ hasText: 'Delete refusal fixture' })
    ).toHaveCount(1);
    await expect
      .poll(() => dialog.evaluate((element) => getComputedStyle(element).opacity))
      .toBe('1');
    await expect
      .poll(() => dialog.evaluate((element) => getComputedStyle(element.parentElement!).opacity))
      .toBe('1');
    await page.screenshot({ path: path.join(shots, '03-refusal-chinese.png'), fullPage: true });
    await dialog.getByRole('button', { name: '知道了' }).click();
    await expect(dialog).toHaveCount(0);
  } finally {
    await launched.cleanup();
    await rm(root, { recursive: true, force: true });
  }
});

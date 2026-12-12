import { expect, type Page } from '@playwright/test';
import { assertAccessible, setTheme, test, viewport } from './oria-core-turn-fixture';

const menuName = /^(Command menu|命令菜单)$/;
const commandMenu = (page: Page) => page.getByRole('dialog', { name: menuName });
const commandInput = (page: Page) => page.getByRole('combobox', { name: menuName });
const composer = (page: Page) => page.locator('[data-composer-input]');
const rootTitle = 'Fixture conversation';
const coldTitle = 'Cold queue hydration';

async function openMenu(page: Page) {
  await composer(page).press('ControlOrMeta+k');
  await expect(commandMenu(page)).toBeVisible();
  await expect(commandInput(page)).toBeFocused();
  return commandInput(page);
}

test('command input stays anchored when results disappear and return', async ({
  turn: { page },
}) => {
  const input = await openMenu(page);
  await expect(commandMenu(page).getByRole('option').first()).toBeVisible();
  await input.evaluate(async (el) => {
    await Promise.all(
      el
        .closest('[role=dialog]')!
        .getAnimations()
        .map((a) => a.finished)
    );
  });
  const top = () => input.evaluate((el) => el.getBoundingClientRect().top);
  const start = await top();
  await input.fill('nonexistent-command-98765432');
  await expect(commandMenu(page).getByRole('option')).toHaveCount(0);
  await expect(input).toBeFocused();
  expect(Math.abs((await top()) - start)).toBeLessThan(1);
  await input.fill('');
  await expect(commandMenu(page).getByRole('option').first()).toBeVisible();
  expect(Math.abs((await top()) - start)).toBeLessThan(1);
  await input.press('Escape');
});

async function switchConversation(page: Page, title: string) {
  const input = await openMenu(page);
  await input.fill(title);
  await input.press('Enter');
  await expect(commandMenu(page)).toHaveCount(0);
  await expect(page.locator('[data-shell-header-title]')).toContainText(title);
  await expect(composer(page)).toBeFocused();
}

test('Core command menu toggles once per shortcut from the composer and search box', async ({
  turn: { page },
}) => {
  for (const shortcut of ['Meta+k', 'Control+k', 'ControlOrMeta+Shift+p', 'Control+k', 'Meta+k']) {
    await composer(page).press(shortcut);
    await expect(commandMenu(page)).toHaveCount(1);
    await expect(commandInput(page)).toBeFocused();
    await expect(commandInput(page)).toHaveAttribute(
      'placeholder',
      /^(Search chats or run a command|搜索聊天或运行命令)$/
    );
    await page.keyboard.press(shortcut);
    await expect(commandMenu(page)).toHaveCount(0);
    await expect(composer(page)).toBeFocused();
  }
});

test('Core search lists visible conversations, hydrated queue counts, projects and the active task', async ({
  turn: { page },
}) => {
  await expect(
    page.locator('[data-sidebar-session-id="fixture-cold-sidebar"] [data-sidebar-turn-queue-count]')
  ).toHaveAttribute('data-sidebar-turn-queue-count', '2');
  const input = await openMenu(page);
  const menu = commandMenu(page);
  const heading = menu.getByText(/^(Quick actions|快捷操作|Conversations|对话|Projects|项目)$/);
  await expect(heading).toHaveText([
    /Quick actions|快捷操作/,
    /Conversations|对话/,
    /Projects|项目/,
  ]);
  await expect(menu.locator('[data-command-item="quick:create-chat"]')).toContainText(
    /Create chat|创建聊天/
  );
  await expect(menu.locator('[data-command-item="quick:stop-task"]')).toHaveCount(0);
  await expect(menu.locator('[data-command-item^="chat-search:"]')).toHaveCount(5);
  await expect(menu.getByText('Named profile conversation', { exact: true })).toHaveCount(0);
  await expect(menu.locator('[data-command-item^="project-search:"]')).toContainText(
    'Named profile project'
  );
  await expect(
    menu.locator('[data-command-item="chat-search:fixture-cold-sidebar"]')
  ).toContainText(/Queue 2|队列 2/);
  await expect(
    menu.locator('[data-command-item="chat-search:fixture-shared-public"]')
  ).not.toContainText(/Idle|空闲/);
  await input.fill('Recovery');
  await expect(input).toHaveAttribute('placeholder', /^(Search chats|搜索聊天)$/);
  await expect(menu.getByRole('option')).toHaveCount(3);
  await expect(heading).toHaveText([/Conversations|对话/]);
  await input.press('Escape');
  await composer(page).fill('[hold] palette status');
  await composer(page).press('Enter');
  await expect(page.locator('[data-composer-action="stop"]')).toBeVisible();
  await openMenu(page);
  await expect(menu.locator('[data-command-item="quick:stop-task"]')).toBeVisible();
  await expect(
    menu.locator('[data-command-item="chat-search:fixture-shared-public"]')
  ).toContainText(/Running|运行中/);
});

test('Core search commits the current option immediately and keeps drafts isolated across navigation', async ({
  turn: { page, state },
}) => {
  await composer(page).fill('Source draft');
  await switchConversation(page, coldTitle);
  await expect(composer(page)).toHaveValue('');
  await composer(page).fill('Independent cold draft');
  const input = await openMenu(page);
  await input.fill('Recovery');
  const options = commandMenu(page).getByRole('option');
  await expect(options).toHaveCount(3);
  await installScrollProbe(page);
  await input.press('ArrowDown');
  await expect(options.nth(1)).toHaveAttribute('aria-selected', 'true');
  await expect
    .poll(() => readLastScrollProbeEntry(page))
    .toEqual({
      role: 'option',
      selected: 'true',
      command: await options.nth(1).getAttribute('data-command-item'),
    });
  const snapshot = await updateQueryAndPressEnterImmediately(input, rootTitle);
  expect(snapshot).toEqual({
    activeDescendant: expect.any(String),
    optionCount: 1,
    role: 'option',
    selected: 'true',
    command: 'chat-search:fixture-shared-public',
  });
  await expect(page.locator('[data-shell-header-title]')).toContainText(rootTitle);
  await expect(composer(page)).toBeFocused();
  await expect(composer(page)).toHaveValue('Source draft');
  await openMenu(page);
  await input.fill('no matching command');
  await expect(options).toHaveCount(0);
  await input.press('ArrowDown');
  const recovered = await updateQueryAndPressEnterImmediately(input, coldTitle);
  expect(recovered).toEqual({
    activeDescendant: expect.any(String),
    optionCount: 1,
    role: 'option',
    selected: 'true',
    command: 'chat-search:fixture-cold-sidebar',
  });
  await expect(page.locator('[data-shell-header-title]')).toContainText(coldTitle);
  await expect(composer(page)).toBeFocused();
  await expect(composer(page)).toHaveValue('Independent cold draft');
  await page.locator('[data-sidebar-session-id="fixture-shared-public"]').click();
  await expect(composer(page)).toHaveValue('Source draft');
  expect((await state()).turnStarts).toHaveLength(0);
});

test('Core palette Stop always targets its own turn and never drains a different queue', async ({
  turn,
}) => {
  const { page, state, releaseInterrupt } = turn;
  const control = page.locator('[data-composer-action="stop"]');
  const panel = page.locator('[data-oria-core-turn-queue-panel]');
  const rows = panel.getByRole('listitem');
  await composer(page).fill('[hold] interrupt receipts');
  await composer(page).press('Enter');
  await expect(control).toBeVisible();
  await composer(page).fill('Waiting follow-up');
  await composer(page).press('Enter');
  await expect(panel).toContainText('Waiting follow-up');
  await switchConversation(page, coldTitle);
  await expect(rows).toHaveCount(2);
  await rows
    .nth(1)
    .getByRole('button', { name: /^(Move queued turn up|上移排队消息)$/ })
    .click();
  await expect(rows.nth(0)).toContainText('Cold queued two');
  await rows
    .nth(1)
    .getByRole('button', { name: /^(Delete queued message|删除排队的消息)$/ })
    .click();
  await expect(rows).toHaveCount(1);
  await switchConversation(page, rootTitle);
  const stop = async () => {
    const input = await openMenu(page);
    await input.fill('stop');
    await expect(
      commandMenu(page).locator('[data-command-item="quick:stop-task"]')
    ).toHaveAttribute('aria-selected', 'true');
    await input.press('Enter');
    await expect(commandMenu(page)).toHaveCount(0);
  };
  await stop();
  const interruptCalls = async () =>
    (await state()).rpcCalls.filter((call) => call.method === 'session.interrupt');
  await expect.poll(interruptCalls).toHaveLength(1);
  await expect(control).toBeVisible();
  await switchConversation(page, coldTitle);
  await expect(panel).toContainText('Cold queued two');
  await expect(panel).toHaveAttribute('data-oria-core-turn-queue-state', 'paused-by-stop');
  await releaseInterrupt();
  await switchConversation(page, rootTitle);
  await expect(control).toBeVisible();
  await expect(panel).toContainText('Waiting follow-up');
  await stop();
  await expect(page.locator('[data-oria-shell-error]')).toContainText(
    /操作失败，请重试或运行诊断。|Try again or run diagnostics/
  );
  await expect(control).toBeVisible();
  await stop();
  await expect(control).toHaveCount(0);
  await expect(panel).toHaveAttribute('data-oria-core-turn-queue-state', 'paused-by-stop');
  await expect(panel).toContainText('Waiting follow-up');
  await switchConversation(page, coldTitle);
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('Cold queued two');
  const trace = await state();
  expect(trace.turnStarts).toEqual([
    expect.objectContaining({
      storedSessionId: 'fixture-stored-root',
      text: '[hold] interrupt receipts',
    }),
  ]);
  const target = trace.rpcCalls.find((call) => call.method === 'prompt.submit')?.params.session_id;
  expect(target).toBeTruthy();
  expect((await interruptCalls()).map((call) => call.params.session_id)).toEqual([
    target,
    target,
    target,
  ]);
});

test('Core command menu stays accessible and contained across themes and viewport sizes', async ({
  turn,
}) => {
  const { page } = turn;
  for (const [width, height] of [
    [1440, 900],
    [800, 700],
    [640, 640],
  ] as const) {
    await viewport(turn, width, height);
    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme);
      const input = await openMenu(page);
      await waitForAnimationsToSettle(commandMenu(page));
      await expect(page.locator('html')).toHaveJSProperty('scrollWidth', width);
      expect(await commandMenu(page).evaluate((node) => node.scrollWidth - node.clientWidth)).toBe(
        0
      );
      await assertAccessible(page, '[data-chat-search-palette]');
      await input.press('Escape');
      await expect(commandMenu(page)).toHaveCount(0);
    }
  }
});
type ScrollProbeEntry = {
  role: string | null;
  selected: string | null;
  command: string | null;
};
type ImmediateSelectionSnapshot = ScrollProbeEntry & {
  activeDescendant: string | null;
  optionCount: number;
};
async function updateQueryAndPressEnterImmediately(
  input: ReturnType<Page['locator']>,
  query: string
): Promise<ImmediateSelectionSnapshot> {
  return input.evaluate((node, nextQuery) => {
    const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    if (!valueSetter) throw new Error('Native input value setter is unavailable');
    valueSetter.call(node, nextQuery);
    node.dispatchEvent(
      new InputEvent('input', {
        bubbles: true,
        inputType: 'insertText',
        data: nextQuery,
      })
    );
    const activeDescendant = node.getAttribute('aria-activedescendant');
    const activeOption = activeDescendant ? document.getElementById(activeDescendant) : null;
    const snapshot = {
      activeDescendant,
      optionCount: document.querySelectorAll('[role="option"]').length,
      role: activeOption?.getAttribute('role') ?? null,
      selected: activeOption?.getAttribute('aria-selected') ?? null,
      command: activeOption?.getAttribute('data-command-item') ?? null,
    };
    node.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    );
    return snapshot;
  }, query);
}

async function installScrollProbe(targetPage: Page) {
  await targetPage.evaluate(() => {
    delete document.documentElement.dataset.chatSearchScrollTarget;
    for (const element of document.querySelectorAll<HTMLElement>('[role="listbox"] *')) {
      element.scrollIntoView = function () {
        document.documentElement.dataset.chatSearchScrollTarget = JSON.stringify({
          role: this.getAttribute('role'),
          selected: this.getAttribute('aria-selected'),
          command: this.getAttribute('data-command-item'),
        } satisfies ScrollProbeEntry);
      };
    }
  });
}

async function readLastScrollProbeEntry(targetPage: Page): Promise<ScrollProbeEntry | null> {
  return targetPage.evaluate(() => {
    const target = document.documentElement.dataset.chatSearchScrollTarget;
    return target ? (JSON.parse(target) as ScrollProbeEntry) : null;
  });
}

async function waitForAnimationsToSettle(element: ReturnType<Page['locator']>) {
  await element.evaluate(async (node) => {
    await Promise.all(
      node
        .getAnimations({ subtree: true })
        .map((animation) => animation.finished.catch(() => undefined))
    );
  });
}

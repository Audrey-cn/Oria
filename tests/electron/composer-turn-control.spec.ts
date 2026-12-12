import { expect, type Locator } from '@playwright/test';
import { assertAccessible, setTheme, test, viewport } from './oria-core-turn-fixture';

async function composingEnter(input: Locator, modifier: 'metaKey' | 'ctrlKey') {
  await input.dispatchEvent('compositionstart', { data: '中' });
  await input.dispatchEvent('keydown', {
    key: 'Enter',
    code: 'Enter',
    bubbles: true,
    cancelable: true,
    isComposing: true,
    [modifier]: true,
  });
  await input.dispatchEvent('compositionend', { data: '中' });
}

test('Core routes mentions, IME, newlines, queue, steer and local MCP commands exclusively', async ({
  turn,
}) => {
  const { page, state } = turn;
  const input = page.locator('[data-composer-input]');
  const calls = async () =>
    (await state()).rpcCalls.filter(({ method }) =>
      ['prompt.submit', 'session.queue.enqueue', 'session.steer'].includes(method)
    );
  await input.fill('中文组合输入');
  await composingEnter(input, 'metaKey');
  await expect(input).toHaveValue('中文组合输入');
  await input.fill('idle newline');
  await input.press('Shift+Enter');
  await expect(input).toHaveValue('idle newline\n');

  await input.fill('@');
  const rules = page.getByText(/^(Project Instructions|项目规则)$/);
  await expect(rules).toBeVisible();
  const query = `@${await rules.innerText()}`;
  await input.fill(query.startsWith('@Project') ? '@Instructions' : '@项目规');
  await expect(rules).toBeVisible();
  await input.press('Enter');
  await expect(input).toHaveValue(`${query} `);
  await input.fill('@');
  await expect(rules).toBeVisible();
  await input.press('Shift+Enter');
  await expect(input).toHaveValue('@\n');
  expect(await calls()).toEqual([]);

  await input.fill('[hold] exclusive');
  await input.press('Enter');
  await expect(page.locator('[data-composer-action="stop"]')).toBeVisible();
  await input.fill('Queue with Enter');
  await input.press('Enter');
  await expect(page.locator('[data-oria-core-turn-queue-panel]')).toContainText('Queue with Enter');
  await input.fill('running newline');
  await input.press('Shift+Enter');
  await expect(input).toHaveValue('running newline\n');
  for (const key of ['Meta', 'Control']) {
    await input.fill(`Steer with ${key}`);
    await input.press(`${key}+Enter`);
    await expect(input).toHaveValue('');
    await expect(page.locator('[data-composer-shell]')).toContainText(
      /Sent mid-run steering\.|已发送运行中引导。/
    );
  }
  await input.fill('组合输入不应引导');
  await composingEnter(input, 'ctrlKey');
  await expect(input).toHaveValue('组合输入不应引导');
  await input.fill('/source docs');
  await expect(page.locator('[data-composer-action="send"]')).toBeVisible();
  await expect(page.locator('[data-composer-action="stop"]')).toBeVisible();
  await input.press('Meta+Enter');
  const settings = page.locator('[data-settings-shell]');
  const mcp = settings.getByRole('tabpanel', { name: /^MCP / });
  await expect(mcp).toBeVisible();
  await mcp.getByRole('button', { name: /^(Add|添加)$/ }).click();
  const add = page.getByRole('dialog', { name: /^(Add Custom Connector|添加自定义连接器)$/ });
  await expect(add).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(add).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(settings).toHaveCount(0);
  await expect(input).toHaveValue('/source docs');
  const trace = await calls();
  expect(trace.map(({ method, params }) => [method, params.text])).toEqual([
    ['prompt.submit', '[hold] exclusive'],
    ['session.queue.enqueue', 'Queue with Enter'],
    ['session.steer', 'Steer with Meta'],
    ['session.steer', 'Steer with Control'],
  ]);
  expect(trace[0].params.session_id).toBeTruthy();
  expect(new Set(trace.map(({ params }) => params.session_id)).size).toBe(1);
});

async function assertOperable(control: Locator) {
  await expect(control).toBeVisible();
  await control.click({ trial: true });
  const result = await control.evaluate((node) => {
    const rect = node.getBoundingClientRect();
    return {
      width: rect.width,
      height: rect.height,
      covered: !node.contains(
        document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
      ),
      contained:
        rect.left >= 0 && rect.right <= innerWidth && rect.top >= 0 && rect.bottom <= innerHeight,
    };
  });
  expect(result.width).toBeGreaterThanOrEqual(28);
  expect(result.height).toBeGreaterThanOrEqual(28);
  expect(result.covered).toBe(false);
  expect(result.contained).toBe(true);
  await control.focus();
  await expect(control).toBeFocused();
}

test('daily workspace keeps the docked overview, queue and running actions accessible', async ({
  turn,
}, info) => {
  const { page } = turn;
  const input = page.locator('[data-composer-input]');
  const action = (name: string) => page.locator(`[data-composer-action="${name}"]`);
  const queue = page.locator('[data-oria-core-turn-queue-panel]');
  for (const mode of ['idle', 'running'] as const) {
    if (mode === 'running') {
      await input.fill('[hold] operable');
      await input.press('Enter');
      await expect(action('stop')).toBeVisible();
      await input.fill('Queue with button');
      await action('queue').click();
      await expect(queue).toContainText('Queue with button');
      await input.fill('Running draft');
      await expect(input).toHaveAttribute(
        'aria-keyshortcuts',
        'Enter Shift+Enter Meta+Enter Control+Enter'
      );
      await expect(action('queue')).toHaveAttribute('aria-keyshortcuts', 'Enter');
      await expect(action('steer')).toHaveAttribute(
        'aria-keyshortcuts',
        'Meta+Enter Control+Enter'
      );
    }
    for (const [width, height] of [
      [1440, 900],
      [800, 700],
      [640, 640],
    ] as const) {
      await viewport(turn, width, height);
      if (width === 1440)
        await expect(page.locator('[data-session-overview-docked]')).toBeVisible();
      for (const theme of ['light', 'dark'] as const) {
        await setTheme(page, theme);
        for (const name of mode === 'running' ? ['queue', 'steer', 'voice', 'stop'] : ['voice'])
          await assertOperable(action(name));
        await input.focus();
        await expect(input).toBeFocused();
        for (const selector of ['html', 'body', '[data-composer-shell]']) {
          await expect
            .poll(() => page.locator(selector).evaluate((n) => n.scrollWidth - n.clientWidth))
            .toBe(0);
        }
        await page.screenshot({
          path: info.outputPath(`${mode}-${width}-${theme}.png`),
          animations: 'disabled',
        });
        await assertAccessible(page);
      }
    }
  }
  const remove = queue.getByRole('button', { name: /^(Delete queued message|删除排队的消息)$/ });
  await assertOperable(remove);
  await remove.press('Enter');
  await expect(queue).toHaveCount(0);
  await expect(input).toBeFocused();
  await expect(input).toHaveValue('Running draft');
});

test('Stop keeps the active turn, queue and draft until the gateway accepts', async ({ turn }) => {
  const { page, state, releaseInterrupt } = turn;
  const composer = page.locator('[data-composer-input]');
  const stop = page.locator('[data-composer-action="stop"]');
  const queue = page.locator('[data-oria-core-turn-queue-panel]');
  const interrupts = async () =>
    (await state()).rpcCalls.filter((call) => call.method === 'session.interrupt').length;
  await composer.fill('[hold] interrupt receipts');
  await composer.press('Enter');
  await expect(stop).toBeVisible();
  await composer.fill('Queued while running');
  await composer.press('Enter');
  await expect(queue).toContainText('Queued while running');
  await composer.fill('Never submit this draft');
  await stop.click();
  await expect.poll(interrupts).toBe(1);
  await expect(stop).toBeVisible();
  await expect(page.locator('[data-composer-action="queue"]')).toBeVisible();
  await expect(composer).toHaveValue('Never submit this draft');
  await expect(queue).toHaveAttribute('data-oria-core-turn-queue-state', 'active');
  await releaseInterrupt();
  for (const error of [
    'Fixture declined interrupt',
    /操作失败，请重试或运行诊断。|[Tt]ry again or run diagnostics/,
  ]) {
    await expect(page.locator('[data-oria-shell-error]')).toContainText(error);
    await expect(stop).toBeVisible();
    await expect(queue).toContainText('Queued while running');
    await stop.click();
  }
  await expect(stop).toHaveCount(0);
  await expect(queue).toHaveAttribute('data-oria-core-turn-queue-state', 'paused-by-stop');
  await expect(queue).toContainText('Queued while running');
  await expect(composer).toHaveValue('Never submit this draft');
  expect(await interrupts()).toBe(3);
  expect((await state()).turnStarts).toHaveLength(1);
  expect((await state()).rpcCalls.filter((call) => call.method === 'session.steer')).toHaveLength(
    0
  );
});

test.describe('Core decision rail', () => {
  test.use({ gatewayMode: 'ready' });

  test('pending approval actions remain reachable and Escape denies only the pending request', async ({
    turn,
  }, info) => {
    const { page, state } = turn;
    const composer = page.locator('[data-composer-input]');
    await composer.fill('approval please');
    await composer.press('Enter');
    const card = page.locator('[data-workbench-pending-decision] [data-oria-core-approval-card]');
    await expect(card).toHaveAttribute('data-oria-core-approval-status', 'pending');
    await expect(page.locator('[data-run-step-id="approval-tool"]')).toHaveAttribute(
      'data-run-block-status',
      'running'
    );
    const once = card.getByRole('button', { name: /^(批准一次|Allow once)$/ });
    const deny = card.getByRole('button', { name: /^(拒绝|Deny)$/ });
    for (const [width, height] of [
      [1440, 900],
      [800, 700],
      [640, 640],
    ] as const) {
      await viewport(turn, width, height);
      for (const mode of ['light', 'dark'] as const) {
        await setTheme(page, mode);
        await assertOperable(once);
        await assertOperable(deny);
        await expect(page.locator('html')).toHaveJSProperty('scrollWidth', width);
        await page.screenshot({
          path: info.outputPath(`approval-${width}-${mode}.png`),
          animations: 'disabled',
        });
        await assertAccessible(page);
      }
    }
    await page.emulateMedia({ colorScheme: 'light' });
    for (const mode of ['default', 'auto']) {
      await page.evaluate((mode) => {
        const root = document.documentElement;
        if (mode === 'default') root.removeAttribute('data-mode');
        else root.setAttribute('data-mode', mode);
        root.style.removeProperty('color-scheme');
      }, mode);
      // Wait for the buttons’ foreground transitions before measuring OS-following contrast.
      await card.evaluate(async (node) => {
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        await Promise.all(
          node
            .getAnimations({ subtree: true })
            .filter((a) => a instanceof CSSTransition)
            .map((a) => a.finished.catch(() => undefined))
        );
      });
      await assertAccessible(page, '[data-workbench-pending-decision]');
    }
    await deny.press('Escape');
    await expect(card).toHaveCount(0);
    await expect(page.getByText('Denied continuation', { exact: true })).toBeVisible();
    const trace = (await state()).rpcCalls;
    expect(trace.filter((call) => call.method === 'session.interrupt')).toEqual([]);
    expect(trace.filter((call) => call.method === 'approval.respond')).toEqual([
      expect.objectContaining({
        params: expect.objectContaining({ approval_id: 'fixture-approval-1', choice: 'deny' }),
      }),
    ]);
  });
});

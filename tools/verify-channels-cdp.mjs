/* global WebSocket */
/* CDP 端到端验证：Electron 渲染器内打开设置 → 频道 → 断言飞书显示"已连接"。 */
const CDP_PORT = 9222;

async function main() {
  const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json`)).json();
  const page = targets.find((t) => t.type === 'page' && !/devtools|quick/i.test(t.url));
  if (!page) {
    throw new Error('renderer page target not found: ' + JSON.stringify(targets.map((t) => t.type + ':' + t.url)));
  }

  const ws = new WebSocket(page.webSocketDebuggerUrl);
  let seq = 0;
  const pending = new Map();
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  ws.onmessage = (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    }
  };
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });

  const evaluate = async (expression) => {
    const result = await send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (result.exceptionDetails) {
      throw new Error('page exception: ' + JSON.stringify(result.exceptionDetails).slice(0, 500));
    }
    return result.result.value;
  };

  const waitFor = async (predicateExpr, timeoutMs, label) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await evaluate(predicateExpr)) return;
      await new Promise((r) => setTimeout(r, 400));
    }
    throw new Error('timeout waiting for: ' + label);
  };

  // 1. 等应用 shell 挂载
  await waitFor(`!!document.querySelector('#root > *')`, 20000, 'app shell');

  // 2. 打开设置（Account menu → 设置），带重试
  for (let i = 0; i < 10; i++) {
    if (await evaluate(`!!document.querySelector('[data-settings-shell]')`)) break;
    const step = await evaluate(`
      (() => {
        if (document.querySelector('[data-settings-shell]')) return 'open';
        const accountBtn = Array.from(document.querySelectorAll('aside button'))
          .find((b) => b.getAttribute('aria-label') === 'Account menu');
        if (!accountBtn) return 'no-account';
        accountBtn.click();
        return 'clicked-account';
      })()
    `);
    if (step === 'clicked-account') {
      await new Promise((r) => setTimeout(r, 400));
      await evaluate(`
        (() => {
          const it = Array.from(document.querySelectorAll('[data-account-menu-item]'))
            .find((b) => (b.textContent || '').trim() === '设置');
          it?.click();
          return !!it;
        })()
      `);
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  await waitFor(`!!document.querySelector('[data-settings-shell]')`, 10000, 'settings shell');

  // 3. 点击导航里的频道板块（agent-channels；fallback agents）
  const channelNav = await evaluate(`
    (() => {
      const btn =
        document.querySelector('[data-settings-nav-item="agent-channels"]') ||
        document.querySelector('[data-settings-nav-item="agents"]');
      if (!btn) return null;
      btn.click();
      return btn.getAttribute('data-settings-nav-item');
    })()
  `);
  await new Promise((r) => setTimeout(r, 1500));

  // 4. 抓取页面文本与频道行
  const snapshot = await evaluate(`
    JSON.stringify({
      rows: Array.from(
        document.querySelectorAll('[data-agent-channel-row], [data-channel-detail], [data-channel-tone]')
      ).map((el) => (el.textContent || '').trim().slice(0, 140)),
      text: document.body.innerText.slice(0, 6000),
    })
  `);

  const data = JSON.parse(snapshot);
  const bodyText = data.text;

  // 5. 展开平台选择器，抓取下拉里所有平台行，然后选中 Feishu 验证已连接
  await evaluate(`document.querySelector('[data-channel-picker-trigger]')?.click()`);
  await new Promise((r) => setTimeout(r, 600));
  const picker = await evaluate(`
    JSON.stringify({
      triggerPresent: !!document.querySelector('[data-channel-picker-trigger]'),
      triggerSelected: document.querySelector('[data-channel-picker-trigger]')?.getAttribute('data-channel-platform') ?? null,
      items: Array.from(document.querySelectorAll('[role="listbox"] [data-channel-platform]')).map((el) => ({
        id: el.getAttribute('data-channel-platform'),
        text: (el.textContent || '').trim().slice(0, 80),
      })),
      searchPresent: !!document.querySelector('[data-channel-picker-search]'),
    })
  `);
  const feishuItem = await evaluate(`
    (() => {
      const item = document.querySelector('[role="listbox"] [data-channel-platform="feishu"]');
      if (!item) return false;
      item.click();
      return true;
    })()
  `);
  await new Promise((r) => setTimeout(r, 1200));
  const detailSnapshot = await evaluate(`
    JSON.stringify({
      detail: (document.querySelector('[data-channel-detail]')?.textContent || '').trim().slice(0, 300),
      pendingRestartText: (document.body.innerText.match(/待重启生效/g) || []).length,
    })
  `);
  await evaluate(`document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))`);
  await new Promise((r) => setTimeout(r, 300));

  const pickerData = JSON.parse(picker);
  const detailData = JSON.parse(detailSnapshot);
  const checks = {
    navClicked: channelNav,
    feishuSelected: feishuItem,
    feishuDetail: detailData.detail,
    connectedShown: /已连接|Connected/.test(detailData.detail),
    // 问题1断言：未配置频道不允许出现"待重启生效"
    pendingRestartText: Math.max(detailData.pendingRestartText, (bodyText.match(/待重启生效/g) || []).length),
    rawStateLeak: /(not_configured|pending_restart|gateway_stopped)/.test(bodyText),
    // 问题3断言：选择器可用
    pickerTrigger: pickerData.triggerPresent,
    pickerSearch: pickerData.searchPresent,
    pickerSelected: pickerData.triggerSelected,
    pickerItemCount: pickerData.items.length,
  };
  console.log(JSON.stringify(checks, null, 2));
  ws.close();
  const ok =
    checks.feishuSelected &&
    checks.connectedShown &&
    checks.pendingRestartText === 0 &&
    checks.pickerTrigger &&
    checks.pickerSearch &&
    checks.pickerItemCount > 0;
  process.exit(ok ? 0 : 2);
}

main().catch((error) => {
  console.error('VERIFY FAILED:', error.message);
  process.exit(1);
});

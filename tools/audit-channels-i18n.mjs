/* global WebSocket */
/* 频道面板双语审计：分别在 zh/en 环境抓取面板文本，并测量页面容器宽度与其他 Settings 页的差异。 */
const CDP_PORT = 9222;

async function connect() {
  const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json`)).json();
  const page = targets.find((t) => t.type === 'page' && !/devtools|quick/i.test(t.url));
  if (!page) throw new Error('renderer page target not found');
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
      throw new Error('page exception: ' + JSON.stringify(result.exceptionDetails).slice(0, 400));
    }
    return result.result.value;
  };
  return { ws, send, evaluate };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function openChannels(evaluate) {
  for (let i = 0; i < 10; i++) {
    if (await evaluate(`!!document.querySelector('[data-settings-shell]')`)) break;
    const clicked = await evaluate(`
      (() => {
        const accountBtn = Array.from(document.querySelectorAll('aside button'))
          .find((b) => b.getAttribute('aria-label') === 'Account menu');
        if (!accountBtn) return false;
        accountBtn.click();
        return true;
      })()
    `);
    if (clicked) {
      await sleep(400);
      await evaluate(`
        (() => {
          const it = Array.from(document.querySelectorAll('[data-account-menu-item]'))
            .find((b) => (b.textContent || '').trim() === '设置');
          it?.click();
        })()
      `);
    }
    await sleep(500);
  }
  await evaluate(`document.querySelector('[data-settings-nav-item="agent-channels"]')?.click()`);
  await sleep(1500);
}

async function captureChannels(evaluate) {
  return evaluate(`
    JSON.stringify({
      panel: (document.querySelector('[data-oria-channels-settings]')?.innerText || '')
        .split('\\n').map((s) => s.trim()).filter(Boolean),
      page: document.querySelector('[data-settings-page]')?.getAttribute('data-settings-page') ?? null,
      pageWidth: Math.round(document.querySelector('[data-settings-page]')?.getBoundingClientRect().width ?? 0),
      detailPlatform: document.querySelector('[data-channel-detail]')?.getAttribute('data-channel-detail') ?? null,
      fieldKeys: Array.from(document.querySelectorAll('[data-channel-field]')).map((el) =>
        el.getAttribute('data-channel-field')
      ),
    })
  `).then(JSON.parse);
}

async function setLanguage(evaluate, value) {
  await evaluate(`document.querySelector('[data-settings-nav-item="general"]')?.click()`);
  await sleep(800);
  const ok = await evaluate(`
    (() => {
      const select = Array.from(document.querySelectorAll('select'))
        .find((s) => Array.from(s.options).some((o) => o.value === '${value}'));
      if (!select) return false;
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
      setter.call(select, '${value}');
      select.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()
  `);
  if (!ok) throw new Error('language select not found');
  await sleep(1000);
}

async function capturePageWidth(evaluate, navItem) {
  await evaluate(`document.querySelector('[data-settings-nav-item="${navItem}"]')?.click()`);
  await sleep(900);
  return evaluate(`
    JSON.stringify({
      nav: '${navItem}',
      width: Math.round(document.querySelector('[data-settings-page]')?.getBoundingClientRect().width ?? 0),
      attr: document.querySelector('[data-settings-page]')?.getAttribute('data-settings-page'),
    })
  `).then(JSON.parse);
}

async function main() {
  const { ws, evaluate } = await connect();

  await openChannels(evaluate);
  const zh = await captureChannels(evaluate);
  const channelsWidth = zh.pageWidth;

  await setLanguage(evaluate, 'en');
  await openChannels(evaluate);
  const en = await captureChannels(evaluate);

  // 还原中文
  await setLanguage(evaluate, 'zh');
  await openChannels(evaluate);
  const restored = await captureChannels(evaluate);

  // 宽度对照：取两个典型 normal 页
  const memoryWidth = await capturePageWidth(evaluate, 'memory-context');
  const dataWidth = await capturePageWidth(evaluate, 'data-privacy');

  console.log(JSON.stringify({ zh, en, restored, channelsWidth, memoryWidth, dataWidth }, null, 2));
  ws.close();
}

main().catch((error) => {
  console.error('AUDIT FAILED:', error.message);
  process.exit(1);
});

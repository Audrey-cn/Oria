// node tools/smoke-workspace-browser.mjs
// A loopback-only synthetic mailbox. Never launch Oria or use an existing profile.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import electron from 'electron';

async function launch() {
  const { build } = await import('vite');
  const root = mkdtempSync(join(tmpdir(), 'oria-workspace-browser-'));
  try {
    await build({
      configFile: false,
      envFile: false,
      publicDir: false,
      logLevel: 'error',
      build: {
        ssr: process.argv[1],
        outDir: root,
        rolldownOptions: {
          external: ['electron', 'vite'],
          output: { format: 'cjs', codeSplitting: false, entryFileNames: 'main.cjs' },
        },
      },
    });
    const { PATH, DISPLAY, XAUTHORITY, XDG_RUNTIME_DIR, WAYLAND_DISPLAY, SystemRoot } = process.env;
    execFileSync(
      electron,
      [
        join(root, 'main.cjs'),
        `--user-data-dir=${root}`,
        '--use-mock-keychain',
        '--password-store=basic',
        '--disable-background-networking',
      ],
      {
        env: {
          PATH,
          DISPLAY,
          XAUTHORITY,
          XDG_RUNTIME_DIR,
          WAYLAND_DISPLAY,
          SystemRoot,
          HOME: root,
          XDG_CONFIG_HOME: root,
          XDG_CACHE_HOME: root,
          ORIA_SMOKE_ROOT: root,
        },
        stdio: 'inherit',
        // Include cold Electron startup and graceful shutdown on loaded hosts.
        timeout: 120_000,
        killSignal: 'SIGKILL',
      }
    );
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
}

const mailbox = `<!doctype html><meta charset="utf-8"><title>Offline mailbox</title>
  <h1>Inbox</h1><span hidden>hidden marker</span>
  <button id="read">Read</button><p id="subject"></p>
  <div id="draft" contenteditable="true"></div><button id="send">Send</button>
  <script>
    document.querySelector('#read').onclick = () => {
      document.querySelector('#subject').textContent = 'Friday meeting';
    };
    const draft = document.querySelector('#draft');
    draft.textContent = localStorage.draft || '';
    draft.oninput = () => { localStorage.draft = draft.textContent; };
    document.querySelector('#send').onclick = () => { localStorage.sent = 'yes'; };
  </script>`;

// This host is handled by the private test partition, with network requests
// blocked. The form itself prevents submission and counts synthetic DOM events.
const assistanceSite = 'https://app.notion.com/oria-offline';
const assistancePage = `<!doctype html><meta charset="utf-8"><title>Local notes</title>
  <h1>Weekly notes</h1>
  <form method="post" action="/save">
    <label>Title <input type="text" name="title" value="Old title"></label>
    <label>Body <textarea name="body">Original</textarea></label>
    <button type="submit">Save</button>
  </form>
  <script>
    document.body.dataset.saves = 0;
    document.body.dataset.edits = 0;
    document.querySelector('form').onsubmit = event => {
      event.preventDefault();
      document.body.dataset.saves++;
    };
    document.querySelector('form').oninput = () => document.body.dataset.edits++;
  </script>`;

const gmailSite = 'https://mail.google.com/mail/u/0/?fs=1&tf=cm';
const gmailPage = `<!doctype html><meta charset="utf-8"><title>Gmail · owner@example.test</title>
  <iframe style="display:none" src="about:blank"></iframe>
  <p>Private mailbox marker</p>
  <input role="combobox" aria-label="发送至收件人" type="text">
  <input name="subjectbox" placeholder="主题">
  <div role="textbox" aria-label="邮件正文" contenteditable="true"><br></div>
  <div role="button" aria-label="发送" tabindex="0">发送</div>
  <script>
    const actions = [];
    for (const name of ['click', 'submit', 'keydown']) {
      document.addEventListener(name, event => {
        actions.push(event.type);
        event.preventDefault();
      }, true);
    }
    const recipient = document.querySelector('[role=combobox]');
    const subject = document.querySelector('[name=subjectbox]');
    const editor = document.querySelector('[role=textbox]');
    function addRecipient(address) {
      const chip = document.createElement('span');
      chip.setAttribute('email', address);
      chip.textContent = address;
      recipient.before(chip);
    }
    recipient.oninput = () => {
      recipient.onblur = () => {
        recipient.onblur = null;
        addRecipient(recipient.value);
        recipient.value = '';
      };
    };
  </script>`;

async function smokeGmailCompose({ js, invoke, calls, answerWith }) {
  const values = ['reader@example.test', 'Draft subject', 'Draft body'];
  const run = async (operation) => {
    const result = await invoke(operation, undefined, { expectedUrl: gmailSite });
    const output = JSON.stringify(result);
    for (const text of ['@example.test', 'Private mailbox marker', ...values])
      assert.ok(!output.includes(text), 'Gmail response exposed page data');
    return result;
  };
  const inspect = () => run({ action: 'inspect_page' });
  const initial = calls.length;
  answerWith(() => 1);
  const read = await inspect();
  assert.ok(read.success, JSON.stringify(read));
  assert.deepEqual(read.controls, []);
  assert.equal(calls.length, initial + 1);

  const fill = async () => {
    answerWith(() => 2);
    const before = calls.length;
    const snapshot = await inspect();
    assert.ok(snapshot.success, JSON.stringify(snapshot));
    const controls = snapshot.controls;
    assert.deepEqual(
      controls.map((c) => c.kind),
      ['field', 'field', 'field', 'submit']
    );
    assert.equal(new Set(controls.map((c) => c.ref)).size, 4);
    for (const [index, text] of values.entries()) {
      const result = await run({ action: 'fill_draft', ref: controls[index].ref, text });
      assert.ok(result.success, JSON.stringify(result));
    }
    assert.equal(calls.length, before + 1);
    assert.equal(calls.at(-1).buttons.length, 3);
    assert.deepEqual(
      await js(
        `[recipient.value, document.querySelector('[email]')?.textContent, subject.value, editor.textContent]`
      ),
      ['', ...values]
    );
    return { action: 'submit_form', ref: controls[3].ref };
  };
  const review = await fill();
  answerWith(() => 1);
  const reviewed = await run(review);
  assert.ok(reviewed.success, JSON.stringify(reviewed));
  assert.equal(reviewed.status, 'reviewed');
  assert.equal(reviewed.deliveryConfirmed, false);
  assert.equal(calls.length, initial + 3);
  assert.equal(calls.at(-1).buttons.length, 2);
  for (const value of values) assert.ok(calls.at(-1).detail.includes(value));
  assert.ok(!(await run(review)).success);
  assert.equal(calls.length, initial + 3);

  const clearDraft = () =>
    js(`document.querySelectorAll('[email]').forEach(el => el.remove());
    subject.value = ''; editor.innerHTML = '<br>'`);
  await clearDraft();
  const tampered = await fill();
  await js("addRecipient('other@example.test')");
  const before = calls.length;
  assert.ok(!(await run(tampered)).success);
  assert.equal(calls.length, before, 'unexpected review for an extra recipient');
  await clearDraft();
  const changed = await fill();
  answerWith(async () => {
    await js("document.querySelector('[email]').setAttribute('email', 'other@example.test')");
    return 1;
  });
  assert.ok(!(await run(changed)).success);
  assert.equal(calls.length, before + 2);
  await clearDraft();

  answerWith(() => 2);
  await js("document.querySelector('iframe').style.display = 'block'");
  const embedded = await inspect();
  assert.ok(!embedded.success && !embedded.text && !embedded.controls);
  await js("document.querySelector('iframe').style.display = 'none'");
  for (const challenge of [
    '<input type="password">',
    '<div role="textbox" aria-label="邮件正文" contenteditable="true"><br></div>',
  ]) {
    await js(`document.body.insertAdjacentHTML('beforeend', ${JSON.stringify(challenge)})`);
    const blocked = await inspect();
    assert.ok(!blocked.success && !blocked.text && !blocked.controls, challenge);
    await js('document.body.lastElementChild.remove()');
  }
  assert.deepEqual(await js('actions'), []);
  console.log(
    'PASS offline Gmail · private inspection, 3 fills, review only, stale refs and unsafe pages blocked'
  );
}

const assistanceScope = 'oria-core-preview:chat-a:assist';

async function smokeAssistance({ owner, parent, views, bounds }) {
  const scopeId = assistanceScope;
  const sessionId = 'chat-a';
  const original = electron.dialog.showMessageBox;
  const calls = [];
  let identity = 'profile-a';
  let live = true;
  views.setAssistanceResolver(async (ownerId) => {
    assert.equal(ownerId, owner.id);
    return { identity, isCurrent: () => live };
  });
  const allowDraft = async (options) => {
    assert.equal(options.buttons.length, 3);
    assert.match(options.detail, /3 (minutes|分钟)/);
    return 2;
  };
  let answer = allowDraft;
  electron.dialog.showMessageBox = async (win, options) => {
    assert.equal(win, parent);
    assert.equal(options.defaultId, 0);
    assert.equal(options.cancelId, 0);
    calls.push(options);
    return { response: await answer(options) };
  };
  let requests = 0;
  const invoke = async (operation, requestId = String(++requests), extra = {}) =>
    JSON.parse(
      await views.assist(owner, {
        sessionId,
        scopeId,
        expectedUrl: assistanceSite,
        requestId,
        operation,
        ...extra,
      })
    );
  const inspect = async (id) => {
    const result = await invoke({ action: 'inspect_page' }, id);
    assert.ok(result.success, JSON.stringify(result));
    assert.match(result.text, /Weekly notes/);
    assert.doesNotMatch(JSON.stringify(result), /Old title|Original/);
    const title = result.controls.find((c) => c.label === 'Title');
    const field = result.controls.find((c) => c.label === 'Body');
    const submit = result.controls.find((c) => c.kind === 'submit');
    assert.ok(title && field && submit, JSON.stringify(result.controls));
    return {
      title: { action: 'fill_draft', ref: title.ref, text: 'Updated title' },
      fill: { action: 'fill_draft', ref: field.ref, text: 'Friday meeting' },
      submit: { action: 'submit_form', ref: submit.ref },
    };
  };
  try {
    await views.open(owner, parent, scopeId, assistanceSite);
    views.setBounds(owner, scopeId, bounds);
    const wc = views.getHandoffWebContents(owner, scopeId);
    if (wc.isLoadingMainFrame()) await once(wc, 'did-stop-loading');
    const js = (code) => wc.executeJavaScript(code);
    const counts = () =>
      js('[Number(document.body.dataset.edits), Number(document.body.dataset.saves)]');
    await assert.rejects(views.read(owner, scopeId), /Preview unavailable/);
    assert.ok(
      !(await invoke({ action: 'inspect_page' }, 'cross', { sessionId: 'chat-b' })).success
    );
    assert.equal(calls.length, 0);
    answer = async () => 0;
    const refused = await invoke({ action: 'inspect_page' });
    assert.ok(!refused.success && !refused.text);
    assert.equal(refused.reason, 'not_approved');
    answer = async () => {
      live = false;
      return 2;
    };
    assert.equal((await invoke({ action: 'inspect_page' })).reason, 'inactive');
    live = true;
    answer = allowDraft;
    await js("document.body.append(document.createElement('iframe'))");
    const embedded = await invoke({ action: 'inspect_page' });
    assert.equal(embedded.reason, 'embedded_content');
    assert.ok(!embedded.success && !embedded.text && !embedded.controls);
    await js("document.querySelector('iframe').remove()");
    const isolated = wc.executeJavaScriptInIsolatedWorld;
    try {
      wc.executeJavaScriptInIsolatedWorld = async () => {
        throw new Error('test-private-page');
      };
      const unavailable = await invoke({ action: 'inspect_page' });
      assert.equal(unavailable.reason, 'read_unavailable');
      assert.doesNotMatch(JSON.stringify(unavailable), /test-private-page/);
    } finally {
      wc.executeJavaScriptInIsolatedWorld = isolated;
    }
    answer = async () => 1;
    const readOnly = await invoke({ action: 'inspect_page' });
    assert.match(readOnly.text, /Weekly notes/);
    assert.deepEqual(readOnly.controls, []);
    assert.ok(
      !(
        await invoke({
          action: 'fill_draft',
          ref: '00000000-0000-4000-8000-000000000000.1',
          text: 'bad',
        })
      ).success
    );
    const initial = calls.length;
    answer = allowDraft;
    await js(
      "document.querySelector('input').required = true; document.querySelector('input').value = ''"
    );
    const first = await inspect('first');
    assert.ok((await invoke(first.title, 'title')).success);
    views.cancelAssist(owner, { scopeId, sessionId, requestId: 'first' }); // stale cancellation
    assert.ok((await invoke(first.fill, 'draft')).success);
    assert.ok(!(await invoke(first.fill, 'draft')).success);
    assert.equal(calls.length - initial, 1);
    assert.deepEqual(await counts(), [2, 0]);
    assert.equal(await js("document.querySelector('textarea').value"), 'Friday meeting');
    answer = async () => 1;
    assert.ok((await invoke(first.submit, 'save')).success);
    assert.equal(calls.length - initial, 2);
    assert.equal(calls.at(-1).buttons.length, 2);
    assert.match(calls.at(-1).detail, /Friday meeting/);
    assert.match(calls.at(-1).detail, /Updated title/);
    assert.match(calls.at(-1).detail, /POST https:\/\/app\.notion\.com\/save/);
    assert.match(calls.at(-1).message, /app\.notion\.com/);
    assert.ok(!(await invoke(first.submit, 'save')).success);
    assert.ok(!(await invoke(first.submit)).success);
    assert.deepEqual(await counts(), [2, 1]);

    answer = allowDraft;
    const second = await inspect();
    const n = calls.length;
    const refreshed = await inspect();
    assert.equal(calls.length, n);
    assert.notEqual(second.fill.ref, refreshed.fill.ref);
    assert.ok(!(await invoke(second.fill)).success);
    const denied = await inspect();
    answer = async () => 0;
    assert.ok(!(await invoke(denied.submit)).success);
    assert.ok(!(await invoke(denied.fill)).success);
    assert.deepEqual(await counts(), [2, 1]);
    answer = allowDraft;
    const third = await inspect();
    answer = async () => {
      await js("document.querySelector('input').value = 'Changed'");
      return 1;
    };
    assert.ok(!(await invoke(third.submit)).success);
    answer = allowDraft;
    const fourth = await inspect();
    answer = async () => {
      live = false;
      return 1;
    };
    assert.ok(!(await invoke(fourth.submit)).success);
    live = true;
    answer = allowDraft;
    const fifth = await inspect();
    answer = async (options) => {
      views.cancelAssist(owner, { scopeId, sessionId, requestId: 'cancel' });
      assert.ok(options.signal.aborted);
      return 1;
    };
    assert.ok(!(await invoke(fifth.submit, 'cancel')).success);

    answer = allowDraft;
    const sixth = await inspect();
    views.setBounds(owner, scopeId, null);
    views.setBounds(owner, scopeId, bounds);
    assert.ok(!(await invoke(sixth.submit)).success);
    const otherPartner = await inspect();
    identity = 'profile-b';
    assert.ok(!(await invoke(otherPartner.fill)).success);
    const stopped = await inspect('stop');
    views.cancelAssist(owner, { sessionId, scopeId, requestId: 'stop' });
    assert.ok(!(await invoke(stopped.fill)).success);
    const interrupted = await inspect();
    views.revokeSessionAssistance(sessionId);
    assert.ok(!(await invoke(interrupted.fill)).success);
    const staleField = await inspect();
    await js("document.querySelector('textarea').value = 'User edit'");
    assert.ok(!(await invoke(staleField.fill)).success);
    const consumed = await inspect();
    assert.ok((await invoke(consumed.fill)).success);
    assert.ok(!(await invoke(consumed.fill)).success);
    const clock = Date.now;
    try {
      const start = clock();
      await inspect();
      Date.now = () => start + 170_000;
      const late = await inspect();
      Date.now = () => start + 181_000;
      assert.ok(!(await invoke(late.fill)).success);
    } finally {
      Date.now = clock;
    }
    await js(`document.body.insertAdjacentHTML('beforeend','<input type="password">')`);
    const protectedPage = await invoke({ action: 'inspect_page' });
    assert.equal(protectedPage.reason, 'page_protected');
    assert.ok(!protectedPage.success && !protectedPage.text && !protectedPage.controls);
    assert.deepEqual(await counts(), [3, 1]);
    console.log(
      'PASS assisted website · simulated consent: read only, 1 grant + 2 fills + 1 submit confirmation, replay, changed form, cancellation, profile, visibility, expiry, credential guard'
    );
    await views.open(owner, parent, scopeId, gmailSite);
    if (wc.isLoadingMainFrame()) await once(wc, 'did-stop-loading');
    await assert.rejects(views.read(owner, scopeId), /Preview unavailable/);
    await smokeGmailCompose({
      js,
      invoke,
      calls,
      answerWith: (fn) => {
        answer = fn;
      },
    });
  } finally {
    electron.dialog.showMessageBox = original;
    // The shared shutdown below waits for this view as well. Closing now
    // would race shutdown with a warm-pool navigation to about:blank.
  }
}

async function smoke() {
  const { app, BrowserWindow, session } = electron;
  const root = process.env.ORIA_SMOKE_ROOT;
  assert.ok(root);
  app.setPath('userData', root);
  app.setPath('sessionData', root);
  app.dock?.hide();
  await app.whenReady();
  console.log('Electron ready · isolated browser test');
  const { browserViewService: views, BROWSER_PREVIEW_PARTITION } =
    await import('../electron/modules/browser-view/service.ts');
  const { createBuiltinPage } = await import('../electron/modules/browser/builtin-page.ts');
  const { resolveFocusedBuiltinBrowserTarget: resolveTarget } =
    await import('../electron/modules/browser/builtin-target.ts');
  const { windowRegistryService } = await import('../electron/modules/window-registry/index.ts');
  const server = createServer((req, res) => {
    if (req.url === '/first') {
      res.setHeader('Set-Cookie', 'demo=offline; HttpOnly; Path=/; SameSite=Lax');
    } else if (req.url !== '/second' || req.headers.cookie !== 'demo=offline') {
      res.writeHead(403).end('Signed out');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' }).end(mailbox);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  const partition = session.fromPartition(BROWSER_PREVIEW_PARTITION);
  const fixtures = new Map([
    [assistanceSite, assistancePage],
    [gmailSite, gmailPage],
  ]);
  partition.protocol.handle('https', (request) => {
    assert.ok(fixtures.has(request.url));
    return new Response(fixtures.get(request.url), {
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    });
  });
  partition.webRequest.onBeforeRequest(({ url }, done) => {
    done({ cancel: new URL(url).origin !== origin && !fixtures.has(url) });
  });

  const parent = new BrowserWindow({ show: false, width: 900, height: 700 });
  const owner = parent.webContents;
  const registration = windowRegistryService.register('main', owner.id, 'main');
  // Simulate OS focus/visibility without showing the test window. Keep native
  // child visibility, document checks and registry checks real.
  const focused = BrowserWindow.getFocusedWindow;
  BrowserWindow.getFocusedWindow = () => parent;
  parent.isFocused = () => true;
  parent.isVisible = () => true;
  const first = 'oria-core-preview:partner-a:inbox';
  const second = 'oria-core-preview:partner-b:inbox';
  const bounds = { x: 0, y: 0, width: 800, height: 600 };
  try {
    await views.open(owner, parent, first, origin + '/first');
    views.setBounds(owner, first, bounds);
    const a = await resolveTarget();
    assert.ok(a);
    assert.equal(a.webContents, views.getHandoffWebContents(owner, first));
    assert.equal(a.owner, owner);
    assert.equal(a.isCurrent(), true);
    a.webContents.debugger.attach('1.3');
    const page = createBuiltinPage(a);
    // The hidden parent needs a compositor frame for native CDP hit testing.
    await page.screenshot();
    await page.locator('#read').click();
    const read = await views.read(owner, first);
    assert.equal(read.title, 'Offline mailbox');
    assert.match(read.text, /Friday meeting/);
    assert.doesNotMatch(read.text, /hidden marker/);
    assert.equal(await views.read(a.webContents, first), null);
    const draft = '周五见。';
    await page.locator('#draft').fill(draft);
    assert.equal(await page.evaluate('localStorage.draft'), draft);
    assert.equal(await page.evaluate('localStorage.sent'), undefined);
    assert.ok(!(await views.read(owner, first)).text.includes(draft));
    assert.ok((await views.read(owner, first, { manualCopy: true })).text.includes(draft));
    await page.evaluate(
      `document.querySelector = () => null; document.querySelectorAll = () => []; document.body.appendChild(document.createElement('section'))`
    );
    for (const challenge of [
      '<input type="password">',
      '<input autocomplete="one-time-code">',
      '<input autocomplete="cc-number">',
      '<div class="cf-turnstile"></div>',
      '<h1>Sign in</h1>',
      '<p>Verify you are human</p>',
    ]) {
      await page.evaluate(
        `document.body.lastElementChild.innerHTML = ${JSON.stringify('private marker' + challenge)}`
      );
      await assert.rejects(
        views.read(owner, first),
        /^Error: Preview unavailable for automatic reading\. Share selected text manually\.$/
      );
      assert.match((await views.read(owner, first, { manualCopy: true })).text, /private marker/);
    }
    await page.evaluate(
      'document.body.lastElementChild.remove(); delete document.querySelector; delete document.querySelectorAll'
    );

    await views.open(owner, parent, second, origin + '/second');
    views.setBounds(owner, second, bounds);
    assert.equal(await resolveTarget(), null, 'two visible views must be ambiguous');
    views.setBounds(owner, first, null);
    await assert.rejects(views.read(owner, first), /Preview unavailable/);
    const b = await resolveTarget();
    assert.ok(b);
    assert.equal(b.webContents, views.getHandoffWebContents(owner, second));
    assert.notEqual(b.webContents, a.webContents);
    assert.equal(b.webContents.session, partition);
    assert.equal(a.isCurrent(), false);
    assert.equal(b.isCurrent(), true);
    if (b.webContents.isLoadingMainFrame()) await once(b.webContents, 'did-stop-loading');
    assert.equal((await views.read(owner, second)).title, 'Offline mailbox');
    b.webContents.debugger.attach('1.3');
    const other = createBuiltinPage(b);
    assert.equal(await other.evaluate("document.querySelector('#draft').textContent"), draft);
    await assert.rejects(page.locator('#send').click(), /no longer owned/);
    await assert.rejects(page.locator('#draft').fill('stale edit'), /no longer owned/);
    assert.equal(await other.evaluate('localStorage.draft'), draft);
    views.setBounds(owner, second, null);
    await smokeAssistance({ owner, parent, views, bounds });
    registration.dispose();
    assert.equal(await resolveTarget(), null);
    await assert.rejects(other.locator('#send').click(), /no longer owned/);
    assert.equal(await b.webContents.executeJavaScript('localStorage.sent'), undefined);
    console.log(
      `PASS Electron ${process.versions.electron} · shared login cookie, guarded reads, manual copy, draft autosave, target ownership, no Send`
    );
  } finally {
    BrowserWindow.getFocusedWindow = focused;
    registration.dispose();
    // Release the test debugger sessions before shutting down the shared
    // partition. Never run another script in a tab after ownership is released.
    const closed = [];
    for (const id of [first, second, assistanceScope]) {
      const wc = views.getHandoffWebContents(owner, id);
      if (!wc || wc.isDestroyed()) continue;
      if (wc.debugger.isAttached()) wc.debugger.detach();
      closed.push(once(wc, 'destroyed'));
    }
    views.shutdown();
    await Promise.all(closed);
    partition.protocol.unhandle('https');
    const serverClosed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await serverClosed;
    // macOS can start application shutdown from window-all-closed before
    // the owner's renderer has even emitted destroyed. Finish teardown first.
    app.once('window-all-closed', () => {});
    const ownerClosed = once(owner, 'destroyed');
    parent.close();
    await ownerClosed;
    console.log('Browser test closed · views, loopback server and owner released');
  }
}

if (process.versions.electron) {
  smoke().then(
    () => electron.app.quit(),
    (err) => {
      console.error(err);
      electron.app.exit(1);
    }
  );
} else {
  launch().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}

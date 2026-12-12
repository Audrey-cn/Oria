/* global window -- callbacks passed to Playwright execute inside the renderer. */
import { _electron } from 'playwright';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, writeFile, readFile, readdir, lstat } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
const root = path.resolve('test-results/stage1/gui');
await mkdir(path.join(root, 'account/.hermes'), { recursive: true });
await mkdir(path.join(root, 'shots'), { recursive: true });
await writeFile(path.join(root, 'account/.hermes/sentinel'), 'native-do-not-touch');
async function snapshot(dir) {
  const result = {};
  for (const name of (await readdir(dir)).sort()) {
    const file = path.join(dir, name);
    const info = await lstat(file);
    result[name] = {
      mtime: info.mtimeMs,
      mode: info.mode,
      hash: createHash('sha256')
        .update(await readFile(file))
        .digest('hex'),
    };
  }
  return result;
}
const native = path.join(root, 'account/.hermes');
const before = await snapshot(native);
let display;
for (const n of [93, 193, 293])
  if (!existsSync(`/tmp/.X11-unix/X${n}`)) {
    display = n;
    break;
  }
if (!display) throw new Error('No private display available');
const xvfb = spawn('Xvfb', [`:${display}`, '-screen', '0', '1440x1000x24', '-nolisten', 'tcp'], {
  stdio: 'ignore',
});
let app;
try {
  const deadline = Date.now() + 10000;
  while (!existsSync(`/tmp/.X11-unix/X${display}`)) {
    if (Date.now() > deadline || xvfb.exitCode !== null) throw new Error('Xvfb did not start');
    await new Promise((r) => setTimeout(r, 100));
  }
  // Explicit, minimal environment: no real credentials or native configuration discovery.
  const env = {
    PATH: process.env.PATH,
    HOME: path.join(root, 'account'),
    USER: process.env.USER,
    DISPLAY: `:${display}`,
    XDG_CONFIG_HOME: path.join(root, 'config'),
    XDG_CACHE_HOME: path.join(root, 'cache'),
    NODE_ENV: 'production',
    NEW_CC_RUNTIME_AUTHORITY: 'oriaCore',
    NEW_CC_E2E: '0',
    ORIA_CORE_TUI_SIDECAR_URL: 'ws://127.0.0.1:1/native',
    ORIA_CORE_TUI_GATEWAY_URL: 'ws://127.0.0.1:1/native',
    ORIA_CORE_SHARED_AUTH_DIR: native,
    ORIA_CORE_HOME: native,
    ORIA_CORE_GATEWAY_LOCK_DIR: path.join(native, 'locks'),
    ELECTRON_DISABLE_SECURITY_WARNINGS: 'true',
  };
  app = await _electron.launch({
    args: [path.resolve('.'), `--user-data-dir=${path.join(root, 'userData')}`, '--no-sandbox'],
    env,
    timeout: 90000,
  });
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  await page.waitForFunction(() => Boolean(window.electronAPI?.oriaCore), { timeout: 90000 });
  await page.waitForFunction(
    async () => (await window.electronAPI.oriaCore.getStatus()).state === 'ready',
    { timeout: 90000 }
  );
  const status = await page.evaluate(() => window.electronAPI.oriaCore.getStatus());
  const userData = await app.evaluate(({ app }) => app.getPath('userData'));
  if (userData !== path.join(root, 'userData')) throw new Error('Wrong userData');
  if (!existsSync(path.join(userData, 'engine/state.db')))
    throw new Error('Instance database missing');
  const mainPid = app.process().pid;
  const { execFileSync } = await import('node:child_process');
  const ps = execFileSync('ps', ['-eo', 'pid,ppid,args'], { encoding: 'utf8' });
  const gateway = ps
    .split('\n')
    .find(
      (line) =>
        line.includes('oria_desktop_gateway --stdio') &&
        Number(line.trim().split(/\s+/)[1]) === mainPid
    );
  if (!gateway || gateway.includes('fake-tui-gateway'))
    throw new Error('Real gateway child not found');
  const gatewayPid = Number(gateway.trim().split(/\s+/)[0]);
  const childEnv = Object.fromEntries(
    (await readFile(`/proc/${gatewayPid}/environ`, 'utf8'))
      .split('\0')
      .filter(Boolean)
      .map((x) => {
        const i = x.indexOf('=');
        return [x.slice(0, i), x.slice(i + 1)];
      })
  );
  if (
    childEnv.ORIA_CORE_TUI_SIDECAR_URL ||
    childEnv.ORIA_CORE_TUI_GATEWAY_URL ||
    childEnv.ORIA_CORE_SHARED_AUTH_DIR
  )
    throw new Error('Inherited cross-instance selector survived');
  if (childEnv.ORIA_CORE_HOME !== path.join(userData, 'oria-core'))
    throw new Error('Wrong child Oria Core home');
  if (childEnv.ORIA_CORE_GATEWAY_LOCK_DIR !== path.join(userData, 'oria-core-control/gateway-locks'))
    throw new Error('Wrong lock root');
  await page.locator('button').first().waitFor({ state: 'visible', timeout: 90000 });
  await page.screenshot({
    path: path.join(root, 'shots/electron-oria-core-instance.png'),
    fullPage: true,
  });
  await app.close();
  app = undefined;
  if (JSON.stringify(await snapshot(native)) !== JSON.stringify(before))
    throw new Error('Native sentinel changed');
  await writeFile(
    path.join(root, 'result.json'),
    JSON.stringify(
      {
        state: status.state,
        userData,
        oriaCoreHome: childEnv.ORIA_CORE_HOME,
        gatewayLockDir: childEnv.ORIA_CORE_GATEWAY_LOCK_DIR,
        display,
        mainPid,
        gatewayPid,
        sourceUnchanged: true,
      },
      null,
      2
    )
  );
  console.log('PASS: real Electron + gateway, explicit instance, native sentinel unchanged');
} finally {
  try {
    if (app) await app.close();
  } finally {
    xvfb.kill('SIGTERM');
  }
}

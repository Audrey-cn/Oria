import { EventEmitter, once } from 'node:events';
import { join, parse } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkCodexApps } from '../../electron/modules/connectors/codex-app-status';

const mock = vi.hoisted(() => ({
  spawn: vi.fn(),
  realpath: vi.fn(),
  stat: vi.fn(),
  userInfo: vi.fn(),
}));
vi.mock('node:child_process', () => ({ spawn: mock.spawn }));
vi.mock('node:fs/promises', () => ({ realpath: mock.realpath, stat: mock.stat }));
vi.mock('node:os', () => ({ userInfo: mock.userInfo }));

const windows = process.platform === 'win32';
const home = windows ? 'C:\\Users\\example' : '/home/example';
const codex = join(home, '.local/bin', windows ? 'codex.exe' : 'codex');
const unavailable = { status: 'unavailable', apps: [] };

function fakeChild() {
  return Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    kill: vi.fn(),
  });
}

async function begin() {
  const child = fakeChild();
  const writes: unknown[] = [];
  const ready = once(child.stdin, 'data');
  child.stdin.on('data', (chunk) => writes.push(JSON.parse(String(chunk))));
  mock.spawn.mockReturnValue(child);
  const result = checkCodexApps();
  await ready;
  return { child, writes, result };
}

describe('Codex installed app metadata', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mock.userInfo.mockReturnValue({ homedir: home, uid: 1000 });
    mock.realpath.mockImplementation(async (path) =>
      path === codex ? path : '/fake/workspace/codex'
    );
    mock.stat.mockResolvedValue({ mode: 0o755, uid: 1000, isFile: () => true });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('uses a fixed isolated launch and only the installed-app RPC, filtering private fields and unrecognized names', async () => {
    vi.stubEnv('PATH', '/fake/workspace');
    vi.stubEnv('OPENAI_API_KEY', 'secret');
    vi.stubEnv('NODE_OPTIONS', '--require=/fake/workspace/evil.js');
    vi.stubEnv('CODEX_HOME', '/fake/workspace/.codex');
    const { child, writes, result } = await begin();
    expect(mock.spawn).toHaveBeenCalledTimes(1);
    expect(mock.spawn).toHaveBeenCalledWith(codex, ['app-server'], {
      cwd: parse(home).root,
      env: windows
        ? {
            USERPROFILE: home,
            APPDATA: join(home, 'AppData/Roaming'),
            LOCALAPPDATA: join(home, 'AppData/Local'),
            SystemRoot: process.env.SystemRoot,
          }
        : { HOME: home, PATH: '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin' },
      shell: false,
      windowsHide: true,
      detached: !windows,
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    expect(writes).toEqual([
      {
        id: 1,
        method: 'initialize',
        params: {
          clientInfo: { name: 'oria', title: 'Oria', version: '1.0.0' },
        },
      },
    ]);
    child.stdout.write('{"id":1,"res');
    child.stdout.write('ult":{}}\r\n{"method":"notice","params":"private"}\n');
    expect(writes.slice(1)).toEqual([
      { method: 'initialized' },
      { id: 2, method: 'app/installed', params: { forceRefresh: true } },
    ]);
    const app = { id: 'private', enabled: true, callable: true, token: 'secret' };
    const apps = [
      { ...app, runtimeName: 'Google_Docs' },
      { ...app, runtimeName: 'Google Sheets', callable: false },
      { ...app, runtimeName: 'Slack', enabled: false, callable: false },
      { ...app, runtimeName: 'gmail-private' },
      { ...app, runtimeName: 'notion-mcp' },
      { ...app, runtimeName: 'Dropbox' },
      { ...app, runtimeName: 'unknown', name: 'GitHub' },
      { ...app, runtimeName: null, id: 'connector_76869538009648d5b282a4bb21c3d157' },
      { ...app, runtimeName: null, id: 'connector_2128aebfecb84f64a069897515042a44' },
      { ...app, runtimeName: null, id: 'connector_5f3c8c41a1e54ad7a76272c89e2554fa' },
      { ...app, runtimeName: null, id: 'connector_947e0d954944416db111db556030eea6' },
      { ...app, runtimeName: 'GoogleSheets', enabled: false },
    ];
    child.stdout.write(JSON.stringify({ id: 2, result: { apps } }) + '\n');
    expect(await result).toEqual({
      status: 'ok',
      apps: [
        { service: 'google-docs', enabled: true, callable: true },
        { service: 'google-sheets', enabled: true, callable: false },
        { service: 'slack', enabled: false, callable: false },
        { service: 'dropbox', enabled: true, callable: true },
        ...['github', 'gmail', 'google-drive', 'google-calendar'].map((service) => ({
          service,
          enabled: true,
          callable: true,
        })),
      ],
    });
    expect(child.kill).toHaveBeenCalledWith('SIGKILL');
    expect(child.stdin.destroyed && child.stdout.destroyed).toBe(true);
  });

  it('rejects links into a workspace without launching anything', async () => {
    mock.realpath.mockResolvedValue(join(home, 'workspace/codex'));
    expect(await checkCodexApps()).toEqual(unavailable);
    expect(mock.spawn).not.toHaveBeenCalled();
  });

  it.skipIf(windows)(
    'resolves a standard npm symlink before launching the known entrypoint',
    async () => {
      const target = '/usr/local/lib/node_modules/@openai/codex/bin/codex.js';
      mock.realpath.mockImplementation(async (path) => {
        if (path === '/usr/local/bin/codex') return target;
        throw new Error('missing');
      });
      mock.stat.mockResolvedValue({ mode: 0o755, uid: 0, isFile: () => true });
      const { child, result } = await begin();
      expect(mock.spawn.mock.calls[0]?.[0]).toBe(target);
      child.emit('close', 1);
      expect(await result).toEqual(unavailable);
    }
  );

  it.skipIf(windows).each([
    { mode: 0o777, uid: 1000 },
    { mode: 0o755, uid: 1001 },
    { mode: 0o644, uid: 1000 },
  ])('rejects untrusted install permissions or ownership (%o)', async ({ mode, uid }) => {
    mock.stat.mockResolvedValue({ mode, uid, isFile: () => true });
    expect(await checkCodexApps()).toEqual(unavailable);
    expect(mock.spawn).not.toHaveBeenCalled();
  });

  it('redacts synchronous launch failures', async () => {
    mock.spawn.mockImplementation(() => {
      throw new Error('private');
    });
    expect(await checkCodexApps()).toEqual(unavailable);
    expect(mock.spawn).toHaveBeenCalledOnce();
  });

  it('never launches a late binary lookup after the deadline', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let release!: (path: string) => void;
    mock.realpath.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          release = resolve;
        })
    );
    const result = checkCodexApps();
    await vi.advanceTimersByTimeAsync(15000);
    expect(await result).toEqual({ status: 'timeout', apps: [] });
    release(codex);
    await vi.advanceTimersByTimeAsync(1);
    expect(mock.spawn).not.toHaveBeenCalled();
  });

  it('rejects excessive app counts without returning a partial inventory', async () => {
    const { child, result } = await begin();
    const apps = Array(1025).fill({
      id: 'id',
      runtimeName: 'Slack',
      enabled: true,
      callable: true,
    });
    child.stdout.write(
      '{"id":1,"result":{}}\n' + JSON.stringify({ id: 2, result: { apps } }) + '\n'
    );
    expect(await result).toEqual(unavailable);
    expect(child.kill).toHaveBeenCalledOnce();
  });

  it('does not acknowledge a server approval request', async () => {
    const { child, writes, result } = await begin();
    child.stdout.write('{"method":"item/commandExecution/requestApproval","id":1}\n');
    expect(await result).toEqual(unavailable);
    expect(writes).toHaveLength(1);
    expect(child.kill).toHaveBeenCalledOnce();
  });

  it.each([
    ['unsupported method', '{"id":2,"error":{"code":-32601,"message":"secret"}}', 'unsupported'],
    ['failed refresh', '{"id":2,"error":{"code":-1,"message":"secret"}}', 'unavailable'],
    ['wrong response ID', '{"id":3,"result":{"apps":[]}}', 'unavailable'],
    [
      'bad flags',
      '{"id":2,"result":{"apps":[{"id":"secret","runtimeName":"gmail","enabled":"false","callable":true}]}}',
      'unavailable',
    ],
    ['non-JSON', 'secret', 'unavailable'],
    ['empty inventory', '{"id":2,"result":{"apps":[]}}', 'ok'],
  ])('handles %s without leaking response content', async (_case, body, status) => {
    const { child, result } = await begin();
    child.stdout.write('{"id":1,"result":{}}\n' + body + '\n');
    expect(await result).toEqual({ status, apps: [] });
    expect(child.kill).toHaveBeenCalledOnce();
  });

  it('bounds output even if no line terminator arrives', async () => {
    const { child, result } = await begin();
    child.stdout.write('x'.repeat(2 * 1024 * 1024 + 1));
    expect(await result).toEqual(unavailable);
    expect(child.kill).toHaveBeenCalledOnce();
  });

  it('handles a broken pipe and subsequent process errors only once', async () => {
    const { child, result } = await begin();
    child.stdin.emit('error', new Error('private'));
    child.emit('error', new Error('private'));
    child.emit('close');
    expect(await result).toEqual(unavailable);
    expect(child.kill).toHaveBeenCalledOnce();
  });

  it('bounds runtime and terminates the entire private process group on POSIX', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const kill = vi.spyOn(process, 'kill').mockReturnValue(true);
    const { child, result } = await begin();
    Object.assign(child, { pid: 98765 });
    await vi.advanceTimersByTimeAsync(15000);
    expect(await result).toEqual({ status: 'timeout', apps: [] });
    if (windows) expect(child.kill).toHaveBeenCalledOnce();
    else expect(kill).toHaveBeenCalledWith(-98765, 'SIGKILL');
  });
});

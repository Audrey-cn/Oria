import { EventEmitter } from 'node:events';
import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';
import { finished } from 'node:stream/promises';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  closeLocalBrowserPreviewServer,
  registerAuthorizedLocalBrowserPreview,
} from '../../electron/modules/oria-engine/local-preview-server';

const http = vi.hoisted(() => ({ createServer: vi.fn() }));
vi.mock('node:http', () => http);

class Response extends Writable {
  status = 0;
  headersSent = false;
  headers: Record<string, string | number> = {};
  chunks: string[] = [];

  setHeader(name: string, value: string | number) {
    this.headers[name.toLowerCase()] = value;
  }

  writeHead(status: number, headers: Record<string, string | number> = {}) {
    this.status = status;
    this.headersSent = true;
    for (const [name, value] of Object.entries(headers)) this.setHeader(name, value);
    return this;
  }

  override _write(chunk: Buffer, _encoding: BufferEncoding, done: (error?: Error) => void) {
    this.chunks.push(chunk.toString());
    done();
  }
}

const listener = Object.assign(new EventEmitter(), {
  listen: vi.fn((_port: number, _host: string, callback: () => void) => queueMicrotask(callback)),
  address: () => ({ port: 49123, address: '127.0.0.1', family: 'IPv4' }),
  unref: vi.fn(),
  close: vi.fn((callback: () => void) => callback()),
  closeAllConnections: vi.fn(),
});
let request: (
  req: { url: string; method: string; headers: { host: string } },
  res: Response
) => void;
let sandbox: string;
let root: string;
let filePath: string;

async function get(url: string, method = 'GET', host = '127.0.0.1:49123') {
  const res = new Response();
  request({ url, method, headers: { host } }, res);
  await finished(res);
  return { status: res.status, headers: res.headers, body: res.chunks.join('') };
}

beforeEach(async () => {
  vi.clearAllMocks();
  http.createServer.mockImplementation((handler) => {
    request = handler;
    return listener;
  });
  sandbox = await realpath(await mkdtemp(path.join(tmpdir(), 'oria-local-preview-test-')));
  root = path.join(sandbox, 'workspace');
  await mkdir(path.join(root, 'site'), { recursive: true });
  filePath = path.join(root, 'site', '报告 #1.html');
  await writeFile(filePath, '<script type="module" src="./main.mjs"></script>');
  await writeFile(path.join(root, 'site', 'main.mjs'), 'export default 42;');
  await writeFile(path.join(sandbox, 'outside.txt'), 'outside the workspace');
});

afterEach(async () => {
  await closeLocalBrowserPreviewServer();
  listener.removeAllListeners();
  await rm(sandbox, { recursive: true, force: true });
});

it('lazily shares a loopback listener and serves authorized HTML and relative resources', async () => {
  expect(http.createServer).not.toHaveBeenCalled();
  const [first, second] = await Promise.all(
    Array.from({ length: 2 }, () =>
      registerAuthorizedLocalBrowserPreview({ filePath, allowedRoot: root })
    )
  );
  expect(first).not.toBe(second);
  expect(first).toMatch(/^http:\/\/127\.0\.0\.1:49123\/[\da-f]{64}\/site\/%E6/);
  expect(listener.listen).toHaveBeenCalledExactlyOnceWith(0, '127.0.0.1', expect.any(Function));
  expect(listener.unref).toHaveBeenCalledOnce();

  const page = new URL(first);
  expect(await get(page.pathname)).toMatchObject({
    status: 200,
    body: '<script type="module" src="./main.mjs"></script>',
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
  });
  const script = new URL('main.mjs?v=1', page);
  expect(await get(script.pathname + script.search)).toMatchObject({
    status: 200,
    body: 'export default 42;',
    headers: { 'content-type': 'text/javascript; charset=utf-8' },
  });
  expect(await get(page.pathname, 'HEAD')).toMatchObject({ status: 200, body: '' });
  expect(await get(page.pathname, 'POST')).toMatchObject({ status: 405 });
  expect(await get(page.pathname, 'GET', 'other.test:49123')).toMatchObject({ status: 404 });

  await closeLocalBrowserPreviewServer();
  expect(listener.close).toHaveBeenCalledOnce();
  expect(await get(page.pathname)).toMatchObject({ status: 404 });
});

it('rejects traversal, invalid tokens and symlinks escaping the root', async () => {
  const url = await registerAuthorizedLocalBrowserPreview({ filePath, allowedRoot: root });
  const prefix = new URL(url).pathname.split('/').slice(0, 2).join('/');
  await symlink(path.join(sandbox, 'outside.txt'), path.join(root, 'escape.txt'));
  await expect(
    registerAuthorizedLocalBrowserPreview({
      filePath: path.join(sandbox, 'outside.txt'),
      allowedRoot: root,
    })
  ).rejects.toThrow(/authorized boundary/);
  for (const route of [
    `${prefix}/../outside.txt`,
    `${prefix}/%2e%2e/outside.txt`,
    `${prefix}/%2e%2e%2foutside.txt`,
    `${prefix}/%5coutside.txt`,
    `${prefix}/bad%ZZ`,
    `${prefix}/site/main.mjs%00`,
    `${prefix}/escape.txt`,
    '/unknown/site/main.mjs',
  ]) {
    expect(await get(route)).toMatchObject({ status: 404 });
  }
});

it('grants exact-file access to a standalone output', async () => {
  const url = await registerAuthorizedLocalBrowserPreview({ filePath, allowedRoot: null });
  const page = new URL(url);
  expect(page.pathname.split('/')).toHaveLength(3);
  expect(await get(page.pathname)).toMatchObject({ status: 200 });
  expect(await get(new URL('main.mjs', page).pathname)).toMatchObject({ status: 404 });
});

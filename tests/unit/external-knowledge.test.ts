// @vitest-environment node
import {
  link,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ExternalKnowledge } from '../../electron/modules/memory/external-knowledge';

let base: string;
let data: string;
let home: string;
let root: string;
let vault: string;
let service: ExternalKnowledge;
const makeService = () => new ExternalKnowledge(data, home, async () => vault);

beforeEach(async () => {
  base = await realpath(await mkdtemp(path.join(tmpdir(), 'oria-knowledge-')));
  data = path.join(base, 'app');
  home = path.join(data, 'home');
  root = path.join(base, '笔记');
  vault = path.join(base, 'native', 'memory-vault');
  await mkdir(path.join(home, 'profiles', 'studio'), { recursive: true });
  await mkdir(path.join(root, 'Work'), { recursive: true });
  await mkdir(path.join(root, '.obsidian'));
  await writeFile(
    path.join(root, 'index.md'),
    'Private index [[Plan#Intro|see]] [[missing]] [[../outside]]'
  );
  await writeFile(path.join(root, 'Work', 'Plan.md'), 'New launch 提案');
  await writeFile(path.join(root, '.obsidian', 'secret.md'), 'hidden');
  await writeFile(path.join(root, 'ignore.txt'), 'plain text');
  service = makeService();
});

afterEach(async () => {
  vi.useRealTimers();
  await rm(base, { recursive: true, force: true });
});

async function preview(profile: string | null = null, sender = 3) {
  const draft = await service.preview(sender, profile, async () => root);
  if (!draft) throw new Error('No draft.');
  return draft;
}

async function attach(canCreate = false, profile: string | null = null) {
  return service.attach(3, profile, (await preview(profile)).token, canCreate);
}

describe('External knowledge folders', () => {
  it('requires a fresh, window-bound native selection and explicit partner-scoped confirmation', async () => {
    const draft = await preview('studio');
    expect(draft).toMatchObject({ root, count: 2, partial: false });
    expect(await service.list('studio')).toEqual([]);
    expect(await readdir(data)).toEqual(['home']);
    expect(await service.preview(3, 'studio', async () => null)).toBeNull();
    await expect(service.attach(4, 'studio', draft.token, true)).rejects.toThrow();
    await expect(service.attach(3, null, draft.token, true)).rejects.toThrow();
    await expect(service.attach(3, 'studio', root, true)).rejects.toThrow();
    await expect(service.attach(3, 'studio', draft.token, 'yes' as never)).rejects.toThrow();
    const source = await service.attach(3, 'studio', draft.token, false);
    await expect(service.attach(3, 'studio', draft.token, true)).rejects.toThrow();
    expect(await makeService().list('studio')).toEqual([source]);
    expect(await makeService().list(null)).toEqual([]);
    await expect(service.read(null, source.id, 'index.md')).rejects.toThrow();
    await service.detach(null, source.id);
    expect(await service.list('studio')).toEqual([source]);
    await expect(service.list('default')).rejects.toThrow();
    await expect(service.list('../studio')).rejects.toThrow();
    await expect(service.list('missing')).rejects.toThrow();
    await expect(service.list(undefined as never)).rejects.toThrow();
    const original = path.join(home, 'profiles', 'studio');
    await rename(original, original + '-old');
    await mkdir(original);
    expect(await service.list('studio')).toEqual([]);
    await expect(service.search('studio', source.id, '')).rejects.toThrow();
  });

  it('expires previews and refuses a replaced folder between preview and connect', async () => {
    const draft = await preview();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 6 * 60_000);
    await expect(service.attach(3, null, draft.token, false)).rejects.toThrow();
    const next = await preview();
    await rename(root, root + '-old');
    await mkdir(root);
    await expect(service.attach(3, null, next.token, true)).rejects.toThrow();
    expect(await service.list(null)).toEqual([]);
  });

  it('searches file names and body text on demand, resolves wiki links and leaves the native vault alone', async () => {
    const { id } = await attach();
    expect(await service.search(null, id, '')).toEqual({
      paths: ['Work/Plan.md', 'index.md'],
      partial: false,
    });
    expect((await service.search(null, id, '提案')).paths).toEqual(['Work/Plan.md']);
    expect((await service.search(null, id, 'wOrK')).paths).toEqual(['Work/Plan.md']);
    expect((await service.read(null, id, 'index.md')).links).toEqual(['Work/Plan.md']);
    await writeFile(path.join(root, 'Work', 'Plan.md'), 'updated');
    expect((await service.search(null, id, 'updated')).paths).toEqual(['Work/Plan.md']);
    expect((await service.read(null, id, 'Work/Plan.md')).text).toBe('updated');
    expect(await readFile(path.join(data, 'knowledge-sources.json'), 'utf8')).not.toContain(
      'updated'
    );
    await expect(service.create(null, id, 'forbidden', 'body')).rejects.toThrow();
    await expect(readdir(vault)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(path.join(root, 'index.md'), 'utf8')).toContain('Private index');
    await service.detach(null, id);
    await expect(service.read(null, id, 'index.md')).rejects.toThrow();
    expect(await readdir(root)).toHaveLength(4);
  });

  it('isolates app data and both directions of native vault relocation, including a missing destination', async () => {
    await mkdir(vault, { recursive: true });
    for (const folder of [data, home, base, vault, path.dirname(vault), path.parse(base).root]) {
      await expect(service.preview(3, null, async () => folder)).rejects.toThrow();
    }
    const { id } = await attach();
    const move = vi.fn(async () => undefined);
    await expect(service.changeVault(path.join(root, 'future', 'vault'), move)).rejects.toThrow();
    await expect(service.changeVault(base, move)).rejects.toThrow();
    expect(move).not.toHaveBeenCalled();
    vault = path.join(root, 'future', 'vault');
    await expect(service.read(null, id, 'index.md')).rejects.toThrow();
    await service.detach(null, id);
    await expect(service.changeVault(root, move)).resolves.toBeUndefined();
  });

  it('refuses symlink and hard-link escapes, hidden paths, non-Markdown, oversized and binary files', async () => {
    const outside = path.join(base, 'outside.md');
    await writeFile(outside, 'elsewhere');
    await symlink(base, path.join(root, 'escape'), 'junction');
    await link(outside, path.join(root, 'hardlink.md'));
    await writeFile(path.join(root, 'big.md'), Buffer.alloc(1024 * 1024 + 1));
    await writeFile(path.join(root, 'binary.md'), Buffer.from([0, 1]));
    const { id } = await attach();
    for (const file of [
      '../outside.md',
      outside,
      'escape/outside.md',
      'escape\\outside.md',
      '.obsidian/secret.md',
      'Work/../index.md',
      'ignore.txt',
      'big.md',
      'binary.md',
      'hardlink.md',
      'Work//Plan.md',
    ]) {
      await expect(service.read(null, id, file)).rejects.toThrow();
    }
    expect(await service.search(null, id, 'elsewhere')).toEqual({ paths: [], partial: true });
    await rename(root, root + '-old');
    await symlink(base, root, 'junction');
    await expect(service.search(null, id, '')).rejects.toThrow();
    await expect(service.preview(3, null, async () => root)).rejects.toThrow();
    await service.detach(null, id);
    expect(await service.list(null)).toEqual([]);
  });

  it('only creates unique top-level Markdown notes when explicitly allowed, never changes existing files', async () => {
    const { id } = await attach(true);
    for (const name of [
      'index',
      'INDEX.MD',
      'a/child',
      '../outside',
      '..',
      '.hidden',
      'C:\\name',
      'aux',
      'note:stream',
    ]) {
      await expect(service.create(null, id, name, 'body')).rejects.toThrow();
    }
    await expect(service.create('studio', id, 'no', 'body')).rejects.toThrow();
    await expect(service.create(null, id, 'large', 'a'.repeat(1024 * 1024 + 1))).rejects.toThrow();
    const receipts = await Promise.allSettled([
      service.create(null, id, '新笔记.md', 'first'),
      service.create(null, id, '新笔记', 'second'),
    ]);
    expect(receipts.map((receipt) => receipt.status)).toEqual(['fulfilled', 'rejected']);
    expect((await service.read(null, id, '新笔记.md')).text).toBe('first');
    expect((await service.read(null, id, 'index.md')).text).toContain('Private index');
    await rename(root, root + '-old');
    await mkdir(root);
    await expect(service.create(null, id, 'substituted', 'body')).rejects.toThrow();
    expect(await readdir(root)).toEqual([]);
  });

  it('serializes simultaneous changes and preserves settings when they are unreadable', async () => {
    const [a, b] = await Promise.all([preview(null, 1), preview('studio', 2)]);
    const [first, second] = await Promise.all([
      service.attach(1, null, a.token, false),
      service.attach(2, 'studio', b.token, true),
    ]);
    expect(await service.list(null)).toEqual([first]);
    expect(await service.list('studio')).toEqual([second]);
    const file = path.join(data, 'knowledge-sources.json');
    const valid = await readFile(file, 'utf8');
    await writeFile(file, '{');
    await expect(service.list(null)).rejects.toThrow();
    await expect(service.detach(null, first.id)).rejects.toThrow();
    expect(await readFile(file, 'utf8')).toBe('{');
    await writeFile(file, valid);
    expect(await service.list(null)).toEqual([first]);
  });
});

import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, expect, it } from 'vitest';
import { adoptCoreInstanceLayout } from '../../electron/modules/oria-engine/instance-layout-migration';
import { resolveOriaCoreInstance } from '../../electron/modules/oria-engine/instance';
import { loadOriaCoreInstanceSelection } from '../../electron/modules/oria-engine/instance-selection';
import { previousLayout, coreLayout } from '../../electron/modules/oria-engine/instance-layout';
import { OriaCoreInstanceImport } from '../../electron/modules/oria-engine/instance-import';

const roots: string[] = [];
const options = { paths: { pythonExecutable: 'unused', sourceRoot: 'unused' }, environment: {} };
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'oria-layout-'));
  roots.push(root);
  const home = path.join(root, previousLayout.homes[1]);
  const control = path.join(root, previousLayout.control);
  const backups = path.join(root, previousLayout.backups);
  const id = randomUUID();
  const recovered = path.join(root, previousLayout.recovered + id);
  for (const d of [home, control, backups, recovered]) await mkdir(d);
  await writeFile(
    path.join(home, '.newcc-initialized.json'),
    JSON.stringify({ formatVersion: 1, transactionId: randomUUID(), mode: 'fresh' })
  );
  await writeFile(
    path.join(home, 'sessions.json'),
    JSON.stringify([{ id, attachment: path.join(home, 'attachment.txt') }])
  );
  await writeFile(path.join(home, 'attachment.txt'), 'Original attachment');
  await writeFile(
    path.join(recovered, '.newcc-recovery.json'),
    JSON.stringify({ backupId: id, schema: 1, createdAt: 1 })
  );
  await writeFile(path.join(backups, 'archive.zip'), Buffer.from([0x50, 0x4b]));
  await writeFile(
    path.join(control, 'active-instance.json'),
    JSON.stringify({ formatVersion: 1, id })
  );
  return { root, home, control, backups, recovered, id };
}
it.each(['oria', 'newcc'])(
  'adopts the layout with %s markers and keeps attachment and recovery references usable',
  async (prefix) => {
    const f = await fixture();
    if (prefix === 'oria') {
      await rename(
        path.join(f.home, '.newcc-initialized.json'),
        path.join(f.home, '.oria-initialized.json')
      );
      await rename(
        path.join(f.recovered, '.newcc-recovery.json'),
        path.join(f.recovered, '.oria-recovery.json')
      );
    }
    const inode = (await stat(f.home)).ino;
    await adoptCoreInstanceLayout(f.root, options);
    await adoptCoreInstanceLayout(f.root, options);
    const instance = resolveOriaCoreInstance({ userDataPath: f.root });
    expect(instance.home).toBe(path.join(f.root, coreLayout.home));
    expect((await stat(instance.home)).ino).toBe(inode);
    expect(await realpath(f.home)).toBe(await realpath(instance.home));
    const [{ attachment }] = JSON.parse(
      await readFile(path.join(instance.home, 'sessions.json'), 'utf8')
    );
    expect(await readFile(attachment, 'utf8')).toBe('Original attachment');
    expect(await readFile(path.join(instance.backupDir, 'archive.zip'))).toEqual(
      Buffer.from([0x50, 0x4b])
    );
    expect((await loadOriaCoreInstanceSelection(instance)).home).toBe(
      path.join(f.root, coreLayout.recovered + f.id)
    );
    expect(await new OriaCoreInstanceImport(instance, options).status()).toMatchObject({
      initialized: true,
      busy: false,
    });
  }
);
it('defers a held maintenance lock, a live gateway marker and configured homes', async () => {
  const f = await fixture();
  const lock = path.join(f.control, 'maintenance.lock');
  await writeFile(lock, JSON.stringify({ pid: process.pid, token: 'held' }));
  await adoptCoreInstanceLayout(f.root, options);
  expect(JSON.parse(await readFile(lock, 'utf8')).token).toBe('held');
  expect(resolveOriaCoreInstance({ userDataPath: f.root }).home).toBe(f.home);
  await rm(lock);
  const gateway = path.join(f.recovered, 'gateway.pid');
  await writeFile(gateway, String(process.pid));
  await adoptCoreInstanceLayout(f.root, options);
  expect(resolveOriaCoreInstance({ userDataPath: f.root }).home).toBe(f.home);
  await rm(gateway);
  await adoptCoreInstanceLayout(f.root, options, f.home);
  expect(resolveOriaCoreInstance({ userDataPath: f.root }).home).toBe(f.home);
});
it('resumes a move interrupted before installing the compatibility pointer', async () => {
  const f = await fixture();
  const target = path.join(f.root, coreLayout.home);
  await rename(f.home, target);
  await symlink(
    target,
    path.join(f.root, '.oria-adopting-' + path.basename(f.home)),
    process.platform === 'win32' ? 'junction' : 'dir'
  );
  await writeFile(
    path.join(f.control, 'maintenance.lock'),
    JSON.stringify({ pid: process.pid, token: 'held' })
  );
  await adoptCoreInstanceLayout(f.root, options);
  expect(await realpath(f.home)).toBe(await realpath(target));
  expect(await stat(f.control).then((s) => s.isDirectory())).toBe(true);
  await expect(stat(path.join(f.root, coreLayout.control))).rejects.toMatchObject({
    code: 'ENOENT',
  });
});
it('does not claim an unmarked home or follow a link into an external installation', async () => {
  const f = await fixture();
  await rm(path.join(f.home, '.newcc-initialized.json'));
  await adoptCoreInstanceLayout(f.root, options);
  expect(resolveOriaCoreInstance({ userDataPath: f.root }).home).toBe(f.home);
  const external = await mkdtemp(path.join(tmpdir(), 'native-install-'));
  roots.push(external);
  await rename(f.home, path.join(external, 'native'));
  await symlink(
    path.join(external, 'native'),
    f.home,
    process.platform === 'win32' ? 'junction' : 'dir'
  );
  await adoptCoreInstanceLayout(f.root, options);
  expect(await readFile(path.join(external, 'native', 'attachment.txt'), 'utf8')).toBe(
    'Original attachment'
  );
  await expect(stat(path.join(f.root, coreLayout.home))).rejects.toMatchObject({ code: 'ENOENT' });
});

it('keeps the pre-migration recovery name when a released maintenance transaction removed its home', async () => {
  const f = await fixture();
  await rm(f.recovered, { recursive: true });
  await writeFile(path.join(f.control, 'upgrade-journal.json'), '{}');
  await adoptCoreInstanceLayout(f.root, options);
  const instance = resolveOriaCoreInstance({ userDataPath: f.root });
  expect((await loadOriaCoreInstanceSelection(instance)).home).toBe(f.recovered);
});

it('resolves missing original homes across the old and current maintenance journal formats', async () => {
  const f = await fixture();
  await rm(f.home, { recursive: true });
  const file = path.join(f.control, 'upgrade-journal.json');
  await writeFile(file, JSON.stringify({ id: randomUUID(), phase: 'ready' }));
  expect(resolveOriaCoreInstance({ userDataPath: f.root }).home).toBe(
    path.join(f.root, previousLayout.homes[0])
  );
  for (const homeName of [coreLayout.home, ...previousLayout.homes]) {
    await writeFile(file, JSON.stringify({ id: randomUUID(), phase: 'ready', homeName }));
    expect(resolveOriaCoreInstance({ userDataPath: f.root }).home).toBe(
      path.join(f.root, homeName)
    );
  }
});

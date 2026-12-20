import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  access,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { prepareOriaCoreUpgrade } from '../../electron/modules/oria-engine/instance-upgrade';
import { OriaCoreInstanceImport } from '../../electron/modules/oria-engine/instance-import';
import { resolveOriaCoreInstance } from '../../electron/modules/oria-engine/instance';
import { hostPythonExecutable, hostRuntimeAvailable } from './helpers/oria-core-host-python';
const paths = {
  pythonExecutable: hostPythonExecutable!,
  sourceRoot: path.resolve('runtime/oria-engine'),
};
const roots: string[] = [];
const identity = { version: 'test', commit: 'test', appVersion: 'test' };
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'newcc-upgrade-'));
  roots.push(root);
  const instance = resolveOriaCoreInstance({ userDataPath: path.join(root, 'userData') });
  await mkdir(instance.home, { recursive: true });
  const environment = { ...process.env, HOME: root, HERMES_HOME: path.join(root, '.hermes') };
  const options = { paths, environment };
  return { instance, options };
}
describe('offline upgrade bridge', () => {
  it.skipIf(!hostRuntimeAvailable)(
    'backs up before updating compatibility and restores an independent instance',
    async () => {
      const { instance, options } = await fixture();
      await writeFile(path.join(instance.home, 'config.yaml'), 'model: test');
      const first = await prepareOriaCoreUpgrade(instance, options, identity);
      expect(first.backups).toHaveLength(1);
      const marker = JSON.parse(
        await readFile(path.join(instance.home, '.oria-compatibility.json'), 'utf8')
      );
      expect(marker).toMatchObject({ ...identity, schema: 32, protocol: 1 });
      await writeFile(path.join(instance.home, 'after-upgrade'), 'latest');
      const restored = await prepareOriaCoreUpgrade(
        instance,
        options,
        identity,
        first.backups[0].id
      );
      expect(restored.recoveredName).toMatch(/^oria-core-recovered-/);
      expect(
        await readFile(
          path.join(instance.userDataPath, restored.recoveredName!, 'config.yaml'),
          'utf8'
        )
      ).toBe('model: test');
      expect(await readFile(path.join(instance.home, 'after-upgrade'), 'utf8')).toBe('latest');
    },
    30_000
  );
  it.skipIf(process.platform !== 'win32' || !hostRuntimeAvailable)(
    'rejects a Windows junction in an existing instance before writing a backup',
    async () => {
      const { instance, options } = await fixture();
      const unrelated = path.join(instance.userDataPath, 'unrelated');
      await mkdir(unrelated);
      await writeFile(path.join(unrelated, 'note.md'), 'unrelated fixture');
      await writeFile(path.join(instance.home, 'config.yaml'), 'model: test');
      await symlink(unrelated, path.join(instance.home, 'redirected'), 'junction');

      await expect(prepareOriaCoreUpgrade(instance, options, identity)).rejects.toMatchObject({
        code: 'UNSAFE_PATH',
      });
      expect(await readdir(unrelated)).toEqual(['note.md']);
      expect(await readFile(path.join(instance.home, 'config.yaml'), 'utf8')).toBe('model: test');
      await expect(access(instance.backupDir)).rejects.toThrow();
    },
    30_000
  );
  it('reuses the import maintenance lock', async () => {
    const { instance, options } = await fixture();
    const release = await new OriaCoreInstanceImport(instance, options).lock();
    try {
      await expect(prepareOriaCoreUpgrade(instance, options, identity)).rejects.toMatchObject({
        code: 'INSTANCE_BUSY',
      });
    } finally {
      await release();
    }
  });
  it.skipIf(!hostRuntimeAvailable)(
    'does not reclaim a live orphan worker, but reclaims a dead worker',
    async () => {
      const { instance, options } = await fixture();
      await mkdir(instance.controlDir, { recursive: true });
      const workerLock = path.join(instance.controlDir, 'upgrade-worker.lock');
      await writeFile(workerLock, JSON.stringify({ pid: process.pid }));
      await expect(prepareOriaCoreUpgrade(instance, options, identity)).rejects.toMatchObject({
        code: 'INSTANCE_BUSY',
      });
      for (const invalidPid of [0, -1, true, 2 ** 40]) {
        await writeFile(workerLock, JSON.stringify({ pid: invalidPid }));
        await expect(prepareOriaCoreUpgrade(instance, options, identity)).rejects.toMatchObject({
          code: 'INSTANCE_BUSY',
        });
        expect(JSON.parse(await readFile(workerLock, 'utf8'))).toEqual({ pid: invalidPid });
      }
      await writeFile(workerLock, JSON.stringify({ pid: 2147483647 }));
      expect((await prepareOriaCoreUpgrade(instance, options, identity)).backups).toHaveLength(1);
    },
    30_000
  );
  it.skipIf(!hostRuntimeAvailable)(
    'refuses a newer database without rewriting it, and still lists backups',
    async () => {
      const { instance, options } = await fixture();
      const initial = await prepareOriaCoreUpgrade(instance, options, identity);
      const result = spawnSync(paths.pythonExecutable, [
        '-I',
        '-B',
        '-c',
        'import sqlite3,sys; c=sqlite3.connect(sys.argv[1]); c.execute("CREATE TABLE schema_version (version INTEGER)"); c.execute("INSERT INTO schema_version VALUES (999)"); c.commit(); c.close()',
        path.join(instance.home, 'state.db'),
      ]);
      expect(result.status).toBe(0);
      // Byte assertion is the refusal-path guarantee: DOWNGRADE_BLOCKED never
      // runs a real upgrade, so the home must stay byte-identical — stronger
      // than the post-upgrade "content unchanged" invariant, which only covers
      // real upgrades (see the content-invariant case at the end of this file).
      const before = await readFile(path.join(instance.home, 'state.db'));
      await expect(prepareOriaCoreUpgrade(instance, options, identity)).rejects.toMatchObject({
        code: 'DOWNGRADE_BLOCKED',
      });
      expect(await readFile(path.join(instance.home, 'state.db'))).toEqual(before);
      expect(
        (await prepareOriaCoreUpgrade(instance, options, identity, undefined, true)).backups
      ).toEqual(initial.backups);
    },
    30_000
  );
});

// ---- backup capacity cap (PR-5) -------------------------------------------

const pyHelperDir = path.resolve('electron/modules/oria-engine');

/** Execute the concatenated Python sources with upgrade_main() stripped. */
function runPythonHarness(body: string, input: string): string {
  const script = [
    'import json, sys',
    "base = open(sys.argv[1], encoding='utf-8').read().replace(\"if __name__ == '__main__':\\n    main()\", '')",
    "upgrade = open(sys.argv[2], encoding='utf-8').read()",
    "upgrade = upgrade[:upgrade.rindex('upgrade_main()')]",
    "exec(compile(base + upgrade, '<upgrade-unit>', 'exec'))",
    body,
  ].join('\n');
  const result = spawnSync(
    paths.pythonExecutable,
    [
      '-I',
      '-B',
      '-c',
      script,
      path.join(pyHelperDir, 'history-import.py'),
      path.join(pyHelperDir, 'instance-upgrade.py'),
    ],
    { input, encoding: 'utf8', cwd: process.cwd() }
  );
  expect(result.stderr).toBe('');
  expect(result.status).toBe(0);
  return result.stdout;
}

/** Sum of regular-file sizes; matches tree_bytes() for regular-file-only fixtures. */
async function dirBytes(target: string): Promise<number> {
  let total = 0;
  for (const entry of await readdir(target, { withFileTypes: true })) {
    const full = path.join(target, entry.name);
    if (entry.isDirectory()) total += await dirBytes(full);
    else total += (await lstat(full)).size;
  }
  return total;
}

async function fakeSnapshot(
  instance: { backupDir: string },
  id: string,
  createdAt: number,
  pinned: boolean,
  payloadBytes: number
): Promise<string> {
  const dir = path.join(instance.backupDir, 'upgrade-' + id);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'payload'), Buffer.alloc(payloadBytes, 1));
  await writeFile(
    path.join(dir, '.oria-backup.json'),
    JSON.stringify({
      formatVersion: 1,
      id,
      createdAt,
      schema: 32,
      pinned,
      files: { payload: 'x'.repeat(64) },
    })
  );
  return dir;
}

async function listBackupIds(backupDir: string): Promise<string[]> {
  return (await readdir(backupDir)).sort();
}

/** Mirrors Python metadata_bytes_bound(previous_record=null, names). */
function metadataBound(names: string[]): number {
  return 256 + JSON.stringify(null).length + names.reduce((sum, n) => sum + 12 * n.length + 80, 0);
}
/** Only config.yaml will appear in the fixture snapshot manifest. */
const homeManifestNames = ['config.yaml'];

describe.skipIf(!hostRuntimeAvailable)(
  'backup cap: pure planner and guarded executor (Python level)',
  () => {
    it('plans count retention first, then oldest-first cap deletions, never pinned/newest/earliest', () => {
      const cases = [
        // Pinned 1000B can never shrink; second-latest c IS a cap candidate.
        {
          entries: [
            { id: 'a', createdAt: 10, pinned: false, bytes: 100 },
            { id: 'b', createdAt: 20, pinned: false, bytes: 100 },
            { id: 'c', createdAt: 30, pinned: false, bytes: 100 },
            { id: 'd', createdAt: 40, pinned: false, bytes: 100 },
            { id: 'p', createdAt: 25, pinned: true, bytes: 1000 },
          ],
          cap: 800,
          incoming: 0,
          fixed: 0,
          expected: ['b', 'c'],
        },
        // Stops as soon as under the cap: only the second-latest goes.
        {
          entries: [
            { id: 'a', createdAt: 10, pinned: false, bytes: 100 },
            { id: 'b', createdAt: 20, pinned: false, bytes: 100 },
            { id: 'c', createdAt: 30, pinned: false, bytes: 100 },
          ],
          cap: 250,
          incoming: 0,
          fixed: 0,
          expected: ['b'],
        },
        // Count retention deletions come first and the plan stays oldest-first.
        {
          entries: ['a', 'b', 'c', 'd', 'e', 'f'].map((id, index) => ({
            id,
            createdAt: (index + 1) * 10,
            pinned: false,
            bytes: 100,
          })),
          cap: 200,
          incoming: 0,
          fixed: 0,
          expected: ['b', 'c', 'd', 'e'],
        },
        // Fixed (never deletable) bytes count toward the total; exact fit deletes nothing.
        {
          entries: [
            { id: 'a', createdAt: 10, pinned: false, bytes: 100 },
            { id: 'b', createdAt: 20, pinned: false, bytes: 100 },
            { id: 'c', createdAt: 30, pinned: false, bytes: 100 },
          ],
          cap: 1350,
          incoming: 50,
          fixed: 1000,
          expected: [],
        },
        {
          entries: [
            { id: 'a', createdAt: 10, pinned: false, bytes: 100 },
            { id: 'b', createdAt: 20, pinned: false, bytes: 100 },
            { id: 'c', createdAt: 30, pinned: false, bytes: 100 },
          ],
          cap: 1349,
          incoming: 50,
          fixed: 1000,
          expected: ['b'],
        },
        // Nothing to delete: nothing planned.
        { entries: [], cap: 1, incoming: 100, fixed: 100, expected: [] },
      ];
      const body = [
        'cases = json.loads(sys.stdin.read())',
        "out = [plan_backup_pruning(c['entries'], c['cap'], c['incoming'], c.get('fixed', 0)) for c in cases]",
        'print(json.dumps(out))',
      ].join('\n');
      const out = JSON.parse(runPythonHarness(body, JSON.stringify(cases))) as string[][];
      expect(out).toEqual(cases.map((c) => c.expected));
    });

    // dir_fd and APFS link-count races exercise the POSIX remover specifically.
    // Windows uses held handles and rejects the entire tree on reparse points.
    const posixDeleteTest = it.skipIf(process.platform === 'win32');
    posixDeleteTest(
      'delete_backup is dir_fd-anchored: swaps and replacements are refused, never followed',
      () => {
        const body = [
          'import tempfile, os, json as _j',
          "root = tempfile.mkdtemp(prefix='newcc-delguard-')",
          'results = {}',
          'cm = None',
          'try:',
          "    outside = os.path.join(root, 'outside')",
          '    os.mkdir(outside)',
          "    open(os.path.join(outside, 'keep.txt'), 'w').write('keep')",
          "    backups = Path(root) / 'backups'",
          '    backups.mkdir()',
          '    def make(name, backup_id, pinned=False):',
          '        d = backups / name',
          '        d.mkdir()',
          "        (d / '.oria-backup.json').write_text(_j.dumps({'formatVersion': 1, 'id': backup_id, 'createdAt': 1.0, 'schema': 32, 'pinned': pinned, 'files': {}}))",
          "        (d / 'payload').write_text('x' * 100)",
          '        return d',
          '    def ident(name):',
          '        st = os.lstat(name, dir_fd=root_fd)',
          '        return (st.st_dev, st.st_ino)',
          '    cm = backup_root(backups)',
          '    root_fd, root_identity = cm.__enter__()',
          "    real_id = 'abcdef01-2345-4abc-8def-1234567890ab'",
          "    real_dir = make('upgrade-' + real_id, real_id)",
          "    inner_id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'",
          "    inner_dir = make('upgrade-' + inner_id, inner_id)",
          "    os.symlink(os.path.join(outside, 'keep.txt'), inner_dir / 'escape')",
          "    link_id = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'",
          "    os.symlink(outside, backups / ('upgrade-' + link_id))",
          "    results['real'] = delete_backup(root_fd, root_identity, real_id, ident('upgrade-' + real_id))",
          "    results['inner'] = delete_backup(root_fd, root_identity, inner_id, ident('upgrade-' + inner_id))",
          "    results['symlink_entry'] = delete_backup(root_fd, root_identity, link_id, ident('upgrade-' + link_id))",
          "    results['traversal'] = delete_backup(root_fd, root_identity, '../evil', None)",
          "    results['not_uuid'] = delete_backup(root_fd, root_identity, 'abc', None)",
          "    results['uppercase'] = delete_backup(root_fd, root_identity, real_id.upper(), None)",
          "    results['missing'] = delete_backup(root_fd, root_identity, 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', None)",
          "    results['real_gone'] = not real_dir.exists()",
          "    results['inner_gone'] = not inner_dir.exists()",
          "    results['outside_intact'] = open(os.path.join(outside, 'keep.txt')).read() == 'keep'",
          '    # Target replacement: same name, different inode -> identity mismatch.',
          "    rep_id = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'",
          "    make('upgrade-' + rep_id, rep_id)",
          "    old_ident = ident('upgrade-' + rep_id)",
          "    os.rename(backups / ('upgrade-' + rep_id), backups / 'parked-target')",
          "    make('upgrade-' + rep_id, rep_id)",
          "    results['replaced_target'] = delete_backup(root_fd, root_identity, rep_id, old_ident)",
          "    results['replacement_intact'] = (backups / ('upgrade-' + rep_id)).exists()",
          '    # Metadata flipped to pinned after planning -> refused.',
          "    pin_id = 'ffffffff-ffff-4fff-8fff-ffffffffffff'",
          "    make('upgrade-' + pin_id, pin_id)",
          "    pin_ident = ident('upgrade-' + pin_id)",
          "    (backups / ('upgrade-' + pin_id) / '.oria-backup.json').write_text(_j.dumps({'formatVersion': 1, 'id': pin_id, 'createdAt': 1.0, 'schema': 32, 'pinned': True, 'files': {}}))",
          "    results['pinned_flip'] = delete_backup(root_fd, root_identity, pin_id, pin_ident)",
          "    results['pinned_flip_intact'] = (backups / ('upgrade-' + pin_id)).exists()",
          '    # Parent swap: park backups and replace the path with a symlink to outside.',
          "    swap_id = '12121212-1212-4121-8121-121212121212'",
          "    make('upgrade-' + swap_id, swap_id)",
          "    swap_ident = ident('upgrade-' + swap_id)",
          "    os.rename(backups, Path(root) / 'parked-backups')",
          '    os.symlink(outside, backups)',
          "    results['parent_swap'] = delete_backup(root_fd, root_identity, swap_id, swap_ident)",
          "    results['swap_outside_intact'] = open(os.path.join(outside, 'keep.txt')).read() == 'keep' and not os.path.exists(os.path.join(outside, 'upgrade-' + swap_id))",
          '    os.unlink(backups)',
          "    os.rename(Path(root) / 'parked-backups', backups)",
          "    results['swap_deleted_original'] = not (backups / ('upgrade-' + swap_id)).exists()",
          '    # Unsupported capability: delete nothing, keep everything.',
          "    cap_id = '34343434-3434-4434-8434-343434343434'",
          "    make('upgrade-' + cap_id, cap_id)",
          "    cap_ident = ident('upgrade-' + cap_id)",
          '    old_fd = os.supports_fd',
          '    os.supports_fd = set()',
          "    results['no_scandir_fd'] = delete_backup(root_fd, root_identity, cap_id, cap_ident)",
          '    os.supports_fd = old_fd',
          '    old_supports = os.supports_dir_fd',
          '    os.supports_dir_fd = set()',
          "    results['no_dir_fd'] = delete_backup(root_fd, root_identity, cap_id, cap_ident)",
          '    os.supports_dir_fd = old_supports',
          "    results['cap_still_intact'] = (backups / ('upgrade-' + cap_id)).exists()",
          'finally:',
          '    if cm is not None:',
          '        cm.__exit__(None, None, None)',
          '    shutil.rmtree(root)',
          'print(json.dumps(results))',
        ].join('\n');
        const results = JSON.parse(runPythonHarness(body, '')) as Record<string, boolean>;
        expect(results).toEqual({
          real: true,
          inner: true,
          symlink_entry: false,
          traversal: false,
          not_uuid: false,
          uppercase: false,
          missing: false,
          real_gone: true,
          inner_gone: true,
          outside_intact: true,
          replaced_target: false,
          replacement_intact: true,
          pinned_flip: false,
          pinned_flip_intact: true,
          parent_swap: true,
          swap_outside_intact: true,
          swap_deleted_original: true,
          no_scandir_fd: false,
          no_dir_fd: false,
          cap_still_intact: true,
        });
      }
    );

    posixDeleteTest(
      'delete_backup removes only the validated inode: a same-name replacement at the handoff is never touched',
      () => {
        const body = [
          'import tempfile, os, json as _j',
          "root = tempfile.mkdtemp(prefix='newcc-delhandoff-')",
          'results = {}',
          'cm = None',
          'try:',
          "    outside = os.path.join(root, 'outside')",
          '    os.mkdir(outside)',
          "    open(os.path.join(outside, 'keep.txt'), 'w').write('keep')",
          "    backups = Path(root) / 'backups'",
          '    backups.mkdir()',
          "    hid = 'abcdef01-2345-4abc-8def-1234567890ab'",
          "    target = backups / ('upgrade-' + hid)",
          '    target.mkdir()',
          "    (target / '.oria-backup.json').write_text(_j.dumps({'formatVersion': 1, 'id': hid, 'createdAt': 1.0, 'schema': 32, 'pinned': False, 'files': {}}))",
          "    (target / 'payload').write_text('x' * 100)",
          "    (target / 'sub').mkdir()",
          "    (target / 'sub' / 'deep.txt').write_text('deep')",
          "    os.symlink(outside, target / 'escape')",
          '    cm = backup_root(backups)',
          '    root_fd, root_identity = cm.__enter__()',
          "    st = os.lstat('upgrade-' + hid, dir_fd=root_fd)",
          '    hid_ident = (st.st_dev, st.st_ino)',
          '    real_loads = _j.loads',
          '    def hooked(payload, **kwargs):',
          '        parsed = real_loads(payload, **kwargs)',
          '        # Inject at the real handoff: right after the metadata check,',
          '        # park the validated snapshot and plant a pinned replacement',
          '        # (different inode) at the same name.',
          "        os.rename(target, backups / 'parked-original')",
          "        repl = backups / ('upgrade-' + hid)",
          '        repl.mkdir()',
          "        (repl / '.oria-backup.json').write_text(_j.dumps({'formatVersion': 1, 'id': hid, 'createdAt': 1.0, 'schema': 32, 'pinned': True, 'files': {}}))",
          "        (repl / 'sentinel.txt').write_text('sentinel')",
          '        return parsed',
          '    _j.loads = hooked',
          "    results['handoff'] = delete_backup(root_fd, root_identity, hid, hid_ident)",
          '    _j.loads = real_loads',
          "    repl = backups / ('upgrade-' + hid)",
          "    results['replacement_intact'] = (repl / 'sentinel.txt').read_text() == 'sentinel'",
          "    results['replacement_pinned'] = _j.loads((repl / '.oria-backup.json').read_text())['pinned'] is True",
          "    results['outside_intact'] = open(os.path.join(outside, 'keep.txt')).read() == 'keep'",
          "    results['validated_contents_gone'] = not (backups / 'parked-original' / 'payload').exists() and not (backups / 'parked-original' / 'sub' / 'deep.txt').exists() and not (backups / 'parked-original' / 'escape').exists()",
          "    results['parked_kept'] = (backups / 'parked-original').exists()",
          'finally:',
          '    if cm is not None:',
          '        cm.__exit__(None, None, None)',
          '    shutil.rmtree(root)',
          'print(json.dumps(results))',
        ].join('\n');
        const results = JSON.parse(runPythonHarness(body, '')) as Record<string, boolean>;
        expect(results).toEqual({
          handoff: false,
          replacement_intact: true,
          replacement_pinned: true,
          outside_intact: true,
          validated_contents_gone: true,
          parked_kept: true,
        });
      }
    );

    posixDeleteTest(
      'delete_backup does not rmdir a same-name empty replacement at the final handoff',
      () => {
        const body = [
          'import tempfile, os, json as _j',
          "root = tempfile.mkdtemp(prefix='newcc-delempty-')",
          'results = {}',
          'cm = None',
          'try:',
          "    backups = Path(root) / 'backups'",
          '    backups.mkdir()',
          "    hid = 'abcdef01-2345-4abc-8def-1234567890ab'",
          "    target = backups / ('upgrade-' + hid)",
          '    target.mkdir()',
          "    (target / '.oria-backup.json').write_text(_j.dumps({'formatVersion': 1, 'id': hid, 'createdAt': 1.0, 'schema': 32, 'pinned': False, 'files': {}}))",
          "    (target / 'payload').write_text('x' * 100)",
          '    cm = backup_root(backups)',
          '    root_fd, root_identity = cm.__enter__()',
          "    st = os.lstat('upgrade-' + hid, dir_fd=root_fd)",
          '    hid_ident = (st.st_dev, st.st_ino)',
          '    real_remove = _remove_tree_fd',
          '    def hooked(fd):',
          '        real_remove(fd)',
          '        # Plant an empty same-name replacement after the validated',
          '        # inode is emptied, before the final rename/rmdir (F-4).',
          "        os.rename(target, backups / 'parked-original')",
          "        (backups / ('upgrade-' + hid)).mkdir()",
          '    # Hook the name in this exec scope.',
          '    globals()["_remove_tree_fd"] = hooked',
          "    results['handoff'] = delete_backup(root_fd, root_identity, hid, hid_ident)",
          '    globals()["_remove_tree_fd"] = real_remove',
          "    repl = backups / ('upgrade-' + hid)",
          "    results['replacement_kept'] = repl.is_dir() and not any(repl.iterdir())",
          "    results['parked_kept'] = (backups / 'parked-original').exists()",
          "    results['parked_emptied'] = not (backups / 'parked-original' / 'payload').exists()",
          "    results['no_trash'] = not any(n.name.startswith('.newcc-deleting-') for n in backups.iterdir())",
          'finally:',
          '    if cm is not None:',
          '        cm.__exit__(None, None, None)',
          '    shutil.rmtree(root)',
          'print(json.dumps(results))',
        ].join('\n');
        const results = JSON.parse(runPythonHarness(body, '')) as Record<string, boolean>;
        expect(results).toEqual({
          handoff: false,
          replacement_kept: true,
          parked_kept: true,
          parked_emptied: true,
          no_trash: true,
        });
      }
    );

    posixDeleteTest(
      'delete_backup succeeds under APFS nlink semantics and still refuses the empty-replacement race',
      () => {
        // macOS/APFS: fstat of the still-open directory fd reports st_nlink == 2
        // both before and after rmdir. The pre-fix success check (nlink == 0)
        // reported real deletes as failures on darwin; success must follow from
        // the name being gone, and the same-name empty-replacement race must
        // still be reported as failure with the replacement left untouched.
        const body = [
          'import tempfile, os, json as _j',
          "root = tempfile.mkdtemp(prefix='newcc-delapfs-')",
          'results = {}',
          'cm = None',
          'try:',
          "    backups = Path(root) / 'backups'",
          '    backups.mkdir()',
          '    def make(name, backup_id):',
          '        d = backups / name',
          '        d.mkdir()',
          "        (d / '.oria-backup.json').write_text(_j.dumps({'formatVersion': 1, 'id': backup_id, 'createdAt': 1.0, 'schema': 32, 'pinned': False, 'files': {}}))",
          "        (d / 'payload').write_text('x' * 100)",
          '        return d',
          "    hid = 'abcdef01-2345-4abc-8def-1234567890ab'",
          "    target = make('upgrade-' + hid, hid)",
          '    cm = backup_root(backups)',
          '    root_fd, root_identity = cm.__enter__()',
          "    st = os.lstat('upgrade-' + hid, dir_fd=root_fd)",
          '    hid_ident = (st.st_dev, st.st_ino)',
          '# Wrap fstat so snapshot inodes always report nlink == 2 (APFS semantics).',
          '    apfs_ids = {hid_ident}',
          '    real_fstat = os.fstat',
          '    def apfs_fstat(fd):',
          '        info = real_fstat(fd)',
          '        if stat.S_ISDIR(info.st_mode) and (info.st_dev, info.st_ino) in apfs_ids:',
          '            return os.stat_result((info.st_mode, info.st_ino, info.st_dev, 2, info.st_uid, info.st_gid, info.st_size, info.st_atime, info.st_mtime, info.st_ctime))',
          '        return info',
          '    os.fstat = apfs_fstat',
          '    try:',
          "        results['apfs_delete'] = delete_backup(root_fd, root_identity, hid, hid_ident)",
          '    finally:',
          '        os.fstat = real_fstat',
          "    results['apfs_gone'] = not target.exists()",
          '# Same race as the empty-replacement handoff, with APFS nlink semantics',
          '# in force: an emptied original parked under another name plus an empty',
          '# same-name replacement must still fail, replacement untouched.',
          "    hid2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'",
          "    target2 = make('upgrade-' + hid2, hid2)",
          "    st2 = os.lstat('upgrade-' + hid2, dir_fd=root_fd)",
          '    hid2_ident = (st2.st_dev, st2.st_ino)',
          '# Force the collision seen when the deleted directory inode is reused by the marker.',
          '    apfs_ids = {hid2_ident}',
          "    marker = (target2 / '.oria-backup.json').stat()",
          '    apfs_ids.add((marker.st_dev, marker.st_ino))',
          '    real_rmdir = os.rmdir',
          '    old_supported = globals()["pruning_supported"]',
          '    globals()["pruning_supported"] = lambda: True',
          '    def hooked(path, *args, dir_fd=None, **kwargs):',
          "        if path == 'upgrade-' + hid2:",
          "            os.rename(target2, backups / 'parked-original')",
          "            (backups / ('upgrade-' + hid2)).mkdir()",
          '            return None',
          '        return real_rmdir(path, *args, **kwargs) if dir_fd is None else real_rmdir(path, *args, dir_fd=dir_fd, **kwargs)',
          '    os.rmdir = hooked',
          '    os.fstat = apfs_fstat',
          '    try:',
          "        results['apfs_race'] = delete_backup(root_fd, root_identity, hid2, hid2_ident)",
          '    finally:',
          '        os.rmdir = real_rmdir',
          '        os.fstat = real_fstat',
          '        globals()["pruning_supported"] = old_supported',
          "    results['race_replacement_kept'] = (backups / ('upgrade-' + hid2)).is_dir()",
          "    results['race_parked_kept'] = (backups / 'parked-original').exists()",
          "    results['race_parked_emptied'] = not (backups / 'parked-original' / 'payload').exists()",
          'finally:',
          '    if cm is not None:',
          '        cm.__exit__(None, None, None)',
          '    shutil.rmtree(root)',
          'print(json.dumps(results))',
        ].join('\n');
        const results = JSON.parse(runPythonHarness(body, '')) as Record<string, boolean>;
        expect(results).toEqual({
          apfs_delete: true,
          apfs_gone: true,
          apfs_race: false,
          race_replacement_kept: true,
          race_parked_kept: true,
          race_parked_emptied: true,
        });
      }
    );

    posixDeleteTest(
      'delete_backup refuses an outside-parent rename race under normal and APFS nlink semantics',
      () => {
        const body = [
          'import tempfile, os, json as _j',
          "root = tempfile.mkdtemp(prefix='newcc-delout-')",
          'results = {}',
          'cm = None',
          'try:',
          "    backups = Path(root) / 'backups'",
          '    backups.mkdir()',
          "    outside = Path(root) / 'outside-park'",
          '    outside.mkdir()',
          '    def make(name, backup_id):',
          '        d = backups / name',
          '        d.mkdir()',
          "        (d / '.oria-backup.json').write_text(_j.dumps({'formatVersion': 1, 'id': backup_id, 'createdAt': 1.0, 'schema': 32, 'pinned': False, 'files': {}}))",
          "        (d / 'payload').write_text('x' * 100)",
          '        return d',
          "    hid = 'abcdef01-2345-4abc-8def-1234567890ab'",
          "    target = make('upgrade-' + hid, hid)",
          '    cm = backup_root(backups)',
          '    root_fd, root_identity = cm.__enter__()',
          "    st = os.lstat('upgrade-' + hid, dir_fd=root_fd)",
          '    hid_ident = (st.st_dev, st.st_ino)',
          '    old_supported = globals()["pruning_supported"]',
          '    globals()["pruning_supported"] = lambda: True',
          '    real_rmdir = os.rmdir',
          '    def hooked(path, *args, dir_fd=None, **kwargs):',
          "        if path == 'upgrade-' + hid:",
          "            os.rename(target, outside / 'parked-original')",
          "            (backups / ('upgrade-' + hid)).mkdir()",
          '        return real_rmdir(path, *args, **kwargs) if dir_fd is None else real_rmdir(path, *args, dir_fd=dir_fd, **kwargs)',
          '    os.rmdir = hooked',
          '    try:',
          "        results['outside_race'] = delete_backup(root_fd, root_identity, hid, hid_ident)",
          '    finally:',
          '        os.rmdir = real_rmdir',
          '        globals()["pruning_supported"] = old_supported',
          "    results['outside_parked'] = (outside / 'parked-original').exists()",
          "    results['outside_emptied'] = not (outside / 'parked-original' / 'payload').exists()",
          "    results['outside_name_gone'] = not (backups / ('upgrade-' + hid)).exists()",
          "    hid2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'",
          "    outside2 = Path(root) / 'outside-park-apfs'",
          '    outside2.mkdir()',
          "    target2 = make('upgrade-' + hid2, hid2)",
          "    st2 = os.lstat('upgrade-' + hid2, dir_fd=root_fd)",
          '    hid2_ident = (st2.st_dev, st2.st_ino)',
          '    real_fstat = os.fstat',
          '    def apfs_fstat(fd):',
          '        info = real_fstat(fd)',
          '        if (info.st_dev, info.st_ino) == hid2_ident:',
          '            return os.stat_result((info.st_mode, info.st_ino, info.st_dev, 2, info.st_uid, info.st_gid, info.st_size, info.st_atime, info.st_mtime, info.st_ctime))',
          '        return info',
          '    def hooked2(path, *args, dir_fd=None, **kwargs):',
          "        if path == 'upgrade-' + hid2:",
          "            os.rename(target2, outside2 / 'parked-original')",
          "            (backups / ('upgrade-' + hid2)).mkdir()",
          '        return real_rmdir(path, *args, **kwargs) if dir_fd is None else real_rmdir(path, *args, dir_fd=dir_fd, **kwargs)',
          '    globals()["pruning_supported"] = lambda: True',
          '    os.rmdir = hooked2',
          '    os.fstat = apfs_fstat',
          '    try:',
          "        results['apfs_outside_race'] = delete_backup(root_fd, root_identity, hid2, hid2_ident)",
          '    finally:',
          '        os.rmdir = real_rmdir',
          '        os.fstat = real_fstat',
          '        globals()["pruning_supported"] = old_supported',
          "    results['apfs_outside_parked'] = (outside2 / 'parked-original').exists()",
          "    results['apfs_outside_emptied'] = not (outside2 / 'parked-original' / 'payload').exists()",
          'finally:',
          '    if cm is not None:',
          '        cm.__exit__(None, None, None)',
          '    shutil.rmtree(root)',
          'print(json.dumps(results))',
        ].join('\n');
        const results = JSON.parse(runPythonHarness(body, '')) as Record<string, boolean>;
        expect(results).toEqual({
          outside_race: false,
          outside_parked: true,
          outside_emptied: true,
          outside_name_gone: true,
          apfs_outside_race: false,
          apfs_outside_parked: true,
          apfs_outside_emptied: true,
        });
      }
    );

    it('metadata_bytes_bound provably covers the generated .oria-backup.json', () => {
      const body = [
        "names = ['config.yaml', 'state.db', 'dir/' + 'x' * 30 + '.txt', 'emoji-\\U0001F600.bin', 'quote-\"q\".txt']",
        "rec = {'protocol': 1, 'commit': 'c' * 40, 'version': '1.2.3', 'appVersion': '1.0.0', 'schema': 32, 'ftsStorageVersion': 3}",
        "meta = {'formatVersion': 1, 'id': 'abcdef01-2345-4abc-8def-1234567890ab', 'createdAt': 1763132000.1234567, 'schema': 32, 'identity': rec, 'pinned': False, 'files': {n: 'f' * 64 for n in names}}",
        'actual = len(json.dumps(meta))',
        'bound = metadata_bytes_bound(rec, names)',
        "print(json.dumps({'actual': actual, 'bound': bound, 'covers': bound >= actual, 'slack': bound - actual}))",
      ].join('\n');
      const out = JSON.parse(runPythonHarness(body, '')) as {
        actual: number;
        bound: number;
        covers: boolean;
        slack: number;
      };
      expect(out.covers).toBe(true);
      expect(out.slack).toBeGreaterThanOrEqual(0);
      expect(out.slack).toBeLessThan(4096);
    });
  }
);

describe('backup cap: end-to-end through the Python runtime', () => {
  const caps = { allowSmallBackupCapForTests: true };
  const ids = {
    s1: '11111111-1111-4111-8111-111111111111',
    s2: '22222222-2222-4222-8222-222222222222',
    s3: '33333333-3333-4333-8333-333333333333',
    s4: '44444444-4444-4444-8444-444444444444',
    s5: '55555555-5555-4555-8555-555555555555',
  };

  it('validates the cap strictly in TS; small caps need the explicit test option', async () => {
    const { instance, options } = await fixture();
    await mkdir(instance.backupDir, { recursive: true });
    await expect(
      prepareOriaCoreUpgrade(instance, { ...options, backupCapBytes: 1024 }, identity)
    ).rejects.toMatchObject({ code: 'SIZE_LIMIT' });
    await expect(
      prepareOriaCoreUpgrade(instance, { ...options, backupCapBytes: 1.5 }, identity)
    ).rejects.toMatchObject({ code: 'SIZE_LIMIT' });
    await expect(
      prepareOriaCoreUpgrade(instance, { ...options, backupCapBytes: -1 }, identity)
    ).rejects.toMatchObject({ code: 'SIZE_LIMIT' });
    // Nothing was touched: the guard runs before the worker is spawned.
    expect(await listBackupIds(instance.backupDir)).toEqual([]);
  });

  it.skipIf(!hostRuntimeAvailable)(
    'prunes oldest-first up to the cap: earliest and newest kept, pinned never deleted',
    async () => {
      const { instance, options } = await fixture();
      await writeFile(path.join(instance.home, 'config.yaml'), 'model: test');
      const s1 = await fakeSnapshot(instance, ids.s1, 10_000, false, 1000);
      await fakeSnapshot(instance, ids.s2, 20_000, false, 1000);
      const s3 = await fakeSnapshot(instance, ids.s3, 30_000, true, 1000);
      await fakeSnapshot(instance, ids.s4, 40_000, false, 1000);
      await fakeSnapshot(instance, ids.s5, 50_000, false, 1000);
      // Count retention (runs first) deletes s2 and s4; the cap can then only
      // reach s5 (non-pinned, not newest after the new backup, not the baseline).
      const cap =
        (await dirBytes(s1)) +
        (await dirBytes(s3)) +
        (await dirBytes(instance.home)) +
        metadataBound(homeManifestNames) +
        300;
      const report = await prepareOriaCoreUpgrade(
        instance,
        { ...options, ...caps, backupCapBytes: cap },
        identity
      );
      const remaining = await listBackupIds(instance.backupDir);
      expect(remaining).toContain('upgrade-' + ids.s1); // earliest baseline
      expect(remaining).toContain('upgrade-' + ids.s3); // pinned
      expect(remaining).not.toContain('upgrade-' + ids.s2); // count retention
      expect(remaining).not.toContain('upgrade-' + ids.s4); // count retention
      expect(remaining).not.toContain('upgrade-' + ids.s5); // oldest cap candidate
      expect(report.backups.map((b) => b.id).sort()).toEqual(
        [ids.s1, ids.s3, report.backups.find((b) => ![ids.s1, ids.s3].includes(b.id))!.id].sort()
      );
      expect(report.capBytes).toBe(cap);
      expect(report.backupBytes).toBeGreaterThan(0);
      // The new backup is among the survivors.
      expect(remaining).toHaveLength(3);
    },
    30_000
  );

  it.skipIf(process.platform !== 'win32' || !hostRuntimeAvailable)(
    'retains an entire Windows prune candidate containing a junction',
    async () => {
      const { instance, options } = await fixture();
      await writeFile(path.join(instance.home, 'config.yaml'), 'model: test');
      await fakeSnapshot(instance, ids.s1, 10_000, false, 1000);
      const candidate = await fakeSnapshot(instance, ids.s2, 20_000, false, 1000);
      await fakeSnapshot(instance, ids.s3, 30_000, false, 1000);
      const separate = path.join(instance.userDataPath, 'unrelated');
      await mkdir(separate);
      await writeFile(path.join(separate, 'sentinel'), 'outside snapshot');
      await symlink(separate, path.join(candidate, 'redirected'), 'junction');
      const before = await readdir(candidate);
      const report = await prepareOriaCoreUpgrade(instance, options, identity);
      expect(report.backups.map(({ id }) => id)).toContain(ids.s2);
      expect(await readdir(candidate)).toEqual(before);
      expect(await readFile(path.join(separate, 'sentinel'), 'utf8')).toBe('outside snapshot');
    },
    30_000
  );

  it.skipIf(!hostRuntimeAvailable)(
    'dry-run plan equals what activation later deletes',
    async () => {
      const { instance, options } = await fixture();
      await writeFile(path.join(instance.home, 'config.yaml'), 'model: test');
      const s1 = await fakeSnapshot(instance, ids.s1, 10_000, false, 1000);
      await fakeSnapshot(instance, ids.s2, 20_000, false, 1000);
      const s3 = await fakeSnapshot(instance, ids.s3, 30_000, true, 1000);
      await fakeSnapshot(instance, ids.s4, 40_000, false, 1000);
      await fakeSnapshot(instance, ids.s5, 50_000, false, 1000);
      const cap =
        (await dirBytes(s1)) +
        (await dirBytes(s3)) +
        (await dirBytes(instance.home)) +
        metadataBound(homeManifestNames) +
        300;
      const dry = await prepareOriaCoreUpgrade(
        instance,
        { ...options, ...caps, backupCapBytes: cap, planOnly: true },
        identity
      );
      expect(dry.deletionPlan).toEqual([ids.s2, ids.s4, ids.s5]); // oldest first
      // planOnly must not mutate anything.
      expect(await listBackupIds(instance.backupDir)).toEqual(
        [
          'upgrade-' + ids.s1,
          'upgrade-' + ids.s2,
          'upgrade-' + ids.s3,
          'upgrade-' + ids.s4,
          'upgrade-' + ids.s5,
        ].sort()
      );
      expect(await readFile(path.join(instance.home, 'config.yaml'), 'utf8')).toBe('model: test');
      const before = new Set(await listBackupIds(instance.backupDir));
      await prepareOriaCoreUpgrade(
        instance,
        { ...options, ...caps, backupCapBytes: cap },
        identity
      );
      const after = new Set(await listBackupIds(instance.backupDir));
      const deleted = [...before].filter((name) => !after.has(name));
      expect(deleted.sort()).toEqual((dry.deletionPlan ?? []).map((id) => 'upgrade-' + id).sort());
    },
    60_000
  );

  it.skipIf(!hostRuntimeAvailable)(
    'refuses when protected items plus incoming exceed the cap, modifying nothing',
    async () => {
      const { instance, options } = await fixture();
      await writeFile(path.join(instance.home, 'config.yaml'), 'model: test');
      await fakeSnapshot(instance, ids.s1, 10_000, false, 1000);
      await fakeSnapshot(instance, ids.s2, 20_000, true, 1000); // pinned: protected
      await fakeSnapshot(instance, ids.s3, 30_000, false, 1000);
      const before = (await listBackupIds(instance.backupDir)).join(',');
      const homeBefore = await readFile(path.join(instance.home, 'config.yaml'), 'utf8');
      await expect(
        prepareOriaCoreUpgrade(instance, { ...options, ...caps, backupCapBytes: 100 }, identity)
      ).rejects.toMatchObject({ code: 'INSUFFICIENT_SPACE' });
      // Nothing modified: same home, same backups, no new snapshot, no stray dirs.
      expect((await listBackupIds(instance.backupDir)).join(',')).toBe(before);
      expect(await readFile(path.join(instance.home, 'config.yaml'), 'utf8')).toBe(homeBefore);
      expect(await readdir(instance.home)).toEqual(['config.yaml']);
      // The refusal message names the 20 GiB cap and states nothing was modified.
      const error = await prepareOriaCoreUpgrade(
        instance,
        { ...options, ...caps, backupCapBytes: 100 },
        identity
      ).catch((e: Error & { code?: string; message: string }) => e);
      expect((error as { message: string }).message).toContain('20 GiB');
      expect((error as { message: string }).message).toContain('未修改');
    },
    60_000
  );

  it.skipIf(!hostRuntimeAvailable)(
    'INSUFFICIENT_SPACE does not create oria-core-backups when it was absent',
    async () => {
      const { instance, options } = await fixture();
      await writeFile(path.join(instance.home, 'config.yaml'), 'model: test');
      await expect(
        access(instance.backupDir).then(
          () => true,
          () => false
        )
      ).resolves.toBe(false);
      await expect(
        prepareOriaCoreUpgrade(instance, { ...options, ...caps, backupCapBytes: 1 }, identity)
      ).rejects.toMatchObject({ code: 'INSUFFICIENT_SPACE' });
      await expect(
        access(instance.backupDir).then(
          () => true,
          () => false
        )
      ).resolves.toBe(false);
      // The TypeScript maintenance lock may create oria-core-control/ for the lock
      // file; oria-core-backups/ must stay absent. Home is untouched.
      expect(await readFile(path.join(instance.home, 'config.yaml'), 'utf8')).toBe('model: test');
    },
    30_000
  );

  it.skipIf(!hostRuntimeAvailable)(
    'never deletes stage-2/non-upgrade entries or anything outside oria-core-backups',
    async () => {
      const { instance, options } = await fixture();
      await writeFile(path.join(instance.home, 'config.yaml'), 'model: test');
      const s1 = await fakeSnapshot(instance, ids.s1, 10_000, false, 1000);
      await fakeSnapshot(instance, ids.s2, 20_000, false, 1000);
      await fakeSnapshot(instance, ids.s3, 30_000, false, 1000);
      // Stage-2 style backup inside oria-core-backups/ and sentinels next to it.
      const stage2 = path.join(instance.backupDir, 'import-backup-sentinel');
      await mkdir(stage2, { recursive: true });
      await writeFile(path.join(stage2, 'data'), 'stage2');
      const keeper = path.join(instance.userDataPath, 'keeper.txt');
      await writeFile(keeper, 'keep me');
      const keeperDir = path.join(instance.userDataPath, 'keeper-dir');
      await mkdir(keeperDir, { recursive: true });
      await writeFile(path.join(keeperDir, 'keep'), 'keep');
      const cap =
        (await dirBytes(s1)) +
        (await dirBytes(instance.home)) +
        metadataBound(homeManifestNames) +
        300;
      await prepareOriaCoreUpgrade(
        instance,
        { ...options, ...caps, backupCapBytes: cap },
        identity
      );
      expect(await readFile(path.join(stage2, 'data'), 'utf8')).toBe('stage2');
      expect(await readFile(keeper, 'utf8')).toBe('keep me');
      expect(await readFile(path.join(keeperDir, 'keep'), 'utf8')).toBe('keep');
    },
    30_000
  );

  it.skipIf(!hostRuntimeAvailable)(
    'rejects a symlink entry named upgrade-<uuid> without following or deleting through it',
    async () => {
      const { instance, options } = await fixture();
      await writeFile(path.join(instance.home, 'config.yaml'), 'model: test');
      const outside = path.join(os.tmpdir(), 'newcc-outside-' + randomUUID());
      await mkdir(outside, { recursive: true });
      const target = path.join(outside, 'target.txt');
      await writeFile(target, 'outside data');
      try {
        await mkdir(instance.backupDir, { recursive: true });
        await symlink(outside, path.join(instance.backupDir, 'upgrade-' + randomUUID()));
        await expect(
          prepareOriaCoreUpgrade(instance, { ...options, ...caps, backupCapBytes: 100 }, identity)
        ).rejects.toMatchObject({ code: 'UNSAFE_PATH' });
        expect(await readFile(target, 'utf8')).toBe('outside data');
      } finally {
        await rm(outside, { recursive: true, force: true });
      }
    },
    30_000
  );

  it.skipIf(!hostRuntimeAvailable)(
    'deleting a snapshot with a symlink inside never deletes the outside target',
    async () => {
      const { instance, options } = await fixture();
      await writeFile(path.join(instance.home, 'config.yaml'), 'model: test');
      const s1 = await fakeSnapshot(instance, ids.s1, 10_000, false, 1000);
      const s2 = await fakeSnapshot(instance, ids.s2, 20_000, false, 1000);
      await fakeSnapshot(instance, ids.s3, 30_000, false, 1000);
      const outside = path.join(os.tmpdir(), 'newcc-outside-' + randomUUID());
      await mkdir(outside, { recursive: true });
      const target = path.join(outside, 'target.txt');
      await writeFile(target, 'outside data');
      try {
        await symlink(outside, path.join(s2, 'escape'));
        const cap =
          (await dirBytes(s1)) +
          (await dirBytes(instance.home)) +
          metadataBound(homeManifestNames) +
          300;
        await prepareOriaCoreUpgrade(
          instance,
          { ...options, ...caps, backupCapBytes: cap },
          identity
        );
        // Windows rejects the complete candidate; POSIX unlinks the symlink itself.
        const remaining = await readdir(instance.backupDir);
        if (process.platform === 'win32') {
          expect(remaining).toContain('upgrade-' + ids.s2);
          expect((await lstat(path.join(s2, 'escape'))).isSymbolicLink()).toBe(true);
          expect(await readFile(path.join(s2, '.oria-backup.json'), 'utf8')).toContain(ids.s2);
        } else {
          expect(remaining).not.toContain('upgrade-' + ids.s2);
        }
        expect(await readFile(target, 'utf8')).toBe('outside data');
      } finally {
        await rm(outside, { recursive: true, force: true });
      }
    },
    30_000
  );

  it.skipIf(!hostRuntimeAvailable)(
    'rejects non-canonical restore ids without deleting anything',
    async () => {
      const { instance, options } = await fixture();
      await writeFile(path.join(instance.home, 'config.yaml'), 'model: test');
      await fakeSnapshot(instance, ids.s1, 10_000, false, 1000);
      await expect(
        prepareOriaCoreUpgrade(instance, options, identity, '../../evil')
      ).rejects.toMatchObject({ code: 'UNSAFE_PATH' });
      // Canonical check runs before lookup: hex letters uppercased are non-canonical.
      await expect(
        prepareOriaCoreUpgrade(instance, options, identity, 'ABCDEF01-2345-4ABC-8DEF-1234567890AB')
      ).rejects.toMatchObject({ code: 'UNSAFE_PATH' });
      expect(await listBackupIds(instance.backupDir)).toEqual(['upgrade-' + ids.s1]);
      expect(await readFile(path.join(instance.home, 'config.yaml'), 'utf8')).toBe('model: test');
    },
    60_000
  );

  it.skipIf(!hostRuntimeAvailable)(
    'tight cap boundary: the incoming bound covers generated metadata',
    async () => {
      const setup = async () => {
        const { instance, options } = await fixture();
        await writeFile(path.join(instance.home, 'config.yaml'), 'model: test');
        const s1 = await fakeSnapshot(instance, ids.s1, 10_000, false, 1000);
        return { instance, options, s1 };
      };
      // Exact fit at protected + incoming succeeds...
      const exact = await setup();
      const cap =
        (await dirBytes(exact.s1)) +
        (await dirBytes(exact.instance.home)) +
        metadataBound(homeManifestNames);
      const report = await prepareOriaCoreUpgrade(
        exact.instance,
        { ...exact.options, ...caps, backupCapBytes: cap },
        identity
      );
      expect(report.backups).toHaveLength(2); // baseline + new backup
      // ...one byte less refuses: the boundary is exact.
      const tight = await setup();
      await expect(
        prepareOriaCoreUpgrade(
          tight.instance,
          { ...tight.options, ...caps, backupCapBytes: cap - 1 },
          identity
        )
      ).rejects.toMatchObject({ code: 'INSUFFICIENT_SPACE' });
    },
    60_000
  );

  it.skipIf(!hostRuntimeAvailable)(
    'planOnly shares the real run decisions: no-op plans nothing, infeasible refuses',
    async () => {
      const { instance, options } = await fixture();
      await writeFile(path.join(instance.home, 'config.yaml'), 'model: test');
      await prepareOriaCoreUpgrade(instance, options, identity); // writes the compatibility record
      await fakeSnapshot(instance, ids.s1, 10_000, false, 1000);
      await fakeSnapshot(instance, ids.s2, 20_000, false, 1000);
      const before = await listBackupIds(instance.backupDir);
      const dry = await prepareOriaCoreUpgrade(instance, { ...options, planOnly: true }, identity);
      expect(dry.deletionPlan).toEqual([]); // the ordinary no-op run deletes nothing either
      await prepareOriaCoreUpgrade(instance, options, identity);
      expect(await listBackupIds(instance.backupDir)).toEqual(before);
      // An infeasible planOnly raises the same refusal as the ordinary run.
      const tiny = await fixture();
      await writeFile(path.join(tiny.instance.home, 'config.yaml'), 'xx');
      await expect(
        prepareOriaCoreUpgrade(
          tiny.instance,
          { ...tiny.options, ...caps, backupCapBytes: 1, planOnly: true },
          identity
        )
      ).rejects.toMatchObject({ code: 'INSUFFICIENT_SPACE' });
    },
    60_000
  );

  it.skipIf(!hostRuntimeAvailable)(
    'planOnly never rewrites the compatibility record on an app-shell-only no-op',
    async () => {
      const { instance, options } = await fixture();
      await writeFile(path.join(instance.home, 'config.yaml'), 'model: test');
      await prepareOriaCoreUpgrade(instance, options, identity); // writes the record
      const recordPath = path.join(instance.home, '.oria-compatibility.json');
      const before = await readFile(recordPath);
      const dry = await prepareOriaCoreUpgrade(
        instance,
        { ...options, planOnly: true },
        { ...identity, appVersion: 'new-shell' }
      );
      expect(dry.deletionPlan).toEqual([]);
      expect(await readFile(recordPath)).toEqual(before); // marker bytes unchanged
      // An ordinary run may still record the app-shell change.
      await prepareOriaCoreUpgrade(instance, options, { ...identity, appVersion: 'new-shell' });
      expect(await readFile(recordPath, 'utf8')).toContain('new-shell');
    },
    60_000
  );

  it.skipIf(!hostRuntimeAvailable)(
    'non-canonical ids are fixed bytes: never planned, never deleted, kept in the report',
    async () => {
      const { instance, options } = await fixture();
      await writeFile(path.join(instance.home, 'config.yaml'), 'model: test');
      const s1 = await fakeSnapshot(instance, ids.s1, 10_000, false, 1000);
      const invalid = await fakeSnapshot(instance, 'not-a-uuid', 20_000, false, 100);
      await fakeSnapshot(instance, ids.s3, 30_000, false, 1000);
      const cap =
        (await dirBytes(s1)) +
        (await dirBytes(invalid)) +
        (await dirBytes(instance.home)) +
        metadataBound(homeManifestNames) +
        300;
      const dry = await prepareOriaCoreUpgrade(
        instance,
        { ...options, ...caps, backupCapBytes: cap, planOnly: true },
        identity
      );
      expect(dry.deletionPlan).toEqual([ids.s3]); // the invalid id is never a candidate
      const report = await prepareOriaCoreUpgrade(
        instance,
        { ...options, ...caps, backupCapBytes: cap },
        identity
      );
      expect(await listBackupIds(instance.backupDir)).toContain('upgrade-not-a-uuid');
      expect(report.backups.map((b) => b.id)).toContain('not-a-uuid');
      expect(report.backups.map((b) => b.id)).toContain(ids.s1);
      expect(report.backups.map((b) => b.id)).not.toContain(ids.s3);
    },
    60_000
  );
});

// ---- backup metadata scope (Mac follow-up) ---------------------------------

describe.skipIf(!hostRuntimeAvailable)(
  'backup metadata scope: .oria-backup.json lives only under oria-core-backups',
  () => {
    it('writes only the compatibility record into the active home; a stale residual heals on the next real upgrade', async () => {
      const { instance, options } = await fixture();
      await writeFile(path.join(instance.home, 'config.yaml'), 'model: test');
      const first = await prepareOriaCoreUpgrade(instance, options, identity);
      expect(first.backups).toHaveLength(1);
      const homeNames = await readdir(instance.home);
      expect(homeNames).not.toContain('.oria-backup.json');
      expect(homeNames).toContain('.oria-compatibility.json');
      expect(
        JSON.parse(await readFile(path.join(instance.home, '.oria-compatibility.json'), 'utf8'))
      ).toMatchObject({ ...identity, schema: 32, protocol: 1 });
      // A residual left behind by an older version is ignored and kept by no-op runs...
      await writeFile(
        path.join(instance.home, '.newcc-backup.json'),
        JSON.stringify({ pinned: false })
      );
      expect((await prepareOriaCoreUpgrade(instance, options, identity)).backups).toHaveLength(1);
      expect(await readdir(instance.home)).toContain('.newcc-backup.json');
      // ...and disappears on the next real upgrade: the fresh activation never carries it.
      const second = await prepareOriaCoreUpgrade(instance, options, {
        version: 'next',
        commit: 'next',
        appVersion: 'next',
      });
      expect(second.backups).toHaveLength(2);
      const healed = await readdir(instance.home);
      expect(healed).not.toContain('.oria-backup.json');
      expect(healed).not.toContain('.newcc-backup.json');
      expect(healed).toContain('.oria-compatibility.json');
      expect(
        JSON.parse(await readFile(path.join(instance.home, '.oria-compatibility.json'), 'utf8'))
      ).toMatchObject({ version: 'next', commit: 'next', appVersion: 'next' });
    }, 60_000);

    it('keeps the generated .oria-backup.json inside the snapshot only, with a manifest that excludes itself', async () => {
      const { instance, options } = await fixture();
      await writeFile(path.join(instance.home, 'config.yaml'), 'model: test');
      // A stale home residual must not survive into the snapshot's metadata.
      await writeFile(
        path.join(instance.home, '.oria-backup.json'),
        JSON.stringify({ pinned: false, id: 'stale' })
      );
      const report = await prepareOriaCoreUpgrade(instance, options, identity);
      const backup = path.join(instance.backupDir, 'upgrade-' + report.backups[0].id);
      expect(await readdir(backup)).toContain('.oria-backup.json');
      const metadata = JSON.parse(await readFile(path.join(backup, '.oria-backup.json'), 'utf8'));
      expect(metadata.id).toBe(report.backups[0].id);
      expect(Object.keys(metadata.files)).not.toContain('.oria-backup.json');
    }, 30_000);

    it('restores an independent home carrying .oria-recovery.json but never backup metadata', async () => {
      const { instance, options } = await fixture();
      await writeFile(path.join(instance.home, 'config.yaml'), 'model: test');
      const report = await prepareOriaCoreUpgrade(instance, options, identity);
      const restored = await prepareOriaCoreUpgrade(
        instance,
        options,
        identity,
        report.backups[0].id
      );
      expect(restored.recoveredName).toMatch(/^oria-core-recovered-/);
      const recovered = path.join(instance.userDataPath, restored.recoveredName!);
      const names = await readdir(recovered);
      expect(names).not.toContain('.oria-backup.json');
      expect(names).toContain('.oria-recovery.json');
      expect(
        JSON.parse(await readFile(path.join(recovered, '.oria-recovery.json'), 'utf8'))
      ).toMatchObject({ backupId: report.backups[0].id });
    }, 60_000);
  }
);

// ---- post-upgrade content invariant ----------------------------------------

/** Relative file paths under `root`, sorted, using '/' separators. */
async function walkFiles(root: string, prefix = ''): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(path.join(root, prefix), { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...(await walkFiles(root, rel)));
    else out.push(rel);
  }
  return out.sort();
}

/** Logical DB content via host-Python sqlite3 iterdump (unfiltered, incl. sqlite_sequence). */
function logicalDbDump(dbPath: string): string {
  const result = spawnSync(
    paths.pythonExecutable,
    [
      '-I',
      '-B',
      '-c',
      'import sqlite3, sys\n' +
        'conn = sqlite3.connect(sys.argv[1])\n' +
        'try:\n' +
        '    sys.stdout.write("\\n".join(conn.iterdump()))\n' +
        'finally:\n' +
        '    conn.close()',
      dbPath,
    ],
    { encoding: 'utf8' }
  );
  expect(result.stderr).toBe('');
  expect(result.status).toBe(0);
  return result.stdout;
}

/**
 * A real upgrade (identity change) relaxes the byte guarantee to "content
 * unchanged" (docs/oria-core/oria-core-instance-upgrade.md): state.db SQLite header
 * counters may change and the `upgrade_copy` exclusions are deleted, while
 * ordinary files — including logs/runtime-forensics.jsonl — must stay
 * byte-identical and .oria-compatibility.json moves to the new identity.
 * Refusal/no-op paths keep the stronger byte guarantee — the byte assertions
 * in the cases above cover those, not this one.
 */
describe.skipIf(!hostRuntimeAvailable)(
  'post-upgrade active home invariant: content unchanged, not bytes',
  () => {
    it('keeps ordinary files byte-identical, deletes exclusions and preserves state.db rows', async () => {
      const { instance, options } = await fixture();
      // A realistic home: a real Hermes DB (sessions + messages), config,
      // memories, and every upgrade_copy exclusion we expect to be deleted.
      const createDb = [
        'import os, sys',
        'sys.path.insert(0, sys.argv[1])',
        "os.environ['HERMES_HOME'] = sys.argv[3]",
        'from pathlib import Path',
        'from oria_core_state import SessionDB',
        'db = SessionDB(Path(sys.argv[2]))',
        "db.import_sessions([{'id': 'session-1', 'source': 'cli', 'started_at': 1,",
        "                    'messages': [{'role': 'user', 'content': 'content-unchanged', 'timestamp': 2}]},",
        "                   {'id': 'session-2', 'source': 'cli', 'started_at': 3,",
        "                    'messages': [{'role': 'assistant', 'content': 'reply', 'timestamp': 4}]}])",
        'db.close()',
      ].join('\n');
      const created = spawnSync(
        paths.pythonExecutable,
        [
          '-I',
          '-B',
          '-c',
          createDb,
          paths.sourceRoot,
          path.join(instance.home, 'state.db'),
          options.environment.HOME!,
        ],
        { env: options.environment, encoding: 'utf8' }
      );
      expect(created.status, created.stderr).toBe(0);
      await writeFile(path.join(instance.home, 'config.yaml'), 'model: content-unchanged');
      await mkdir(path.join(instance.home, 'memories'), { recursive: true });
      await writeFile(path.join(instance.home, 'memories', 'note.md'), 'memory body');
      await mkdir(path.join(instance.home, 'cache'), { recursive: true });
      await writeFile(path.join(instance.home, 'cache', 'schema_columns.json'), '{"columns":[]}');
      await mkdir(path.join(instance.home, 'logs'), { recursive: true });
      await writeFile(path.join(instance.home, 'logs', 'x.log'), 'log line');
      await writeFile(path.join(instance.home, 'logs', 'runtime-forensics.jsonl'), '{"crash":1}\n');
      await writeFile(path.join(instance.home, 'gateway_state.json'), '{"pid":0}');

      // The first upgrade only establishes the compatibility record — and it
      // already strips the exclusions, so recreate them before capturing the
      // "before" state that the identity-change upgrade is measured against.
      // Recreate the forensics file too: it must survive the real upgrade.
      const first = await prepareOriaCoreUpgrade(instance, options, identity);
      expect(first.backups).toHaveLength(1);
      await mkdir(path.join(instance.home, 'cache'), { recursive: true });
      await writeFile(path.join(instance.home, 'cache', 'schema_columns.json'), '{"columns":[]}');
      await mkdir(path.join(instance.home, 'logs'), { recursive: true });
      await writeFile(path.join(instance.home, 'logs', 'x.log'), 'log line');
      await writeFile(path.join(instance.home, 'logs', 'runtime-forensics.jsonl'), '{"crash":1}\n');
      await writeFile(path.join(instance.home, 'gateway_state.json'), '{"pid":0}');
      // upgrade_copy's top-level exclusions: everything under cache/, logs/
      // except runtime-forensics.jsonl, the gateway runtime files, and the DB
      // sidecars (merged into state.db).
      const excluded = (rel: string) =>
        rel.startsWith('cache/') ||
        (rel.startsWith('logs/') && rel !== 'logs/runtime-forensics.jsonl') ||
        [
          'gateway.pid',
          'gateway.lock',
          'gateway_state.json',
          'state.db-wal',
          'state.db-shm',
          'state.db-journal',
          '.oria-backup.json',
        ].includes(rel);
      const before = new Map<string, Buffer>(
        await Promise.all(
          (await walkFiles(instance.home)).map(
            async (rel) => [rel, await readFile(path.join(instance.home, rel))] as const
          )
        )
      );
      const beforeDump = logicalDbDump(path.join(instance.home, 'state.db'));
      expect(beforeDump).toContain('content-unchanged');

      // Identity change → a real upgrade (not the app-version-only record update).
      const nextIdentity = { version: 'test-2', commit: 'commit-2', appVersion: '2.0.0' };
      const second = await prepareOriaCoreUpgrade(instance, options, nextIdentity);
      expect(second.backups).toHaveLength(2);

      const after = new Map<string, Buffer>(
        await Promise.all(
          (await walkFiles(instance.home)).map(
            async (rel) => [rel, await readFile(path.join(instance.home, rel))] as const
          )
        )
      );
      // Exclusions are deleted from the new home — expected, not a violation.
      for (const rel of ['cache/schema_columns.json', 'logs/x.log', 'gateway_state.json']) {
        expect(before.has(rel)).toBe(true);
        expect(after.has(rel)).toBe(false);
      }
      // Crash forensics is preserved with 0700/0600 and identical bytes.
      expect(before.get('logs/runtime-forensics.jsonl')?.toString('utf8')).toBe('{"crash":1}\n');
      expect(after.get('logs/runtime-forensics.jsonl')).toEqual(
        before.get('logs/runtime-forensics.jsonl')
      );
      const logs = await lstat(path.join(instance.home, 'logs'));
      const forensics = await lstat(path.join(instance.home, 'logs', 'runtime-forensics.jsonl'));
      expect(logs.isDirectory()).toBe(true);
      expect(forensics.isFile()).toBe(true);
      // The Windows stat mode reflects DOS attributes and does not describe its DACL.
      if (process.platform !== 'win32') {
        expect(logs.mode & 0o777).toBe(0o700);
        expect(forensics.mode & 0o777).toBe(0o600);
      }
      // The same file set otherwise: no other deletions, no strays.
      expect([...after.keys()]).toEqual([...before.keys()].filter((rel) => !excluded(rel)));
      // Ordinary files stay byte-identical. The only files allowed to differ
      // are the compatibility record (by design, moves to the new identity),
      // state.db (see below) and the deleted exclusions.
      for (const [rel, bytes] of before) {
        if (rel === 'state.db' || rel === '.oria-compatibility.json' || excluded(rel)) continue;
        expect(after.get(rel)).toEqual(bytes);
      }
      expect(JSON.parse(after.get('.oria-compatibility.json')!.toString('utf8'))).toMatchObject(
        nextIdentity
      );
      // state.db is content-only: the staged copy goes through SessionDB +
      // wal_checkpoint(TRUNCATE) + journal_mode=DELETE, which may rewrite SQLite
      // header fields (change counter, version-valid-for, and the WAL->rollback
      // read/write format bytes 18/19). Byte inequality is legal and must NOT
      // fail this test — byte equality is deliberately not asserted (do not add
      // it); the full unfiltered logical dump (incl. sqlite_sequence) must match.
      expect(logicalDbDump(path.join(instance.home, 'state.db'))).toBe(beforeDump);
    }, 60_000);
  }
);

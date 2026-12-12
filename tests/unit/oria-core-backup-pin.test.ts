import { spawnSync } from 'node:child_process';
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  prepareOriaCoreUpgrade,
  setOriaCoreBackupPinned,
} from '../../electron/modules/oria-engine/instance-upgrade';
import { OriaCoreInstanceImport } from '../../electron/modules/oria-engine/instance-import';
import { resolveNewCCOriaCoreInstance } from '../../electron/modules/oria-engine/instance';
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
  const root = await mkdtemp(path.join(os.tmpdir(), 'newcc-pin-'));
  roots.push(root);
  const instance = resolveNewCCOriaCoreInstance({ userDataPath: path.join(root, 'userData') });
  await mkdir(instance.home, { recursive: true });
  const environment = { ...process.env, HOME: root, ORIA_CORE_HOME: path.join(root, '.hermes') };
  const options = { paths, environment };
  return { instance, options };
}

const pyHelperDir = path.resolve('electron/modules/oria-engine');

/** Execute the concatenated Python sources with upgrade_main() stripped. */
function runPythonHarness(body: string, input = ''): string {
  const script = [
    'import json, sys',
    'sys.path.insert(0, sys.argv[3])',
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
      paths.sourceRoot,
    ],
    { input, encoding: 'utf8', cwd: process.cwd() }
  );
  expect(result.stderr).toBe('');
  expect(result.status).toBe(0);
  return result.stdout;
}

async function fakeSnapshot(
  instance: { backupDir: string },
  id: string,
  createdAt: number,
  pinned: boolean
): Promise<string> {
  const dir = path.join(instance.backupDir, 'upgrade-' + id);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'payload'), Buffer.alloc(100, 1));
  await writeFile(
    path.join(dir, '.newcc-backup.json'),
    JSON.stringify({
      formatVersion: 1,
      id,
      createdAt,
      schema: 32,
      identity: { protocol: 1 },
      pinned,
      files: { payload: 'x'.repeat(64) },
    })
  );
  return dir;
}

describe.skipIf(!hostRuntimeAvailable)('backup pin (Python level)', () => {
  it('flips only pinned, atomically: manifest untouched, no temp leftovers, bounded report', () => {
    const body = [
      'import tempfile, os, json as _j',
      "root = tempfile.mkdtemp(prefix='newcc-pinswap-')",
      'results = {}',
      'try:',
      "    backups = Path(root) / 'backups'",
      '    backups.mkdir()',
      "    pid = 'abcdef01-2345-4abc-8def-1234567890ab'",
      "    snap = backups / ('upgrade-' + pid)",
      '    snap.mkdir()',
      "    meta = {'formatVersion': 1, 'id': pid, 'createdAt': 1763132000.5, 'schema': 32, 'identity': {'protocol': 1, 'commit': 'c' * 8}, 'pinned': False, 'files': {'payload': 'f' * 64, 'sub/deep.txt': 'd' * 64}}",
      "    (snap / '.newcc-backup.json').write_text(_j.dumps(meta))",
      "    (snap / 'payload').write_text('x' * 100)",
      "    (snap / 'sub').mkdir()",
      "    (snap / 'sub' / 'deep.txt').write_text('deep')",
      "    report = upgrade_pin(backups, {'id': pid, 'pinned': True})",
      "    after = _j.loads((snap / '.newcc-backup.json').read_text())",
      "    results['only_pinned_flipped'] = after == dict(meta, pinned=True)",
      "    results['files_unchanged'] = after['files'] == meta['files']",
      "    results['no_tmp'] = not [n for n in os.listdir(snap) if n.endswith('.tmp')]",
      "    results['no_extra_files'] = sorted(os.listdir(snap)) == ['.newcc-backup.json', 'payload', 'sub']",
      "    entry = report['backups'][0]",
      "    results['report_keys'] = sorted(entry) == ['bytes', 'createdAt', 'id', 'pinned', 'schema']",
      "    results['report_pinned'] = entry['pinned'] is True",
      "    results['report_bytes'] = entry['bytes'] == 100 + len((snap / '.newcc-backup.json').read_bytes()) + len('deep')",
      "    results['report_no_files'] = 'files' not in entry",
      "    upgrade_pin(backups, {'id': pid, 'pinned': False})",
      "    results['unpin_restores'] = _j.loads((snap / '.newcc-backup.json').read_text()) == meta",
      'finally:',
      '    shutil.rmtree(root)',
      'print(json.dumps(results))',
    ].join('\n');
    const results = JSON.parse(runPythonHarness(body)) as Record<string, boolean | number>;
    expect(results).toMatchObject({
      only_pinned_flipped: true,
      files_unchanged: true,
      no_tmp: true,
      no_extra_files: true,
      report_keys: true,
      report_pinned: true,
      report_no_files: true,
      unpin_restores: true,
    });
    expect(results.report_bytes).toBe(true);
  });

  it('rejects malformed ids and requests with explicit HistoryImportError codes', () => {
    const body = [
      'import tempfile, os, json as _j',
      "root = tempfile.mkdtemp(prefix='newcc-pinbad-')",
      'results = {}',
      'try:',
      "    backups = Path(root) / 'backups'",
      '    backups.mkdir()',
      "    pid = 'abcdef01-2345-4abc-8def-1234567890ab'",
      "    snap = backups / ('upgrade-' + pid)",
      '    snap.mkdir()',
      "    (snap / '.newcc-backup.json').write_text(_j.dumps({'formatVersion': 1, 'id': pid, 'createdAt': 1.0, 'schema': 32, 'pinned': False, 'files': {}}))",
      '    def attempt(name, request):',
      '        try:',
      '            upgrade_pin(backups, request)',
      "            results[name] = 'NO_ERROR'",
      '        except HistoryImportError as error:',
      '            results[name] = error.code',
      "    attempt('traversal', {'id': '../evil', 'pinned': True})",
      "    attempt('not_uuid', {'id': 'abc', 'pinned': True})",
      "    attempt('uppercase', {'id': pid.upper(), 'pinned': True})",
      "    attempt('missing', {'id': 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', 'pinned': True})",
      "    attempt('bad_pinned', {'id': pid, 'pinned': 'yes'})",
      "    attempt('bad_request', 'oops')",
      "    attempt('missing_keys', {'id': pid})",
      "    results['still_unpinned'] = _j.loads((snap / '.newcc-backup.json').read_text())['pinned'] is False",
      'finally:',
      '    shutil.rmtree(root)',
      'print(json.dumps(results))',
    ].join('\n');
    const results = JSON.parse(runPythonHarness(body)) as Record<string, string | boolean>;
    expect(results).toEqual({
      traversal: 'UNSAFE_PATH',
      not_uuid: 'UNSAFE_PATH',
      uppercase: 'UNSAFE_PATH',
      missing: 'SOURCE_MISSING',
      bad_pinned: 'INVALID_DATABASE',
      bad_request: 'INVALID_DATABASE',
      missing_keys: 'INVALID_DATABASE',
      still_unpinned: true,
    });
  });

  it('refuses symlinked snapshots and symlinked metadata without following them', () => {
    const body = [
      'import tempfile, os, json as _j',
      "root = tempfile.mkdtemp(prefix='newcc-pinlink-')",
      'results = {}',
      'try:',
      "    outside = os.path.join(root, 'outside')",
      '    os.mkdir(outside)',
      "    open(os.path.join(outside, 'evil.json'), 'w').write(_j.dumps({'formatVersion': 1, 'id': 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', 'createdAt': 1.0, 'schema': 32, 'pinned': False, 'files': {}}))",
      "    open(os.path.join(outside, 'valid.json'), 'w').write(_j.dumps({'formatVersion': 1, 'id': 'abcdef01-2345-4abc-8def-1234567890ab', 'createdAt': 1.0, 'schema': 32, 'pinned': False, 'files': {}}))",
      "    open(os.path.join(outside, 'keep.txt'), 'w').write('keep')",
      "    backups = Path(root) / 'backups'",
      '    backups.mkdir()',
      "    link_id = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'",
      "    os.symlink(outside, backups / ('upgrade-' + link_id))",
      "    meta_id = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'",
      "    snap = backups / ('upgrade-' + meta_id)",
      '    snap.mkdir()',
      "    os.symlink(os.path.join(outside, 'evil.json'), snap / '.newcc-backup.json')",
      "    plain_id = 'abcdef01-2345-4abc-8def-1234567890ab'",
      "    plain = backups / ('upgrade-' + plain_id)",
      '    plain.mkdir()',
      "    os.symlink(os.path.join(outside, 'valid.json'), plain / '.newcc-backup.json')",
      '    def attempt(name, request):',
      '        try:',
      '            upgrade_pin(backups, request)',
      "            results[name] = 'NO_ERROR'",
      '        except HistoryImportError as error:',
      '            results[name] = error.code',
      "    attempt('symlinked_snapshot', {'id': link_id, 'pinned': True})",
      "    attempt('symlinked_metadata', {'id': meta_id, 'pinned': True})",
      "    attempt('symlinked_metadata_valid_dir', {'id': plain_id, 'pinned': True})",
      "    results['outside_intact'] = open(os.path.join(outside, 'keep.txt')).read() == 'keep'",
      "    results['evil_untouched'] = _j.loads(open(os.path.join(outside, 'evil.json')).read())['pinned'] is False",
      "    results['valid_untouched'] = _j.loads(open(os.path.join(outside, 'valid.json')).read())['pinned'] is False",
      'finally:',
      '    shutil.rmtree(root)',
      'print(json.dumps(results))',
    ].join('\n');
    const results = JSON.parse(runPythonHarness(body)) as Record<string, string | boolean>;
    expect(results).toEqual({
      symlinked_snapshot: 'UNSAFE_PATH',
      symlinked_metadata: 'UNSAFE_PATH',
      symlinked_metadata_valid_dir: 'UNSAFE_PATH',
      outside_intact: true,
      evil_untouched: true,
      valid_untouched: true,
    });
  });

  it('rejects corrupted or mismatched metadata with INVALID_DATABASE and changes nothing', () => {
    const body = [
      'import tempfile, os, json as _j',
      "root = tempfile.mkdtemp(prefix='newcc-pinmeta-')",
      'results = {}',
      'try:',
      "    backups = Path(root) / 'backups'",
      '    backups.mkdir()',
      '    def make(name):',
      "        d = backups / ('upgrade-' + name)",
      '        d.mkdir()',
      '        return d',
      "    broken_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'",
      '    broken = make(broken_id)',
      "    (broken / '.newcc-backup.json').write_text('not json')",
      "    wrongver_id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'",
      '    wrongver = make(wrongver_id)',
      "    (wrongver / '.newcc-backup.json').write_text(_j.dumps({'formatVersion': 2, 'id': wrongver_id, 'createdAt': 1.0, 'schema': 32, 'pinned': False, 'files': {}}))",
      "    wrongid_id = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'",
      '    wrongid = make(wrongid_id)',
      "    (wrongid / '.newcc-backup.json').write_text(_j.dumps({'formatVersion': 1, 'id': 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', 'createdAt': 1.0, 'schema': 32, 'pinned': False, 'files': {}}))",
      '    def attempt(name, backup_id):',
      '        try:',
      "            upgrade_pin(backups, {'id': backup_id, 'pinned': True})",
      "            results[name] = 'NO_ERROR'",
      '        except HistoryImportError as error:',
      '            results[name] = error.code',
      "    attempt('broken_json', broken_id)",
      "    attempt('wrong_format_version', wrongver_id)",
      "    attempt('wrong_id', wrongid_id)",
      "    results['broken_unchanged'] = (broken / '.newcc-backup.json').read_text() == 'not json'",
      "    results['wrongver_unpinned'] = _j.loads((wrongver / '.newcc-backup.json').read_text())['pinned'] is False",
      'finally:',
      '    shutil.rmtree(root)',
      'print(json.dumps(results))',
    ].join('\n');
    const results = JSON.parse(runPythonHarness(body)) as Record<string, string | boolean>;
    expect(results).toEqual({
      broken_json: 'INVALID_DATABASE',
      wrong_format_version: 'INVALID_DATABASE',
      wrong_id: 'INVALID_DATABASE',
      broken_unchanged: true,
      wrongver_unpinned: true,
    });
  });

  it('pin runs before any upgrade work: stale journals stay untouched, nothing else is created', () => {
    const body = [
      'import tempfile, os, json as _j',
      "root = tempfile.mkdtemp(prefix='newcc-pinjournal-')",
      'results = {}',
      'try:',
      "    home = Path(root) / 'home'",
      '    home.mkdir()',
      "    control = Path(root) / 'control'",
      '    control.mkdir()',
      "    backups = Path(root) / 'backups'",
      '    backups.mkdir()',
      "    journal = control / 'upgrade-journal.json'",
      '    journal.write_text(\'{"id": "stale"}\')',
      "    pid = 'abcdef01-2345-4abc-8def-1234567890ab'",
      "    snap = backups / ('upgrade-' + pid)",
      '    snap.mkdir()',
      "    (snap / '.newcc-backup.json').write_text(_j.dumps({'formatVersion': 1, 'id': pid, 'createdAt': 1.0, 'schema': 32, 'pinned': False, 'files': {}}))",
      "    report = upgrade_run({'sourceHome': str(home), 'controlDir': str(control), 'backupDir': str(backups), 'pin': {'id': pid, 'pinned': True}})",
      "    results['pinned'] = report['backups'][0]['pinned'] is True",
      '    results[\'journal_untouched\'] = journal.read_text() == \'{"id": "stale"}\'',
      "    results['home_untouched'] = os.listdir(home) == []",
      "    results['only_snapshot'] = sorted(os.listdir(backups)) == ['upgrade-' + pid]",
      "    results['only_snapshot_contents'] = sorted(os.listdir(snap)) == ['.newcc-backup.json']",
      'finally:',
      '    shutil.rmtree(root)',
      'print(json.dumps(results))',
    ].join('\n');
    const results = JSON.parse(runPythonHarness(body)) as Record<string, boolean>;
    expect(results).toEqual({
      pinned: true,
      journal_untouched: true,
      home_untouched: true,
      only_snapshot: true,
      only_snapshot_contents: true,
    });
  });

  it('returns the on-disk pin when dir fsync or a sibling list fails after replace', () => {
    const body = [
      'import tempfile, os, json as _j',
      "root = tempfile.mkdtemp(prefix='newcc-pinf5-')",
      'results = {}',
      'try:',
      "    backups = Path(root) / 'backups'",
      '    backups.mkdir()',
      "    pid = 'abcdef01-2345-4abc-8def-1234567890ab'",
      "    snap = backups / ('upgrade-' + pid)",
      '    snap.mkdir()',
      "    (snap / '.newcc-backup.json').write_text(_j.dumps({'formatVersion': 1, 'id': pid, 'createdAt': 1.0, 'schema': 32, 'pinned': False, 'files': {}}))",
      "    bad = backups / 'upgrade-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'",
      '    bad.mkdir()',
      "    (bad / '.newcc-backup.json').write_text('{not-json')",
      '    real_replace, real_fsync = os.replace, os.fsync',
      "    state = {'replaced': False}",
      '    def replace(*args, **kwargs):',
      '        result = real_replace(*args, **kwargs)',
      "        state['replaced'] = True",
      '        return result',
      '    def fsync(fd):',
      "        if state['replaced']:",
      "            raise OSError('simulated directory fsync failure')",
      '        return real_fsync(fd)',
      '    os.replace, os.fsync = replace, fsync',
      "    report = upgrade_pin(backups, {'id': pid, 'pinned': True})",
      '    os.replace, os.fsync = real_replace, real_fsync',
      "    on_disk = _j.loads((snap / '.newcc-backup.json').read_text())['pinned'] is True",
      "    results['on_disk'] = on_disk",
      "    results['report_pinned'] = any(item['id'] == pid and item['pinned'] is True for item in report['backups'])",
      "    results['no_tmp'] = not [n for n in os.listdir(snap) if n.endswith('.tmp')]",
      'finally:',
      '    shutil.rmtree(root)',
      'print(json.dumps(results))',
    ].join('\n');
    const results = JSON.parse(runPythonHarness(body)) as Record<string, boolean>;
    expect(results).toEqual({ on_disk: true, report_pinned: true, no_tmp: true });
  });

  it('returns the on-disk pin when a sibling metadata document has an invalid shape', () => {
    const body = [
      'import tempfile, os, json as _j',
      "root = tempfile.mkdtemp(prefix='newcc-pinf5shape-')",
      'results = {}',
      'try:',
      "    backups = Path(root) / 'backups'",
      '    backups.mkdir()',
      "    pid = 'abcdef01-2345-4abc-8def-1234567890ab'",
      "    snap = backups / ('upgrade-' + pid)",
      '    snap.mkdir()',
      "    (snap / '.newcc-backup.json').write_text(_j.dumps({'formatVersion': 1, 'id': pid, 'createdAt': 1.0, 'schema': 32, 'pinned': False, 'files': {}}))",
      "    array_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'",
      "    array_snap = backups / ('upgrade-' + array_id)",
      '    array_snap.mkdir()',
      "    (array_snap / '.newcc-backup.json').write_text('[]')",
      "    missing_id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'",
      "    missing_snap = backups / ('upgrade-' + missing_id)",
      '    missing_snap.mkdir()',
      "    (missing_snap / '.newcc-backup.json').write_text(_j.dumps({'formatVersion': 1, 'id': missing_id}))",
      "    report = upgrade_pin(backups, {'id': pid, 'pinned': True})",
      "    results['on_disk'] = _j.loads((snap / '.newcc-backup.json').read_text())['pinned'] is True",
      "    results['report_pinned'] = any(item['id'] == pid and item['pinned'] is True for item in report['backups'])",
      "    results['skipped_malformed'] = all(item['id'] == pid for item in report['backups'])",
      'finally:',
      '    shutil.rmtree(root)',
      'print(json.dumps(results))',
    ].join('\n');
    const results = JSON.parse(runPythonHarness(body)) as Record<string, boolean>;
    expect(results).toEqual({ on_disk: true, report_pinned: true, skipped_malformed: true });
  });

  it('removes the pin temp file when the atomic write fails before replace', () => {
    const body = [
      'import tempfile, os, json as _j',
      "root = tempfile.mkdtemp(prefix='newcc-pinf6-')",
      'results = {}',
      'try:',
      "    backups = Path(root) / 'backups'",
      '    backups.mkdir()',
      "    pid = 'abcdef01-2345-4abc-8def-1234567890ab'",
      "    snap = backups / ('upgrade-' + pid)",
      '    snap.mkdir()',
      "    (snap / '.newcc-backup.json').write_text(_j.dumps({'formatVersion': 1, 'id': pid, 'createdAt': 1.0, 'schema': 32, 'pinned': False, 'files': {}}))",
      '    real_replace = os.replace',
      '    def boom(*args, **kwargs):',
      "        raise OSError('simulated replace failure')",
      '    os.replace = boom',
      '    code = None',
      '    try:',
      "        upgrade_pin(backups, {'id': pid, 'pinned': True})",
      '    except HistoryImportError as error:',
      '        code = error.code',
      '    os.replace = real_replace',
      "    results['code'] = code",
      "    results['still_unpinned'] = _j.loads((snap / '.newcc-backup.json').read_text())['pinned'] is False",
      "    results['no_tmp'] = not [n for n in os.listdir(snap) if n.endswith('.tmp')]",
      'finally:',
      '    shutil.rmtree(root)',
      'print(json.dumps(results))',
    ].join('\n');
    const results = JSON.parse(runPythonHarness(body)) as Record<string, unknown>;
    expect(results).toEqual({ code: 'UNSAFE_PATH', still_unpinned: true, no_tmp: true });
  });

  it('upgrade_json deletes its temp file when the write fails', () => {
    const body = [
      'import tempfile, os, json as _j',
      "root = Path(tempfile.mkdtemp(prefix='newcc-jsonf6-'))",
      'results = {}',
      'try:',
      "    target = root / 'journal.json'",
      '    real_replace = os.replace',
      '    def boom(*args, **kwargs):',
      "        raise OSError('simulated replace failure')",
      '    os.replace = boom',
      '    failed = False',
      '    try:',
      "        upgrade_json(target, {'ok': 1})",
      '    except OSError:',
      '        failed = True',
      '    os.replace = real_replace',
      "    results['failed'] = failed",
      "    results['no_target'] = not target.exists()",
      "    results['no_tmp'] = not [n for n in os.listdir(root) if n.endswith('.tmp')]",
      'finally:',
      '    shutil.rmtree(root)',
      'print(json.dumps(results))',
    ].join('\n');
    const results = JSON.parse(runPythonHarness(body)) as Record<string, boolean>;
    expect(results).toEqual({ failed: true, no_target: true, no_tmp: true });
  });
});

describe.skipIf(!hostRuntimeAvailable)('backup pin (end-to-end through the Python runtime)', () => {
  const id = '12345678-1234-4123-8123-123456789abc';

  it('flips only pinned and reports refreshed bytes; home and journals untouched', async () => {
    const { instance, options } = await fixture();
    const dir = await fakeSnapshot(instance, id, 10_000, false);
    const before = JSON.parse(await readFile(path.join(dir, '.newcc-backup.json'), 'utf8'));
    const report = await setOriaCoreBackupPinned(instance, options, identity, {
      id,
      pinned: true,
    });
    const after = JSON.parse(await readFile(path.join(dir, '.newcc-backup.json'), 'utf8'));
    expect(after).toEqual({ ...before, pinned: true });
    expect(after.files).toEqual(before.files);
    expect(await readdir(dir)).toEqual(['.newcc-backup.json', 'payload']); // no temp leftovers
    const entry = report.backups.find((backup) => backup.id === id)!;
    expect(entry.pinned).toBe(true);
    expect(entry.bytes).toBe(
      (await lstat(path.join(dir, 'payload'))).size +
        (await readFile(path.join(dir, '.newcc-backup.json'))).length
    );
    expect(report.backupBytes).toBeGreaterThan(0);
    // No upgrade work: home untouched, no journal, no new snapshots.
    expect(await readdir(instance.home)).toEqual([]);
    expect(await readdir(instance.controlDir).catch(() => [] as string[])).not.toContain(
      'upgrade-journal.json'
    );
    expect(await readdir(instance.backupDir)).toEqual(['upgrade-' + id]);
  }, 30_000);

  it('never runs concurrently with the maintenance lock: a held lock fails explicitly', async () => {
    const { instance, options } = await fixture();
    await fakeSnapshot(instance, id, 10_000, false);
    const release = await new OriaCoreInstanceImport(instance, options).lock();
    try {
      await expect(
        setOriaCoreBackupPinned(instance, options, identity, { id, pinned: true })
      ).rejects.toMatchObject({ code: 'INSTANCE_BUSY' });
    } finally {
      await release();
    }
    // Explicit failure: still unpinned, nothing changed.
    const after = JSON.parse(
      await readFile(path.join(instance.backupDir, 'upgrade-' + id, '.newcc-backup.json'), 'utf8')
    );
    expect(after.pinned).toBe(false);
    // With the lock released the same pin succeeds.
    const report = await setOriaCoreBackupPinned(instance, options, identity, {
      id,
      pinned: true,
    });
    expect(report.backups[0].pinned).toBe(true);
  }, 30_000);

  it.skipIf(process.platform !== 'win32')(
    'rejects a junction in place of the snapshot',
    async () => {
      const { instance, options } = await fixture();
      const snapshot = await fakeSnapshot(instance, id, 10_000, false);
      const original = path.join(instance.userDataPath, 'separate-fixture');
      await rename(snapshot, original);
      await symlink(original, snapshot, 'junction');
      const metadata = path.join(original, '.newcc-backup.json');
      const contents = await readFile(metadata);
      await expect(
        setOriaCoreBackupPinned(instance, options, identity, { id, pinned: true })
      ).rejects.toMatchObject({ code: 'UNSAFE_PATH' });
      expect(await readFile(metadata)).toEqual(contents);
      expect(await readdir(original)).toEqual(['.newcc-backup.json', 'payload']);
    },
    30_000
  );

  it('missing and non-canonical backup ids fail with explicit codes', async () => {
    const { instance, options } = await fixture();
    await fakeSnapshot(instance, id, 10_000, false);
    await expect(
      setOriaCoreBackupPinned(instance, options, identity, {
        id: '99999999-9999-4999-8999-999999999999',
        pinned: true,
      })
    ).rejects.toMatchObject({ code: 'SOURCE_MISSING' });
    await expect(
      prepareOriaCoreUpgrade(
        instance,
        { ...options, pin: { id: '../../evil', pinned: true } },
        identity
      )
    ).rejects.toMatchObject({ code: 'UNSAFE_PATH' });
    expect(await readdir(instance.backupDir)).toEqual(['upgrade-' + id]);
  }, 30_000);
});

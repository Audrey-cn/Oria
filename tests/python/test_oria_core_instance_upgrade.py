"""Stage 4 offline upgrade transactions against real bundled Hermes SQLite."""
from contextlib import closing
import hashlib
import json
import os
from pathlib import Path
import socket
import sqlite3
import sys
import shutil
import tempfile
import unittest
from unittest.mock import patch
import uuid

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'runtime/oria-engine'))
namespace = {'__name__': 'newcc_upgrade_test'}
exec(compile((ROOT / 'electron/modules/oria-engine/history-import.py').read_text(), '<history>', 'exec'), namespace)
exec(compile((ROOT / 'electron/modules/oria-engine/instance-upgrade.py').read_text().removesuffix('upgrade_main()\n'), '<upgrade>', 'exec'), namespace)
run = namespace['upgrade_run']
HistoryImportError = namespace['HistoryImportError']
upgrade_copy = namespace['upgrade_copy']
delete_backup = namespace['delete_backup']
backup_root = namespace['backup_root']
upgrade_os = namespace['os']


class UpgradeTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='newcc-upgrade-test-')
        self.root = Path(self.temp.name)
        self.home = self.root / 'hermes'
        self.home.mkdir(mode=0o700)
        self.native = self.root / 'native' / '.hermes'
        self.native.mkdir(parents=True)
        (self.native / 'sentinel').write_text('native untouched')
        self.old_env = os.environ.copy()
        os.environ['ORIA_CORE_HOME'] = str(self.home)
        from oria_core_state import SessionDB
        db = SessionDB(self.home / 'state.db')
        db.import_sessions([{'id': 'session', 'source': 'cli', 'started_at': 1,
                             'messages': [{'role': 'user', 'content': 'SECRET', 'timestamp': 2}]}])
        db.close()
        (self.home / 'config.yaml').write_text('model: preserved')
        self.options = {'sourceHome': str(self.home), 'controlDir': str(self.root / 'hermes-control'),
                        'backupDir': str(self.root / 'oria-core-backups'),
                        'identity': {'version': '1', 'commit': 'a', 'appVersion': '1'}}

    def tearDown(self):
        self.assertEqual((self.native / 'sentinel').read_text(), 'native untouched')
        self.assertEqual(list(self.native.iterdir()), [self.native / 'sentinel'])
        os.environ.clear()
        os.environ.update(self.old_env)
        self.temp.cleanup()

    def make_profiles(self):
        from oria_core_state import SessionDB
        for name in ('scout', 'scribe'):
            profile = self.home / 'profiles' / name
            profile.mkdir(parents=True)
            db = SessionDB(profile / 'state.db')
            db.import_sessions([{'id': name, 'source': 'cli', 'started_at': 1,
                                 'messages': [{'role': 'user', 'content': name, 'timestamp': 2}]}])
            db.close()
        return self.home / 'profiles/scout'

    def test_named_backups_activation_restore_and_shell_only(self):
        scout = self.make_profiles()
        with closing(sqlite3.connect(scout / 'state.db')) as db:
            db.execute('ALTER TABLE sessions DROP COLUMN compression_failure_error')
            db.execute('UPDATE schema_version SET version=31')
            db.commit()
        for transient in ('logs', 'cache'):
            (scout / transient).mkdir(exist_ok=True)
            (scout / transient / 'transient').touch()
        target = self.root / 'external'
        target.write_text('external target must stay outside snapshots')
        subtrees = ('skills', 'plugins', 'scripts', 'hooks', 'profiles/scout/skills')
        for subtree in subtrees:
            (self.home / subtree).mkdir(exist_ok=True)
            (self.home / subtree / 'external').symlink_to(target)
        report = run(self.options)
        item = report['backups'][0]
        backup = Path(self.options['backupDir']) / ('upgrade-' + item['id'])
        manifest = json.loads((backup / '.oria-backup.json').read_text())['files']
        for subtree in subtrees:
            self.assertEqual(os.readlink(self.home / subtree / 'external'), str(target))
            self.assertFalse(os.path.lexists(backup / subtree / 'external'))
        for transient in ('logs', 'cache'):
            self.assertFalse((backup / 'profiles/scout' / transient).exists())
        recovered = run(dict(self.options, restoreId=item['id']))['recoveredName']
        for name in ('scout', 'scribe'):
            relative = f'profiles/{name}/state.db'
            self.assertEqual(manifest[relative], hashlib.sha256((backup / relative).read_bytes()).hexdigest())
            for base in (backup, self.home, self.root / recovered):
                with closing(sqlite3.connect(base / relative)) as db:
                    self.assertEqual(db.execute('SELECT id FROM sessions').fetchall(), [(name,)])
                    self.assertEqual(db.execute('SELECT content FROM messages').fetchall(), [(name,)])
                    self.assertEqual(db.execute('PRAGMA integrity_check').fetchone(), ('ok',))
                    expected_version = 31 if name == 'scout' and base != self.home else 32
                    self.assertEqual(db.execute('SELECT version FROM schema_version').fetchone(), (expected_version,))
        self.options['identity']['appVersion'] = 'beta.7'
        with patch.dict(namespace, upgrade_size=unittest.mock.Mock(side_effect=AssertionError)):
            self.assertEqual(len(run(self.options)['backups']), 1)

    @unittest.skipUnless(os.name == 'posix', 'POSIX directory descriptors')
    def test_profile_snapshot_stays_anchored_when_parent_is_replaced(self):
        scout = self.make_profiles()
        parked = self.root / 'parked'
        # After acquiring the original directory, redirect its name to another valid DB.
        with namespace['database_directory'](self.home, scout) as fd:
            scout.rename(parked)
            scout.symlink_to(self.home / 'profiles/scribe', target_is_directory=True)
            snap = namespace['snapshot'](scout / 'state.db', self.root, dir_fd=fd)
        with closing(sqlite3.connect(snap)) as db:
            self.assertEqual(db.execute('SELECT id FROM sessions').fetchall(), [('scout',)])

    def test_shell_only_validates_named_wal_without_tree_scan(self):
        self.make_profiles()
        first = run(self.options)
        self.options['identity']['appVersion'] = 'beta.7'
        path = self.home / 'profiles/scout/state.db'
        with closing(sqlite3.connect(path)) as conn:
            conn.execute('PRAGMA journal_mode=WAL')
            conn.execute("UPDATE sessions SET title='committed in WAL'")
            conn.commit()
            self.assertGreater(path.with_name('state.db-wal').stat().st_size, 0)
            with patch.dict(namespace, upgrade_size=unittest.mock.Mock(side_effect=AssertionError)):
                self.assertEqual(run(self.options)['backups'], first['backups'])
                conn.execute('UPDATE schema_version SET version=999')
                conn.commit()
                with self.assertRaises(HistoryImportError) as error:
                    run(self.options)
                self.assertEqual(error.exception.code, 'DOWNGRADE_BLOCKED')

    def test_newer_named_schema_prevents_all_writes(self):
        scout = self.make_profiles()
        with closing(sqlite3.connect(scout / 'state.db')) as db:
            db.execute('UPDATE schema_version SET version=999')
            db.commit()
        before = {p:p.read_bytes() for p in self.home.rglob('state.db')}
        with self.assertRaises(HistoryImportError) as ctx:
            run(self.options)
        self.assertEqual(ctx.exception.code, 'DOWNGRADE_BLOCKED')
        self.assertEqual(before, {p:p.read_bytes() for p in before})
        self.assertFalse(Path(self.options['backupDir']).exists())

    def test_compatibility_only_never_upgrades_candidate_or_creates_journal(self):
        # Byte-dict equality is the refusal-path guarantee: checkOnly never runs
        # a real upgrade, so the home must stay byte-identical — stronger than
        # the post-upgrade "content unchanged" invariant, which only covers real
        # upgrades (state.db header counters may change there).
        before = {str(p.relative_to(self.home)): p.read_bytes()
                  for p in self.home.rglob('*') if p.is_file()}
        # Match the real helper's isolated launch home for core config discovery.
        with patch.dict(os.environ, {'ORIA_CORE_HOME': str(self.root / 'worker-home')}):
            report = run({**self.options, 'checkOnly': True})
        self.assertEqual(report['backups'], [])
        self.assertEqual(before, {str(p.relative_to(self.home)): p.read_bytes()
                                 for p in self.home.rglob('*') if p.is_file()})
        self.assertFalse((self.root / 'hermes-control/upgrade-journal.json').exists())
        self.assertFalse((self.root / 'hermes-control').exists())
        self.assertFalse((self.root / 'oria-core-backups').exists())

    @unittest.skipUnless(os.name == 'posix', 'Unix-domain control socket')
    def test_compatible_restart_accepts_gateway_socket_without_enabling_live_upgrade(self):
        with patch.dict(os.environ, {'ORIA_CORE_HOME': str(self.root / 'worker-home')}):
            run(self.options)
            from gateway.delivery_ledger import _initialize_schema as init_delivery_schema
            from gateway.hosted_room_policy_checkpoint import HostedRoomPolicyCheckpoint
            from gateway.hosted_rooms import _initialize_schema as init_hosted_room_schema
            with sqlite3.connect(self.home / 'state.db') as db:
                init_hosted_room_schema(db)
                init_delivery_schema(db)
            db.close()
            HostedRoomPolicyCheckpoint(self.home / 'state.db')
            control_socket = self.home / 'gateway.sock'
            state_dir = self.home / 'state'
            state_dir.mkdir(exist_ok=True)
            loop_tick_socket = state_dir / 'gateway.loop-tick.1.sock'
            prev_cwd = os.getcwd()
            with socket.socket(socket.AF_UNIX) as listener, socket.socket(socket.AF_UNIX) as tick_listener:
                try:
                    os.chdir(state_dir)
                    tick_listener.bind(loop_tick_socket.name)
                finally:
                    os.chdir(prev_cwd)
                listener.bind(str(control_socket))
                existing = run(self.options)
                self.assertEqual(len(existing['backups']), 1)
                with self.assertRaises(HistoryImportError) as ctx:
                    run({**self.options, 'identity': {**self.options['identity'], 'commit': 'b'}})
                self.assertEqual(ctx.exception.code, 'UNSAFE_PATH')
                self.assertTrue(control_socket.is_socket())
                self.assertTrue(loop_tick_socket.is_socket())
            loop_tick_socket.unlink()
            loop_tick_socket.symlink_to(self.home / 'config.yaml')
            with self.assertRaises(HistoryImportError) as ctx:
                run(self.options)
            self.assertEqual(ctx.exception.code, 'UNSAFE_PATH')
            loop_tick_socket.unlink()
            control_socket.unlink()
            control_socket.symlink_to(self.home / 'config.yaml')
            with self.assertRaises(HistoryImportError) as ctx:
                run(self.options)
            self.assertEqual(ctx.exception.code, 'UNSAFE_PATH')

    def test_capacity_refusal_does_not_create_control_or_backups_dirs(self):
        # F-3: INSUFFICIENT_SPACE must not mkdir hermes-control/ or hermes-backups/
        # when they were absent. The incoming snapshot alone already exceeds 1 byte.
        self.options['backupCapBytes'] = 1
        with self.assertRaises(HistoryImportError) as ctx:
            run(self.options)
        self.assertEqual(ctx.exception.code, 'INSUFFICIENT_SPACE')
        self.assertFalse((self.root / 'hermes-control').exists())
        self.assertFalse((self.root / 'oria-core-backups').exists())
        # Home is untouched.
        self.assertEqual((self.home / 'config.yaml').read_text(), 'model: preserved')

    def test_noop_without_backups_dir_does_not_refuse_small_cap(self):
        # P2: when the instance is already compatible, a missing hermes-backups/
        # plus a tiny cap must still no-op, not raise INSUFFICIENT_SPACE.
        run(self.options)
        shutil.rmtree(self.root / 'oria-core-backups')
        self.options['backupCapBytes'] = 1
        report = run(self.options)
        self.assertEqual(report['backups'], [])
        self.assertFalse((self.root / 'oria-core-backups').exists())
        self.assertEqual((self.home / 'config.yaml').read_text(), 'model: preserved')

    def test_upgrade_and_idempotence(self):
        report = run(self.options)
        self.assertEqual(len(report['backups']), 1)
        backup = self.root / 'oria-core-backups' / ('upgrade-' + report['backups'][0]['id'])
        self.assertTrue((backup / 'state.db').exists())
        self.assertEqual((backup / 'config.yaml').read_text(), 'model: preserved')
        self.assertEqual((backup / 'state.db').stat().st_mode & 0o777, 0o600)
        self.assertEqual(backup.stat().st_mode & 0o777, 0o700)
        self.assertEqual(len(run(self.options)['backups']), 1)
        self.options['identity']['appVersion'] = '2'
        self.assertEqual(len(run(self.options)['backups']), 1)
        self.assertNotIn('SECRET', json.dumps(report))

    def test_shell_update_promotes_legacy_markers_without_scanning_or_copying(self):
        report = run(self.options)
        compatibility = self.home / '.oria-compatibility.json'
        legacy = self.home / '.newcc-compatibility.json'
        compatibility.rename(legacy)
        initialization = b'{"formatVersion":1,"mode":"fresh"}\n'
        (self.home / '.newcc-initialized.json').write_bytes(initialization)
        original = (self.home / 'state.db').read_bytes()
        self.options['identity']['appVersion'] = '2'
        def no_scan(*args, **kwargs):
            self.fail('A desktop version change must reuse the existing snapshot listing')
        with patch.dict(namespace, upgrade_size=no_scan, upgrade_copy=no_scan,
                        upgrade_available=no_scan):
            self.assertEqual(run(self.options)['backups'], report['backups'])
        self.assertEqual(json.loads(compatibility.read_bytes())['appVersion'], '2')
        self.assertFalse(legacy.exists())
        self.assertEqual((self.home / '.oria-initialized.json').read_bytes(), initialization)
        self.assertFalse((self.home / '.newcc-initialized.json').exists())
        self.assertEqual((self.home / 'state.db').read_bytes(), original)

    def test_known_old_schema_migrates_private_candidate(self):
        with sqlite3.connect(self.home / 'state.db') as conn:
            conn.execute('ALTER TABLE sessions DROP COLUMN compression_failure_error')
            conn.execute('UPDATE schema_version SET version=31')
        report = run(self.options)
        self.assertEqual(report['backups'][0]['schema'], 31)
        with sqlite3.connect(self.home / 'state.db') as conn:
            self.assertEqual(conn.execute('SELECT version FROM schema_version').fetchone()[0], 32)
            self.assertEqual(conn.execute('SELECT COUNT(*) FROM messages').fetchone()[0], 1)
        backup = self.root / 'oria-core-backups' / ('upgrade-' + report['backups'][0]['id'])
        with sqlite3.connect(backup / 'state.db') as conn:
            self.assertEqual(conn.execute('SELECT version FROM schema_version').fetchone()[0], 31)

    def test_pinned_backup_is_retained(self):
        run(self.options)
        self.options['identity']['commit'] = 'pinned'
        report = run(self.options)
        pinned = report['backups'][0]['id']
        metadata = self.root / 'oria-core-backups' / ('upgrade-' + pinned) / '.oria-backup.json'
        data = json.loads(metadata.read_text())
        data['pinned'] = True
        metadata.write_text(json.dumps(data))
        for n in range(4):
            self.options['identity']['commit'] = str(n)
            report = run(self.options)
        self.assertIn(pinned, [item['id'] for item in report['backups']])
        self.assertEqual(len(report['backups']), 4)

    def test_space_failure_preserves_active(self):
        before = (self.home / 'state.db').read_bytes()
        with patch('shutil.disk_usage') as space:
            space.return_value.free = 1
            with self.assertRaisesRegex(Exception, '空间不足'):
                run(self.options)
        self.assertEqual(before, (self.home / 'state.db').read_bytes())
        self.assertFalse((self.home / '.oria-compatibility.json').exists())

    def test_downgrade_refused_before_migration(self):
        with sqlite3.connect(self.home / 'state.db') as conn:
            conn.execute('UPDATE schema_version SET version=999')
        before = (self.home / 'state.db').read_bytes()
        with self.assertRaisesRegex(Exception, 'schema 高于'):
            run(self.options)
        self.assertEqual(before, (self.home / 'state.db').read_bytes())

    def test_unknown_capability_refused(self):
        with sqlite3.connect(self.home / 'state.db') as conn:
            conn.execute('CREATE TABLE future_capability (id TEXT)')
        with self.assertRaisesRegex(Exception, 'Unsupported Hermes schema'):
            run(self.options)
        self.assertFalse((self.home / '.oria-compatibility.json').exists())

    def test_wal_snapshot(self):
        conn = sqlite3.connect(self.home / 'state.db')
        try:
            conn.execute('PRAGMA journal_mode=WAL')
            conn.execute("UPDATE sessions SET title='WAL TITLE'")
            conn.commit()
            report = run(self.options)
            backup = self.root / 'oria-core-backups' / ('upgrade-' + report['backups'][0]['id'])
            with sqlite3.connect(backup / 'state.db') as check:
                self.assertEqual(check.execute('SELECT title FROM sessions').fetchone()[0], 'WAL TITLE')
        finally:
            conn.close()

    def test_restore_preserves_newer_instance(self):
        report = run(self.options)
        with sqlite3.connect(self.home / 'state.db') as conn:
            conn.execute('UPDATE schema_version SET version=999')
        before = (self.home / 'state.db').read_bytes()
        result = run({**self.options, 'restoreId': report['backups'][0]['id']})
        recovered = self.root / result['recoveredName']
        self.assertTrue((recovered / 'state.db').exists())
        self.assertEqual(before, (self.home / 'state.db').read_bytes())
        with sqlite3.connect(recovered / 'state.db') as conn:
            self.assertEqual(conn.execute('SELECT version FROM schema_version').fetchone()[0], 32)

    def test_legacy_backup_can_be_listed_pinned_restored_and_deleted(self):
        backup_id = run(self.options)['backups'][0]['id']
        backups = Path(self.options['backupDir'])
        snapshot = backups / ('upgrade-' + backup_id)
        canonical = snapshot / '.oria-backup.json'
        legacy = snapshot / '.newcc-backup.json'
        canonical.rename(legacy)
        manifest = json.loads(legacy.read_bytes())['files']
        self.assertEqual(run({**self.options, 'listOnly': True})['backups'][0]['id'], backup_id)
        def remove():
            info = snapshot.stat()
            identity = (info.st_dev, info.st_ino)
            if os.name == 'nt':
                return namespace['windows_delete_backup'](backups, backup_id, identity)
            with backup_root(backups) as (fd, root_identity):
                return delete_backup(fd, root_identity, backup_id, identity)
        def pin(value):
            report = run({**self.options, 'pin': {'id': backup_id, 'pinned': value}})
            self.assertIs(report['backups'][0]['pinned'], value)
            self.assertIs(json.loads(legacy.read_bytes())['pinned'], value)
            self.assertFalse(canonical.exists())
        pin(True)
        control = Path(self.options['controlDir'])
        cache = json.loads((control / 'upgrade-summary.json').read_bytes())
        cached_backups = namespace['upgrade_cached_backups']
        self.assertTrue(cached_backups(control, backups, cache['identity'])[0]['pinned'])
        self.assertFalse(remove())
        restored = run({**self.options, 'restoreId': backup_id})
        recovered = self.root / restored['recoveredName']
        self.assertEqual((recovered / 'config.yaml').read_text(), 'model: preserved')
        self.assertFalse((recovered / legacy.name).exists())
        self.assertFalse((recovered / canonical.name).exists())
        self.assertEqual(json.loads((recovered / '.oria-recovery.json').read_text())['backupId'], backup_id)
        pin(False)
        self.assertEqual(json.loads(legacy.read_bytes())['files'], manifest)
        self.assertTrue(remove())
        self.assertFalse(snapshot.exists())

    def test_backup_lookup_prefers_canonical_and_rejects_unsafe_primary(self):
        backup_id = run(self.options)['backups'][0]['id']
        snapshot = Path(self.options['backupDir']) / ('upgrade-' + backup_id)
        canonical = snapshot / '.oria-backup.json'
        legacy = snapshot / '.newcc-backup.json'
        canonical.rename(legacy)
        run({**self.options, 'listOnly': True})
        control = Path(self.options['controlDir'])
        identity = json.loads((control / 'upgrade-summary.json').read_bytes())['identity']
        canonical.write_bytes(legacy.read_bytes())
        self.assertIsNone(namespace['upgrade_cached_backups'](control, snapshot.parent, identity))
        run({**self.options, 'pin': {'id': backup_id, 'pinned': True}})
        self.assertTrue(run({**self.options, 'listOnly': True})['backups'][0]['pinned'])
        self.assertFalse(json.loads(legacy.read_bytes())['pinned'])
        canonical.unlink()
        os.link(legacy, canonical)
        with self.assertRaises(HistoryImportError) as error:
            run({**self.options, 'listOnly': True})
        self.assertEqual(error.exception.code, 'UNSAFE_PATH')

    def test_corrupt_config_backup_refused(self):
        report = run(self.options)
        backup = self.root / 'oria-core-backups' / ('upgrade-' + report['backups'][0]['id'])
        (backup / 'config.yaml').write_text('corrupted config')
        before = (self.home / 'state.db').read_bytes()
        with self.assertRaisesRegex(Exception, '校验失败'):
            run({**self.options, 'restoreId': report['backups'][0]['id']})
        self.assertEqual(before, (self.home / 'state.db').read_bytes())

    def test_future_fts_record_refused_without_rewriting(self):
        run(self.options)
        record = self.home / '.oria-compatibility.json'
        data = json.loads(record.read_text())
        data['ftsStorageVersion'] = 999
        record.write_text(json.dumps(data))
        before = record.read_bytes()
        with self.assertRaisesRegex(Exception, '实例数据比'):
            run(self.options)
        self.assertEqual(record.read_bytes(), before)

    def test_unmanifested_backup_files_and_sidecars_refused(self):
        report = run(self.options)
        backup = self.root / 'oria-core-backups' / ('upgrade-' + report['backups'][0]['id'])
        before = (self.home / 'state.db').read_bytes()
        for name in ('unverified-config', 'state.db-wal'):
            with self.subTest(name=name):
                extra = backup / name
                extra.write_bytes(b'unverified')
                try:
                    with self.assertRaisesRegex(Exception, '清单'):
                        run({**self.options, 'restoreId': report['backups'][0]['id']})
                finally:
                    extra.unlink()
                self.assertEqual((self.home / 'state.db').read_bytes(), before)

    def test_missing_and_corrupt_backup(self):
        with self.assertRaisesRegex(Exception, '没有找到'):
            run({**self.options, 'restoreId': str(uuid.uuid4())})
        report = run(self.options)
        backup = self.root / 'oria-core-backups' / ('upgrade-' + report['backups'][0]['id'])
        (backup / 'state.db').write_bytes(b'corrupt')
        with self.assertRaises(Exception):
            run({**self.options, 'restoreId': report['backups'][0]['id']})

    def test_recovery_all_phases_and_rename_gap(self):
        for phase in ('copying', 'ready', 'activated'):
            transaction = str(uuid.uuid4())
            control = Path(self.options['controlDir'])
            control.mkdir(exist_ok=True)
            previous = self.root / ('.hermes-before-' + transaction)
            self.home.rename(previous)
            (control / 'upgrade-journal.json').write_text(json.dumps({'id': transaction, 'phase': phase}))
            run(self.options)
            self.assertTrue((self.home / 'state.db').exists())
            self.assertFalse((control / 'upgrade-journal.json').exists())

    def test_activation_recovery_never_overwrites_new_data(self):
        report = run(self.options)
        transaction = str(uuid.uuid4())
        (self.root / 'hermes-control' / 'upgrade-journal.json').write_text(json.dumps({'id': transaction, 'phase': 'activated'}))
        (self.home / 'new-data').write_text('after activation')
        run(self.options)
        self.assertEqual((self.home / 'new-data').read_text(), 'after activation')

    def test_retention_first_two_and_pinned(self):
        report = run(self.options)
        first = report['backups'][0]['id']
        for n in range(5):
            self.options['identity']['commit'] = str(n)
            report = run(self.options)
        self.assertEqual(len(report['backups']), 3)
        self.assertIn(first, [item['id'] for item in report['backups']])

    def test_migration_failure_preserves_original(self):
        import oria_core_state
        original = oria_core_state.SessionDB
        before = (self.home / 'state.db').read_bytes()
        def fail_candidate(file, *args, **kwargs):
            if '.oria-core-upgrade-' in str(file):
                raise RuntimeError('migration failure')
            return original(file, *args, **kwargs)
        with patch.object(oria_core_state, 'SessionDB', fail_candidate):
            with self.assertRaisesRegex(RuntimeError, 'migration failure'):
                run(self.options)
        self.assertEqual(before, (self.home / 'state.db').read_bytes())
        run(self.options)
        self.assertTrue((self.home / '.oria-compatibility.json').exists())

    def test_backup_metadata_scoped_to_backups_dir(self):
        report = run(self.options)
        backup = self.root / 'oria-core-backups' / ('upgrade-' + report['backups'][0]['id'])
        # The active home only ever carries the compatibility record.
        self.assertNotIn('.oria-backup.json', [p.name for p in self.home.iterdir()])
        self.assertTrue((backup / '.oria-backup.json').exists())
        metadata = json.loads((backup / '.oria-backup.json').read_text())
        self.assertEqual(metadata['id'], report['backups'][0]['id'])
        self.assertNotIn('.oria-backup.json', metadata['files'])
        # A stale home residual self-heals on the next real upgrade.
        (self.home / '.oria-backup.json').write_text(json.dumps({'pinned': False, 'id': 'stale'}))
        self.options['identity']['commit'] = 'next'
        run(self.options)
        self.assertNotIn('.oria-backup.json', [p.name for p in self.home.iterdir()])
        # Recovery carries the snapshot contents and the recovery marker, never backup metadata.
        result = run({**self.options, 'restoreId': report['backups'][0]['id']})
        recovered = self.root / result['recoveredName']
        self.assertNotIn('.oria-backup.json', [p.name for p in recovered.iterdir()])
        self.assertTrue((recovered / '.oria-recovery.json').exists())

    def test_real_upgrade_keeps_home_content_unchanged(self):
        # Real-upgrade invariant: content unchanged, not bytes — state.db SQLite
        # header counters may move and the upgrade_copy exclusions are deleted.
        # Only an identity (core version/commit) change triggers a real upgrade;
        # app-version-only changes just update the record.
        (self.home / 'cache').mkdir(exist_ok=True)
        (self.home / 'cache' / 'schema_columns.json').write_text('{"columns": []}')
        (self.home / 'logs').mkdir(exist_ok=True)
        (self.home / 'logs' / 'x.log').write_text('log line')
        (self.home / 'logs' / 'runtime-forensics.jsonl').write_text('{"crash":1}\n')
        (self.home / 'gateway_state.json').write_text('{"pid": 0}')
        run(self.options)
        # The first upgrade strips the exclusions and records the identity;
        # recreate the excluded files so the identity-change upgrade has
        # something to delete. Recreate the forensics file too (it should survive).
        (self.home / 'cache').mkdir(exist_ok=True)
        (self.home / 'cache' / 'schema_columns.json').write_text('{"columns": []}')
        (self.home / 'logs').mkdir(exist_ok=True)
        (self.home / 'logs' / 'x.log').write_text('log line')
        (self.home / 'logs' / 'runtime-forensics.jsonl').write_text('{"crash":1}\n')
        (self.home / 'gateway_state.json').write_text('{"pid": 0}')

        def snapshot():
            return {str(p.relative_to(self.home)): p.read_bytes()
                    for p in self.home.rglob('*') if p.is_file()}

        def dump():
            conn = sqlite3.connect(self.home / 'state.db')
            try:
                return '\n'.join(conn.iterdump())
            finally:
                conn.close()

        before, before_dump = snapshot(), dump()
        self.options['identity']['commit'] = 'content-invariant'
        run(self.options)
        after, after_dump = snapshot(), dump()
        def excluded(rel):
            return (rel.startswith('cache/')
                    or (rel.startswith('logs/') and rel != 'logs/runtime-forensics.jsonl')
                    or rel in ('gateway.pid', 'gateway.lock', 'gateway_state.json',
                               'state.db-wal', 'state.db-shm', 'state.db-journal',
                               '.oria-backup.json'))
        for rel in ('cache/schema_columns.json', 'logs/x.log', 'gateway_state.json'):
            self.assertIn(rel, before)
            self.assertNotIn(rel, after)
        self.assertIn('logs/runtime-forensics.jsonl', before)
        self.assertIn('logs/runtime-forensics.jsonl', after)
        self.assertEqual(after['logs/runtime-forensics.jsonl'], b'{"crash":1}\n')
        self.assertEqual((self.home / 'logs').stat().st_mode & 0o777, 0o700)
        self.assertEqual((self.home / 'logs' / 'runtime-forensics.jsonl').stat().st_mode & 0o777, 0o600)
        self.assertEqual(set(after), {rel for rel in before if not excluded(rel)})
        for rel, data in before.items():
            if rel in ('state.db', '.oria-compatibility.json') or excluded(rel):
                continue
            self.assertEqual(after[rel], data)
        self.assertEqual(
            json.loads((self.home / '.oria-compatibility.json').read_text())['commit'],
            'content-invariant')
        # state.db is content-only: byte inequality (SQLite header fields) is
        # legal and must not fail this test — byte equality is deliberately not
        # asserted; the full unfiltered dump (incl. sqlite_sequence) must match.
        self.assertEqual(after_dump, before_dump)

    def test_forensics_copy_does_not_follow_symlinks(self):
        secret = self.root / 'secret.jsonl'
        secret.write_text('SENSITIVE')
        logs = self.home / 'logs'
        if logs.is_symlink() or logs.is_file():
            logs.unlink()
        elif logs.is_dir():
            shutil.rmtree(logs)

        # A logs/ symlink is rejected by the existing safe_directory walk
        # (fail closed, never followed). No backup is created.
        (self.root / 'outside-logs').mkdir()
        (self.root / 'outside-logs' / 'runtime-forensics.jsonl').write_text('SENSITIVE')
        logs.symlink_to(self.root / 'outside-logs')
        self.options['identity']['commit'] = 'symlink-logs'
        with self.assertRaises(HistoryImportError) as ctx:
            run(self.options)
        self.assertEqual(ctx.exception.code, 'UNSAFE_PATH')
        self.assertFalse((self.root / 'oria-core-backups').exists())
        self.assertEqual(secret.read_text(), 'SENSITIVE')

        logs.unlink()
        logs.mkdir()
        (logs / 'runtime-forensics.jsonl').symlink_to(secret)
        (logs / 'x.log').write_text('log line')
        # A symlinked forensics file is also rejected by the size/incoming
        # regular_file walk. upgrade_copy itself still skips it if invoked
        # directly, and never reads the symlink target.
        self.options['identity']['commit'] = 'symlink-file'
        with self.assertRaises(HistoryImportError) as ctx:
            run(self.options)
        self.assertEqual(ctx.exception.code, 'UNSAFE_PATH')
        self.assertEqual(secret.read_text(), 'SENSITIVE')

        dest = self.root / 'copy-dest'
        upgrade_copy(self.home, dest)
        self.assertFalse((dest / 'logs' / 'runtime-forensics.jsonl').exists())
        self.assertFalse((dest / 'logs' / 'x.log').exists())
        self.assertEqual(secret.read_text(), 'SENSITIVE')


    def test_delete_backup_rmdir_race_does_not_report_success(self):
        backups = self.root / 'oria-core-backups'
        backups.mkdir()
        hid = 'abcdef01-2345-4abc-8def-1234567890ab'
        target = backups / ('upgrade-' + hid)
        target.mkdir()
        (target / '.oria-backup.json').write_text(json.dumps({
            'formatVersion': 1, 'id': hid, 'createdAt': 1.0, 'schema': 32,
            'pinned': False, 'files': {}}))
        (target / 'payload').write_text('x' * 100)
        with backup_root(backups) as (root_fd, root_identity):
            st = upgrade_os.lstat('upgrade-' + hid, dir_fd=root_fd)
            hid_ident = (st.st_dev, st.st_ino)
            g = delete_backup.__globals__
            real_supported = g['pruning_supported']
            # Replacing os.rmdir would otherwise drop it from supports_dir_fd
            # and make pruning_supported() fail closed.
            g['pruning_supported'] = lambda: True
            real_rmdir = upgrade_os.rmdir
            def hooked(path, *args, dir_fd=None, **kwargs):
                if path == 'upgrade-' + hid:
                    upgrade_os.rename(target, backups / 'parked-original')
                    (backups / ('upgrade-' + hid)).mkdir()
                if dir_fd is None:
                    return real_rmdir(path, *args, **kwargs)
                return real_rmdir(path, *args, dir_fd=dir_fd, **kwargs)
            upgrade_os.rmdir = hooked
            try:
                result = delete_backup(root_fd, root_identity, hid, hid_ident)
            finally:
                upgrade_os.rmdir = real_rmdir
                g['pruning_supported'] = real_supported
            self.assertFalse(result)
            self.assertTrue((backups / 'parked-original').exists())
            self.assertFalse((backups / 'parked-original' / 'payload').exists())

    def test_delete_backup_succeeds_with_apfs_nlink_semantics(self):
        # macOS/APFS: fstat of the still-open directory fd reports
        # st_nlink == 2 both before and after rmdir. The legacy nlink == 0
        # success check would report this real delete as failure; success
        # must follow from the name being gone under the parent dir_fd.
        backups = self.root / 'oria-core-backups'
        backups.mkdir()
        hid = 'abcdef01-2345-4abc-8def-1234567890ab'
        target = backups / ('upgrade-' + hid)
        target.mkdir()
        (target / '.oria-backup.json').write_text(json.dumps({
            'formatVersion': 1, 'id': hid, 'createdAt': 1.0, 'schema': 32,
            'pinned': False, 'files': {}}))
        (target / 'payload').write_text('x' * 100)
        with backup_root(backups) as (root_fd, root_identity):
            st = upgrade_os.lstat('upgrade-' + hid, dir_fd=root_fd)
            hid_ident = (st.st_dev, st.st_ino)
            real_fstat = upgrade_os.fstat

            def apfs_fstat(fd):
                info = real_fstat(fd)
                if (info.st_dev, info.st_ino) == hid_ident:
                    return os.stat_result((
                        info.st_mode, info.st_ino, info.st_dev, 2,
                        info.st_uid, info.st_gid, info.st_size,
                        info.st_atime, info.st_mtime, info.st_ctime))
                return info

            upgrade_os.fstat = apfs_fstat
            try:
                result = delete_backup(root_fd, root_identity, hid, hid_ident)
            finally:
                upgrade_os.fstat = real_fstat
            self.assertTrue(result)
        self.assertFalse(target.exists())

    def test_delete_backup_leaves_same_name_replacement_untouched(self):
        # Final-handoff race where the same-name replacement stays in place:
        # the name resolves to a different inode after rmdir, so this must
        # report failure and must not delete the replacement.
        backups = self.root / 'oria-core-backups'
        backups.mkdir()
        hid = 'abcdef01-2345-4abc-8def-1234567890ab'
        target = backups / ('upgrade-' + hid)
        target.mkdir()
        (target / '.oria-backup.json').write_text(json.dumps({
            'formatVersion': 1, 'id': hid, 'createdAt': 1.0, 'schema': 32,
            'pinned': False, 'files': {}}))
        (target / 'payload').write_text('x' * 100)
        with backup_root(backups) as (root_fd, root_identity):
            st = upgrade_os.lstat('upgrade-' + hid, dir_fd=root_fd)
            hid_ident = (st.st_dev, st.st_ino)
            g = delete_backup.__globals__
            real_supported = g['pruning_supported']
            # Replacing os.rmdir would otherwise drop it from supports_dir_fd
            # and make pruning_supported() fail closed.
            g['pruning_supported'] = lambda: True
            real_rmdir = upgrade_os.rmdir

            def hooked(path, *args, dir_fd=None, **kwargs):
                if path == 'upgrade-' + hid:
                    upgrade_os.rename(target, backups / 'parked-original')
                    (backups / ('upgrade-' + hid)).mkdir()
                    return None  # Plant only: the replacement must survive.
                if dir_fd is None:
                    return real_rmdir(path, *args, **kwargs)
                return real_rmdir(path, *args, dir_fd=dir_fd, **kwargs)

            upgrade_os.rmdir = hooked
            try:
                result = delete_backup(root_fd, root_identity, hid, hid_ident)
            finally:
                upgrade_os.rmdir = real_rmdir
                g['pruning_supported'] = real_supported
            self.assertFalse(result)
        self.assertTrue((backups / ('upgrade-' + hid)).exists())
        self.assertTrue((backups / 'parked-original').exists())
        self.assertFalse((backups / 'parked-original' / 'payload').exists())

    def test_delete_backup_reports_failure_when_inode_renamed_outside_parent(self):
        # Between the final matching lstat and rmdir, the emptied original is
        # moved outside the backup root and an empty replacement is planted
        # at the original name. rmdir removes the replacement; the name is
        # gone and the parent scan finds nothing. Success must still be
        # refused because the validated inode still exists (detected via
        # the snapshot fd's parent identity).
        backups = self.root / 'oria-core-backups'
        backups.mkdir()
        outside = self.root / 'outside-park'
        outside.mkdir()
        hid = 'abcdef01-2345-4abc-8def-1234567890ab'
        target = backups / ('upgrade-' + hid)
        target.mkdir()
        (target / '.oria-backup.json').write_text(json.dumps({
            'formatVersion': 1, 'id': hid, 'createdAt': 1.0, 'schema': 32,
            'pinned': False, 'files': {}}))
        (target / 'payload').write_text('x' * 100)
        with backup_root(backups) as (root_fd, root_identity):
            st = upgrade_os.lstat('upgrade-' + hid, dir_fd=root_fd)
            hid_ident = (st.st_dev, st.st_ino)
            g = delete_backup.__globals__
            real_supported = g['pruning_supported']
            g['pruning_supported'] = lambda: True
            real_rmdir = upgrade_os.rmdir

            def hooked(path, *args, dir_fd=None, **kwargs):
                if path == 'upgrade-' + hid:
                    upgrade_os.rename(target, outside / 'parked-original')
                    (backups / ('upgrade-' + hid)).mkdir()
                if dir_fd is None:
                    return real_rmdir(path, *args, **kwargs)
                return real_rmdir(path, *args, dir_fd=dir_fd, **kwargs)

            upgrade_os.rmdir = hooked
            try:
                result = delete_backup(root_fd, root_identity, hid, hid_ident)
            finally:
                upgrade_os.rmdir = real_rmdir
                g['pruning_supported'] = real_supported
            self.assertFalse(result)
            self.assertTrue((outside / 'parked-original').exists())
            self.assertFalse((outside / 'parked-original' / 'payload').exists())
            self.assertFalse((backups / ('upgrade-' + hid)).exists())

    def test_delete_backup_outside_parent_race_with_apfs_nlink_semantics(self):
        backups = self.root / 'oria-core-backups'
        backups.mkdir()
        outside = self.root / 'outside-park-apfs'
        outside.mkdir()
        hid = 'abcdef01-2345-4abc-8def-1234567890ab'
        target = backups / ('upgrade-' + hid)
        target.mkdir()
        (target / '.oria-backup.json').write_text(json.dumps({
            'formatVersion': 1, 'id': hid, 'createdAt': 1.0, 'schema': 32,
            'pinned': False, 'files': {}}))
        (target / 'payload').write_text('x' * 100)
        with backup_root(backups) as (root_fd, root_identity):
            st = upgrade_os.lstat('upgrade-' + hid, dir_fd=root_fd)
            hid_ident = (st.st_dev, st.st_ino)
            g = delete_backup.__globals__
            real_supported = g['pruning_supported']
            g['pruning_supported'] = lambda: True
            real_rmdir = upgrade_os.rmdir
            real_fstat = upgrade_os.fstat

            def apfs_fstat(fd):
                info = real_fstat(fd)
                if (info.st_dev, info.st_ino) == hid_ident:
                    return os.stat_result((
                        info.st_mode, info.st_ino, info.st_dev, 2,
                        info.st_uid, info.st_gid, info.st_size,
                        info.st_atime, info.st_mtime, info.st_ctime))
                return info

            def hooked(path, *args, dir_fd=None, **kwargs):
                if path == 'upgrade-' + hid:
                    upgrade_os.rename(target, outside / 'parked-original')
                    (backups / ('upgrade-' + hid)).mkdir()
                if dir_fd is None:
                    return real_rmdir(path, *args, **kwargs)
                return real_rmdir(path, *args, dir_fd=dir_fd, **kwargs)

            upgrade_os.rmdir = hooked
            upgrade_os.fstat = apfs_fstat
            try:
                result = delete_backup(root_fd, root_identity, hid, hid_ident)
            finally:
                upgrade_os.rmdir = real_rmdir
                upgrade_os.fstat = real_fstat
                g['pruning_supported'] = real_supported
            self.assertFalse(result)
            self.assertTrue((outside / 'parked-original').exists())
            self.assertFalse((outside / 'parked-original' / 'payload').exists())

    def test_delete_backup_fails_closed_when_relocated_original_denies_parent_lookup(self):
        # Move the emptied original outside the backup root, chmod it to 000
        # so open("..") on the snapshot fd fails with EACCES, and plant an
        # empty replacement that rmdir removes. Must report failure.
        backups = self.root / 'oria-core-backups'
        backups.mkdir()
        outside = self.root / 'outside-park-denied'
        outside.mkdir()
        hid = 'abcdef01-2345-4abc-8def-1234567890ab'
        target = backups / ('upgrade-' + hid)
        target.mkdir()
        (target / '.oria-backup.json').write_text(json.dumps({
            'formatVersion': 1, 'id': hid, 'createdAt': 1.0, 'schema': 32,
            'pinned': False, 'files': {}}))
        (target / 'payload').write_text('x' * 100)
        parked = outside / 'parked-original'
        with backup_root(backups) as (root_fd, root_identity):
            st = upgrade_os.lstat('upgrade-' + hid, dir_fd=root_fd)
            hid_ident = (st.st_dev, st.st_ino)
            g = delete_backup.__globals__
            real_supported = g['pruning_supported']
            g['pruning_supported'] = lambda: True
            real_rmdir = upgrade_os.rmdir

            def hooked(path, *args, dir_fd=None, **kwargs):
                if path == 'upgrade-' + hid:
                    upgrade_os.rename(target, parked)
                    upgrade_os.chmod(parked, 0)
                    (backups / ('upgrade-' + hid)).mkdir()
                if dir_fd is None:
                    return real_rmdir(path, *args, **kwargs)
                return real_rmdir(path, *args, dir_fd=dir_fd, **kwargs)

            upgrade_os.rmdir = hooked
            try:
                result = delete_backup(root_fd, root_identity, hid, hid_ident)
            finally:
                upgrade_os.rmdir = real_rmdir
                g['pruning_supported'] = real_supported
                try:
                    upgrade_os.chmod(parked, 0o700)
                except OSError:
                    pass
            self.assertFalse(result)
            self.assertTrue(parked.exists())
            self.assertFalse((parked / 'payload').exists())
            self.assertFalse((backups / ('upgrade-' + hid)).exists())

    def test_delete_backup_relocated_permission_denial_with_apfs_nlink_semantics(self):
        backups = self.root / 'oria-core-backups'
        backups.mkdir()
        outside = self.root / 'outside-park-denied-apfs'
        outside.mkdir()
        hid = 'abcdef01-2345-4abc-8def-1234567890ab'
        target = backups / ('upgrade-' + hid)
        target.mkdir()
        (target / '.oria-backup.json').write_text(json.dumps({
            'formatVersion': 1, 'id': hid, 'createdAt': 1.0, 'schema': 32,
            'pinned': False, 'files': {}}))
        (target / 'payload').write_text('x' * 100)
        parked = outside / 'parked-original'
        with backup_root(backups) as (root_fd, root_identity):
            st = upgrade_os.lstat('upgrade-' + hid, dir_fd=root_fd)
            hid_ident = (st.st_dev, st.st_ino)
            g = delete_backup.__globals__
            real_supported = g['pruning_supported']
            g['pruning_supported'] = lambda: True
            real_rmdir = upgrade_os.rmdir
            real_fstat = upgrade_os.fstat

            def apfs_fstat(fd):
                info = real_fstat(fd)
                if (info.st_dev, info.st_ino) == hid_ident:
                    return os.stat_result((
                        info.st_mode, info.st_ino, info.st_dev, 2,
                        info.st_uid, info.st_gid, info.st_size,
                        info.st_atime, info.st_mtime, info.st_ctime))
                return info

            def hooked(path, *args, dir_fd=None, **kwargs):
                if path == 'upgrade-' + hid:
                    upgrade_os.rename(target, parked)
                    upgrade_os.chmod(parked, 0)
                    (backups / ('upgrade-' + hid)).mkdir()
                if dir_fd is None:
                    return real_rmdir(path, *args, **kwargs)
                return real_rmdir(path, *args, dir_fd=dir_fd, **kwargs)

            upgrade_os.rmdir = hooked
            upgrade_os.fstat = apfs_fstat
            try:
                result = delete_backup(root_fd, root_identity, hid, hid_ident)
            finally:
                upgrade_os.rmdir = real_rmdir
                upgrade_os.fstat = real_fstat
                g['pruning_supported'] = real_supported
                try:
                    upgrade_os.chmod(parked, 0o700)
                except OSError:
                    pass
            self.assertFalse(result)
            self.assertTrue(parked.exists())
            self.assertFalse((parked / 'payload').exists())

    def test_delete_backup_fails_closed_when_parent_scan_stat_errors(self):
        # Park the original in the same parent, let rmdir remove the empty
        # replacement, then inject PermissionError from the confirming
        # scan. Success must be refused and the parked inode kept.
        backups = self.root / 'oria-core-backups'
        backups.mkdir()
        hid = 'abcdef01-2345-4abc-8def-1234567890ab'
        target = backups / ('upgrade-' + hid)
        target.mkdir()
        (target / '.oria-backup.json').write_text(json.dumps({
            'formatVersion': 1, 'id': hid, 'createdAt': 1.0, 'schema': 32,
            'pinned': False, 'files': {}}))
        (target / 'payload').write_text('x' * 100)
        with backup_root(backups) as (root_fd, root_identity):
            st = upgrade_os.lstat('upgrade-' + hid, dir_fd=root_fd)
            hid_ident = (st.st_dev, st.st_ino)
            g = delete_backup.__globals__
            real_supported = g['pruning_supported']
            g['pruning_supported'] = lambda: True
            real_rmdir = upgrade_os.rmdir
            real_scandir = upgrade_os.scandir
            inject = {'on': False}

            def hooked(path, *args, dir_fd=None, **kwargs):
                if path == 'upgrade-' + hid:
                    upgrade_os.rename(target, backups / 'parked-original')
                    (backups / ('upgrade-' + hid)).mkdir()
                    inject['on'] = True
                if dir_fd is None:
                    return real_rmdir(path, *args, **kwargs)
                return real_rmdir(path, *args, dir_fd=dir_fd, **kwargs)

            def failing_scandir(*args, **kwargs):
                if not inject['on']:
                    return real_scandir(*args, **kwargs)

                class Boom:
                    def __enter__(self):
                        return self

                    def __exit__(self, *exc):
                        return False

                    def __iter__(self):
                        class Entry:
                            def stat(self, follow_symlinks=True):
                                raise PermissionError('injected scan stat failure')

                        yield Entry()

                return Boom()

            upgrade_os.rmdir = hooked
            upgrade_os.scandir = failing_scandir
            try:
                result = delete_backup(root_fd, root_identity, hid, hid_ident)
            finally:
                upgrade_os.rmdir = real_rmdir
                upgrade_os.scandir = real_scandir
                g['pruning_supported'] = real_supported
            self.assertFalse(result)
            self.assertTrue((backups / 'parked-original').exists())
            self.assertFalse((backups / 'parked-original' / 'payload').exists())

    def test_forensics_copy_ignores_logs_dir_replaced_with_symlink(self):
        # After logs/ is opened O_NOFOLLOW, replacing the path with a symlink
        # to an outside tree must not copy the outside file.
        if (self.home / 'logs').exists():
            shutil.rmtree(self.home / 'logs')
        logs = self.home / 'logs'
        logs.mkdir()
        (logs / 'runtime-forensics.jsonl').write_text('{"crash":"original"}\n')
        outside = self.root / 'outside-logs'
        outside.mkdir()
        (outside / 'runtime-forensics.jsonl').write_text('{"crash":"OUTSIDE"}\n')
        # Hook fstat, not open: replacing os.open would drop it from
        # supports_dir_fd and skip the forensics copy entirely.
        logs_id = logs.stat()
        planted = {'done': False}
        real_fstat = upgrade_os.fstat
        def hooked(fd):
            info = real_fstat(fd)
            if (not planted['done']
                    and (info.st_dev, info.st_ino) == (logs_id.st_dev, logs_id.st_ino)
                    and logs.is_dir() and not logs.is_symlink()):
                planted['done'] = True
                parked = self.root / 'parked-logs'
                logs.rename(parked)
                logs.symlink_to(outside)
            return info
        upgrade_os.fstat = hooked
        dest = self.root / 'copy-dest'
        try:
            upgrade_copy(self.home, dest)
        finally:
            upgrade_os.fstat = real_fstat
        dest_file = dest / 'logs' / 'runtime-forensics.jsonl'
        self.assertTrue(dest_file.exists())
        self.assertEqual(dest_file.read_text(), '{"crash":"original"}\n')
        self.assertNotIn('OUTSIDE', dest_file.read_text())

    def test_forensics_copy_retries_short_writes(self):
        if (self.home / 'logs').exists():
            shutil.rmtree(self.home / 'logs')
        logs = self.home / 'logs'
        logs.mkdir()
        (logs / 'runtime-forensics.jsonl').write_text('ABCDEFGHIJ')
        real_write = upgrade_os.write
        def hooked(fd, data):
            chunk = bytes(data)[:3]
            return real_write(fd, chunk)
        upgrade_os.write = hooked
        dest = self.root / 'copy-dest-short'
        try:
            upgrade_copy(self.home, dest)
        finally:
            upgrade_os.write = real_write
        self.assertEqual((dest / 'logs' / 'runtime-forensics.jsonl').read_text(), 'ABCDEFGHIJ')

    def test_forensics_copy_skips_when_nofollow_unavailable(self):
        secret = self.root / 'outside-nofollow'
        secret.mkdir()
        (secret / 'runtime-forensics.jsonl').write_text('OUTSIDE')
        logs = self.home / 'logs'
        if logs.exists() or logs.is_symlink():
            if logs.is_symlink() or logs.is_file():
                logs.unlink()
            else:
                shutil.rmtree(logs)
        logs.symlink_to(secret)
        g = upgrade_copy.__globals__
        had = hasattr(g['os'], 'O_NOFOLLOW')
        saved = getattr(g['os'], 'O_NOFOLLOW', None)
        if had:
            delattr(g['os'], 'O_NOFOLLOW')
        dest = self.root / 'copy-dest-nofollow'
        try:
            upgrade_copy(self.home, dest)
        finally:
            if had:
                g['os'].O_NOFOLLOW = saved
        self.assertFalse((dest / 'logs' / 'runtime-forensics.jsonl').exists())
        self.assertEqual((secret / 'runtime-forensics.jsonl').read_text(), 'OUTSIDE')


if __name__ == '__main__':
    unittest.main()

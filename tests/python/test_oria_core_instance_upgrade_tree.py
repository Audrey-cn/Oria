"""Exercise the shared admission policy through accounting, staging and restore."""
import importlib.util
import os
from pathlib import Path
import socket
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location(
    'upgrade_worker_fixture', Path(__file__).with_name('test_oria_core_instance_upgrade.py'))
worker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(worker)
tree = worker.namespace


class InstanceTreeTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.home = self.root / 'home'
        self.home.mkdir()

    def write(self, relative, content=b'data'):
        path = self.home / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(content)
        return path

    def assert_unsafe(self, relative, operation, *args, **kwargs):
        with self.assertRaises(worker.HistoryImportError) as exc:
            operation(*args, **kwargs)
        self.assertEqual(exc.exception.code, 'UNSAFE_PATH')
        self.assertEqual(str(exc.exception), 'Unsafe instance path: ' + relative)

    def test_all_transient_roots_skip_descendants_and_only_default_forensics_is_charged(self):
        for prefix in ('', 'profiles/agent'):
            for name in ('browser-profile', 'cache', 'tools', 'installs', 'image_cache',
                         'audio_cache', 'plugin-update-checks', 'runtime', 'logs'):
                self.write(Path(prefix) / name / 'discard', b'x' * 500)
                (self.home / prefix / name / 'unsafe').symlink_to('/missing-target')
            for name in ('gateway.pid', 'gateway.lock', 'gateway_state.json', 'gateway.sock.path'):
                self.write(Path(prefix) / name, b'pp')
        self.write('logs/runtime-forensics.jsonl', b'log')
        self.write('profiles/agent/logs/runtime-forensics.jsonl')
        self.write('profiles/agent/config.yaml', b'x')
        self.write('profiles/agent/state.db', b'db')
        self.write('profiles/agent/state.db-wal', b'wal')
        self.write('state.db', b'db')
        self.assertEqual(tree['upgrade_size'](self.home), 8)
        self.assertEqual(tree['upgrade_size'](self.home, include_forensics=True), 11)
        manifest = ['state.db', 'logs/runtime-forensics.jsonl', 'profiles/agent/config.yaml', 'profiles/agent/state.db']
        self.assertEqual(tree['upgrade_incoming_bound'](self.home, {}),
                         11 + tree['metadata_bytes_bound']({}, manifest))
        dest = self.root / 'copy'
        tree['upgrade_copy'](self.home, dest)
        self.assertEqual({f.relative_to(dest).as_posix() for f in dest.rglob('*') if f.is_file()},
                         {'logs/runtime-forensics.jsonl', 'profiles/agent/config.yaml'})

    def test_missing_and_external_links_preserved_without_reading_target(self):
        outside = self.root / 'outside'
        outside.write_text('secret external content')
        links = []
        for scope in ('skills', 'plugins', 'scripts', 'hooks', 'profiles/other/hooks'):
            directory = self.home / scope
            directory.mkdir(parents=True)
            (directory / 'external').symlink_to(outside)
            (directory / 'missing').symlink_to('../missing')
        self.assertEqual(tree['upgrade_size'](self.home), 0)
        dest = self.root / 'backup'
        tree['upgrade_copy'](self.home, dest, links)
        self.assertFalse(any(p.is_symlink() for p in dest.rglob('*')))
        stage = self.root / 'stage'
        tree['upgrade_copy'](dest, stage, from_backup=True)
        tree['restore_ecosystem_links'](stage, links)
        self.assertEqual(len(links), 10)
        for relative, text, _ in links:
            self.assertEqual(os.readlink(stage / relative), text)
            self.assertEqual(os.readlink(self.home / relative), text)

    def test_opaque_reparse_inside_ecosystem_skips_without_open(self):
        item = self.write('skills/vendor-entry')
        ordinary = item.lstat()
        def is_reparse(info):
            return (info.st_dev, info.st_ino) == (ordinary.st_dev, ordinary.st_ino)
        with patch.dict(tree, windows_reparse=is_reparse):
            links = []
            dest = self.root / 'backup'
            tree['upgrade_copy'](self.home, dest, links)
            self.assertFalse((dest / 'skills/vendor-entry').exists())
            self.assertEqual(links, [])
            self.assert_unsafe('skills/vendor-entry', tree['upgrade_size'], self.home, from_backup=True)

    def test_ecosystem_hardlinks_copy_independently_and_credentials_remain_strict(self):
        outside = self.root / 'asset'
        outside.write_text('payload')
        for prefix in ('skills', 'profiles/named/plugins'):
            directory = self.home / prefix
            directory.mkdir(parents=True)
            os.link(outside, directory / 'asset')
        dest = self.root / 'backup'
        tree['upgrade_copy'](self.home, dest)
        for match in dest.rglob('asset'):
            self.assertEqual(match.read_text(), 'payload')
            self.assertEqual(match.stat().st_nlink, 1)
        for name in ('state.db-wal', '.env', 'auth.json'):
            relative = 'skills/' + name
            os.link(outside, self.home / relative)
            self.assert_unsafe(relative, tree['upgrade_size'], self.home)
            (self.home / relative).unlink()

    def test_strict_backup_rejects_ecosystem_links_and_links_hidden_in_caches(self):
        for relative in ('skills/bad', 'profiles/p/cache/extra', 'logs/extra'):
            bad = self.home / relative
            bad.parent.mkdir(parents=True, exist_ok=True)
            bad.symlink_to('/missing')
            self.assert_unsafe(relative, tree['upgrade_size'], self.home, from_backup=True)
            bad.unlink()

    def test_fast_and_full_checks_locate_unsafe_path_without_following(self):
        for prefix in ('', 'profiles/p/'):
            (self.home / prefix).mkdir(parents=True, exist_ok=True)
            for name in ('skills', 'state.db-wal', 'config.yaml', 'auth.json', 'gateway.sock'):
                relative = prefix + name
                (self.home / relative).symlink_to('/private-credential-target')
                self.assert_unsafe(relative, tree['upgrade_size'], self.home)
                self.assert_unsafe(relative, tree['validate_fast_paths'], self.home, self.home / prefix)
                (self.home / relative).unlink()

    def test_symlink_stage_parent_cannot_redirect_link_creation(self):
        outside = self.root / 'outside'
        outside.mkdir()
        (self.home / 'skills').symlink_to(outside, target_is_directory=True)
        self.assert_unsafe('skills', tree['restore_ecosystem_links'], self.home,
                           [(Path('skills/bogus'), 'do-not-create', False)])
        self.assertEqual(list(outside.iterdir()), [])

    def test_core_hardlinks_and_unknown_links_are_strict(self):
        outside = self.root / 'private-file'
        outside.touch()
        for name in ('state.db', 'config.yaml'):
            entry = self.home / name
            os.link(outside, entry)
            self.assert_unsafe(name, tree['upgrade_size'], self.home)
            self.assert_unsafe(name, tree['validate_fast_paths'], self.home, self.home)
            entry.unlink()
        (self.home / 'memories').mkdir()
        for name in ('memories/link', 'redirected'):
            entry = self.home / name
            entry.symlink_to(self.root, target_is_directory=True)
            self.assert_unsafe(name, tree['upgrade_size'], self.home)
            entry.unlink()

    def test_unexpected_nested_database_is_rejected(self):
        for name in ('archives/state.db', 'profiles/p/memories/state.db'):
            entry = self.write(name)
            with self.assertRaises(worker.HistoryImportError) as result:
                tree['upgrade_size'](self.home)
            self.assertEqual(result.exception.code, 'UNSUPPORTED_SCHEMA')
            entry.unlink()

    @unittest.skipUnless(os.name == 'posix', 'Unix socket required')
    def test_control_socket_is_skipped_by_copy_but_prevents_online_activation(self):
        endpoint_path = self.write('gateway.sock')
        lstat = Path.lstat
        child_stat = tree['_child_stat']
        control = self.root / 'control'
        backups = self.root / 'backups'
        options = {'sourceHome': str(self.home), 'controlDir': str(control), 'backupDir': str(backups),
                   'identity': {'version': '1', 'commit': 'a', 'appVersion': '1'}}
        with socket.socket(socket.AF_UNIX) as endpoint:
            socket_info = os.fstat(endpoint.fileno())
            with patch.object(Path, 'lstat', lambda path: socket_info if path == endpoint_path else lstat(path)), \
                    patch.dict(tree, _child_stat=lambda path, fd: socket_info if path == endpoint_path
                               else child_stat(path, fd)), \
                    patch.dict(os.environ, {'ORIA_CORE_HOME': str(self.root / 'worker-home')}):
                target = self.root / 'copy'
                tree['upgrade_copy'](self.home, target)
                self.assertEqual(list(target.iterdir()), [])
                self.assert_unsafe('gateway.sock', worker.run, options)
        self.assertFalse(backups.exists())
        self.assertFalse(control.exists())

    @unittest.skipUnless(os.name == 'posix', 'Unix socket required')
    def test_socket_payloads_are_excluded_and_fifos_report_the_relative_path(self):
        (self.home / 'plugins').mkdir()
        endpoint_path = self.write('plugins/daemon.sock')
        child_stat = tree['_child_stat']
        # Use a real socket descriptor's metadata. This exercises the walker
        # even where the test process cannot bind filesystem sockets.
        with socket.socket(socket.AF_UNIX) as endpoint, patch.dict(tree, _child_stat=lambda path, fd:
                os.fstat(endpoint.fileno()) if path == endpoint_path else child_stat(path, fd)):
            self.assertEqual(tree['upgrade_size'](self.home), 0)
            target = self.root / 'backup'
            tree['upgrade_copy'](self.home, target)
            self.assertEqual(list((target / 'plugins').iterdir()), [])
        os.mkfifo(self.home / 'plugins' / 'bad')
        self.assert_unsafe('plugins/bad', tree['upgrade_size'], self.home)


if __name__ == '__main__':
    unittest.main()

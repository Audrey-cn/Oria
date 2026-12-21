"""Exercise path and handle identity in the actual upgrade worker."""
import importlib.util
import os
from pathlib import Path
import tempfile
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location(
    'upgrade_fixture', Path(__file__).with_name('test_oria_core_instance_upgrade.py'))
fixture = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fixture)
worker = fixture.namespace


class FileVersionTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name)
        self.name = worker['INIT_MARKER']
        self.source = self.home / self.name
        self.source.touch()
        # Make creation and modification observably distinct on NTFS.
        time.sleep(0.02)
        self.source.write_bytes(b'{"mode":"fresh","formatVersion":1}')
        self.info = self.source.lstat()

    def read(self):
        return worker['read_marker'](self.home, self.name)

    def copy(self):
        target = self.home / 'staged'
        parent = None if os.name == 'nt' else os.open(self.home, os.O_RDONLY | os.O_DIRECTORY)
        try:
            worker['_copy_open_file'](self.source, parent, self.info, target)
        finally:
            if parent is not None:
                os.close(parent)
        return target.read_bytes()

    def test_marker_after_write(self):
        self.assertEqual(self.read(), (self.name, {'mode': 'fresh', 'formatVersion': 1}))

    def test_backup_after_write(self):
        self.assertEqual(self.copy(), self.source.read_bytes())

    def alter_handle(self, field, after):
        real = os.fstat
        calls = 0

        def inspect(fd):
            nonlocal calls
            info = real(fd)
            if (info.st_dev, info.st_ino) != (self.info.st_dev, self.info.st_ino):
                return info
            calls += 1
            if calls <= after:
                return info
            fields = {k: getattr(info, k) for k in dir(info) if k.startswith('st_')}
            fields[field] += 1
            return SimpleNamespace(**fields)

        return patch.object(os, 'fstat', inspect)

    def test_rejects_changed_marker_metadata(self):
        for field in ('st_ino', 'st_size', 'st_mtime_ns', 'st_nlink'):
            with self.subTest(field=field), self.alter_handle(field, 0):
                with self.assertRaises(fixture.HistoryImportError) as caught:
                    self.read()
                self.assertEqual(caught.exception.code, 'UNSAFE_PATH')

    def test_rejects_handle_change_during_read(self):
        for action, code in ((self.read, 'UNSAFE_PATH'), (self.copy, 'SOURCE_BUSY')):
            with self.subTest(code=code), self.alter_handle('st_ctime_ns', 1):
                with self.assertRaises(fixture.HistoryImportError) as caught:
                    action()
                self.assertEqual(caught.exception.code, code)

    @unittest.skipUnless(os.name == 'nt', 'Windows path and handle timestamp convention')
    def test_requires_matching_creation_time(self):
        for action, code in ((self.read, 'UNSAFE_PATH'), (self.copy, 'SOURCE_BUSY')):
            with self.subTest(code=code), self.alter_handle('st_birthtime_ns', 0):
                with self.assertRaises(fixture.HistoryImportError) as caught:
                    action()
                self.assertEqual(caught.exception.code, code)

    def test_rejects_replaced_path_before_backup(self):
        self.source.rename(self.home / 'original')
        self.source.write_bytes((self.home / 'original').read_bytes())
        with self.assertRaises(fixture.HistoryImportError) as caught:
            self.copy()
        self.assertEqual(caught.exception.code, 'SOURCE_BUSY')
        self.assertFalse((self.home / 'staged').exists())

    @unittest.skipIf(os.name == 'nt', 'POSIX ctime must match at open')
    def test_posix_ctime_still_checked(self):
        with self.alter_handle('st_ctime_ns', 0):
            with self.assertRaises(fixture.HistoryImportError):
                self.read()


if __name__ == '__main__':
    unittest.main()

"""Deterministic initial-pin and classify/open races against the real copier."""
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
namespace = {'__name__': 'newcc_copy_test'}
exec(compile((ROOT / 'electron/modules/oria-engine/import-copy.py').read_text(),
             '<import-copy>', 'exec'), namespace)
Copier = namespace['Copier']
CopyError = namespace['CopyError']


class CopyPinTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='newcc-copy-test-')
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.ancestor = self.root / 'ancestor'
        self.source = self.ancestor / 'home'
        self.source.mkdir(parents=True)
        (self.source / 'SOUL.md').write_text('inside')
        self.outside = self.root / 'outside'
        (self.outside / 'home').mkdir(parents=True)
        (self.outside / 'home' / 'SOUL.md').write_text('OUTSIDE-FIXTURE')
        self.stage = self.root / 'stage'
        self.stage.mkdir()

    def copier(self, command='copy'):
        copier = Copier({'command': command, 'source': str(self.source),
                         'stage': str(self.stage), 'selection': {'config': False, 'cron': False}})
        copier.emit = lambda event: None
        self.addCleanup(copier.close)
        return copier

    def assert_changed(self, action):
        with self.assertRaises(CopyError) as caught:
            action()
        self.assertEqual(caught.exception.code, 'SOURCE_CHANGED')

    def assert_no_outside(self, directory):
        for path in directory.rglob('*'):
            if path.is_file():
                self.assertNotIn(b'OUTSIDE-FIXTURE', path.read_bytes())

    def test_source_and_instance_ancestor_swap_before_pin(self):
        for command in ('copy', 'copyTarget'):
            with self.subTest(command=command):
                copier = self.copier(command)

                def seam(name):
                    if name == 'beforePinRoot':
                        self.ancestor.rename(self.root / 'hidden')
                        self.ancestor.symlink_to(self.outside, target_is_directory=True)

                copier.seam = seam
                self.assert_changed(copier.run)
                self.assert_no_outside(self.stage)
                self.assertEqual(list(self.stage.iterdir()), [])
                self.ancestor.unlink()
                (self.root / 'hidden').rename(self.ancestor)

    def test_stage_ancestor_swap_before_pin_never_writes(self):
        self.stage = self.ancestor / 'stage'
        self.stage.mkdir()
        (self.outside / 'stage').mkdir()
        copier = self.copier()

        def seam(name):
            if name == 'beforePinStage':
                self.ancestor.rename(self.root / 'hidden')
                self.ancestor.symlink_to(self.outside, target_is_directory=True)

        copier.seam = seam
        self.assert_changed(copier.run)
        self.assertEqual(list((self.outside / 'stage').iterdir()), [])
        self.assertEqual(list((self.root / 'hidden' / 'stage').iterdir()), [])

    def test_real_directory_replacement_must_match_original_leaf(self):
        copier = self.copier()

        def seam(name):
            if name == 'beforePinRoot':
                self.source.rename(self.ancestor / 'hidden')
                self.source.mkdir()
                (self.source / 'SOUL.md').write_text('OUTSIDE-FIXTURE')

        copier.seam = seam
        self.assert_changed(copier.run)
        self.assert_no_outside(self.stage)

    def test_legitimate_ancestor_alias_succeeds(self):
        alias = self.root / 'alias'
        alias.symlink_to(self.ancestor, target_is_directory=True)
        self.source = alias / 'home'
        copier = self.copier()
        copier.run()
        self.assertEqual((self.stage / 'SOUL.md').read_text(), 'inside')

    def test_growth_between_classify_and_open(self):
        for stream in (False, True):
            with self.subTest(stream=stream):
                name = 'state.db' if stream else 'config.yaml'
                file = self.source / name
                file.write_bytes(b'x')
                copier = self.copier()
                copier.pin_root('source-home')
                copier.pin_stage()
                classified = file.stat()
                real_open = os.open

                def grow(path, *args, **kwargs):
                    if path == name:
                        file.write_bytes(b'grown-past-limit')
                    return real_open(path, *args, **kwargs)

                with patch.object(os, 'open', grow), patch.dict(namespace, PARSE_LIMIT=8):
                    if stream:
                        action = lambda: copier.copy_stream(
                            copier.root_fd, name, classified, name, 8, name, None)
                    else:
                        action = lambda: copier.read_verified(
                            copier.root_fd, name, classified, name, None)
                    self.assert_changed(action)
                self.assertFalse((self.stage / name).exists())


if __name__ == '__main__':
    unittest.main()

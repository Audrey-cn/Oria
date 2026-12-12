"""Exercise the staging transformation without reading any real SDK or user profile."""

import importlib.util
from pathlib import Path
import py_compile
import runpy
import subprocess
import sys
import tempfile
import unittest
import zipfile


compact = runpy.run_path(
    str(Path(__file__).resolve().parents[2] / "tools" / "compact-messaging-sdks.py")
)["compact"]


class CompactMessagingSdksTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.package = self.root / "demo"
        (self.package / "adapter").mkdir(parents=True)
        self.source = self.package / "adapter" / "api.py"
        for file, source in [
            (
                self.package / "__init__.py",
                "__version__ = '1'\nfrom .adapter import answer\n",
            ),
            (self.package / "adapter" / "__init__.py", "from .api import answer\n"),
            (self.source, "answer = 42\n"),
        ]:
            file.write_text(source, encoding="utf8")
            py_compile.compile(
                str(file),
                doraise=True,
                invalidation_mode=py_compile.PycInvalidationMode.CHECKED_HASH,
            )
        self.pyc = Path(importlib.util.cache_from_source(str(self.source)))

    def test_isolated_import_keeps_source_and_bytecode(self):
        before = self.source.read_bytes(), self.pyc.read_bytes()
        compact(self.package, self.root)
        self.assertFalse(self.source.exists())
        with zipfile.ZipFile(self.package / "modules.zip") as archive:
            self.assertEqual(
                (archive.read("adapter/api.py"), archive.read("adapter/api.pyc")),
                before,
            )
        subprocess.run(
            [
                sys.executable,
                "-I",
                "-B",
                "-S",
                "-c",
                "import sys;sys.path.insert(0,sys.argv[1]);import demo.adapter.api as m;"
                "assert m.answer == 42 and 'modules.zip' in m.__file__",
                str(self.root),
            ],
            check=True,
            timeout=15,
        )
        self.assertFalse((self.package / "adapter").exists())

    def test_rejects_missing_cache_without_touching_original(self):
        self.pyc.unlink()
        with self.assertRaisesRegex(ValueError, "bytecode"):
            compact(self.package, self.root)
        self.assertTrue(self.source.is_file())
        self.assertFalse((self.package / "modules.zip").exists())

    def test_ignores_nothing_when_sdk_adds_native_or_resource_files(self):
        (self.package / "data.json").write_bytes(b"{}")
        with self.assertRaisesRegex(ValueError, "resource"):
            compact(self.package, self.root)
        self.assertTrue(self.pyc.is_file())

    def test_rejects_inputs_outside_staging(self):
        with self.assertRaisesRegex(ValueError, "location"):
            compact(self.package, self.root / "other")
        self.assertTrue(self.source.is_file())

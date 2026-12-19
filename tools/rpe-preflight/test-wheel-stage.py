"""Read-only tests for the ZIP creator-byte normalization; no package install."""
from hashlib import sha256
from io import BytesIO
from pathlib import Path
from runpy import run_path
import unittest
from zipfile import ZipFile, ZipInfo

normalize = run_path(str(Path(__file__).with_name("stage-candidate.py")))["canonical_wheel_bytes"]


def wheel(system, payload=b"test fixture"):
    buf = BytesIO()
    with ZipFile(buf, "w") as archive:
        for name in ("sample/module.py", "sample-1.0.dist-info/RECORD"):
            entry = ZipInfo(name, (2026, 12, 19, 0, 0, 0))
            entry.create_system = system
            entry.external_attr = 0o100644 << 16
            archive.writestr(entry, payload)
    return buf.getvalue()


class WheelCreatorTest(unittest.TestCase):
    def test_only_central_creator_bytes_are_normalized(self):
        expected = wheel(3)
        digest = sha256(expected).hexdigest()
        self.assertEqual(normalize(wheel(0), digest, "win32"), expected)
        self.assertEqual(normalize(expected, digest, "linux"), expected)

    def test_payload_changes_are_not_accepted(self):
        with self.assertRaisesRegex(ValueError, "checksum mismatch"):
            normalize(wheel(0, b"different"), sha256(wheel(3)).hexdigest(), "win32")

    def test_other_platform_never_normalizes_a_mismatch(self):
        with self.assertRaisesRegex(ValueError, "checksum mismatch"):
            normalize(wheel(0), sha256(wheel(3)).hexdigest(), "darwin")


if __name__ == "__main__":
    unittest.main()

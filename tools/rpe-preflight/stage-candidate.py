"""Stage only a pre-audited RPE wheel in a disposable Oria checkout."""
import hashlib
from io import BytesIO
from pathlib import Path
import re
from struct import unpack_from
import sys
from zipfile import ZipFile
from zlib import ZLIB_RUNTIME_VERSION


def canonical_wheel_bytes(raw, expected_sha, platform=sys.platform):
    """Restore Unix ZIP creator metadata only if it yields the exact audited wheel."""
    found = hashlib.sha256(raw).hexdigest()
    if found == expected_sha:
        return raw

    # CPython sets ZipInfo.create_system to 0 on Windows, and 3 on Linux/macOS.
    # Never rewrite payloads, compressed bytes, filenames, modes or RECORD.
    if platform != "win32":
        raise ValueError(f"Wheel checksum mismatch: expected {expected_sha}; got {found}")

    central_signature = b"PK\x01\x02"
    end_signature = b"PK\x05\x06"
    patched = bytearray(raw)
    with ZipFile(BytesIO(raw)) as archive:
        records = archive.infolist()
        if (not records or archive.comment or len({r.filename for r in records}) != len(records)
                or archive.testzip() is not None):
            raise ValueError("Unexpected wheel ZIP structure")
        cursor = archive.start_dir
        count = 0
        for record in records:
            if raw[cursor:cursor + 4] != central_signature or cursor + 46 > len(raw):
                raise ValueError("Invalid wheel central directory")
            if record.create_system == 0 and raw[cursor + 5] == 0:
                patched[cursor + 5] = 3
                count += 1
            elif record.create_system != 3:
                raise ValueError("Unexpected wheel ZIP creator system")
            sizes = unpack_from("<HHH", raw, cursor + 28)
            cursor += 46 + sum(sizes)
        if raw[cursor:cursor + 4] != end_signature or cursor + 22 != len(raw):
            raise ValueError("Unexpected wheel ZIP end record")

    normalized = hashlib.sha256(patched).hexdigest()
    if not count or normalized != expected_sha:
        raise ValueError(
            f"Wheel checksum mismatch: expected {expected_sha}; got {found}; "
            f"after {count} creator-byte changes got {normalized}; zlib={ZLIB_RUNTIME_VERSION}"
        )
    print(f"Canonicalized {count} Windows ZIP creator bytes; exact audited wheel SHA verified")
    return bytes(patched)


def supported_version(version):
    return re.fullmatch(r'2\.5\.(?:0|[1-9][0-9]{0,6})(?:rc[1-9][0-9]{0,5})?', version) is not None


def main():
    output, wheel, version, digest = sys.argv[1:]
    if not supported_version(version):
        raise ValueError("Expected a canonical candidate version")
    wheel = Path(wheel)
    if wheel.name != f"rpe_harness-{version}-py3-none-any.whl":
        raise ValueError("Unexpected candidate filename")
    canonical = canonical_wheel_bytes(wheel.read_bytes(), digest)
    lock = Path(__file__).resolve().parents[2] / "runtime/rpe-wheels/requirements.txt"
    original = lock.read_bytes()
    pins = [line for line in original.splitlines() if line.startswith(b"rpe-harness==")]
    if len(pins) != 1 or not re.fullmatch(rb"rpe-harness==[0-9]+\.[0-9]+\.[0-9]+ --hash=sha256:[0-9a-f]{64}", pins[0]):
        raise ValueError("Expected a single stable bundled RPE pin")
    target = Path(output)
    target.mkdir(parents=True, exist_ok=False)
    (target / wheel.name).write_bytes(canonical)
    next_pin = f"rpe-harness=={version} --hash=sha256:{digest}".encode("ascii")
    (target / "requirements.txt").write_bytes(original.replace(pins[0], next_pin))
    print(f"Verified candidate {version} {digest}; stable checkout unchanged")


if __name__ == "__main__":
    main()

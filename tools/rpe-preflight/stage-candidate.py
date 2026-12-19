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


def main():
    oria, wheel, version, digest = sys.argv[1:]
    assert re.fullmatch(r'(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)rc[1-9]\d*', version)
    assert re.fullmatch(r'[0-9a-f]{64}', digest)
    wheel = Path(wheel)
    assert wheel.name == f"rpe_harness-{version}-py3-none-any.whl"
    raw = wheel.read_bytes()
    canonical = canonical_wheel_bytes(raw, digest)
    root = Path(oria) / "runtime" / "rpe-wheels"
    lock = root / "requirements.txt"
    original = lock.read_bytes()
    baseline = b"rpe-harness==2.4.2 --hash=sha256:6a91f201303220759fdac9509c5cd600b0148a13466a482c4dec29a3e9f799cb"
    assert original.count(baseline) == 1 and original.splitlines().count(baseline) == 1
    next_pin = f"rpe-harness=={version} --hash=sha256:{digest}".encode("ascii")
    assert not (root / wheel.name).exists()
    if canonical != raw:
        wheel.write_bytes(canonical)
    (root / wheel.name).write_bytes(canonical)
    lock.write_bytes(original.replace(baseline, next_pin))
    print(f"staged {version} {digest}; stable dependencies unchanged")


if __name__ == "__main__":
    main()

"""Stage a pre-audited RPE wheel in a disposable Oria checkout; never writes a release."""
import hashlib
from pathlib import Path
import re
import shutil
import sys

oria, wheel, version, digest = sys.argv[1:]
assert re.fullmatch(r'(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)rc[1-9]\d*', version)
assert re.fullmatch(r'[0-9a-f]{64}', digest)
wheel = Path(wheel)
assert wheel.name == f"rpe_harness-{version}-py3-none-any.whl"
assert hashlib.sha256(wheel.read_bytes()).hexdigest() == digest
root = Path(oria) / "runtime" / "rpe-wheels"
lock = root / "requirements.txt"
original = lock.read_bytes()
baseline = b"rpe-harness==2.4.2 --hash=sha256:6a91f201303220759fdac9509c5cd600b0148a13466a482c4dec29a3e9f799cb"
assert original.count(baseline) == 1 and original.splitlines().count(baseline) == 1
next_pin = f"rpe-harness=={version} --hash=sha256:{digest}".encode("ascii")
assert not (root / wheel.name).exists()
shutil.copyfile(wheel, root / wheel.name)
lock.write_bytes(original.replace(baseline, next_pin))
print(f"staged {version} {digest}; stable dependencies unchanged")

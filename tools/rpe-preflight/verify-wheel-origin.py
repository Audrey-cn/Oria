"""Compare the exact candidate wheel to the RPE files loaded by a staged interpreter."""
import hashlib
import importlib.metadata as metadata
import json
from pathlib import Path
import sys
from zipfile import ZipFile

from importlib.util import find_spec

wheel, expected_sha, expected_version = sys.argv[1:]
wheel = Path(wheel)
sha = hashlib.sha256(wheel.read_bytes()).hexdigest()
if sha != expected_sha:
    raise SystemExit("RPE wheel SHA-256 did not match the fixed candidate")
dist = metadata.distribution("rpe-harness")
if dist.version != expected_version:
    raise SystemExit(f"RPE version mismatch: {dist.version}")
site = Path(dist.locate_file("")).resolve()
prefix = Path(sys.prefix).resolve()
module = Path(find_spec("rpe_harness").origin).resolve()
mcp = Path(find_spec("rpe_harness.mcp_server").origin).resolve()
if not all(p.is_relative_to(prefix) for p in (site, module, mcp)):
    raise SystemExit("RPE import or metadata resolved outside the staged environment")
if module != (site / "rpe_harness" / "__init__.py").resolve() or mcp != (site / "rpe_harness" / "mcp_server.py").resolve():
    raise SystemExit("RPE import did not resolve to the distribution being compared")
with ZipFile(wheel) as z:
    files = sorted(n for n in z.namelist() if not n.endswith("/") and (
        n.startswith("rpe_harness/") or n.endswith((".dist-info/METADATA", ".dist-info/WHEEL"))
    ))
    if not any(n.endswith("/mcp_server.py") for n in files) or not any(n.endswith(".dist-info/METADATA") for n in files):
        raise SystemExit("RPE wheel is missing required code or metadata")
    for name in files:
        path = (site / name).resolve()
        if not path.is_relative_to(site) or path.read_bytes() != z.read(name):
            raise SystemExit(f"Installed wheel content mismatch: {name}")
    print(json.dumps({
        "version": dist.version, "wheelSha256": sha, "verifiedInstalledFiles": len(files),
        "python": sys.version.split()[0], "platform": sys.platform, "fromStagedPrefix": True,
    }, sort_keys=True))

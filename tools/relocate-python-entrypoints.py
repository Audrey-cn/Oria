"""Relocate uv-installed commands in the verified packaging tree before sealing it."""

import base64
import csv
import hashlib
import io
import os
from pathlib import Path
import re
import stat
import sys
import tempfile
import zipfile


MARKER = b"oria-core-build"
# Isolated mode ignores PYTHONUTF8. Windows otherwise encodes redirected CLI
# output using the system code page, which can fail even on version strings.
WIN_FLAGS = "-I -B -X utf8"
WIN_HEADER = rb"#!<launcher_dir>\..\python.exe " + WIN_FLAGS.encode() + b"\n"


def metadata(data):
    digest = base64.urlsafe_b64encode(hashlib.sha256(data).digest()).rstrip(b"=")
    return ["sha256=" + digest.decode("ascii"), str(len(data))]


def replace_copy(path, data):
    # A staged file may share an inode with a cache or development tree.
    mode = stat.S_IMODE(path.stat().st_mode)
    fd, name = tempfile.mkstemp(dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(data)
        os.chmod(name, mode)
        os.replace(name, path)
    finally:
        Path(name).unlink(missing_ok=True)


def check_path(path, root):
    if path.resolve(strict=True) != path or not path.is_relative_to(root):
        raise ValueError(f"Unexpected link in Python staging tree: {path.name}")


def script_body(raw, target, minor):
    line, sep, rest = raw.partition(b"\n")
    # uv may use a shell trampoline when the interpreter path contains spaces.
    if line == b"#!/bin/sh":
        line, sep, rest = rest.partition(b"\n")
        end, _, rest = rest.partition(b"\n")
        if not line.startswith(b"'''exec' ") or not line.endswith(b' "$0" "$@"') or end != b"' '''":
            raise ValueError("Unexpected Python shell trampoline")
        line = b"#!" + line[len(b"'''exec' "):-len(b' "$0" "$@"')]
    executable = line[2:].rstrip(b"\r").strip(b'"').replace(b"\\", b"/")
    suffix = "python.exe" if target.startswith("win32-") else f"bin/python{minor}"
    pattern = rf".*/oria-core-build/{re.escape(target)}-staging-[^/]+/extract/python/{re.escape(suffix)}"
    if not line.startswith(b"#!") or not sep or not re.fullmatch(pattern.encode(), executable):
        raise ValueError("Unexpected prepared Python interpreter")
    if not rest or MARKER in rest:
        raise ValueError("Invalid Python command body")
    return rest


def windows_launcher(raw, site, root, target, minor):
    # Use the pinned pip-vendored distlib template and its <launcher_dir>
    # convention. Rebuild from the original entry point, not the uv PE stub
    # which also embeds the build interpreter outside the zip archive.
    name = {"win32-x64": "t64.exe", "win32-arm64": "t64-arm.exe"}.get(target)
    if not name:
        raise ValueError(f"No packaged console launcher for {target}")
    template = site / "pip/_vendor/distlib" / name
    check_path(template, root)
    stub = template.read_bytes()
    if not stub.startswith(b"MZ") or MARKER in stub:
        raise ValueError("Invalid bundled distlib template")
    with zipfile.ZipFile(io.BytesIO(raw)) as archive:
        if archive.namelist() != ["__main__.py"] or archive.infolist()[0].file_size > 1_048_576:
            raise ValueError("Unexpected Windows Python entry point")
        body = script_body(archive.read("__main__.py"), target, minor)
    compile(body, "__main__.py", "exec")
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        entry = zipfile.ZipInfo("__main__.py")
        entry.create_system = 0
        archive.writestr(entry, body)
    return stub + WIN_HEADER + buffer.getvalue()


def update_records(site, root, prefix, changes):
    pending = {prefix + path.name: (metadata(old), metadata(new))
               for path, (old, new) in changes.items()}
    updates = {}
    for record in site.glob("*.dist-info/RECORD"):
        check_path(record, root)
        raw = record.read_bytes()
        if prefix.encode() not in raw.replace(b"\\", b"/"):
            continue
        rows = list(csv.reader(io.StringIO(raw.decode("utf-8"), newline="")))
        changed = False
        for row in rows:
            key = row[0].replace("\\", "/") if row else ""
            if key not in pending:
                continue
            old, new = pending[key]
            if row[1:] != old:
                raise ValueError(f"Stale or duplicate RECORD entry: {key}")
            row[1:] = new
            pending[key] = (None, new)
            changed = True
        if changed:
            out = io.StringIO(newline="")
            csv.writer(out, lineterminator="\r\n" if b"\r\n" in raw else "\n").writerows(rows)
            updates[record] = out.getvalue().encode("utf-8")
    missing = [name for name, (old, _) in pending.items() if old is not None]
    if missing:
        raise ValueError(f"Missing RECORD entries: {missing}")
    return updates


def relocate(site, root, target, minor):
    if not re.fullmatch(r"3\.\d+", minor):
        raise ValueError("Invalid Python version")
    windows = target.startswith("win32-")
    scripts = root / ("Scripts" if windows else "bin")
    expected_site = root / ("Lib" if windows else f"lib/python{minor}") / "site-packages"
    if site != expected_site:
        raise ValueError("Inconsistent Python site-packages path")
    check_path(scripts, root)
    check_path(site, root)
    sibling = "../python.exe" if windows else f"python{minor}"
    flags = WIN_FLAGS if windows else "-I -B"
    header = (f"#!/bin/sh\n'''exec' \"$(/usr/bin/dirname \"$0\")/{sibling}\""
              f" {flags} \"$0\" \"$@\"\n' '''\n").encode()
    changes = {}
    for path in scripts.iterdir():
        if path.is_symlink():
            # The standalone distribution has relative python3, idle3 etc. aliases.
            if not path.resolve(strict=True).is_relative_to(scripts):
                raise ValueError(f"External command alias: {path.name}")
            continue
        if not path.is_file() or path.name in (f"python{minor}", "oria-engine"):
            continue
        raw = path.read_bytes()
        if MARKER not in raw:
            if re.match(rb"#!(?:[A-Za-z]:)?[/\\].*python[0-9.]*[^\n]*\n", raw):
                raise ValueError(f"Unexpected absolute Python command: {path.name}")
            continue
        if windows and raw.startswith(b"MZ"):
            new = windows_launcher(raw, site, root, target, minor)
        else:
            new = header + script_body(raw, target, minor)
            compile(new, path.name, "exec")
        changes[path] = (raw, new)

    # Validate ownership and digests of every changed command before any write.
    prefix = "../../Scripts/" if windows else "../../../bin/"
    records = update_records(site, root, prefix, changes)
    for path, (_, new) in changes.items():
        replace_copy(path, new)
    for path, new in records.items():
        replace_copy(path, new)
    print(f"Relocated {len(changes)} Python commands in {len(records)} RECORD files ({target})")


if __name__ == "__main__":
    site_arg, root_arg, target_arg, minor_arg = sys.argv[1:]
    root_dir = Path(root_arg).resolve(strict=True)
    relocate(root_dir / Path(site_arg).relative_to(root_arg), root_dir, target_arg, minor_arg)

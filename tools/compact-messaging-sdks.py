"""Store the two pinned pure-Python SDKs in per-package, lazy zipimport archives.

Only run on the verified staging copy, after checked-hash compilation and
before sealing. No sys.path hook, first-run extraction or writable cache.
"""

import importlib.util
from pathlib import Path
import py_compile
import shutil
import sys
import zipfile


def compact(package: Path, python_root: Path) -> None:
    init = package / "__init__.py"
    if (
        package.is_symlink()
        or init.is_symlink()
        or not package.resolve().is_relative_to(python_root.resolve())
    ):
        raise ValueError(f"Unexpected SDK location: {package.name}")
    original = init.read_bytes()
    # The initializers of these pinned versions start directly with imports
    # or __version__. Refuse structural changes rather than silently rewriting.
    if (
        not original.startswith((b"from . import ws", b"__version__ = "))
        or b"__path__" in original
    ):
        raise ValueError(f"Review updated SDK initializer: {package.name}")
    sources = []
    caches = set()
    for item in sorted(package.rglob("*")):
        if item.is_symlink():
            raise ValueError(f"Unexpected SDK symlink: {item}")
        if item.is_dir():
            continue
        if item.suffix == ".py":
            sources.append(item)
        elif item.suffix == ".pyc":
            caches.add(item)
        else:
            raise ValueError(f"Review new SDK resource: {item}")
    if caches != {Path(importlib.util.cache_from_source(str(src))) for src in sources}:
        raise ValueError(f"Incomplete or unexpected SDK bytecode: {package.name}")

    archive = package / "modules.zip"
    with zipfile.ZipFile(archive, "x") as bundle:
        for src in sources:
            if src == init:
                continue
            name = src.relative_to(package).as_posix()
            cache = Path(importlib.util.cache_from_source(str(src)))
            # zipimport expects adjacent .pyc entries. Keep the audited source
            # beside each cache for checked-hash validation and introspection.
            for entry, data in (
                (name, src.read_bytes()),
                (name + "c", cache.read_bytes()),
            ):
                info = zipfile.ZipInfo(entry)
                info.create_system = 3
                info.external_attr = 0o100644 << 16
                bundle.writestr(
                    info, data, compress_type=zipfile.ZIP_DEFLATED, compresslevel=6
                )

    with zipfile.ZipFile(archive) as bundle:
        if (
            len(bundle.namelist()) != 2 * (len(sources) - 1)
            or bundle.testzip() is not None
        ):
            raise ValueError(f"SDK archive failed verification: {package.name}")
    # Mount only when the adapter is actually imported. Adding a .pth would
    # force every unrelated short-lived gateway helper to index 22k entries.
    init.write_bytes(b'__path__.insert(0, __path__[0] + "/modules.zip")\n' + original)
    py_compile.compile(
        str(init),
        dfile="python/" + init.relative_to(python_root).as_posix(),
        doraise=True,
        invalidation_mode=py_compile.PycInvalidationMode.CHECKED_HASH,
    )
    for child in package.iterdir():
        if child not in (init, archive) and child.name != "__pycache__":
            if child.is_dir():
                shutil.rmtree(child)
            else:
                child.unlink()
    for cache in (package / "__pycache__").iterdir():
        if cache != Path(importlib.util.cache_from_source(str(init))):
            cache.unlink()


if __name__ == "__main__":
    site, root = map(Path, sys.argv[1:])
    for sdk in ("lark_oapi", "alibabacloud_dingtalk"):
        compact(site / sdk, root)

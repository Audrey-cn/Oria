"""Desktop bridge lookup without importing platform adapters or Profile settings."""

from __future__ import annotations

import os
from pathlib import Path


def packaged_bridge_node(core: Path) -> str | None:
    """Run ONLY the sealed desktop bridge under Electron. Never search PATH or profile settings."""
    import hashlib
    import sys

    runtime = core.parent
    resources = runtime.parent
    if (
        core.name != "core"
        or runtime.name != "oria-engine"
        or resources.name.lower() != "resources"
        or not (runtime / "source-artifact.json").is_file()
        or not Path(sys.executable).resolve().is_relative_to(runtime / "python")
    ):
        return None
    bridge = core / "scripts" / "whatsapp-bridge"
    modules = bridge / "node_modules"
    stamp = modules / ".hermes-pkg-hash"
    if sys.platform == "darwin":
        binary = resources.parent / "MacOS" / "Oria"
    else:
        binary = resources.parent / ("Oria.exe" if sys.platform == "win32" else "oria")
    try:
        if (
            binary.is_file()
            and binary.resolve() == binary
            and os.access(binary, os.X_OK)
            and stamp.resolve(strict=True) == stamp
            and stamp.read_text().strip()
            == hashlib.sha256((bridge / "package.json").read_bytes()).hexdigest()[:16]
        ):
            return str(binary)
    except (ValueError, OSError, RuntimeError):
        pass
    return None

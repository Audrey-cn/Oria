"""Resolve ORIA_CORE_HOME for standalone skill scripts.

Skill scripts may run outside the Hermes process (e.g. system Python,
nix env, CI) where ``oria_core_constants`` is not importable.  This module
provides the same ``get_oria_core_home()`` and ``display_oria_core_home()``
contracts as ``oria_core_constants`` without requiring it on ``sys.path``.

When ``oria_core_constants`` IS available it is used directly so that any
future enhancements (profile resolution, Docker detection, etc.) are
picked up automatically.  The fallback path replicates the core logic
from ``oria_core_constants.py`` using only the stdlib.

All scripts under ``google-workspace/scripts/`` should import from here
instead of duplicating the ``ORIA_CORE_HOME = Path(os.getenv(...))`` pattern.
"""

from __future__ import annotations

import os
from pathlib import Path

try:
    from oria_core_constants import display_oria_core_home
    from oria_core_constants import get_oria_core_home
except (ModuleNotFoundError, ImportError):

    def get_oria_core_home() -> Path:
        """Return the Hermes home directory (default: ~/.oria-core).

        Mirrors ``oria_core_constants.get_oria_core_home()``."""
        val = os.environ.get("ORIA_CORE_HOME", "").strip()
        return Path(val) if val else Path.home() / ".oria-core"

    def display_oria_core_home() -> str:
        """Return a user-friendly ``~/``-shortened display string.

        Mirrors ``oria_core_constants.display_oria_core_home()``."""
        home = get_oria_core_home()
        try:
            return "~/" + home.relative_to(Path.home()).as_posix()
        except ValueError:
            return str(home)

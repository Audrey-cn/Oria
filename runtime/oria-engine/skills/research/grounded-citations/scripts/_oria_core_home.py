"""Resolve ORIA_CORE_HOME for standalone skill scripts.

Skill scripts may run outside the Hermes process (system Python, nix env,
CI) where ``oria_core_constants`` is not importable.  This module provides the
same ``get_oria_core_home()`` contract without requiring it on ``sys.path``.

When ``oria_core_constants`` IS available it is used directly so profile
resolution and any future enhancements are picked up automatically.
"""

from __future__ import annotations

import os
from pathlib import Path

try:
    from oria_core_constants import get_oria_core_home
except (ModuleNotFoundError, ImportError):

    def get_oria_core_home() -> Path:
        """Return the Hermes home directory (default: ``~/.oria-core``)."""
        val = os.environ.get("ORIA_CORE_HOME", "").strip()
        return Path(val) if val else Path.home() / ".oria-core"

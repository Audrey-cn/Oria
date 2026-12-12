"""Oversized hook-injected context spilling, exposed to agent-layer callers.

The implementation lives in :mod:`tools.hook_output_spill` — the module the hook runner imports —
because it depends on the tool-output limit coercion and the spill-safety writers. This module is
the canonical agent-side import surface so callers do not reach across layers.
"""

from __future__ import annotations

from tools.hook_output_spill import (
    DEFAULT_ENABLED,
    DEFAULT_MAX_CHARS,
    DEFAULT_PREVIEW_HEAD,
    DEFAULT_PREVIEW_TAIL,
    get_spill_config,
    spill_if_oversized,
)

__all__ = [
    "DEFAULT_ENABLED",
    "DEFAULT_MAX_CHARS",
    "DEFAULT_PREVIEW_HEAD",
    "DEFAULT_PREVIEW_TAIL",
    "get_spill_config",
    "spill_if_oversized",
]

"""Credential-free startup phase diagnostics, enabled by the desktop supervisor."""
from __future__ import annotations

import os
import sys
import time


class StartupTiming:
    def __init__(self, surface: str):
        self.surface = surface
        self.started = self.previous = time.perf_counter()
        self.enabled = os.environ.get("NEW_CC_ORIA_CORE_STARTUP_TIMING") == "1"

    def mark(self, phase: str) -> None:
        now = time.perf_counter()
        if self.enabled:
            # Diagnostics must never affect readiness or enter the JSON-RPC pipe.
            try:
                print(f"[OriaCoreStartup] {self.surface}.{phase} "
                      f"total={(now - self.started) * 1000:.1f}ms "
                      f"step={(now - self.previous) * 1000:.1f}ms", file=sys.stderr, flush=True)
            except (OSError, ValueError):
                pass
        self.previous = now

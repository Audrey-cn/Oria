"""Cron-fire admission guard — makes a fire visible before the scheduler claims it.

An external fire is verified and durably claimed before the provider registers its run, so the
scheduler's running-job registry can report zero work while a fire is still waiting out startup or
a busy ledger. A shutdown drain or a scale-to-zero suspend that read only that registry could then
stop the gateway out from under the claim. This counter is module-level (not adapter-owned) because
the adapter map is cleared during shutdown while the claim is still in flight.

``_ADMISSIONS`` is reserved by the api_server fire handler and handed off to the detached run; the
run's done callback is the only releaser once detached.
"""

from __future__ import annotations

import contextlib
import logging
import threading
from typing import Iterator

logger = logging.getLogger(__name__)


class _Admissions:
    """Fires from admission until the end of their run, across the claim's awaits."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._count = 0

    def count(self) -> int:
        with self._lock:
            return self._count

    def release(self) -> None:
        with self._lock:
            self._count -= 1

    @contextlib.contextmanager
    def reserve(self) -> Iterator[dict]:
        """Count one fire; the caller sets ``handoff["detached"]`` once its run owns release."""
        with self._lock:
            self._count += 1
        handoff = {"detached": False}
        try:
            yield handoff
        finally:
            if not handoff["detached"]:
                self.release()


_ADMISSIONS = _Admissions()


def admissions_in_flight() -> int:
    """Fires admitted on this process whose run has not finished."""
    return _ADMISSIONS.count()

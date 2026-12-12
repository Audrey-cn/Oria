"""Hold a fresh turn behind a context compression that is still committing (#134239).

A compression can outlive the turn that started it, so a message arriving right after the turn
ended finds the session idle while the compression lock is still held. Started at once, that turn
loads the transcript the compression is about to replace, and its own compression later commits
that pre-commit snapshot. The running-session path already demotes for this (#56391); the
fresh-turn path waits here, up to the same turn-hold budget hygiene uses for its own compression
(``compression.hygiene_max_turn_hold_seconds``), so a compression that commits inside the budget
is the history the turn loads. Past the budget the turn proceeds as documented: the compression's
watermark-fenced commit keeps the turn's rows as concurrent tail.
"""

from __future__ import annotations

import asyncio
import logging
import time
from typing import Any

logger = logging.getLogger(__name__)

# Matches the hygiene inline wait's short poll: a /stop is never stuck behind a long sleep.
_POLL_SECONDS = 0.25


async def hold_for_inflight_compression(runner: Any, session_key: str, run_generation: int) -> bool:
    """Wait while another compression holds this session's lock; False when /stop or /new
    displaced the turn during the wait (the caller drops it), True to start the turn."""
    if not runner._is_session_run_current(session_key, run_generation):
        return False
    started = time.monotonic()
    budget = await asyncio.to_thread(_hygiene_turn_hold_budget)
    deadline = started + budget
    try:
        async with asyncio.timeout_at(asyncio.get_running_loop().time() + max(0, deadline - time.monotonic())):
            while (runner._is_session_run_current(session_key, run_generation)
                   and await runner._session_has_compression_in_flight(session_key)):
                await asyncio.sleep(_POLL_SECONDS)
    except TimeoutError:
        logger.info("Compression check reached the %.1fs hold budget for %s", budget, session_key)
    return runner._is_session_run_current(session_key, run_generation)


def _hygiene_turn_hold_budget() -> float:
    from gateway.run import _load_gateway_config
    try:
        return max(0.0, float((_load_gateway_config().get("compression") or {}).get(
            "hygiene_max_turn_hold_seconds", 10.0)))
    except (AttributeError, TypeError, ValueError):
        return 10.0

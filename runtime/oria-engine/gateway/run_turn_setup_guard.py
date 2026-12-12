"""The pre-agent setup guard (#138358): session resolve, turn prepare and the ``agent:start`` hooks
run before the inactivity watchdog exists, so a hang there held the turn's slot (and the session's
durable FIFO behind it) forever. The guard bounds that phase and lets /stop or /new end it.

It runs on the turn's own task, so ContextVars set during prepare stay visible to the agent run.
Ending setup cancels that task and converts the cancellation at the guard, so the turn returns
normally: its finally blocks release the slot, lease and marker, and a FIFO drain awaiting it
settles the admission and moves on.
"""

from __future__ import annotations

import asyncio
import logging
import traceback
from contextlib import asynccontextmanager

logger = logging.getLogger("gateway.run")

_TIMEOUT = "timeout"
_STOPPED = "stopped"
# A /stop or /new gives setup this long to reach the agent, where the Stop is delivered as for any
# running turn (the authority latches it for adoption, and a moved route drops the claim). Only a
# setup still running past it, the wedge, is cancelled.
STOP_GRACE_S = 3.0


class PreagentSetupStopped(Exception):
    """/stop or /new ended the turn while it was still in setup; their own reply already told the user."""


class PreagentSetupTimeout(Exception):
    """Setup outlived ``ORIA_CORE_AGENT_TIMEOUT``. Not a ``TimeoutError``: setup's own timeouts (the
    turn lease's ``TurnLeaseTimeoutError``) must still reach the caller that answers them."""


@asynccontextmanager
async def preagent_setup_guard(runner, session_key: str):
    """Bound setup by ``ORIA_CORE_AGENT_TIMEOUT`` (``agent.gateway_timeout``; ``<= 0`` = unbounded) and
    publish a stop handle on the turn slot. Raises ``PreagentSetupTimeout`` past the deadline and
    ``PreagentSetupStopped`` after ``cancel_preagent_setup``."""
    from gateway.run import _dump_wedged_turn_stacks, _float_env
    delay = _float_env("ORIA_CORE_AGENT_TIMEOUT", 1800)
    task = asyncio.current_task()
    turn = runner._session_state(session_key).turn
    reason = None
    active = True

    def _end(why: str) -> bool:
        nonlocal reason
        if not active or reason is not None or task is None or task.done():
            return False  # never cancels the agent run that follows setup on this task
        reason = why
        task.cancel()
        return True

    def _fire() -> None:
        try:
            frames = task.get_stack(limit=25) if task is not None else []
            stack = "".join(traceback.format_stack(frames[-1])) if frames else ""
            logger.error(
                "Pre-agent setup timed out for %s after %.0fs (ORIA_CORE_AGENT_TIMEOUT / "
                "agent.gateway_timeout); cancelling the wedged turn:\n%s",
                session_key, delay, stack or "<no asyncio stack>",
            )
            _dump_wedged_turn_stacks(session_key)
        except Exception:
            logger.error("Pre-agent setup timed out for %s after %.0fs; stack dump failed",
                         session_key, delay, exc_info=True)
        _end(_TIMEOUT)

    handle = asyncio.get_running_loop().call_later(delay, _fire) if delay > 0 else None
    def stop() -> bool:
        return _end(_STOPPED)

    turn.setup_stop = stop
    try:
        try:
            yield
        except asyncio.CancelledError:
            if reason is None or (task is not None and task.cancelling() > 1):
                raise  # a real cancellation (shutdown, the drain's) is never swallowed
        if reason is not None:
            # Also when setup swallowed the cancel and finished: the turn was ended either way, and
            # the pending cancel request must not outlive it on this (possibly the drain's) task.
            if task is not None:
                task.uncancel()
            if reason == _TIMEOUT:
                raise PreagentSetupTimeout from None
            raise PreagentSetupStopped from None
    finally:
        active = False
        if handle is not None:
            handle.cancel()
        if turn.setup_stop is stop:
            turn.setup_stop = None


def cancel_preagent_setup(runner, session_key: str) -> bool:
    """End the session's turn if it is still in setup ``STOP_GRACE_S`` from now (no agent ran yet).
    True when a turn was in setup."""
    peek = getattr(runner, "_peek_session_state", None)
    state = peek(session_key) if peek is not None else None
    stop = getattr(getattr(state, "turn", None), "setup_stop", None)
    if stop is None:
        return False

    def _cancel() -> None:
        if stop():
            logger.info("Cancelled pre-agent setup for session %s", session_key)

    asyncio.get_running_loop().call_later(STOP_GRACE_S, _cancel)
    return True


async def run_preagent_setup(runner, event, source, session_key, generation):
    """Resolve and prepare in the caller's task so the agent inherits session context."""
    resolved = await runner._hmwa_resolve_session(event, source)
    if resolved is None or isinstance(resolved, str):
        return None, resolved
    source, entry, resolved_key = resolved
    prepared, tokens = await runner._hmwa_prepare_turn(
        event, source, entry, resolved_key, session_key, generation,
    )
    if not isinstance(prepared, runner._PreparedTurn):
        return None, prepared
    hook_context = {
        "platform": source.platform.value if source.platform else "",
        "user_id": source.user_id,
        "chat_id": source.chat_id or "",
        "thread_id": str(source.thread_id or ""),
        "chat_type": source.chat_type or "",
        "session_id": entry.session_id,
        "message": prepared.message_text[:500],
    }
    await runner.hooks.emit("agent:start", hook_context)
    return (source, entry, resolved_key, prepared, tokens, hook_context), None

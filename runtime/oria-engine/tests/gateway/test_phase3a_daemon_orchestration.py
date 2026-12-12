"""Phase 3A gateway-resident orchestration: turn lease, cron-fire admissions, kanban watchers.

Focused, self-contained behaviour tests. The heavier end-to-end suites live in
``test_turn_lease.py`` / ``test_kanban_notifier.py`` / ``test_kanban_reconcile_orphans.py``;
this file pins the Phase 3A contracts in one place.
"""

from __future__ import annotations

import asyncio

import pytest

from gateway.cron_fire import _ADMISSIONS, admissions_in_flight
from gateway.turn_lease import SessionTurnLeaseRegistry, TurnLeaseTimeoutError
from oria_core_cli import kanban_db as kb
from oria_core_cli import kanban_db_connect as kbc
from oria_core_cli import kanban_db_dispatch as kbd
from oria_core_cli import kanban_db_notify as kbn

_TERMINAL_KINDS = ("completed", "blocked", "gave_up", "crashed", "timed_out")


def _run(coro):
    return asyncio.run(coro)


# ---------------------------------------------------------------------------
# Turn lease: one session_id, two routing keys
# ---------------------------------------------------------------------------


def test_two_routing_keys_sharing_session_id_serialize():
    """Two keys resolving to the same session wait for each other's flush."""

    async def scenario():
        registry = SessionTurnLeaseRegistry()
        events: list[str] = []
        holder_started = asyncio.Event()
        holder_release = asyncio.Event()

        async def first_turn():
            token = await registry.acquire("sess-shared", owner_key="key-a", generation=1, timeout=5)
            assert token is not None
            events.append("load:key-a")
            holder_started.set()
            await holder_release.wait()
            events.append("flush:key-a")
            registry.release(token)

        async def second_turn():
            await holder_started.wait()
            token = await registry.acquire("sess-shared", owner_key="key-b", generation=1, timeout=5)
            assert token is not None
            events.append("load:key-b")
            events.append("flush:key-b")
            registry.release(token)

        first = asyncio.create_task(first_turn())
        await holder_started.wait()
        second = asyncio.create_task(second_turn())
        await asyncio.sleep(0)  # let key-b reach the lease wait
        assert not second.done(), "second routing key entered the turn region while the lease was held"
        holder_release.set()
        await asyncio.gather(first, second)
        return events

    assert _run(scenario()) == ["load:key-a", "flush:key-a", "load:key-b", "flush:key-b"]


def test_turn_lease_timeout_fails_closed():
    """A timed-out waiter refuses to enter the transcript region unserialized."""

    async def scenario():
        registry = SessionTurnLeaseRegistry()
        holder = await registry.acquire("sess-closed", owner_key="key-a", generation=1, timeout=1)
        assert holder is not None
        with pytest.raises(TurnLeaseTimeoutError):
            await registry.acquire("sess-closed", owner_key="key-b", generation=1, timeout=0.02)
        # The timeout neither steals nor releases the live holder.
        assert registry._leases["sess-closed"].holder is holder
        assert registry.release(holder) is True

        successor = await registry.acquire("sess-closed", owner_key="key-b", generation=2, timeout=1)
        assert successor is not None
        registry.release(successor)

    _run(scenario())


# ---------------------------------------------------------------------------
# Cron-fire admissions: drain / scale-to-zero visibility
# ---------------------------------------------------------------------------


def test_admission_reservation_counts_and_releases():
    with _ADMISSIONS.reserve():
        assert admissions_in_flight() == 1
    assert admissions_in_flight() == 0


def test_detached_admission_survives_until_run_releases():
    """Once a run owns the release, leaving the handler must not drop the count."""
    with _ADMISSIONS.reserve() as handoff:
        handoff["detached"] = True
        assert admissions_in_flight() == 1
    try:
        assert admissions_in_flight() == 1
    finally:
        _ADMISSIONS.release()
    assert admissions_in_flight() == 0


def test_admission_visible_to_drain_and_scale_to_zero(monkeypatch):
    """A claimed-but-not-yet-registered fire still counts as live work."""
    import cron.scheduler

    from gateway.run import GatewayRunner

    monkeypatch.setattr(cron.scheduler, "get_running_job_ids", lambda: set())
    runner = object.__new__(GatewayRunner)
    with _ADMISSIONS.reserve():
        assert runner._active_cron_job_count() == 1
        assert runner._running_cron_job_count() == 1
    assert runner._active_cron_job_count() == 0
    assert runner._running_cron_job_count() == 0


# -------------------------------------------------------------------------
# Kanban dispatcher singleton + orphan recovery
# -------------------------------------------------------------------------


def test_singleton_lock_allows_one_dispatcher(tmp_path):
    from gateway.kanban_watchers_common import _acquire_singleton_lock, _release_singleton_lock

    lock_path = tmp_path / "kanban-dispatcher.lock"
    handle, state = _acquire_singleton_lock(lock_path)
    assert (handle is not None, state) == (True, "held")
    try:
        second_handle, second_state = _acquire_singleton_lock(lock_path)
        assert (second_handle, second_state) == (None, "contended")
    finally:
        _release_singleton_lock(handle)

    reacquired, state = _acquire_singleton_lock(lock_path)
    assert (reacquired is not None, state) == (True, "held")
    _release_singleton_lock(reacquired)


@pytest.fixture
def kanban_conn(tmp_path, monkeypatch):
    monkeypatch.setenv("ORIA_CORE_KANBAN_DB", str(tmp_path / "kanban.db"))
    kb.init_db()
    conn = kbc.connect()
    try:
        yield conn
    finally:
        conn.close()


def test_reconcile_orphaned_running_requeues_orphan(kanban_conn):
    """A ``running`` task with no claim bookkeeping is recovered after restart."""
    tid = kb.create_task(kanban_conn, title="orphan", assignee="worker")
    kanban_conn.execute(
        "UPDATE tasks SET status='running', claim_lock=NULL, claim_expires=NULL, worker_pid=NULL "
        "WHERE id=?", (tid,))
    kanban_conn.commit()

    assert kbd.reconcile_orphaned_running(kanban_conn) == [tid]
    assert kanban_conn.execute(
        "SELECT status FROM tasks WHERE id=?", (tid,)).fetchone()["status"] == "ready"


def test_reconcile_orphaned_running_leaves_claimed_task_alone(kanban_conn):
    tid = kb.create_task(kanban_conn, title="healthy", assignee="worker")
    kb.claim_task(kanban_conn, tid)

    assert kbd.reconcile_orphaned_running(kanban_conn) == []
    assert kanban_conn.execute(
        "SELECT status FROM tasks WHERE id=?", (tid,)).fetchone()["status"] == "running"


# ---------------------------------------------------------------------------
# Notifier cursor: advance dedups, rewind redelivers, stale rewind is a no-op
# ---------------------------------------------------------------------------


def _subscribe_and_seed(conn, kind="completed", payload=None):
    tid = kb.create_task(conn, title="cursor task", assignee="worker")
    kbn.add_notify_sub(conn, task_id=tid, platform="telegram", chat_id="chat-1")
    kb._append_event(conn, tid, kind=kind, payload=payload or {"summary": "done"})
    return tid


def test_notifier_cursor_advance_dedups_replays(kanban_conn):
    tid = _subscribe_and_seed(kanban_conn)
    old, cursor, events = kbn.claim_unseen_events_for_sub(
        kanban_conn, task_id=tid, platform="telegram", chat_id="chat-1",
        kinds=_TERMINAL_KINDS)
    assert events and cursor == events[-1].id

    # A second claim sees nothing: the claim already advanced the durable cursor.
    assert kbn.claim_unseen_events_for_sub(
        kanban_conn, task_id=tid, platform="telegram", chat_id="chat-1",
        kinds=_TERMINAL_KINDS) == (cursor, cursor, [])

    # Rewinding the claim makes the same events redeliverable (restart-safe retry).
    assert kbn.rewind_notify_cursor(
        kanban_conn, task_id=tid, platform="telegram", chat_id="chat-1",
        claimed_cursor=cursor, old_cursor=old) is True
    assert [e.id for e in kbn.claim_unseen_events_for_sub(
        kanban_conn, task_id=tid, platform="telegram", chat_id="chat-1",
        kinds=_TERMINAL_KINDS)[2]] == [e.id for e in events]


def test_notifier_cursor_rewind_does_not_clobber_newer_progress(kanban_conn):
    """A late rewind loses the CAS race against a later advance instead of rewinding it."""
    tid = _subscribe_and_seed(kanban_conn)
    old, cursor, _events = kbn.claim_unseen_events_for_sub(
        kanban_conn, task_id=tid, platform="telegram", chat_id="chat-1",
        kinds=_TERMINAL_KINDS)
    assert old != cursor

    kbn.advance_notify_cursor(
        kanban_conn, task_id=tid, platform="telegram", chat_id="chat-1",
        new_cursor=cursor + 1)
    assert kbn.rewind_notify_cursor(
        kanban_conn, task_id=tid, platform="telegram", chat_id="chat-1",
        claimed_cursor=cursor, old_cursor=old) is False

    sub = kbn.list_notify_subs(kanban_conn, tid)[0]
    assert sub["last_event_id"] == cursor + 1

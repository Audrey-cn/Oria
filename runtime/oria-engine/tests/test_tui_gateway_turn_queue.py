from __future__ import annotations

"""Gateway integration for the durable, profile-scoped turn queue."""


import concurrent.futures
import io
import json
import threading
import types

import pytest

from oria_core_state import SessionDB
from tui_gateway import server
from tui_gateway.compute_host import ComputeHost


_REAL_THREAD = threading.Thread


def _live_session(stored_session_id: str, *, profile_home=None, running=False, agent=None):
    return {
        "agent": agent if agent is not None else types.SimpleNamespace(),
        "agent_ready": threading.Event(),
        "attached_images": [],
        "history": [],
        "history_lock": threading.Lock(),
        "history_version": 0,
        "profile_home": str(profile_home) if profile_home is not None else None,
        "running": running,
        "session_key": stored_session_id,
        "transport": None,
    }


@pytest.fixture
def profile_queue_gateway(tmp_path, monkeypatch):
    """Two real profile stores deliberately sharing one durable session id."""

    launch_home = tmp_path / "launch"
    work_home = tmp_path / "profiles" / "work"
    launch_home.mkdir(parents=True)
    work_home.mkdir(parents=True)
    launch_db = SessionDB(db_path=launch_home / "state.db")
    work_db = SessionDB(db_path=work_home / "state.db")
    for db in (launch_db, work_db):
        db.create_session("shared-stored", source="desktop", model="test/model")
        db.create_session("other-stored", source="desktop", model="test/model")

    monkeypatch.setattr(server, "_get_db", lambda: launch_db)
    monkeypatch.setattr(
        server,
        "_profile_home",
        lambda profile: work_home if profile == "work" else None,
    )
    monkeypatch.setattr(server, "_current_profile_name", lambda: "default")
    monkeypatch.setattr(
        server,
        "_dispatch_durable_queue_item",
        lambda _sid, session, **_kwargs: (
            work_db if session.get("profile_home") else launch_db
        ).get_turn_queue_snapshot(session["session_key"]),
        raising=False,
    )
    server._sessions["launch-public"] = _live_session("shared-stored")
    server._sessions["work-public"] = _live_session(
        "shared-stored", profile_home=work_home
    )
    server._sessions["other-work-public"] = _live_session(
        "other-stored", profile_home=work_home
    )

    try:
        yield launch_db, work_db
    finally:
        server._sessions.pop("launch-public", None)
        server._sessions.pop("work-public", None)
        server._sessions.pop("other-work-public", None)
        work_db.close()
        launch_db.close()


def _result(response: dict) -> dict:
    assert "error" not in response, response
    return response["result"]


def _assert_queue_error(response: dict, kind: str) -> None:
    assert response["error"]["data"]["kind"] == kind


class _ControlledAgent:
    model = "test/model"
    provider = "test"
    session_id = "dispatch-stored"
    session_input_tokens = 0
    session_output_tokens = 0
    session_prompt_tokens = 0
    session_completion_tokens = 0
    session_total_tokens = 0
    session_api_calls = 0
    context_compressor = None
    interim_assistant_callback = None

    def __init__(self, outcomes):
        self.outcomes = list(outcomes)
        self.calls = []

    def clear_interrupt(self):
        return None

    def run_conversation(
        self,
        prompt,
        *,
        conversation_history=None,
        stream_callback=None,
        persist_user_message=None,
        persist_user_display_kind=None,
        persist_user_display_metadata=None,
        task_id=None,
    ):
        outcome = self.outcomes.pop(0)
        self.calls.append(
            {
                "prompt": prompt,
                "display_kind": persist_user_display_kind,
                "display_metadata": persist_user_display_metadata,
                "task_id": task_id,
            }
        )
        messages = list(conversation_history or []) + [
            {"role": "user", "content": prompt},
            {"role": "assistant", "content": outcome},
        ]
        if outcome == "interrupted":
            return {"final_response": "", "messages": messages, "interrupted": True}
        if outcome == "error":
            return {
                "final_response": "",
                "messages": messages,
                "error": "provider failed",
                "failed": True,
            }
        return {"final_response": outcome, "messages": messages}


@pytest.fixture
def durable_dispatch_gateway(tmp_path, monkeypatch):
    home = tmp_path / "home"
    home.mkdir()
    db = SessionDB(db_path=home / "state.db")
    db.create_session("dispatch-stored", source="desktop", model="test/model")
    agent = _ControlledAgent(["complete-1", "complete-2", "complete-3"])
    session = _live_session("dispatch-stored", agent=agent)
    session.update({"cols": 80, "cwd": str(tmp_path), "source": "desktop"})
    session["agent_ready"].set()
    sid = "dispatch-public"
    server._sessions[sid] = session
    emitted = []
    threads = []

    class _HeldThread:
        def __init__(self, target=None, daemon=None, **_kwargs):
            self.target = target
            self.name = _kwargs.get("name", "")
            self._alive = False
            threads.append(self)

        def start(self):
            self._alive = True

        def is_alive(self):
            return self._alive

        def run_now(self):
            assert self.target is not None
            self.target()
            self._alive = False

        def join(self, timeout=None):
            del timeout
            self.run_now()

    monkeypatch.setattr(server, "_get_db", lambda: db)
    # The macOS SQLite file-holder probe also uses threading.Thread. The
    # held workers below model queue turns, so keep that unrelated scan out
    # of the scheduler fixture.
    import oria_core_state_dbfile
    monkeypatch.setattr(oria_core_state_dbfile, "_iter_darwin_sidecar_holders", lambda _path: [])
    monkeypatch.setattr(server.threading, "Thread", _HeldThread)
    monkeypatch.setattr(
        server, "_emit", lambda event, event_sid, payload=None: emitted.append((event, event_sid, payload))
    )
    monkeypatch.setattr(server, "make_stream_renderer", lambda _cols: None)
    monkeypatch.setattr(server, "render_message", lambda _raw, _cols: None)
    monkeypatch.setattr(server, "_wire_callbacks", lambda _sid: None)
    monkeypatch.setattr(server, "_sync_agent_model_with_config", lambda *_args: None)
    monkeypatch.setattr(server, "_pending_reaction_notes", lambda _session: "")
    monkeypatch.setattr(server, "_hud_surface_note", lambda _session: "")
    monkeypatch.setattr(server, "_tts_stream_begin", lambda: None)
    monkeypatch.setattr(server, "_voice_mode_enabled", lambda: False)
    monkeypatch.setattr(server, "_load_interim_assistant_messages", lambda: False)
    monkeypatch.setattr(server, "_load_cfg", lambda: {})
    monkeypatch.setattr(server, "_emit_settled_session_info", lambda *_args: None)
    monkeypatch.setattr(server, "record_turn_start", lambda *_args, **_kwargs: None)
    monkeypatch.setattr(server, "_retire_turn_marker", lambda *_args, **_kwargs: None)
    monkeypatch.setattr(
        server, "_plan_goal_compression_recovery", lambda *_args, **_kwargs: (None, None)
    )
    monkeypatch.setattr(server, "_is_successful_goal_turn", lambda *_args, **_kwargs: False)
    monkeypatch.setattr(server, "_get_usage", lambda _agent: {})

    try:
        yield db, sid, session, agent, threads, emitted
    finally:
        server._sessions.pop(sid, None)
        db.close()


def test_queue_rpc_methods_are_strict_and_profile_isolated(profile_queue_gateway):
    launch_db, work_db = profile_queue_gateway

    queued = _result(
        server._methods["session.queue.enqueue"](
            "r1",
            {
                "session_id": "work-public",
                "profile": "work",
                "text": "next task",
                "idempotency_key": "renderer-request-1",
                "expected_revision": 0,
            },
        )
    )["queue"]
    assert queued["profile"] == "work"
    assert queued["stored_session_id"] == "shared-stored"
    assert queued["items"][0]["text"] == "next task"
    assert launch_db.get_turn_queue_snapshot("shared-stored")["items"] == []
    assert [item["text"] for item in work_db.get_turn_queue_snapshot("shared-stored")["items"]] == [
        "next task"
    ]

    item_id = queued["items"][0]["queue_item_id"]
    edited = _result(
        server._methods["session.queue.edit"](
            "r2",
            {
                "session_id": "work-public",
                "profile": "work",
                "queue_item_id": item_id,
                "text": "edited task",
                "expected_revision": queued["revision"],
            },
        )
    )["queue"]
    second = _result(
        server._methods["session.queue.enqueue"](
            "r3",
            {
                "session_id": "work-public",
                "profile": "work",
                "text": "second task",
                "idempotency_key": "renderer-request-2",
                "expected_revision": edited["revision"],
            },
        )
    )["queue"]
    second_id = second["items"][1]["queue_item_id"]
    moved = _result(
        server._methods["session.queue.move"](
            "r4",
            {
                "session_id": "work-public",
                "profile": "work",
                "queue_item_id": second_id,
                "direction": "up",
                "expected_revision": second["revision"],
            },
        )
    )["queue"]
    assert [item["text"] for item in moved["items"]] == ["second task", "edited task"]

    paused = _result(
        server._methods["session.queue.pause"](
            "r5",
            {
                "session_id": "work-public",
                "profile": "work",
                "expected_revision": moved["revision"],
            },
        )
    )["queue"]
    assert paused["state"] == "paused-by-stop"

    listed = _result(
        server._methods["session.queue.list"](
            "r6", {"session_id": "work-public", "profile": "work"}
        )
    )["queue"]
    assert listed == paused

    resumed = _result(
        server._methods["session.queue.resume"](
            "r7",
            {
                "session_id": "work-public",
                "profile": "work",
                "expected_revision": paused["revision"],
            },
        )
    )["queue"]
    assert resumed["state"] == "active"

    sent = _result(
        server._methods["session.queue.send_now"](
            "r8",
            {
                "session_id": "work-public",
                "profile": "work",
                "queue_item_id": item_id,
                "expected_revision": resumed["revision"],
            },
        )
    )["queue"]
    assert any(item["queue_item_id"] == item_id for item in sent["items"])

    # send_now starts the selected item; removal still exercises the remaining
    # mutable row through the public RPC surface.
    current = work_db.get_turn_queue_snapshot("shared-stored")
    remaining_id = next(
        item["queue_item_id"] for item in current["items"] if item["status"] == "queued"
    )
    removed = _result(
        server._methods["session.queue.remove"](
            "r9",
            {
                "session_id": "work-public",
                "profile": "work",
                "queue_item_id": remaining_id,
                "expected_revision": current["revision"],
            },
        )
    )["queue"]
    assert all(item["queue_item_id"] != remaining_id for item in removed["items"])


def test_list_reads_exact_inactive_durable_owner_without_activation_or_dispatch(
    profile_queue_gateway, monkeypatch
):
    _launch_db, work_db = profile_queue_gateway
    work_db.create_session("cold-sidebar", source="desktop", model="test/model")
    queued = work_db.enqueue_turn_queue_item(
        "cold-sidebar",
        text="cold queued turn",
        idempotency_key="cold-sidebar-queue",
        expected_revision=0,
    )
    work_db.set_turn_queue_state(
        "cold-sidebar",
        state="paused-by-stop",
        pause_reason="user-paused",
        expected_revision=queued["revision"],
    )
    before_live_ids = set(server._sessions)
    monkeypatch.setattr(
        server,
        "_dispatch_durable_queue_item",
        lambda *_args, **_kwargs: pytest.fail("LIST must not dispatch"),
    )

    response = server._methods["session.queue.list"](
        "cold-sidebar-list",
        {"profile": "work", "stored_session_id": "cold-sidebar"},
    )

    queue = _result(response)["queue"]
    assert queue["profile"] == "work"
    assert queue["stored_session_id"] == "cold-sidebar"
    assert queue["state"] == "paused-by-stop"
    assert [(item["text"], item["status"]) for item in queue["items"]] == [
        ("cold queued turn", "queued")
    ]
    assert set(server._sessions) == before_live_ids


@pytest.mark.parametrize(
    ("method_name", "params"),
    [
        (
            "session.queue.enqueue",
            {
                "session_id": "work-public",
                "profile": "work",
                "text": "valid",
                "idempotency_key": "key",
                "expected_revision": 0,
                "extra": True,
            },
        ),
        (
            "session.queue.enqueue",
            {
                "session_id": "work-public",
                "profile": "work",
                "text": "",
                "idempotency_key": "key",
                "expected_revision": 0,
            },
        ),
        (
            "session.queue.enqueue",
            {
                "session_id": "work-public",
                "profile": "work",
                "text": "valid",
                "expected_revision": 0,
            },
        ),
        (
            "session.queue.pause",
            {
                "session_id": "work-public",
                "profile": "work",
                "expected_revision": -1,
            },
        ),
    ],
)
def test_queue_rpc_strict_validation_rejects_invalid_requests(
    profile_queue_gateway, method_name, params
):
    response = server._methods[method_name]("strict", params)
    _assert_queue_error(response, "turn_queue_invalid_request")


def test_queue_rpc_rejects_unknown_cross_session_and_wrong_profile_identity(
    profile_queue_gateway,
):
    _, work_db = profile_queue_gateway
    other = work_db.enqueue_turn_queue_item(
        "other-stored", text="foreign", idempotency_key="foreign-key", expected_revision=0
    )
    foreign_id = other["items"][0]["queue_item_id"]

    cross_session = server._methods["session.queue.edit"](
        "cross",
        {
            "session_id": "work-public",
            "profile": "work",
            "queue_item_id": foreign_id,
            "text": "stolen",
            "expected_revision": 0,
        },
    )
    _assert_queue_error(cross_session, "turn_queue_rejected")

    wrong_profile = server._methods["session.queue.list"](
        "wrong-profile",
        {"session_id": "work-public", "profile": "unknown-profile"},
    )
    assert wrong_profile["error"] == {
        "code": 4006,
        "message": "Profile 'unknown-profile' does not exist",
    }

    missing_owner = server._methods["session.queue.list"](
        "missing-owner",
        {"session_id": "missing-public", "profile": "work"},
    )
    _assert_queue_error(missing_owner, "turn_queue_owner_mismatch")


def test_queue_rpc_revision_conflict_returns_latest_profile_snapshot(profile_queue_gateway):
    _, work_db = profile_queue_gateway
    latest = work_db.enqueue_turn_queue_item(
        "shared-stored", text="already here", idempotency_key="existing", expected_revision=0
    )

    response = server._methods["session.queue.enqueue"](
        "conflict",
        {
            "session_id": "work-public",
            "profile": "work",
            "text": "stale write",
            "idempotency_key": "stale",
            "expected_revision": 0,
        },
    )

    _assert_queue_error(response, "turn_queue_revision_conflict")
    assert response["error"]["data"]["queue"]["revision"] == latest["revision"]
    assert response["error"]["data"]["queue"]["profile"] == "work"


def _enqueue_texts(db: SessionDB, *texts: str) -> dict:
    snapshot = db.get_turn_queue_snapshot("dispatch-stored")
    for index, text in enumerate(texts):
        snapshot = db.enqueue_turn_queue_item(
            "dispatch-stored",
            text=text,
            idempotency_key=f"request-{index}-{text}",
            expected_revision=snapshot["revision"],
        )
    return snapshot


def _prepare_recovery_dispatch(
    db: SessionDB,
    stored_session_id: str,
    *,
    started: bool,
    message_evidence: bool = False,
) -> dict:
    snapshot = db.enqueue_turn_queue_item(
        stored_session_id,
        text=f"recover {stored_session_id}",
        idempotency_key=f"recovery-{stored_session_id}",
        expected_revision=0,
    )
    db.set_turn_queue_state(
        stored_session_id,
        state="paused-by-stop",
        pause_reason="test-recovery",
        expected_revision=snapshot["revision"],
    )
    claimed = db.claim_turn_queue_item(stored_session_id)
    assert claimed is not None
    if started:
        db.mark_turn_queue_dispatch_started(
            claimed["queue_item_id"],
            claimed["dispatch_token"],
            claimed["turn_id"],
        )
    if message_evidence:
        db.append_message(
            stored_session_id,
            "user",
            f"recover {stored_session_id}",
            display_kind="queued_turn",
            display_metadata={
                "queue_item_id": claimed["queue_item_id"],
                "dispatch_token": claimed["dispatch_token"],
                "turn_id": claimed["turn_id"],
            },
        )
    return claimed


def test_restart_recovery_reconciles_real_closed_and_reopened_store(
    tmp_path, monkeypatch
):
    """Prepared, proven-started, and uncertain windows survive a real reopen."""

    db_path = tmp_path / "state.db"
    original = SessionDB(db_path=db_path)
    for stored_session_id in ("prepared", "proven", "uncertain"):
        original.create_session(
            stored_session_id, source="desktop", model="test/model"
        )
    _prepare_recovery_dispatch(original, "prepared", started=False)
    _prepare_recovery_dispatch(
        original, "proven", started=True, message_evidence=True
    )
    _prepare_recovery_dispatch(original, "uncertain", started=True)
    original.close()

    reopened = SessionDB(db_path=db_path)
    emitted = []
    monkeypatch.setattr(
        server,
        "_emit",
        lambda event, sid, payload=None: emitted.append((event, sid, payload)),
    )
    monkeypatch.setattr(
        server,
        "_resume_durable_queue_owner",
        lambda *_args, **_kwargs: pytest.fail("paused recovery must not resume"),
        raising=False,
    )
    try:
        server._recover_durable_turn_queue_store(
            reopened, profile=None, profile_home=None
        )

        prepared = reopened.get_turn_queue_snapshot("prepared")
        proven = reopened.get_turn_queue_snapshot("proven")
        uncertain = reopened.get_turn_queue_snapshot("uncertain")
        assert [(item["status"], item["dispatch_phase"]) for item in prepared["items"]] == [
            ("queued", "prepared")
        ]
        assert proven["items"] == []
        assert uncertain["state"] == "paused-by-error"
        assert uncertain["pause_reason"] == "uncertain-dispatch"
        assert uncertain["items"][0]["status"] == "dispatching"
        assert len(
            [event for event, _sid, _payload in emitted if event == "session.queue.updated"]
        ) == 3
        assert all(
            payload["stored_session_id"] in {"prepared", "proven", "uncertain"}
            for event, _sid, payload in emitted
            if event == "session.queue.updated"
        )
    finally:
        reopened.close()


def test_restart_recovery_resumes_active_owner_and_dispatches_without_renderer_rpc(
    tmp_path, monkeypatch
):
    db = SessionDB(db_path=tmp_path / "state.db")
    db.create_session("active-owner", source="desktop", model="test/model")
    db.enqueue_turn_queue_item(
        "active-owner", text="next", idempotency_key="next", expected_revision=0
    )
    live = _live_session("active-owner", profile_home=tmp_path)
    calls = []
    monkeypatch.setattr(server, "_emit", lambda *_args, **_kwargs: None)
    monkeypatch.setattr(
        server,
        "_resume_durable_queue_owner",
        lambda stored, profile, profile_home: calls.append(
            ("resume", stored, profile, profile_home)
        )
        or ("recovered-public", live),
        raising=False,
    )
    monkeypatch.setattr(
        server,
        "_dispatch_durable_queue_item",
        lambda sid, session, **_kwargs: calls.append(("dispatch", sid, session)),
    )
    try:
        server._recover_durable_turn_queue_store(
            db, profile="work", profile_home=tmp_path
        )
    finally:
        db.close()

    assert calls == [
        ("resume", "active-owner", "work", tmp_path),
        ("dispatch", "recovered-public", live),
    ]


def test_restart_recovery_parks_active_owner_when_resume_fails(
    tmp_path, monkeypatch
):
    db = SessionDB(db_path=tmp_path / "state.db")
    db.create_session("cannot-resume", source="desktop", model="test/model")
    db.enqueue_turn_queue_item(
        "cannot-resume", text="wait safely", idempotency_key="wait", expected_revision=0
    )
    emitted = []
    monkeypatch.setattr(
        server,
        "_resume_durable_queue_owner",
        lambda *_args, **_kwargs: None,
    )
    monkeypatch.setattr(
        server,
        "_emit",
        lambda event, sid, payload=None: emitted.append((event, sid, payload)),
    )
    try:
        server._recover_durable_turn_queue_store(
            db, profile="work", profile_home=tmp_path
        )
        snapshot = db.get_turn_queue_snapshot("cannot-resume")
    finally:
        db.close()

    assert snapshot["state"] == "paused-by-error"
    assert snapshot["pause_reason"] == "recovery-resume-failed"
    assert snapshot["items"][0]["status"] == "queued"
    assert emitted[-1][0] == "session.queue.updated"


def test_restart_recovery_live_lookup_is_fail_closed_across_profile_identity(tmp_path):
    launch = _live_session("same-stored")
    named = _live_session("same-stored", profile_home=tmp_path)
    server._sessions["same-launch"] = launch
    server._sessions["same-named"] = named
    try:
        assert server._find_live_session_by_key(
            "same-stored", profile_home=None
        ) == ("same-launch", launch)
        assert server._find_live_session_by_key(
            "same-stored", profile_home=tmp_path
        ) == ("same-named", named)
    finally:
        server._sessions.pop("same-launch", None)
        server._sessions.pop("same-named", None)


def test_restart_entry_enumerates_launch_and_named_profile_stores(
    tmp_path, monkeypatch
):
    from oria_core_cli import profiles as profiles_module

    launch_db = object()
    named_home = tmp_path / "profiles" / "work"
    named_home.mkdir(parents=True)
    calls = []
    monkeypatch.setattr(server, "_get_db", lambda: launch_db)
    monkeypatch.setattr(server, "_current_profile_name", lambda: "default")
    monkeypatch.setattr(profiles_module, "_iter_named_profile_dirs", lambda: [named_home])
    monkeypatch.setattr(
        server,
        "_recover_durable_turn_queue_store",
        lambda db, *, profile, profile_home: calls.append(
            (db is launch_db, profile, profile_home)
        ),
    )

    server._recover_durable_turn_queues()

    assert calls == [
        (True, "default", None),
        (False, "work", named_home),
    ]


def test_session_close_parks_active_durable_owner(tmp_path, monkeypatch):
    db = SessionDB(db_path=tmp_path / "state.db")
    db.create_session("close-owner", source="desktop", model="test/model")
    db.enqueue_turn_queue_item(
        "close-owner", text="keep going", idempotency_key="close", expected_revision=0
    )
    sid = "close-public"
    session = _live_session("close-owner")
    server._sessions[sid] = session
    monkeypatch.setattr(server, "_get_db", lambda: db)
    monkeypatch.setattr(server, "_schedule_ws_orphan_reap", lambda parked_sid: None)
    try:
        response = server._methods["session.close"]("close", {"session_id": sid})
        assert response["result"] == {"closed": False, "parked": True}
        assert server._sessions[sid] is session
        assert session["transport"] is server._detached_ws_transport
        assert db.get_turn_queue_snapshot("close-owner")["items"][0]["text"] == "keep going"
    finally:
        server._sessions.pop(sid, None)
        db.close()


def test_session_close_normally_tears_down_paused_durable_owner(
    tmp_path, monkeypatch
):
    db = SessionDB(db_path=tmp_path / "state.db")
    db.create_session("paused-close", source="desktop", model="test/model")
    queued = db.enqueue_turn_queue_item(
        "paused-close", text="wait", idempotency_key="paused", expected_revision=0
    )
    db.set_turn_queue_state(
        "paused-close",
        state="paused-by-stop",
        pause_reason="interrupted",
        expected_revision=queued["revision"],
    )
    sid = "paused-close-public"
    server._sessions[sid] = _live_session("paused-close")
    monkeypatch.setattr(server, "_get_db", lambda: db)
    try:
        response = server._methods["session.close"]("close", {"session_id": sid})
        assert response["result"] == {"closed": True}
        assert sid not in server._sessions
    finally:
        server._sessions.pop(sid, None)
        db.close()


def test_two_session_db_handles_concurrently_claim_only_once(tmp_path):
    """Regression for the parked Task-2 dual-store/concurrent-claim Minor."""

    db_path = tmp_path / "state.db"
    first = SessionDB(db_path=db_path)
    first.create_session("concurrent", source="desktop", model="test/model")
    first.enqueue_turn_queue_item(
        "concurrent", text="once", idempotency_key="once", expected_revision=0
    )
    second = SessionDB(db_path=db_path)
    barrier = threading.Barrier(2)

    def claim(db):
        barrier.wait(timeout=2)
        return db.claim_turn_queue_item("concurrent")

    try:
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
            claims = list(pool.map(claim, (first, second)))
        assert sum(claimed is not None for claimed in claims) == 1
        snapshot = first.get_turn_queue_snapshot("concurrent")
        assert [(item["text"], item["status"]) for item in snapshot["items"]] == [
            ("once", "dispatching")
        ]
    finally:
        second.close()
        first.close()


def test_automatic_completion_dispatches_one_head_per_terminal_turn(
    durable_dispatch_gateway,
):
    db, sid, session, agent, threads, emitted = durable_dispatch_gateway
    _enqueue_texts(db, "first", "second")

    claimed = server._dispatch_durable_queue_item(sid, session)

    assert session["running"] is True
    assert len(threads) == 1
    assert agent.calls == []
    first = claimed["items"][0]
    assert first["text"] == "first"
    assert first["status"] == "dispatching"
    assert session["_queue_dispatch"] == {
        "queue_item_id": first["queue_item_id"],
        "dispatch_token": first["dispatch_token"],
        "turn_id": first["turn_id"],
    }

    threads[0].run_now()

    # The first terminal completion advances exactly once. The next turn has
    # been created but has not completed merely because its predecessor did.
    assert len(threads) == 2
    assert [call["prompt"] for call in agent.calls] == ["first"]
    second_only = db.get_turn_queue_snapshot("dispatch-stored")
    assert [(item["text"], item["status"]) for item in second_only["items"]] == [
        ("second", "dispatching")
    ]
    assert any(
        event == "message.complete" and payload.get("status") == "complete"
        for event, _event_sid, payload in emitted
    )
    assert agent.calls[0]["display_kind"] == "queued_turn"
    assert agent.calls[0]["display_metadata"]["queue_item_id"] == first["queue_item_id"]

    threads[1].run_now()

    assert [call["prompt"] for call in agent.calls] == ["first", "second"]
    assert db.get_turn_queue_snapshot("dispatch-stored")["items"] == []
    assert session["running"] is False


def test_automatic_dispatch_does_not_claim_after_concurrent_pause(
    durable_dispatch_gateway, monkeypatch
):
    """A storage pause between the active read and claim is authoritative."""

    db, sid, session, agent, threads, _emitted = durable_dispatch_gateway
    queued = _enqueue_texts(db, "must remain queued")
    second = SessionDB(db_path=db.db_path)
    original_get = db.get_turn_queue_snapshot
    paused = None

    def read_active_then_pause(stored_session_id):
        nonlocal paused
        snapshot = original_get(stored_session_id)
        if paused is None:
            paused = second.set_turn_queue_state(
                stored_session_id,
                state="paused-by-stop",
                pause_reason="concurrent-pause",
                expected_revision=snapshot["revision"],
            )
        return snapshot

    monkeypatch.setattr(db, "get_turn_queue_snapshot", read_active_then_pause)
    try:
        server._dispatch_durable_queue_item(sid, session)
    finally:
        second.close()

    stored = original_get("dispatch-stored")
    assert paused is not None
    assert stored["state"] == "paused-by-stop"
    assert [
        (item["text"], item["status"], item["dispatch_token"], item["turn_id"])
        for item in stored["items"]
    ] == [("must remain queued", "queued", None, None)]
    assert stored["revision"] == queued["revision"] + 1
    assert session["running"] is False
    assert "_queue_dispatch" not in session
    assert threads == []
    assert agent.calls == []


def test_automatic_ordinary_terminal_dispatches_active_durable_head(
    durable_dispatch_gateway,
):
    db, sid, session, agent, threads, _emitted = durable_dispatch_gateway
    _enqueue_texts(db, "queued after ordinary")
    session["running"] = True

    server._run_prompt_submit("ordinary", sid, session, "ordinary")
    assert len(threads) == 1
    threads[0].run_now()

    assert [call["prompt"] for call in agent.calls] == ["ordinary"]
    assert len(threads) == 2
    snapshot = db.get_turn_queue_snapshot("dispatch-stored")
    assert [(item["text"], item["status"]) for item in snapshot["items"]] == [
        ("queued after ordinary", "dispatching")
    ]


def test_compute_child_ordinary_completion_does_not_start_durable_head_locally(
    durable_dispatch_gateway, monkeypatch
):
    """The parent completion bridge must remain the sole queue turn owner."""

    db, sid, session, agent, threads, _emitted = durable_dispatch_gateway
    _enqueue_texts(db, "parent-owned queued turn")
    out = io.StringIO()
    host = ComputeHost(stdout=out, heartbeat_secs=0)
    session["transport"] = host._transport

    def emit_to_child_transport(event, event_sid, payload=None):
        session["transport"].write(
            {
                "jsonrpc": "2.0",
                "method": "event",
                "params": {
                    "type": event,
                    "session_id": event_sid,
                    "payload": payload or {},
                },
            }
        )

    monkeypatch.setattr(host, "_ensure_server_session", lambda *_args: session)
    monkeypatch.setattr(server, "_ensure_session_db_row", lambda *_args: None)
    monkeypatch.setattr(server, "_persist_branch_seed", lambda *_args: None)
    monkeypatch.setattr(server, "_session_info", lambda *_args: {})
    monkeypatch.setattr(server, "_emit", emit_to_child_transport)
    try:
        host._run_real_turn(
            {
                "sid": sid,
                "request_id": "ordinary-compute-turn",
                "session_key": "dispatch-stored",
                "text": "ordinary",
            }
        )
    finally:
        host.close()

    terminal = next(
        json.loads(line)
        for line in out.getvalue().splitlines()
        if json.loads(line).get("type") == "turn.end"
    )
    assert terminal["status"] == "complete"
    assert [call["prompt"] for call in agent.calls] == ["ordinary"]
    # The upstream metrics exit flush may start alongside the turn; only the
    # named prompt worker can claim a durable queue head.
    assert [t.name for t in threads if t.name.startswith("prompt-turn-")] == [f"prompt-turn-{sid}"]
    assert session["running"] is False
    assert "_queue_dispatch" not in session
    assert [(item["text"], item["status"]) for item in db.get_turn_queue_snapshot(
        "dispatch-stored"
    )["items"]] == [("parent-owned queued turn", "queued")]


def test_ordinary_error_pauses_active_durable_head_across_restart(
    durable_dispatch_gateway,
):
    db, sid, session, agent, threads, _emitted = durable_dispatch_gateway
    agent.outcomes = ["error"]
    _enqueue_texts(db, "wait after error")
    session["running"] = True

    server._run_prompt_submit("ordinary-error", sid, session, "ordinary")
    threads[0].run_now()

    assert [call["prompt"] for call in agent.calls] == ["ordinary"]
    assert len(threads) == 1
    reopened = SessionDB(db_path=db.db_path)
    try:
        snapshot = reopened.get_turn_queue_snapshot("dispatch-stored")
        assert snapshot["state"] == "paused-by-error"
        assert snapshot["pause_reason"] == "turn-error"
        assert [(item["text"], item["status"]) for item in snapshot["items"]] == [
            ("wait after error", "queued")
        ]
        assert server._durable_queue_active_owners(reopened) == []
    finally:
        reopened.close()


def test_durable_terminal_never_drains_legacy_memory_queue(
    durable_dispatch_gateway,
):
    db, sid, session, agent, threads, _emitted = durable_dispatch_gateway
    _enqueue_texts(db, "durable")
    session["queued_prompt"] = {"text": "legacy", "transport": None}

    server._dispatch_durable_queue_item(sid, session)
    threads[0].run_now()

    assert [call["prompt"] for call in agent.calls] == ["durable"]
    assert session["queued_prompt"]["text"] == "legacy"
    assert len(threads) == 1


@pytest.mark.parametrize(
    ("terminal_outcome", "expected_state", "expected_reason"),
    [
        ("error", "paused-by-error", "turn-error"),
        ("interrupted", "paused-by-stop", "interrupted"),
    ],
)
def test_terminal_error_or_stop_pauses_without_draining(
    durable_dispatch_gateway, terminal_outcome, expected_state, expected_reason
):
    db, sid, session, agent, threads, _emitted = durable_dispatch_gateway
    agent.outcomes = [terminal_outcome]
    _enqueue_texts(db, "first", "later")
    server._dispatch_durable_queue_item(sid, session)

    threads[0].run_now()

    snapshot = db.get_turn_queue_snapshot("dispatch-stored")
    assert snapshot["state"] == expected_state
    assert snapshot["pause_reason"] == expected_reason
    assert [(item["text"], item["status"]) for item in snapshot["items"]] == [
        ("later", "queued")
    ]
    assert len(threads) == 1
    assert session["running"] is False


@pytest.mark.parametrize(
    ("terminal_status", "expected_state", "expected_reason"),
    [
        ("error", "paused-by-error", "turn-error"),
        ("interrupted", "paused-by-stop", "interrupted"),
    ],
)
def test_terminal_consume_and_pause_are_atomic_across_writer_race_and_restart(
    durable_dispatch_gateway,
    monkeypatch,
    terminal_status,
    expected_state,
    expected_reason,
):
    db, sid, session, _agent, _threads, _emitted = durable_dispatch_gateway
    _enqueue_texts(db, "terminal item", "must wait")
    server._dispatch_durable_queue_item(sid, session)
    session["running"] = False
    finished = threading.Event()
    mutated = threading.Event()
    original_finish = db.finish_turn_queue_dispatch

    def finish_then_allow_concurrent_mutation(*args, **kwargs):
        snapshot = original_finish(*args, **kwargs)
        finished.set()
        assert mutated.wait(timeout=2)
        return snapshot

    monkeypatch.setattr(
        db, "finish_turn_queue_dispatch", finish_then_allow_concurrent_mutation
    )
    second_db = SessionDB(db_path=db.db_path)
    outcome = {}

    def settle():
        try:
            outcome["result"] = server._advance_durable_turn_queue(
                "terminal", sid, session, terminal_status
            )
        except Exception as exc:
            outcome["error"] = exc

    worker = _REAL_THREAD(target=settle)
    try:
        worker.start()
        assert finished.wait(timeout=2)
        between = second_db.get_turn_queue_snapshot("dispatch-stored")
        second_db.enqueue_turn_queue_item(
            "dispatch-stored",
            text="concurrent mutation",
            idempotency_key=f"terminal-race-{terminal_status}",
            expected_revision=between["revision"],
        )
        mutated.set()
        worker.join(timeout=2)
        assert not worker.is_alive()
    finally:
        mutated.set()
        second_db.close()

    assert outcome == {"result": True}
    reopened = SessionDB(db_path=db.db_path)
    try:
        snapshot = reopened.get_turn_queue_snapshot("dispatch-stored")
        assert snapshot["state"] == expected_state
        assert snapshot["pause_reason"] == expected_reason
        assert [item["text"] for item in snapshot["items"]] == [
            "must wait",
            "concurrent mutation",
        ]
        assert server._durable_queue_active_owners(reopened) == []
    finally:
        reopened.close()


@pytest.mark.parametrize(
    "dispatch_when_idle,paused,running,expected_threads",
    [(True, False, False, 1), (False, False, False, 0),
     (True, True, False, 0), (True, False, True, 0)],
)
def test_composer_enqueue_can_wake_idle_queue(
    durable_dispatch_gateway, dispatch_when_idle, paused, running, expected_threads,
):
    db, sid, session, _agent, threads, _emitted = durable_dispatch_gateway
    revision = 0
    if paused:
        snapshot = db.set_turn_queue_state(
            "dispatch-stored", state="paused-by-stop",
            pause_reason="interrupted", expected_revision=revision,
        )
        revision = snapshot["revision"]
    session["running"] = running
    params = {
        "session_id": sid, "expected_revision": revision, "idempotency_key": "one",
        "text": "reply after the prior turn",
    }
    if dispatch_when_idle:
        params["dispatch_when_idle"] = True
    response = server._methods["session.queue.enqueue"]("enqueue", params)
    assert "result" in response, response
    assert len(threads) == expected_threads


def test_resume_dispatches_head_only_when_idle(durable_dispatch_gateway):
    db, _sid, session, _agent, threads, _emitted = durable_dispatch_gateway
    queued = _enqueue_texts(db, "first")
    paused = db.set_turn_queue_state(
        "dispatch-stored",
        state="paused-by-stop",
        pause_reason="interrupted",
        expected_revision=queued["revision"],
    )

    session["running"] = True
    busy = server._methods["session.queue.resume"](
        "busy-resume",
        {
            "session_id": "dispatch-public",
            "expected_revision": paused["revision"],
        },
    )
    assert busy["result"]["queue"]["state"] == "active"
    assert threads == []

    current = db.get_turn_queue_snapshot("dispatch-stored")
    paused_again = db.set_turn_queue_state(
        "dispatch-stored",
        state="paused-by-stop",
        pause_reason="interrupted",
        expected_revision=current["revision"],
    )
    session["running"] = False
    idle = server._methods["session.queue.resume"](
        "idle-resume",
        {
            "session_id": "dispatch-public",
            "expected_revision": paused_again["revision"],
        },
    )
    assert idle["result"]["queue"]["items"][0]["status"] == "dispatching"
    assert len(threads) == 1


def test_resume_schedules_durable_dispatch_after_deferred_agent_build(
    durable_dispatch_gateway, monkeypatch
):
    db, sid, session, _agent, threads, _emitted = durable_dispatch_gateway
    queued = _enqueue_texts(db, "after build")
    paused = db.set_turn_queue_state(
        "dispatch-stored",
        state="paused-by-stop",
        pause_reason="interrupted",
        expected_revision=queued["revision"],
    )
    session["agent"] = None
    session["agent_ready"].clear()
    starts = []
    monkeypatch.setattr(server, "_session_uses_compute_host", lambda _session: False)
    monkeypatch.setattr(
        server,
        "_start_agent_build",
        lambda build_sid, build_session: starts.append((build_sid, build_session)),
    )

    response = server._methods["session.queue.resume"](
        "deferred-resume",
        {
            "session_id": sid,
            "expected_revision": paused["revision"],
        },
    )

    assert response["result"]["queue"]["state"] == "active"
    assert starts == [(sid, session)]
    assert session["_durable_queue_dispatch_after_build"] == {
        "queue_item_id": None
    }
    assert threads == []
    assert db.get_turn_queue_snapshot("dispatch-stored")["items"][0]["status"] == "queued"


def test_compute_host_durable_terminal_advances_exact_fence(
    durable_dispatch_gateway, monkeypatch
):
    db, sid, session, _agent, _threads, _emitted = durable_dispatch_gateway
    session["agent"] = None
    _enqueue_texts(db, "isolated first", "isolated second")
    submissions = []
    monkeypatch.setattr(server, "_session_uses_compute_host", lambda _session: True)
    monkeypatch.setattr(
        server,
        "_submit_prompt_to_compute_host",
        lambda rid, submit_sid, submit_session, text, **kwargs: submissions.append(
            (rid, submit_sid, submit_session, text, kwargs)
        )
        or {"result": {"status": "streaming", "turn_isolation": True}},
    )

    first_snapshot = server._dispatch_durable_queue_item(sid, session)
    first = first_snapshot["items"][0]
    assert first["status"] == "dispatching"
    assert submissions[0][3] == "isolated first"
    assert submissions[0][4]["display_kind"] == "queued_turn"
    assert submissions[0][4]["display_metadata"] == session["_queue_dispatch"]

    server._on_compute_host_turn_done(
        first["turn_id"],
        sid,
        session,
        {
            "type": "turn.end",
            "request_id": first["turn_id"],
            "status": "complete",
            "interrupted": False,
            "session_info_emitted": True,
        },
    )

    snapshot = db.get_turn_queue_snapshot("dispatch-stored")
    assert [(item["text"], item["status"]) for item in snapshot["items"]] == [
        ("isolated second", "dispatching")
    ]
    assert [submission[3] for submission in submissions] == [
        "isolated first",
        "isolated second",
    ]


def test_compute_host_durable_model_error_pauses_without_advancing(
    durable_dispatch_gateway, monkeypatch
):
    db, sid, session, _agent, _threads, _emitted = durable_dispatch_gateway
    session["agent"] = None
    _enqueue_texts(db, "isolated failure", "must wait")
    submissions = []
    monkeypatch.setattr(server, "_session_uses_compute_host", lambda _session: True)
    monkeypatch.setattr(
        server,
        "_submit_prompt_to_compute_host",
        lambda rid, submit_sid, submit_session, text, **kwargs: submissions.append(
            (rid, submit_sid, submit_session, text, kwargs)
        )
        or {"result": {"status": "streaming", "turn_isolation": True}},
    )

    first_snapshot = server._dispatch_durable_queue_item(sid, session)
    first = first_snapshot["items"][0]
    server._on_compute_host_turn_done(
        first["turn_id"],
        sid,
        session,
        {
            "type": "turn.end",
            "request_id": first["turn_id"],
            "status": "error",
            "interrupted": False,
            "session_info_emitted": True,
        },
    )

    snapshot = db.get_turn_queue_snapshot("dispatch-stored")
    assert snapshot["state"] == "paused-by-error"
    assert snapshot["pause_reason"] == "turn-error"
    assert [(item["text"], item["status"]) for item in snapshot["items"]] == [
        ("must wait", "queued")
    ]
    assert [submission[3] for submission in submissions] == ["isolated failure"]


def test_compute_host_ordinary_completion_dispatches_active_durable_head(
    durable_dispatch_gateway, monkeypatch
):
    db, sid, session, _agent, _threads, _emitted = durable_dispatch_gateway
    session["agent"] = None
    session["running"] = True
    _enqueue_texts(db, "isolated queued")
    submissions = []
    monkeypatch.setattr(server, "_session_uses_compute_host", lambda _session: True)
    monkeypatch.setattr(
        server,
        "_submit_prompt_to_compute_host",
        lambda rid, submit_sid, submit_session, text, **kwargs: submissions.append(
            (rid, submit_sid, submit_session, text, kwargs)
        )
        or {"result": {"status": "streaming", "turn_isolation": True}},
    )

    server._on_compute_host_turn_done(
        "ordinary-isolated",
        sid,
        session,
        {
            "type": "turn.end",
            "request_id": "ordinary-isolated",
            "status": "complete",
            "interrupted": False,
            "session_info_emitted": True,
        },
    )

    assert [submission[3] for submission in submissions] == ["isolated queued"]
    assert db.get_turn_queue_snapshot("dispatch-stored")["items"][0]["status"] == "dispatching"


def test_send_now_dispatches_selected_item_and_keeps_remainder_paused(
    durable_dispatch_gateway,
):
    db, _sid, _session, agent, threads, _emitted = durable_dispatch_gateway
    queued = _enqueue_texts(db, "first", "chosen", "last")
    paused = db.set_turn_queue_state(
        "dispatch-stored",
        state="paused-by-stop",
        pause_reason="interrupted",
        expected_revision=queued["revision"],
    )
    chosen_id = paused["items"][1]["queue_item_id"]

    response = server._methods["session.queue.send_now"](
        "send-now",
        {
            "session_id": "dispatch-public",
            "queue_item_id": chosen_id,
            "expected_revision": paused["revision"],
        },
    )
    assert response["result"]["queue"]["state"] == "paused-by-stop"
    assert next(
        item for item in response["result"]["queue"]["items"] if item["queue_item_id"] == chosen_id
    )["status"] == "dispatching"

    threads[0].run_now()

    snapshot = db.get_turn_queue_snapshot("dispatch-stored")
    assert snapshot["state"] == "paused-by-stop"
    assert [item["text"] for item in snapshot["items"]] == ["first", "last"]
    assert [call["prompt"] for call in agent.calls] == ["chosen"]
    assert len(threads) == 1


def test_send_now_revision_cas_survives_check_to_claim_race(
    durable_dispatch_gateway, monkeypatch
):
    db, sid, _session, _agent, threads, _emitted = durable_dispatch_gateway
    queued = _enqueue_texts(db, "chosen", "later")
    paused = db.set_turn_queue_state(
        "dispatch-stored",
        state="paused-by-stop",
        pause_reason="interrupted",
        expected_revision=queued["revision"],
    )
    chosen_id = paused["items"][0]["queue_item_id"]
    checked = threading.Event()
    mutated = threading.Event()
    original_dispatch = server._dispatch_durable_queue_item

    def dispatch_after_mutation(*args, **kwargs):
        checked.set()
        assert mutated.wait(timeout=2)
        return original_dispatch(*args, **kwargs)

    monkeypatch.setattr(
        server, "_dispatch_durable_queue_item", dispatch_after_mutation
    )
    concurrent_db = SessionDB(db_path=db.db_path)
    response_box = {}

    def invoke_send_now():
        response_box["response"] = server._methods["session.queue.send_now"](
            "send-race",
            {
                "session_id": sid,
                "queue_item_id": chosen_id,
                "expected_revision": paused["revision"],
            },
        )

    worker = _REAL_THREAD(target=invoke_send_now)
    try:
        worker.start()
        assert checked.wait(timeout=2)
        concurrent_snapshot = concurrent_db.enqueue_turn_queue_item(
            "dispatch-stored",
            text="racing mutation",
            idempotency_key="racing-mutation",
            expected_revision=paused["revision"],
        )
        mutated.set()
        worker.join(timeout=2)
        assert not worker.is_alive()
        response = response_box["response"]
    finally:
        mutated.set()
        concurrent_db.close()

    assert response["error"]["data"]["kind"] == "turn_queue_revision_conflict"
    assert (
        response["error"]["data"]["queue"]["revision"]
        == concurrent_snapshot["revision"]
    )
    snapshot = db.get_turn_queue_snapshot("dispatch-stored")
    assert all(item["status"] == "queued" for item in snapshot["items"])
    assert threads == []


def test_cold_send_now_revision_cas_rejects_before_scheduling_agent_build(
    durable_dispatch_gateway, monkeypatch
):
    db, sid, session, _agent, threads, _emitted = durable_dispatch_gateway
    queued = _enqueue_texts(db, "cold chosen")
    chosen_id = queued["items"][0]["queue_item_id"]
    session["agent"] = None
    session["agent_ready"].clear()
    checked = threading.Event()
    mutated = threading.Event()
    starts = []
    original_dispatch = server._dispatch_durable_queue_item

    def dispatch_after_mutation(*args, **kwargs):
        checked.set()
        assert mutated.wait(timeout=2)
        return original_dispatch(*args, **kwargs)

    monkeypatch.setattr(server, "_session_uses_compute_host", lambda _session: False)
    monkeypatch.setattr(server, "_start_agent_build", lambda *args: starts.append(args))
    monkeypatch.setattr(server, "_dispatch_durable_queue_item", dispatch_after_mutation)
    concurrent_db = SessionDB(db_path=db.db_path)
    response_box = {}

    def invoke_send_now():
        response_box["response"] = server._methods["session.queue.send_now"](
            "cold-send-race",
            {
                "session_id": sid,
                "queue_item_id": chosen_id,
                "expected_revision": queued["revision"],
            },
        )

    worker = _REAL_THREAD(target=invoke_send_now)
    try:
        worker.start()
        assert checked.wait(timeout=2)
        concurrent_snapshot = concurrent_db.enqueue_turn_queue_item(
            "dispatch-stored",
            text="concurrent mutation",
            idempotency_key="cold-race",
            expected_revision=queued["revision"],
        )
        mutated.set()
        worker.join(timeout=2)
        assert not worker.is_alive()
        response = response_box["response"]
    finally:
        mutated.set()
        concurrent_db.close()

    assert response["error"]["data"]["kind"] == "turn_queue_revision_conflict"
    assert response["error"]["data"]["queue"]["revision"] == concurrent_snapshot[
        "revision"
    ]
    assert starts == []
    assert "_durable_queue_dispatch_after_build" not in session
    assert all(
        item["status"] == "queued"
        for item in db.get_turn_queue_snapshot("dispatch-stored")["items"]
    )
    assert threads == []


def test_cold_send_now_reserves_exact_fence_before_post_build_dispatch(
    durable_dispatch_gateway, monkeypatch
):
    db, sid, session, agent, threads, _emitted = durable_dispatch_gateway
    queued = _enqueue_texts(db, "cold exact choice", "leave queued")
    paused = db.set_turn_queue_state(
        "dispatch-stored",
        state="paused-by-stop",
        pause_reason="interrupted",
        expected_revision=queued["revision"],
    )
    chosen_id = paused["items"][0]["queue_item_id"]
    session["agent"] = None
    session["agent_ready"].clear()
    starts = []
    monkeypatch.setattr(server, "_session_uses_compute_host", lambda _session: False)
    monkeypatch.setattr(server, "_start_agent_build", lambda *args: starts.append(args))

    response = server._methods["session.queue.send_now"](
        "cold-send-valid",
        {
            "session_id": sid,
            "queue_item_id": chosen_id,
            "expected_revision": paused["revision"],
        },
    )

    selected = next(
        item
        for item in response["result"]["queue"]["items"]
        if item["queue_item_id"] == chosen_id
    )
    assert selected["status"] == "dispatching"
    pending = session["_durable_queue_dispatch_after_build"]
    assert pending == {
        "queue_item_id": chosen_id,
        "dispatch_token": selected["dispatch_token"],
        "turn_id": selected["turn_id"],
        "text": "cold exact choice",
    }
    assert starts == [(sid, session)]
    assert threads == []

    session["agent"] = agent
    session["agent_ready"].set()
    server._dispatch_durable_queue_after_build(sid, session)

    assert "_durable_queue_dispatch_after_build" not in session
    assert session["_queue_dispatch"] == {
        "queue_item_id": chosen_id,
        "dispatch_token": selected["dispatch_token"],
        "turn_id": selected["turn_id"],
    }
    assert len(threads) == 1
    threads[0].run_now()
    assert [call["prompt"] for call in agent.calls] == ["cold exact choice"]
    snapshot = db.get_turn_queue_snapshot("dispatch-stored")
    assert [(item["text"], item["status"]) for item in snapshot["items"]] == [
        ("leave queued", "queued")
    ]


def test_cold_send_now_exact_handoff_survives_resume_before_build(
    durable_dispatch_gateway, monkeypatch
):
    db, sid, session, agent, threads, _emitted = durable_dispatch_gateway
    queued = _enqueue_texts(db, "queue head", "exact chosen")
    paused = db.set_turn_queue_state(
        "dispatch-stored",
        state="paused-by-stop",
        pause_reason="interrupted",
        expected_revision=queued["revision"],
    )
    chosen_id = paused["items"][1]["queue_item_id"]
    session["agent"] = None
    session["agent_ready"].clear()
    monkeypatch.setattr(server, "_session_uses_compute_host", lambda _session: False)
    monkeypatch.setattr(server, "_start_agent_build", lambda *_args: None)

    sent = server._methods["session.queue.send_now"](
        "cold-send-before-resume",
        {
            "session_id": sid,
            "queue_item_id": chosen_id,
            "expected_revision": paused["revision"],
        },
    )
    selected = next(
        item
        for item in sent["result"]["queue"]["items"]
        if item["queue_item_id"] == chosen_id
    )
    exact_handoff = {
        "queue_item_id": chosen_id,
        "dispatch_token": selected["dispatch_token"],
        "turn_id": selected["turn_id"],
        "text": "exact chosen",
    }
    assert session["_durable_queue_dispatch_after_build"] == exact_handoff

    resumed = server._methods["session.queue.resume"](
        "resume-before-build",
        {
            "session_id": sid,
            "expected_revision": sent["result"]["queue"]["revision"],
        },
    )

    assert "error" not in resumed
    assert session["_durable_queue_dispatch_after_build"] == exact_handoff
    session["agent"] = agent
    session["agent_ready"].set()
    server._dispatch_durable_queue_after_build(sid, session)
    assert len(threads) == 1
    threads[0].run_now()
    assert [call["prompt"] for call in agent.calls] == ["exact chosen"]


def test_stop_requeues_cold_send_now_fence_before_clearing_build_handoff(
    durable_dispatch_gateway, monkeypatch
):
    db, sid, session, _agent, threads, _emitted = durable_dispatch_gateway
    queued = _enqueue_texts(db, "reserved but not started")
    chosen_id = queued["items"][0]["queue_item_id"]
    session["agent"] = None
    session["agent_ready"].clear()
    monkeypatch.setattr(server, "_session_uses_compute_host", lambda _session: False)
    monkeypatch.setattr(server, "_start_agent_build", lambda *_args: None)

    send = server._methods["session.queue.send_now"](
        "cold-send-before-stop",
        {
            "session_id": sid,
            "queue_item_id": chosen_id,
            "expected_revision": queued["revision"],
        },
    )
    assert send["result"]["queue"]["items"][0]["status"] == "dispatching"

    session["agent"] = types.SimpleNamespace()
    session["agent_ready"].set()
    stopped = server._methods["session.interrupt"](
        "stop-cold-reservation", {"session_id": sid}
    )

    assert stopped["result"]["status"] == "interrupted"
    assert stopped["result"]["queue"]["state"] == "paused-by-stop"
    assert stopped["result"]["queue"]["items"][0]["status"] == "queued"
    assert "_durable_queue_dispatch_after_build" not in session
    stored = db.get_turn_queue_snapshot("dispatch-stored")
    assert stored["state"] == "paused-by-stop"
    assert stored["items"][0]["status"] == "queued"
    assert threads == []


def test_stop_retains_exact_handoff_when_reconcile_fails_then_retries(
    durable_dispatch_gateway, monkeypatch
):
    db, sid, session, _agent, threads, _emitted = durable_dispatch_gateway
    queued = _enqueue_texts(db, "retry prepared fence")
    chosen_id = queued["items"][0]["queue_item_id"]
    session["agent"] = None
    session["agent_ready"].clear()
    monkeypatch.setattr(server, "_session_uses_compute_host", lambda _session: False)
    monkeypatch.setattr(server, "_start_agent_build", lambda *_args: None)
    sent = server._methods["session.queue.send_now"](
        "cold-send-before-flaky-stop",
        {
            "session_id": sid,
            "queue_item_id": chosen_id,
            "expected_revision": queued["revision"],
        },
    )
    assert "error" not in sent
    exact_handoff = dict(session["_durable_queue_dispatch_after_build"])
    session["agent"] = types.SimpleNamespace()
    session["agent_ready"].set()
    original_reconcile = db.reconcile_turn_queue_dispatch
    attempts = 0

    def flaky_reconcile(queue_item_id, dispatch_token, verdict):
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            raise RuntimeError("transient state.db failure")
        return original_reconcile(queue_item_id, dispatch_token, verdict)

    monkeypatch.setattr(db, "reconcile_turn_queue_dispatch", flaky_reconcile)

    first = server._methods["session.interrupt"](
        "stop-reconcile-fails", {"session_id": sid}
    )

    assert first["error"]["data"]["kind"] == "turn_queue_error"
    assert session["_durable_queue_dispatch_after_build"] == exact_handoff
    after_failure = db.get_turn_queue_snapshot("dispatch-stored")
    assert after_failure["state"] == "paused-by-stop"
    assert after_failure["items"][0]["status"] == "dispatching"

    retried = server._methods["session.interrupt"](
        "stop-reconcile-retry", {"session_id": sid}
    )

    assert retried["result"]["status"] == "interrupted"
    assert retried["result"]["queue"]["state"] == "paused-by-stop"
    assert retried["result"]["queue"]["items"][0]["status"] == "queued"
    assert "_durable_queue_dispatch_after_build" not in session
    assert attempts == 2
    assert threads == []


def test_send_now_running_race_rejects_instead_of_returning_false_success(
    durable_dispatch_gateway, monkeypatch
):
    db, sid, session, _agent, threads, _emitted = durable_dispatch_gateway
    queued = _enqueue_texts(db, "chosen")
    chosen_id = queued["items"][0]["queue_item_id"]
    original_dispatch = server._dispatch_durable_queue_item

    def dispatch_after_turn_starts(*args, **kwargs):
        session["running"] = True
        return original_dispatch(*args, **kwargs)

    monkeypatch.setattr(
        server, "_dispatch_durable_queue_item", dispatch_after_turn_starts
    )
    try:
        response = server._methods["session.queue.send_now"](
            "send-running-race",
            {
                "session_id": sid,
                "queue_item_id": chosen_id,
                "expected_revision": queued["revision"],
            },
        )
    finally:
        session["running"] = False

    assert response["error"]["data"]["kind"] == "turn_queue_rejected"
    snapshot = db.get_turn_queue_snapshot("dispatch-stored")
    assert snapshot["revision"] == queued["revision"]
    assert snapshot["items"][0]["status"] == "queued"
    assert threads == []


def test_renderer_transport_detachment_does_not_stop_automatic_chain(
    durable_dispatch_gateway,
):
    db, sid, session, agent, threads, _emitted = durable_dispatch_gateway
    _enqueue_texts(db, "first", "second")
    server._dispatch_durable_queue_item(sid, session)

    session["transport"] = None
    threads[0].run_now()

    assert len(threads) == 2
    assert [call["prompt"] for call in agent.calls] == ["first"]
    assert db.get_turn_queue_snapshot("dispatch-stored")["items"][0]["text"] == "second"


def test_session_steer_rejected_receipt_is_truthful(durable_dispatch_gateway):
    _db, sid, session, _agent, _threads, _emitted = durable_dispatch_gateway
    session["agent"] = types.SimpleNamespace(steer=lambda _text: False)

    response = server._methods["session.steer"](
        "steer-rejected", {"session_id": sid, "text": "change course"}
    )

    assert response["result"] == {"status": "rejected", "text": "change course"}


def test_interrupt_preserves_durable_items_and_pauses_by_stop(
    durable_dispatch_gateway,
):
    db, sid, session, _agent, _threads, emitted = durable_dispatch_gateway
    interrupted = []
    session["agent"] = types.SimpleNamespace(interrupt=lambda: interrupted.append(True))
    session["running"] = True
    session["_durable_queue_dispatch_after_build"] = {"queue_item_id": None}
    _enqueue_texts(db, "first", "second")

    response = server._methods["session.interrupt"](
        "interrupt-preserves", {"session_id": sid}
    )

    assert interrupted == [True]
    queue = response["result"]["queue"]
    assert response["result"]["status"] == "interrupted"
    assert queue["state"] == "paused-by-stop"
    assert [item["text"] for item in queue["items"]] == ["first", "second"]
    stored = db.get_turn_queue_snapshot("dispatch-stored")
    assert stored["state"] == "paused-by-stop"
    assert [item["text"] for item in stored["items"]] == ["first", "second"]
    assert "_durable_queue_dispatch_after_build" not in session
    assert any(event == "session.queue.updated" for event, _sid, _payload in emitted)


def test_stop_fence_blocks_successor_when_old_turn_completes_before_pause(
    durable_dispatch_gateway,
):
    db, sid, session, agent, threads, _emitted = durable_dispatch_gateway
    _enqueue_texts(db, "running", "must wait")
    server._dispatch_durable_queue_item(sid, session)
    agent.interrupt = threads[0].run_now

    response = server._methods["session.interrupt"](
        "complete-inside-stop", {"session_id": sid}
    )

    assert response["result"]["status"] == "interrupted"
    assert [call["prompt"] for call in agent.calls] == ["running"]
    assert len(threads) == 1
    snapshot = db.get_turn_queue_snapshot("dispatch-stored")
    assert snapshot["state"] == "paused-by-stop"
    assert [(item["text"], item["status"]) for item in snapshot["items"]] == [
        ("must wait", "queued")
    ]


def test_concurrent_rejected_stop_cannot_clear_an_accepted_stop_fence(
    durable_dispatch_gateway, monkeypatch
):
    db, sid, session, _agent, _threads, _emitted = durable_dispatch_gateway
    session["agent"] = None
    _enqueue_texts(db, "running", "must remain queued")
    submissions = []
    monkeypatch.setattr(server, "_session_uses_compute_host", lambda _session: True)
    monkeypatch.setattr(
        server,
        "_submit_prompt_to_compute_host",
        lambda rid, submit_sid, submit_session, text, **kwargs: submissions.append(
            (rid, submit_sid, submit_session, text, kwargs)
        )
        or {"result": {"status": "streaming", "turn_isolation": True}},
    )
    first = server._dispatch_durable_queue_item(sid, session)["items"][0]

    allow_first_ack = threading.Event()
    first_ack_started = threading.Event()
    second_stop_finished = threading.Event()
    second_ack_started = threading.Event()
    interrupt_calls_lock = threading.Lock()
    interrupt_calls = 0
    responses = {}

    def interrupt(*_args, **_kwargs):
        nonlocal interrupt_calls
        with interrupt_calls_lock:
            interrupt_calls += 1
            call_number = interrupt_calls
        if call_number == 1:
            first_ack_started.set()
            assert allow_first_ack.wait(timeout=5)
            return {"type": "interrupt.ack", "applied": True}
        second_ack_started.set()
        return {
            "type": "interrupt.ack",
            "applied": False,
            "message": "turn already ended",
        }

    monkeypatch.setattr(
        server,
        "_get_compute_host_supervisor",
        lambda: types.SimpleNamespace(interrupt=interrupt),
    )

    def complete_first_turn():
        server._on_compute_host_turn_done(
            first["turn_id"],
            sid,
            session,
            {
                "type": "turn.end",
                "request_id": first["turn_id"],
                "status": "complete",
                "interrupted": False,
                "session_info_emitted": True,
            },
        )

    def call_stop(request_id, response_key, finished=None):
        try:
            responses[response_key] = server._methods["session.interrupt"](
                request_id, {"session_id": sid}
            )
        finally:
            if finished is not None:
                finished.set()

    first_stop = _REAL_THREAD(
        target=call_stop,
        args=("concurrent-stop-a", "first"),
        daemon=True,
        name="concurrent-stop-a",
    )
    second_stop = _REAL_THREAD(
        target=call_stop,
        args=("concurrent-stop-b", "second", second_stop_finished),
        daemon=True,
        name="concurrent-stop-b",
    )
    first_stop.start()
    assert first_ack_started.wait(timeout=5)
    second_stop.start()

    # The vulnerable implementation lets B reuse A's generation and roll it
    # back while A's positive runtime acknowledgement is still blocked.  A
    # serialized handshake keeps B outside the runtime until A durably pauses.
    second_entered_while_first_blocked = second_ack_started.wait(timeout=0.5)
    if second_entered_while_first_blocked:
        assert second_stop_finished.wait(timeout=5)
        complete_first_turn()
        allow_first_ack.set()
    else:
        allow_first_ack.set()
        first_stop.join(timeout=5)
        assert second_stop_finished.wait(timeout=5)
        complete_first_turn()

    first_stop.join(timeout=5)
    second_stop.join(timeout=5)
    assert not first_stop.is_alive()
    assert not second_stop.is_alive()
    assert responses["first"]["result"]["status"] == "interrupted"
    assert responses["second"]["error"]["data"]["kind"] == "turn_interrupt_rejected"
    assert [submission[3] for submission in submissions] == ["running"]
    snapshot = db.get_turn_queue_snapshot("dispatch-stored")
    assert snapshot["state"] == "paused-by-stop"
    assert [(item["text"], item["status"]) for item in snapshot["items"]] == [
        ("must remain queued", "queued")
    ]
    assert second_entered_while_first_blocked is False


def test_accepted_stop_fence_keeps_late_terminal_error_paused_by_stop(
    durable_dispatch_gateway,
):
    db, sid, session, agent, threads, _emitted = durable_dispatch_gateway
    agent.outcomes = ["error"]
    _enqueue_texts(db, "running", "must wait")
    server._dispatch_durable_queue_item(sid, session)
    agent.interrupt = lambda: None

    response = server._methods["session.interrupt"](
        "accepted-before-error", {"session_id": sid}
    )
    threads[0].run_now()

    assert response["result"]["status"] == "interrupted"
    snapshot = db.get_turn_queue_snapshot("dispatch-stored")
    assert snapshot["state"] == "paused-by-stop"
    assert snapshot["pause_reason"] == "interrupted"
    assert [(item["text"], item["status"]) for item in snapshot["items"]] == [
        ("must wait", "queued")
    ]


def test_compute_stop_fence_blocks_successor_when_old_turn_completes_before_pause(
    durable_dispatch_gateway, monkeypatch
):
    db, sid, session, _agent, _threads, _emitted = durable_dispatch_gateway
    session["agent"] = None
    _enqueue_texts(db, "isolated running", "isolated must wait")
    submissions = []
    monkeypatch.setattr(server, "_session_uses_compute_host", lambda _session: True)
    monkeypatch.setattr(
        server,
        "_submit_prompt_to_compute_host",
        lambda rid, submit_sid, submit_session, text, **kwargs: submissions.append(
            (rid, submit_sid, submit_session, text, kwargs)
        )
        or {"result": {"status": "streaming", "turn_isolation": True}},
    )
    first = server._dispatch_durable_queue_item(sid, session)["items"][0]

    def complete_then_ack(*_args, **_kwargs):
        server._on_compute_host_turn_done(
            first["turn_id"],
            sid,
            session,
            {
                "type": "turn.end",
                "request_id": first["turn_id"],
                "status": "complete",
                "interrupted": False,
                "session_info_emitted": True,
            },
        )
        return {"type": "interrupt.ack", "applied": True}

    monkeypatch.setattr(
        server,
        "_get_compute_host_supervisor",
        lambda: types.SimpleNamespace(interrupt=complete_then_ack),
    )

    response = server._methods["session.interrupt"](
        "compute-complete-inside-stop", {"session_id": sid}
    )

    assert response["result"]["status"] == "interrupted"
    assert [submission[3] for submission in submissions] == ["isolated running"]
    snapshot = db.get_turn_queue_snapshot("dispatch-stored")
    assert snapshot["state"] == "paused-by-stop"
    assert [(item["text"], item["status"]) for item in snapshot["items"]] == [
        ("isolated must wait", "queued")
    ]


def test_stop_pause_transaction_preserves_window_enqueue_and_restart_stays_idle(
    durable_dispatch_gateway, monkeypatch
):
    db, sid, session, _agent, _threads, _emitted = durable_dispatch_gateway
    _enqueue_texts(db, "already queued")
    session["agent"] = types.SimpleNamespace(interrupt=lambda: None)
    session["running"] = True
    original_pause = getattr(db, "pause_turn_queue_for_stop", None)
    second = SessionDB(db_path=db.db_path)

    def enqueue_then_pause(stored_session_id):
        latest = second.get_turn_queue_snapshot(stored_session_id)
        second.enqueue_turn_queue_item(
            stored_session_id,
            text="concurrent enqueue",
            idempotency_key="stop-window-enqueue",
            expected_revision=latest["revision"],
        )
        assert original_pause is not None
        return original_pause(stored_session_id)

    monkeypatch.setattr(
        db, "pause_turn_queue_for_stop", enqueue_then_pause, raising=False
    )
    try:
        response = server._methods["session.interrupt"](
            "stop-window-enqueue", {"session_id": sid}
        )
    finally:
        second.close()

    assert response["result"]["status"] == "interrupted"
    stored = db.get_turn_queue_snapshot("dispatch-stored")
    assert stored["state"] == "paused-by-stop"
    assert [item["text"] for item in stored["items"]] == [
        "already queued",
        "concurrent enqueue",
    ]

    restarted = SessionDB(db_path=db.db_path)
    resumed = []
    monkeypatch.setattr(
        server,
        "_resume_durable_queue_owner",
        lambda *args, **kwargs: resumed.append((args, kwargs)),
    )
    try:
        server._recover_durable_turn_queue_store(
            restarted, profile="default", profile_home=None
        )
    finally:
        restarted.close()
    assert resumed == []


def test_ordinary_interrupted_terminal_pauses_queue_without_advancing(
    durable_dispatch_gateway,
):
    db, sid, session, agent, threads, _emitted = durable_dispatch_gateway
    agent.outcomes = ["interrupted"]
    _enqueue_texts(db, "must wait")
    session["running"] = True

    server._run_prompt_submit("ordinary-interrupted", sid, session, "ordinary")
    threads[0].run_now()

    assert [call["prompt"] for call in agent.calls] == ["ordinary"]
    assert len(threads) == 1
    snapshot = db.get_turn_queue_snapshot("dispatch-stored")
    assert snapshot["state"] == "paused-by-stop"
    assert [(item["text"], item["status"]) for item in snapshot["items"]] == [
        ("must wait", "queued")
    ]


def test_compute_ordinary_interrupted_terminal_pauses_queue_without_advancing(
    durable_dispatch_gateway, monkeypatch
):
    db, sid, session, _agent, _threads, _emitted = durable_dispatch_gateway
    session["agent"] = None
    session["running"] = True
    _enqueue_texts(db, "isolated must wait")
    submissions = []
    monkeypatch.setattr(server, "_session_uses_compute_host", lambda _session: True)
    monkeypatch.setattr(
        server,
        "_submit_prompt_to_compute_host",
        lambda *args, **kwargs: submissions.append((args, kwargs)),
    )

    server._on_compute_host_turn_done(
        "ordinary-isolated-interrupted",
        sid,
        session,
        {
            "type": "turn.end",
            "request_id": "ordinary-isolated-interrupted",
            "status": "interrupted",
            "interrupted": True,
            "session_info_emitted": True,
        },
    )

    assert submissions == []
    snapshot = db.get_turn_queue_snapshot("dispatch-stored")
    assert snapshot["state"] == "paused-by-stop"
    assert [(item["text"], item["status"]) for item in snapshot["items"]] == [
        ("isolated must wait", "queued")
    ]


def test_interrupt_failure_does_not_pause_and_releases_stop_handshake(
    durable_dispatch_gateway,
):
    db, sid, session, _agent, _threads, _emitted = durable_dispatch_gateway
    attempts = 0

    def interrupt():
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            raise RuntimeError("not accepted")

    session["agent"] = types.SimpleNamespace(interrupt=interrupt)
    session["running"] = True
    queued = _enqueue_texts(db, "keep")

    response = server._methods["session.interrupt"](
        "interrupt-rejected", {"session_id": sid}
    )

    assert response["error"]["data"]["kind"] == "turn_interrupt_rejected"
    current = db.get_turn_queue_snapshot("dispatch-stored")
    assert current["state"] == "active"
    assert current["revision"] == queued["revision"]

    retried = {}
    retry_finished = threading.Event()

    def retry_stop():
        try:
            retried["response"] = server._methods["session.interrupt"](
                "interrupt-retry", {"session_id": sid}
            )
        finally:
            retry_finished.set()

    retry_thread = _REAL_THREAD(target=retry_stop, daemon=True)
    retry_thread.start()
    assert retry_finished.wait(timeout=5)
    retry_thread.join(timeout=5)
    assert not retry_thread.is_alive()
    assert retried["response"]["result"]["status"] == "interrupted"
    assert db.get_turn_queue_snapshot("dispatch-stored")["state"] == "paused-by-stop"


def test_compute_host_negative_interrupt_ack_does_not_pause_durable_queue(
    durable_dispatch_gateway, monkeypatch
):
    db, sid, session, _agent, _threads, _emitted = durable_dispatch_gateway
    session["agent"] = None
    session["running"] = True
    queued = _enqueue_texts(db, "keep")
    monkeypatch.setattr(server, "_session_uses_compute_host", lambda _session: True)
    monkeypatch.setattr(
        server,
        "_get_compute_host_supervisor",
        lambda: types.SimpleNamespace(
            interrupt=lambda *_args, **_kwargs: {
                "type": "interrupt.ack",
                "applied": False,
                "message": "turn already ended",
            }
        ),
    )

    response = server._methods["session.interrupt"](
        "compute-stop-rejected", {"session_id": sid}
    )

    assert response["error"]["data"]["kind"] == "turn_interrupt_rejected"
    current = db.get_turn_queue_snapshot("dispatch-stored")
    assert current["state"] == "active"
    assert current["revision"] == queued["revision"]


def test_stop_fence_blocks_stale_post_build_selected_dispatch(
    durable_dispatch_gateway,
):
    db, sid, session, _agent, threads, _emitted = durable_dispatch_gateway
    queued = _enqueue_texts(db, "must stay queued")
    item_id = queued["items"][0]["queue_item_id"]
    paused = db.set_turn_queue_state(
        "dispatch-stored",
        state="paused-by-stop",
        pause_reason="interrupted",
        expected_revision=queued["revision"],
    )
    session["_turn_cancel_requested"] = True

    server._dispatch_durable_queue_item(sid, session, queue_item_id=item_id)

    snapshot = db.get_turn_queue_snapshot("dispatch-stored")
    assert snapshot["revision"] == paused["revision"]
    assert snapshot["items"][0]["status"] == "queued"
    assert threads == []


def test_child_does_not_start_durable_queue_recovery(monkeypatch):
    monkeypatch.setenv("ORIA_CORE_COMPUTE_HOST_CHILD", "1")
    monkeypatch.setattr(server, "_durable_turn_queue_recovery_started", False)
    server._start_durable_turn_queue_recovery()
    assert server._durable_turn_queue_recovery_started is False


def test_refused_durable_admission_settles_exact_dispatch(durable_dispatch_gateway, monkeypatch):
    db, sid, session, _agent, _threads, _emitted = durable_dispatch_gateway
    _enqueue_texts(db, "refused", "later")
    monkeypatch.setattr(server, "_run_prompt_submit", lambda *args, **kwargs: False)
    with pytest.raises(RuntimeError, match="admission was refused"):
        server._dispatch_durable_queue_item(sid, session)
    snapshot = db.get_turn_queue_snapshot("dispatch-stored")
    assert snapshot["state"] == "paused-by-error"
    assert [(item["text"], item["status"]) for item in snapshot["items"]] == [("later", "queued")]
    assert not session.get("_queue_dispatch")
    assert session["running"] is False


def test_durable_preparation_refusal_settles_dispatch(durable_dispatch_gateway, monkeypatch):
    db, sid, session, agent, threads, _emitted = durable_dispatch_gateway
    _enqueue_texts(db, "refused", "later")
    monkeypatch.setattr(server, "_prepare_turn_input", lambda *args, **kwargs: None)
    server._dispatch_durable_queue_item(sid, session)
    threads[0].run_now()
    snapshot = db.get_turn_queue_snapshot("dispatch-stored")
    assert snapshot["state"] == "paused-by-error"
    assert [(item["text"], item["status"]) for item in snapshot["items"]] == [("later", "queued")]
    assert not session.get("_queue_dispatch")
    assert agent.calls == []


def test_recovery_preserves_live_durable_dispatch(durable_dispatch_gateway):
    db, sid, session, _agent, _threads, _emitted = durable_dispatch_gateway
    _enqueue_texts(db, "active", "later")
    server._dispatch_durable_queue_item(sid, session)
    before = db.get_turn_queue_snapshot("dispatch-stored")
    server._recover_durable_turn_queue_store(db, profile="default", profile_home=None)
    assert db.get_turn_queue_snapshot("dispatch-stored") == before
    assert session["running"] is True


def test_startup_recovery_owns_handle_without_initializing_shared_db(monkeypatch, tmp_path):
    from types import SimpleNamespace
    calls = []
    handle = SimpleNamespace(close=lambda: calls.append("closed"))
    monkeypatch.delenv("ORIA_CORE_COMPUTE_HOST_CHILD", raising=False)
    monkeypatch.setattr(server, "_durable_turn_queue_recovery_started", False)
    monkeypatch.setattr(server, "_launch_state_db_path", lambda: tmp_path / "state.db")
    monkeypatch.setattr("oria_core_state.SessionDB", lambda **kwargs: handle)
    monkeypatch.setattr(server, "_get_db", lambda: pytest.fail("startup borrowed the shared DB"))
    monkeypatch.setattr(server, "_recover_durable_turn_queues", lambda **kwargs: calls.append(kwargs["launch_db"]))
    monkeypatch.setattr("agent.memory_provider.spawn_context_thread", lambda target, **kwargs: SimpleNamespace(start=target))
    server._start_durable_turn_queue_recovery()
    assert calls == [handle, "closed"]

"""Shared original NewCC regression setup, adapted to the current gateway."""
import base64


import hashlib


import hmac


import json


import os


import subprocess


import sys


import threading


import time


import types


from datetime import datetime


from pathlib import Path


from unittest.mock import Mock, patch


import pytest


from oria_core_constants import reset_oria_core_home_override, set_oria_core_home_override


from oria_core_cli.active_sessions import active_session_registry_snapshot


from oria_core_cli.browser_connect import ChromeDebugLaunch


from tools import async_delegation as ad


from tools import delegate_tool


from tui_gateway import server


from tui_gateway.transport import bind_transport, reset_transport


@pytest.fixture(autouse=True)
def _neuter_agent_prewarm_timer(request, monkeypatch):
    """Stub the deferred agent pre-warm timer for every test in this module.

    ``session.create`` and non-eager ``session.resume`` fire a 50 ms
    background ``threading.Timer`` (``_schedule_agent_build``) that calls
    whatever ``server._make_agent`` is patched in AT FIRE TIME. Left live,
    a timer armed by one test outlives it and lands in the NEXT test's
    ``_make_agent`` mock, racily corrupting its captured state (the
    ``'tip' == 'cont_tip'`` flakes in the session_resume tests). Tests that
    exercise the deferred build itself opt back in with
    ``@pytest.mark.real_agent_prewarm``.
    """
    # server._oria_core_home is launch-scoped in production, while the canonical
    # test harness rotates ORIA_CORE_HOME per test after module import.
    monkeypatch.setattr(server, "_oria_core_home", Path(os.environ["ORIA_CORE_HOME"]))
    if request.node.get_closest_marker("real_agent_prewarm"):
        yield
        return
    monkeypatch.setattr(server, "_schedule_agent_build", lambda *a, **k: None)
    yield


@pytest.fixture(autouse=True)
def _reap_leaked_notification_pollers():
    """Stop and join notification pollers leaked by each test.

    session.init/create paths start a per-session poller daemon thread. A
    poller left running by one test steals-and-requeues events off the
    PROCESS-GLOBAL process_registry.completion_queue while a later test is
    asserting on it — the root cause of the flaky
    test_run_prompt_submit_requeues_all_unstarted_notifications_with_real_threading
    (two CI hits on unrelated PRs, Aug 2026). Set every registered poller's
    stop event (the loop wakes at least every 0.5s), then join with ONE
    small shared budget — never per-thread — so teardown stays O(seconds)
    for the whole file even when many tests leaked pollers.
    """
    yield
    pollers = [
        (stop, thread)
        for stop, thread in list(server._notification_pollers)
        if thread.is_alive()
    ]
    for stop, _thread in pollers:
        stop.set()
    deadline = time.monotonic() + 3.0
    for _stop, thread in pollers:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            break
        thread.join(timeout=remaining)
    server._notification_pollers[:] = [
        (stop, thread)
        for stop, thread in server._notification_pollers
        if thread.is_alive()
    ]


def _session(agent=None, **extra):
    return {
        "agent": agent if agent is not None else types.SimpleNamespace(),
        "session_key": "session-key",
        "history": [],
        "history_lock": threading.Lock(),
        "history_version": 0,
        "running": False,
        "attached_images": [],
        "image_counter": 0,
        "cols": 80,
        "slash_worker": None,
        "show_reasoning": False,
        "tool_progress_mode": "all",
        **extra,
    }


def _patch_model_runtime_transaction(monkeypatch, *, previous=None):
    """Install a deterministic Task 2 boundary for legacy lightweight Agents."""
    from agent.model_runtime import ModelRouteIdentity
    from oria_core_cli.model_runtime_transaction import ModelRuntimeSwitchOutcome

    generation = 0

    def execute(agent, route, *, scope, **_kwargs):
        nonlocal generation
        generation += 1
        if scope == "global":
            from oria_core_cli.model_runtime_transaction import (
                _read_exact_config, model_runtime_config_revision, commit_global_model_route,
            )
            home = _kwargs["profile_home"]
            commit_global_model_route(
                profile_home=home, route=route,
                expected_revision=model_runtime_config_revision(_read_exact_config(home)),
            )
        if agent is not None:
            # Prepared installation publishes the validated candidate directly;
            # the obsolete switch_model API would repeat client construction.
            agent.model = route.model
            agent.provider = route.provider
            agent.base_url = route.base_url
            agent.api_mode = route.api_mode
            agent.api_key = route.api_key
        status = (
            "committed"
            if scope == "global"
            else ("deferred" if agent is None else "session_only")
        )
        return ModelRuntimeSwitchOutcome(
            status=status,
            route=ModelRouteIdentity(
                route.model, route.provider, route.base_url, route.api_mode
            ),
            config_revision="test-revision",
            install_generation=generation,
            previous_runtime=previous if scope == "once" else None,
        )

    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.execute_model_runtime_switch",
        execute,
    )
    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.publish_model_runtime_outcome",
        lambda _agent, _outcome, publish: publish() is None,
    )


_SLASH_FILLER_COUNT = 60


_PARTIAL_FAKE_HISTORY = [
    {"role": "user", "content": "msg1"},
    {"role": "assistant", "content": "resp1"},
    {"role": "user", "content": "msg2"},
    {"role": "assistant", "content": "resp2"},
    {"role": "user", "content": "keep this"},
    {"role": "assistant", "content": "keep this too"},
]


_PARTIAL_COMPRESSED_HEAD = [
    {"role": "user", "content": "[summary]"},
    {"role": "assistant", "content": "ok"},
]


def _semantic_source_snapshot():
    return {
        "logical_session_id": "root",
        "source_session_ids": ["root", "tip"],
        "source_message_count": 2,
        "source_digest": "a" * 64,
        "sessions": [
            {"id": "root", "parent_session_id": None},
            {"id": "tip", "parent_session_id": "root"},
        ],
        "messages": [
            {"id": 1, "session_id": "root", "role": "user", "content": "plan"},
            {"id": 2, "session_id": "tip", "role": "assistant", "content": "done"},
        ],
    }


def _semantic_generated_result():
    content = {
        "schema_version": 1,
        "overview": "A compact archive",
        "coverage": {
            "source_session_ids": ["root", "tip"],
            "source_message_count": 2,
        },
    }
    return {
        "content": content,
        "searchable_text": "A compact archive",
        "generator_provider": "test-provider",
        "generator_model": "test-model",
        "diagnostics": {"chunk_count": 1},
    }


def _profile_db_stub(expected_profile, db):
    class _Context:
        def __enter__(self):
            return db

        def __exit__(self, *_args):
            return False

    def _profile_db(params, *, writer=False):
        assert params.get("profile") == expected_profile
        return _Context()

    return _profile_db


def _activity_tree_db(rows):
    class _DB:
        def get_session(self, session_id):
            value = rows.get(session_id)
            if isinstance(value, Exception):
                raise value
            return value

    return _DB()


_PNG_1X1_B64 = (
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk"
    "+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
)


BRANCH_REASONING = "the parent's chain of thought"


BRANCH_REASONING_CONTENT = "the parent's reasoning content"


BRANCH_REASONING_DETAILS = [
    {"type": "reasoning.text", "text": "keep the parent's plan", "format": "unknown"}
]


BRANCH_CODEX_REASONING_ITEMS = [
    {"id": "rs_1", "type": "reasoning", "encrypted_content": "opaque-blob"}
]


BRANCH_CODEX_MESSAGE_ITEMS = [
    {
        "id": "msg_1",
        "type": "message",
        "role": "assistant",
        "content": [{"type": "output_text", "text": "done"}],
    }
]


def _branch_history():
    return [
        {"role": "user", "content": "hello"},
        {
            "role": "assistant",
            "content": "done",
            "reasoning": BRANCH_REASONING,
            "reasoning_content": BRANCH_REASONING_CONTENT,
            "reasoning_details": BRANCH_REASONING_DETAILS,
            "codex_reasoning_items": BRANCH_CODEX_REASONING_ITEMS,
            "codex_message_items": BRANCH_CODEX_MESSAGE_ITEMS,
        },
        # Timeline marker: rides as role=user but must keep its tag through
        # the branch copy, or it re-enters the truncate ordinal address space
        # as a phantom user turn after a restart (#82756).
        {
            "role": "user",
            "content": "[System: personality changed]",
            "display_kind": "personality_switch",
        },
    ]


def _branched_marker(db, session_key):
    return next(
        (
            m
            for m in db.get_messages_as_conversation(session_key)
            if m.get("display_kind") == "personality_switch"
        ),
        None,
    )


def _branched_assistant(db, session_key):
    return next(
        m
        for m in db.get_messages_as_conversation(session_key)
        if m["role"] == "assistant"
    )


@pytest.fixture
def profile_handoff_env(tmp_path, monkeypatch):
    from oria_core_state import SessionDB

    root = tmp_path / ".oria-core"
    target_home = root / "profiles" / "compliance"
    root.mkdir()
    target_home.mkdir(parents=True)
    monkeypatch.setenv("ORIA_CORE_HOME", str(root))
    monkeypatch.setenv("NEW_CC_PROJECTLESS_ROOT", str(tmp_path / "managed-projectless"))
    monkeypatch.setattr(server, "_oria_core_home", root)
    monkeypatch.setattr(server, "_current_profile_name", lambda: "default")
    monkeypatch.setattr(
        server,
        "_profile_home",
        lambda profile: target_home if profile == "compliance" else None,
    )
    monkeypatch.setattr(server, "_schedule_agent_build", lambda *args, **kwargs: None)
    monkeypatch.setattr(server, "_schedule_session_cap_enforcement", lambda: None)
    monkeypatch.setattr(server, "_default_session_cwd", lambda: str(tmp_path))
    monkeypatch.setattr(server, "_completion_cwd", lambda params=None: str(tmp_path))

    workspace = tmp_path / "workspace"
    workspace.mkdir()
    source_db = SessionDB(db_path=root / "state.db")
    source_db.create_session(
        "stored-source",
        source="desktop",
        cwd=str(workspace),
        workspace_kind="project",
        project_id="p_source",
    )
    source_db.set_session_title("stored-source", "Claims review")
    source_db.append_message("stored-source", "user", "Validate the claims")
    source_db.append_message("stored-source", "assistant", "Consent is required")
    source_projectless = tmp_path / "source-projectless"
    source_projectless_work = source_projectless / "work"
    source_projectless_outputs = source_projectless / "outputs"
    source_projectless_work.mkdir(parents=True)
    source_projectless_outputs.mkdir()
    source_db.create_session(
        "stored-projectless",
        source="desktop",
        cwd=str(source_projectless_work),
        workspace_kind="projectless",
        projectless_output_directory=str(source_projectless_outputs),
    )
    source_db.set_session_title("stored-projectless", "Projectless review")
    source_db.append_message("stored-projectless", "user", "Review without a project")
    source_db.append_message("stored-projectless", "assistant", "Ready")
    monkeypatch.setattr(server, "_get_db", lambda: source_db)

    package = {
        "schema_version": 1,
        "objective": "Review claims",
        "original_request": "Validate the claims",
        "facts": ["Consent is required"],
        "decisions": [],
        "completed": [],
        "remaining": ["Review copy"],
        "risks": [],
        "workspace": str(tmp_path / "workspace"),
        "attachments": [],
    }
    monkeypatch.setattr(
        server,
        "generate_profile_handoff_package",
        lambda **kwargs: {**package, "attachments": list(kwargs["attachment_refs"])},
        raising=False,
    )

    for session in list(server._sessions.values()):
        server._teardown_session(session)
    server._sessions.clear()
    try:
        yield {
            "root": root,
            "target_home": target_home,
            "source_db": source_db,
            "package": package,
            "workspace": workspace,
            "source_projectless_work": source_projectless_work,
        }
    finally:
        for session in list(server._sessions.values()):
            server._teardown_session(session)
        server._sessions.clear()
        source_db.close()


def _profile_handoff_call(method, params):
    response = server._methods[method]("handoff-test", params)
    assert "result" in response, response
    return response["result"]


def _profile_handoff_attachment(payload=b"reviewed attachment"):
    import base64
    import hashlib

    return {
        "id": "sha256:" + hashlib.sha256(payload).hexdigest(),
        "filename": "claims.pdf",
        "mime": "application/pdf",
        "bytes_base64": base64.b64encode(payload).decode("ascii"),
    }


def _downgrade_committed_profile_handoff_to_pre_ordinal_state(
    profile_handoff_env,
    *,
    source_profile,
    target_profile,
):
    import sqlite3

    from oria_core_state import SessionDB

    source_id = "stored-source"
    if source_profile == "compliance":
        source_id = "legacy-named-source"
        named_db = SessionDB(db_path=profile_handoff_env["target_home"] / "state.db")
        try:
            named_db.create_session(source_id, source="desktop")
            named_db.set_session_title(source_id, "Named legacy source")
            named_db.append_message(source_id, "user", "Return this to default")
            named_db.append_message(source_id, "assistant", "Ready to transfer")
        finally:
            named_db.close()
    preview = _profile_handoff_call(
        "session.handoff.prepare",
        {
            **({"profile": source_profile} if source_profile else {}),
            "source_session_id": source_id,
            "target_profile": target_profile,
        },
    )["preview"]
    committed = _profile_handoff_call(
        "session.handoff.commit", {"preview_token": preview["preview_token"]}
    )
    server._sessions.clear()

    source_path = (
        profile_handoff_env["target_home"] / "state.db"
        if source_profile
        else profile_handoff_env["root"] / "state.db"
    )
    target_path = (
        profile_handoff_env["target_home"] / "state.db"
        if target_profile
        else profile_handoff_env["root"] / "state.db"
    )
    with sqlite3.connect(source_path) as conn:
        conn.execute(
            "UPDATE sessions SET handoff_workflow_id = NULL, handoff_ordinal = NULL "
            "WHERE id = ?",
            (source_id,),
        )
    with sqlite3.connect(target_path) as conn:
        conn.execute(
            "UPDATE sessions SET handoff_ordinal = 2 WHERE id = ?",
            (committed["stored_session_id"],),
        )
    with sqlite3.connect(profile_handoff_env["root"] / "profile-handoffs.db") as conn:
        conn.executescript(
            """
            DROP INDEX IF EXISTS idx_profile_handoffs_workflow_ordinal;
            ALTER TABLE profile_handoffs RENAME TO profile_handoffs_with_ordinals;
            CREATE TABLE profile_handoffs (
                handoff_id TEXT PRIMARY KEY,
                workflow_id TEXT NOT NULL REFERENCES profile_handoff_workflows(workflow_id),
                source_profile TEXT,
                source_profile_key TEXT NOT NULL,
                source_session_id TEXT NOT NULL,
                target_profile TEXT,
                target_session_id TEXT,
                package_json TEXT NOT NULL,
                package_hash TEXT NOT NULL,
                source_revision TEXT NOT NULL,
                title TEXT NOT NULL,
                status TEXT NOT NULL,
                error TEXT,
                prepared_at REAL NOT NULL,
                committing_at REAL,
                committed_at REAL,
                cancelled_at REAL,
                recovery_required_at REAL
            );
            INSERT INTO profile_handoffs (
                handoff_id, workflow_id, source_profile, source_profile_key,
                source_session_id, target_profile, target_session_id, package_json,
                package_hash, source_revision, title, status, error, prepared_at,
                committing_at, committed_at, cancelled_at, recovery_required_at
            ) SELECT
                handoff_id, workflow_id, source_profile, source_profile_key,
                source_session_id, target_profile, target_session_id, package_json,
                package_hash, source_revision, title, status, error, prepared_at,
                committing_at, committed_at, cancelled_at, recovery_required_at
            FROM profile_handoffs_with_ordinals;
            DROP TABLE profile_handoffs_with_ordinals;
            """
        )
    return {
        "preview": preview,
        "committed": committed,
        "source_id": source_id,
        "source_path": source_path,
        "target_path": target_path,
    }


def _corrupt_profile_handoff_receipt_package(root, handoff_id):
    import sqlite3

    from agent.profile_handoff import profile_handoff_package_hash
    from oria_core_profile_handoff import ProfileHandoffStore

    ledger_path = root / "profile-handoffs.db"
    with sqlite3.connect(ledger_path) as conn:
        package = json.loads(
            conn.execute(
                "SELECT package_json FROM profile_handoffs WHERE handoff_id = ?",
                (handoff_id,),
            ).fetchone()[0]
        )
        package["objective"] = "Corrupted ledger package"
        conn.execute(
            "UPDATE profile_handoffs SET package_json = ? WHERE handoff_id = ?",
            (
                json.dumps(
                    package,
                    sort_keys=True,
                    separators=(",", ":"),
                    ensure_ascii=False,
                ),
                handoff_id,
            ),
        )

    receipt = ProfileHandoffStore(root).get(handoff_id)
    assert profile_handoff_package_hash(receipt["package_json"]) != receipt[
        "package_hash"
    ]
    return receipt


def _corrupt_legacy_profile_handoff_receipt_package(profile_handoff_env):
    legacy = _downgrade_committed_profile_handoff_to_pre_ordinal_state(
        profile_handoff_env,
        source_profile=None,
        target_profile="compliance",
    )
    _corrupt_profile_handoff_receipt_package(
        profile_handoff_env["root"], legacy["preview"]["handoff_id"]
    )
    return legacy


def _profile_handoff_session_row_bytes(path, session_id):
    import sqlite3

    with sqlite3.connect(path) as conn:
        conn.row_factory = sqlite3.Row
        row = conn.execute(
            "SELECT * FROM sessions WHERE id = ?", (session_id,)
        ).fetchone()
    assert row is not None
    return json.dumps(
        dict(row), sort_keys=True, separators=(",", ":"), ensure_ascii=False
    ).encode("utf-8")


def _legacy_profile_handoff_local_row_bytes(legacy):
    return (
        _profile_handoff_session_row_bytes(
            legacy["source_path"], legacy["source_id"]
        ),
        _profile_handoff_session_row_bytes(
            legacy["target_path"], legacy["committed"]["stored_session_id"]
        ),
    )


__all__ = ['base64', 'hashlib', 'hmac', 'json', 'os', 'subprocess', 'sys', 'threading', 'time', 'types', 'datetime', 'Path', 'Mock', 'patch', 'pytest', 'reset_oria_core_home_override', 'set_oria_core_home_override', 'active_session_registry_snapshot', 'ChromeDebugLaunch', 'ad', 'delegate_tool', 'server', 'bind_transport', 'reset_transport', '_neuter_agent_prewarm_timer', '_reap_leaked_notification_pollers', '_session', '_patch_model_runtime_transaction', '_semantic_source_snapshot', '_semantic_generated_result', '_profile_db_stub', '_activity_tree_db', 'BRANCH_REASONING', 'BRANCH_REASONING_CONTENT', 'BRANCH_REASONING_DETAILS', 'BRANCH_CODEX_REASONING_ITEMS', 'BRANCH_CODEX_MESSAGE_ITEMS', '_branch_history', '_branched_marker', '_branched_assistant', 'profile_handoff_env', '_profile_handoff_call', '_profile_handoff_attachment', '_downgrade_committed_profile_handoff_to_pre_ordinal_state', '_corrupt_profile_handoff_receipt_package', '_corrupt_legacy_profile_handoff_receipt_package', '_profile_handoff_session_row_bytes', '_legacy_profile_handoff_local_row_bytes']

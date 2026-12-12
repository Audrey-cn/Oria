"""The inline ``session_search`` executor forwards ``profile`` so a routed gateway agent can read a
named profile's store instead of silently searching the injected (default) DB (#82903).

The gateway hard-injects ``db=agent._get_session_db_for_recall()``; without ``profile`` reaching
``tools.session_search_tool.session_search`` the tool's ``_resolve_profile_db`` never runs and
``profile="llm-wiki"`` returns the same rows as no profile at all.
"""

import json
from pathlib import Path
from types import SimpleNamespace

from agent.inline_tool_executors import INLINE_TOOL_EXECUTORS, InlineToolContext
from oria_core_state import SessionDB


def test_session_search_honours_requested_profile_db(tmp_path, monkeypatch):
    oria_core_home = tmp_path / ".oria-core"
    profile_home = oria_core_home / "profiles" / "llm-wiki"
    profile_home.mkdir(parents=True)
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    monkeypatch.setenv("ORIA_CORE_HOME", str(oria_core_home))

    current_db = SessionDB(oria_core_home / "state.db")
    current_db.create_session("default-session", source="gateway")
    current_db.append_message("default-session", role="user", content="weekly report default")
    current_db._conn.commit()
    profile_db = SessionDB(profile_home / "state.db")
    profile_db.create_session("profile-session", source="cli")
    profile_db.append_message("profile-session", role="user", content="weekly report llm wiki")
    profile_db._conn.commit()
    profile_db.close()

    agent = SimpleNamespace(_get_session_db_for_recall=lambda: current_db, session_id="gw-1")
    ctx = InlineToolContext(effective_task_id="task-1", tool_call_id="call-1")
    try:
        routed = json.loads(INLINE_TOOL_EXECUTORS["session_search"](
            agent, {"query": "weekly report", "profile": "llm-wiki"}, ctx))
        missing = json.loads(INLINE_TOOL_EXECUTORS["session_search"](
            agent, {"query": "weekly report", "profile": "missing-profile"}, ctx))
    finally:
        current_db.close()

    assert [r["session_id"] for r in routed["results"]] == ["profile-session"]
    assert missing["success"] is False and "default-session" not in json.dumps(missing)


def test_canonical_bot_cannot_search_other_conversations(tmp_path):
    db = SessionDB(tmp_path / "state.db")
    try:
        db.create_session("bot-session", source="desktop")
        db.set_session_title("bot-session", "Bot Chat")
        db.create_session("workbench-session", source="desktop")
        db.append_message("workbench-session", role="user", content="private regression marker")
        agent = SimpleNamespace(_get_session_db_for_recall=lambda: db, _session_db=db, session_id="bot-session")
        result = json.loads(INLINE_TOOL_EXECUTORS["session_search"](
            agent, {"query": "private regression marker"}, InlineToolContext("task-1", "call-1")))
        assert result["success"] is False
        assert "private regression marker" not in json.dumps(result)
    finally:
        db.close()


def test_room_search_is_denied_before_any_database_is_opened(monkeypatch):
    from gateway import hosted_room_execution_policy as room
    from tools import session_search_tool

    def unexpected(profile):
        raise AssertionError("room must not resolve a profile database")

    monkeypatch.setattr(session_search_tool, "_resolve_profile_db", unexpected)
    policy = room.RoomExecutionPolicy.from_mapping(room.execution_policy_mapping(target_profile="default", config={}))
    token = room.bind_room_execution_policy(policy)
    try:
        result = json.loads(session_search_tool.session_search(query="history", profile="other"))
        assert result["error"] == "Conversation history is unavailable here. Use messages or material shared with this conversation."
    finally:
        room.reset_room_execution_policy(token)


def test_exact_reference_is_bound_to_original_message(tmp_path):
    from tools import session_search_tool

    db = SessionDB(tmp_path / "state.db")
    try:
        db.create_session("workbench-source", source="desktop")
        db.create_session("other-source", source="desktop")
        anchor = db.append_message("workbench-source", role="assistant", content="Exact original.\nSecond line.")
        text = f"Review @session:workbench-source#{anchor} and @session:other-source#{anchor}"
        expanded = session_search_tool.expand_session_references(
            text, db, profile="default", current_session_id="another-workbench-session")
        assert expanded.startswith(text)
        assert expanded.count("Exact original.") == 1
        assert "Second line." in expanded
        assert "unavailable" in expanded
    finally:
        db.close()

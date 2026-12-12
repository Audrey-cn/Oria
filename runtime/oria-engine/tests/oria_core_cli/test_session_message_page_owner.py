from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient


def test_prefetched_recovered_answer_uses_display_copy_and_preserves_raw_page(tmp_path, monkeypatch):
    from agent.conversation_loop import _LENGTH_CONTINUATION_NETWORK_STUB
    from oria_core_state import SessionDB
    from oria_core_cli.web_routers.sessions import manage_router

    home = tmp_path / ".oria-core"
    home.mkdir()
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    monkeypatch.setenv("ORIA_CORE_HOME", str(home))
    monkeypatch.setattr("oria_core_state.DEFAULT_DB_PATH", home / "state.db")
    db = SessionDB(db_path=home / "state.db")
    try:
        db.create_session(session_id="resumed", source="desktop")
        db.append_messages_batch("resumed", [
            {"role": "user", "content": "一次写入"},
            {"role": "assistant", "content": "已写入。\n1. 测试用例应覆盖", "finish_reason": "length"},
            {"role": "user", "content": _LENGTH_CONTINUATION_NETWORK_STUB},
            {"role": "assistant", "content": "测试用例应覆盖异常输入。", "finish_reason": "stop"},
        ])
    finally:
        db.close()
    app = FastAPI()
    app.include_router(manage_router)
    with TestClient(app) as client:
        url = "/api/sessions/resumed/messages?order=latest&limit="
        rows = client.get(url + "101").json()["messages"]
        tail = client.get(url + "2").json()["messages"]
    assert len(rows) == 4
    assert rows[1]["content"] == "已写入。\n1. 测试用例应覆盖"
    assert rows[2]["display_kind"] == rows[1]["display_kind"] == "hidden"
    assert rows[3]["display_content"] == "已写入。\n1. 测试用例应覆盖异常输入。"
    assert rows[3]["content"] == tail[-1]["content"] == "测试用例应覆盖异常输入。"
    assert rows[3]["id"] == tail[-1]["id"]
    assert "display_content" not in tail[-1]


@pytest.mark.parametrize("serving_profile", ["work", None])
def test_message_pages_identify_the_serving_profile(tmp_path, monkeypatch, serving_profile):
    from oria_core_state import SessionDB

    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    default_home = tmp_path / ".oria-core"
    work_home = default_home / "profiles" / "work" if serving_profile else default_home / "custom-home"
    default_home.mkdir(parents=True)
    work_home.mkdir(parents=True)
    monkeypatch.setenv("ORIA_CORE_HOME", str(work_home))
    # conftest redirects this legacy override independently of ORIA_CORE_HOME.
    monkeypatch.setattr("oria_core_state.DEFAULT_DB_PATH", work_home / "state.db")

    for home, count in ((default_home, 1), (work_home, 199)):
        db = SessionDB(db_path=home / "state.db")
        try:
            db.create_session(session_id="same-id", source="desktop")
            db.append_messages_batch("same-id", [
                {"role": "user", "content": f"message-{index}"}
                for index in range(count)
            ])
        finally:
            db.close()

    from oria_core_cli.web_routers.sessions import manage_router

    app = FastAPI()
    app.include_router(manage_router)
    with TestClient(app) as client:
        query = "limit=120&order=latest&include_compacted=true"
        tail = client.get(f"/api/sessions/same-id/messages?{query}").json()
        older = client.get(f"/api/sessions/same-id/messages?{query}&offset=120").json()
        default = client.get(f"/api/sessions/same-id/messages?{query}&profile=default").json()

    assert tail["profile"] == older["profile"] == (serving_profile or "default")
    assert default["profile"] == "default"
    assert len(tail["messages"]) == 120
    assert len(older["messages"]) == 79
    assert len(default["messages"]) == 1
    assert [row["content"] for row in older["messages"] + tail["messages"]] == [
        f"message-{index}" for index in range(199)
    ]


def test_message_pages_type_untyped_failed_turn_rows(tmp_path, monkeypatch):
    """Desktop cold-loads and pages through REST, not ``session.resume``: a failed-turn boundary
    written before the closers typed it must reach it as ``failed_turn``, not model text."""
    from agent.turn_failure_copy import FAILED_TURN_DISPLAY_KIND, FAILED_TURN_NOTICE, PARTIAL_FAILED_TURN_NOTICE
    from oria_core_state import SessionDB

    home = tmp_path / ".oria-core"
    home.mkdir()
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    monkeypatch.setenv("ORIA_CORE_HOME", str(home))
    monkeypatch.setattr("oria_core_state.DEFAULT_DB_PATH", home / "state.db")
    db = SessionDB(db_path=home / "state.db")
    try:
        db.create_session(session_id="s", source="desktop")
        db.append_messages_batch("s", [
            {"role": "user", "content": "a"},
            {"role": "assistant", "content": FAILED_TURN_NOTICE},
            {"role": "user", "content": "b"},
            {"role": "assistant", "content": PARTIAL_FAILED_TURN_NOTICE},
            {"role": "user", "content": "c"},
            {"role": "assistant", "content": f"Quoting Hermes: {FAILED_TURN_NOTICE}"},
        ])
    finally:
        db.close()

    from oria_core_cli.web_routers.sessions import manage_router

    app = FastAPI()
    app.include_router(manage_router)
    with TestClient(app) as client:
        rows = client.get("/api/sessions/s/messages").json()["messages"]

    assert [row.get("display_kind") for row in rows] == [
        None, FAILED_TURN_DISPLAY_KIND, None, FAILED_TURN_DISPLAY_KIND, None, None,
    ]

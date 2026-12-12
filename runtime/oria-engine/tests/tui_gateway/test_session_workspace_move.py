from __future__ import annotations


import threading

import pytest

from oria_core_cli import projects_db
from oria_core_state import SessionDB
import tui_gateway.server as server


@pytest.fixture
def state_db(tmp_path, monkeypatch):
    db = SessionDB(db_path=tmp_path / "state.db")
    monkeypatch.setattr(server, "_get_db", lambda: db)
    yield db
    db.close()


@pytest.fixture(autouse=True)
def clean_live_sessions():
    original = dict(server._sessions)
    server._sessions.clear()
    yield
    server._sessions.clear()
    server._sessions.update(original)


def register_project(path, name="Target"):
    with projects_db.connect_closing() as conn:
        return projects_db.upsert_project_path(conn, path=str(path), name=name)


def create_projectless_session(db: SessionDB, tmp_path, session_id="move-me"):
    work = tmp_path / f"{session_id}-managed" / "work"
    outputs = tmp_path / f"{session_id}-managed" / "outputs"
    work.mkdir(parents=True)
    outputs.mkdir(parents=True)
    db.create_session(
        session_id=session_id,
        source="desktop",
        cwd=str(work),
        workspace_kind="projectless",
        projectless_output_directory=str(outputs),
    )
    return work, outputs


def move_request(session_id: str, project) -> dict:
    return {
        "id": "move",
        "method": "session.workspace.move",
        "params": {
            "session_key": session_id,
            "workspace_kind": "project",
            "project_id": project.id,
            "project_is_auto": False,
            "cwd": project.primary_path,
        },
    }


def recent_request(session_id: str) -> dict:
    return {
        "id": "move-recent",
        "method": "session.workspace.move",
        "params": {
            "session_key": session_id,
            "workspace_kind": "projectless",
        },
    }


def test_explicit_move_persists_complete_project_identity(state_db, tmp_path):
    _work, outputs = create_projectless_session(state_db, tmp_path)
    state_db.append_message("move-me", "user", "history survives")
    target = tmp_path / "target"
    target.mkdir()
    project = register_project(target)

    response = server.handle_request(move_request("move-me", project))

    assert "error" not in response, response
    assert response["result"]["workspace_kind"] == "project"
    assert response["result"]["project_id"] == project.id
    assert response["result"]["cwd"] == str(target)
    moved = state_db.get_session("move-me")
    assert moved["workspace_kind"] == "project"
    assert moved["project_id"] == project.id
    assert moved["cwd"] == str(target)
    assert moved["projectless_output_directory"] is None
    assert moved["projectless_output_directory"] != str(outputs)
    assert [message["content"] for message in state_db.get_messages("move-me")] == [
        "history survives"
    ]


def test_explicit_move_reassigns_project_session_to_another_project(state_db, tmp_path):
    source_path = tmp_path / "source"
    target_path = tmp_path / "target"
    source_path.mkdir()
    target_path.mkdir()
    source = register_project(source_path, name="Source")
    target = register_project(target_path, name="Target")
    state_db.create_session(
        session_id="move-between-projects",
        source="desktop",
        cwd=str(source_path),
        workspace_kind="project",
        project_id=source.id,
    )
    state_db.append_message("move-between-projects", "user", "same conversation")

    response = server.handle_request(move_request("move-between-projects", target))

    assert "error" not in response, response
    moved = state_db.get_session("move-between-projects")
    assert moved["workspace_kind"] == "project"
    assert moved["project_id"] == target.id
    assert moved["cwd"] == str(target_path)
    assert [message["content"] for message in state_db.get_messages("move-between-projects")] == [
        "same conversation"
    ]


def test_explicit_move_reassigns_project_session_to_recent(state_db, tmp_path):
    source_path = tmp_path / "source"
    source_path.mkdir()
    source = register_project(source_path, name="Source")
    state_db.create_session(
        session_id="move-to-recent",
        source="desktop",
        cwd=str(source_path),
        workspace_kind="project",
        project_id=source.id,
    )
    state_db.append_message("move-to-recent", "assistant", "history remains")

    response = server.handle_request(recent_request("move-to-recent"))

    assert "error" not in response, response
    assert response["result"]["workspace_kind"] == "projectless"
    assert response["result"]["project_id"] is None
    moved = state_db.get_session("move-to-recent")
    assert moved["workspace_kind"] == "projectless"
    assert moved["project_id"] is None
    assert moved["cwd"] != str(source_path)
    assert moved["projectless_output_directory"]
    assert [message["content"] for message in state_db.get_messages("move-to-recent")] == [
        "history remains"
    ]


def test_explicit_move_rejects_unknown_project_without_mutating_row(state_db, tmp_path):
    work, outputs = create_projectless_session(state_db, tmp_path)
    target = tmp_path / "target"
    target.mkdir()

    response = server.handle_request(
        {
            "id": "move",
            "method": "session.workspace.move",
            "params": {
                "session_key": "move-me",
                "workspace_kind": "project",
                "project_id": "p_missing",
                "project_is_auto": False,
                "cwd": str(target),
            },
        }
    )

    assert response["error"]["code"] == 4017
    unchanged = state_db.get_session("move-me")
    assert unchanged["workspace_kind"] == "projectless"
    assert unchanged["project_id"] is None
    assert unchanged["cwd"] == str(work)
    assert unchanged["projectless_output_directory"] == str(outputs)


def test_explicit_move_rejects_running_live_session_before_writing(state_db, tmp_path):
    work, _outputs = create_projectless_session(state_db, tmp_path)
    target = tmp_path / "target"
    target.mkdir()
    project = register_project(target)
    server._sessions["live"] = {
        "session_key": "move-me",
        "running": True,
        "cwd": str(work),
        "workspace_kind": "projectless",
    }

    response = server.handle_request(move_request("move-me", project))

    assert response["error"]["code"] == 4009
    assert state_db.get_session("move-me")["workspace_kind"] == "projectless"


def test_explicit_move_reanchors_idle_live_session(state_db, tmp_path, monkeypatch):
    work, _outputs = create_projectless_session(state_db, tmp_path)
    target = tmp_path / "target"
    target.mkdir()
    project = register_project(target)
    live = {
        "session_key": "move-me",
        "running": False,
        "cwd": str(work),
        "workspace_kind": "projectless",
        "project_id": None,
        "projectless_output_directory": str(tmp_path / "move-me-managed" / "outputs"),
        "history_lock": threading.Lock(),
        "agent": None,
        "source": "desktop",
    }
    server._sessions["live"] = live
    monkeypatch.setattr(
        server,
        "_set_session_cwd",
        lambda session, cwd: session.update({"cwd": cwd}) or cwd,
    )
    monkeypatch.setattr(server, "_emit", lambda *_args, **_kwargs: None)

    response = server.handle_request(move_request("move-me", project))

    assert "error" not in response, response
    assert live["cwd"] == str(target)
    assert live["workspace_kind"] == "project"
    assert live["project_id"] == project.id
    assert live["projectless_output_directory"] is None


def test_cwd_only_legacy_move_keeps_existing_workspace_identity(state_db, tmp_path):
    _work, outputs = create_projectless_session(state_db, tmp_path)
    target = tmp_path / "legacy-target"
    target.mkdir()

    response = server.handle_request(
        {
            "id": "move",
            "method": "session.workspace.move",
            "params": {"session_key": "move-me", "cwd": str(target)},
        }
    )

    assert "error" not in response, response
    moved = state_db.get_session("move-me")
    assert moved["cwd"] == str(target)
    assert moved["workspace_kind"] == "projectless"
    assert moved["project_id"] is None
    assert moved["projectless_output_directory"] == str(outputs)

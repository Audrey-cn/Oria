"""Workspace-identity behavior shared below the TUI Gateway boundary."""

from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path
import stat
import threading

import pytest

from oria_core_cli import projects_db
from oria_core_state import SessionDB
import oria_core_session_workspace as workspace
from oria_core_session_workspace import normalize_workspace_identity
import tui_gateway.server as server


def test_workspace_identity_compatibility_uses_cwd_for_legacy_callers():
    legacy_project = normalize_workspace_identity(
        source="cli",
        cwd="/work/repo",
        workspace_kind=None,
        project_id=None,
        projectless_output_directory=None,
    )
    legacy_projectless = normalize_workspace_identity(
        source="cli",
        cwd=None,
        workspace_kind=None,
        project_id=None,
        projectless_output_directory=None,
    )

    assert legacy_project.workspace_kind == "project"
    assert legacy_project.cwd == "/work/repo"
    assert legacy_projectless.workspace_kind == "projectless"
    assert legacy_projectless.project_id is None


def test_legacy_cli_home_is_projectless_and_preserves_physical_cwd():
    home = str(Path.home())

    identity = workspace.migrate_legacy_workspace_identity(
        source="cli",
        cwd=home,
    )

    assert identity.workspace_kind == "projectless"
    assert identity.project_id is None
    assert identity.cwd == home
    assert identity.projectless_output_directory is None


def test_managed_projectless_workspace_is_private_and_has_work_and_outputs(
    monkeypatch, tmp_path
):
    """A standalone desktop chat gets one owner-only work/output boundary."""
    root = tmp_path / "managed"
    root.mkdir(mode=0o755)
    root.chmod(0o755)
    monkeypatch.setenv("NEW_CC_PROJECTLESS_ROOT", str(root))

    managed = workspace.create_managed_projectless_workspace(
        "stored-key", now=datetime(2026, 8, 21, tzinfo=timezone.utc)
    )

    assert managed.root == root / "2026-08-21" / "chat-stored-key"
    assert managed.work == managed.root / "work"
    assert managed.outputs == managed.root / "outputs"
    assert managed.work.is_dir()
    assert managed.outputs.is_dir()
    assert stat.S_IMODE(root.stat().st_mode) == 0o700
    assert stat.S_IMODE((root / "2026-08-21").stat().st_mode) == 0o700
    assert stat.S_IMODE(managed.root.stat().st_mode) == 0o700
    assert stat.S_IMODE(managed.work.stat().st_mode) == 0o700
    assert stat.S_IMODE(managed.outputs.stat().st_mode) == 0o700


def test_managed_projectless_workspace_rejects_symlink_component(monkeypatch, tmp_path):
    """A renderer-controlled symlink cannot redirect a managed work boundary."""
    root = tmp_path / "managed"
    root.mkdir()
    target = tmp_path / "elsewhere"
    target.mkdir()
    (root / "2026-08-21").symlink_to(target, target_is_directory=True)
    monkeypatch.setenv("NEW_CC_PROJECTLESS_ROOT", str(root))

    with pytest.raises(ValueError, match="symbolic link"):
        workspace.create_managed_projectless_workspace(
            "stored-key", now=datetime(2026, 8, 21, tzinfo=timezone.utc)
        )


def test_managed_projectless_workspace_recovers_shared_root_and_date_creation_races(
    monkeypatch, tmp_path
):
    """Distinct chats may concurrently create the same missing root and date."""
    root = tmp_path / "managed"
    day = root / "2026-08-21"
    monkeypatch.setenv("NEW_CC_PROJECTLESS_ROOT", str(root))
    real_mkdir = workspace.os.mkdir
    barriers = {root: threading.Barrier(2), day: threading.Barrier(2)}

    def racing_mkdir(path, mode=0o777, *, dir_fd=None):
        candidate = workspace.Path(path)
        barrier = barriers.get(candidate)
        if barrier is not None:
            barrier.wait(timeout=5)
        if dir_fd is None:
            return real_mkdir(path, mode)
        return real_mkdir(path, mode, dir_fd=dir_fd)

    monkeypatch.setattr(workspace.os, "mkdir", racing_mkdir)
    now = datetime(2026, 8, 21, tzinfo=timezone.utc)
    with ThreadPoolExecutor(max_workers=2) as pool:
        futures = [
            pool.submit(workspace.create_managed_projectless_workspace, key, now=now)
            for key in ("stored-a", "stored-b")
        ]
        managed = [future.result(timeout=10) for future in futures]

    assert managed[0].root != managed[1].root
    assert all(item.work.is_dir() and item.outputs.is_dir() for item in managed)
    for directory in (
        root,
        day,
        *(path for item in managed for path in (item.root, item.work, item.outputs)),
    ):
        assert stat.S_IMODE(directory.stat().st_mode) == 0o700


@pytest.mark.parametrize("winner", ["symlink", "file"])
def test_managed_projectless_workspace_rejects_untrusted_fileexists_winner(
    monkeypatch, tmp_path, winner
):
    """A FileExistsError winner is re-lstatted before it can become trusted."""
    root = tmp_path / "managed"
    target = tmp_path / "elsewhere"
    target.mkdir()
    monkeypatch.setenv("NEW_CC_PROJECTLESS_ROOT", str(root))
    real_mkdir = workspace.os.mkdir

    def adversarial_mkdir(path, mode=0o777, *, dir_fd=None):
        candidate = workspace.Path(path)
        if candidate == root:
            if winner == "symlink":
                candidate.symlink_to(target, target_is_directory=True)
            else:
                candidate.write_text("not a directory", encoding="utf-8")
            raise FileExistsError(path)
        if dir_fd is None:
            return real_mkdir(path, mode)
        return real_mkdir(path, mode, dir_fd=dir_fd)

    monkeypatch.setattr(workspace.os, "mkdir", adversarial_mkdir)

    expected = "symbolic link" if winner == "symlink" else "not a directory"
    with pytest.raises(ValueError, match=expected):
        workspace.create_managed_projectless_workspace(
            "stored-key", now=datetime(2026, 8, 21, tzinfo=timezone.utc)
        )


@pytest.fixture
def move_state_db(tmp_path, monkeypatch):
    db = SessionDB(db_path=tmp_path / "state.db")
    monkeypatch.setattr(server, "_get_db", lambda: db)
    yield db
    db.close()


@pytest.fixture(autouse=True)
def clean_live_sessions_for_workspace_move():
    original = dict(server._sessions)
    server._sessions.clear()
    yield
    server._sessions.clear()
    server._sessions.update(original)


def _register_move_project(path, name="Target"):
    with projects_db.connect_closing() as conn:
        return projects_db.upsert_project_path(conn, path=str(path), name=name)


def _create_projectless_session(db: SessionDB, tmp_path, session_id="move-me"):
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


def _move_request(session_id: str, project) -> dict:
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


def _recent_request(session_id: str) -> dict:
    return {
        "id": "move-recent",
        "method": "session.workspace.move",
        "params": {
            "session_key": session_id,
            "workspace_kind": "projectless",
        },
    }


def test_explicit_move_persists_complete_project_identity(move_state_db, tmp_path):
    _work, outputs = _create_projectless_session(move_state_db, tmp_path)
    move_state_db.append_message("move-me", "user", "history survives")
    target = tmp_path / "target"
    target.mkdir()
    project = _register_move_project(target)

    response = server.handle_request(_move_request("move-me", project))

    assert "error" not in response, response
    assert response["result"]["workspace_kind"] == "project"
    assert response["result"]["project_id"] == project.id
    assert response["result"]["cwd"] == str(target)
    moved = move_state_db.get_session("move-me")
    assert moved["workspace_kind"] == "project"
    assert moved["project_id"] == project.id
    assert moved["cwd"] == str(target)
    assert moved["projectless_output_directory"] is None
    assert moved["projectless_output_directory"] != str(outputs)
    assert [message["content"] for message in move_state_db.get_messages("move-me")] == [
        "history survives"
    ]


def test_explicit_move_reassigns_project_session_to_another_project(
    move_state_db, tmp_path
):
    source_path = tmp_path / "source"
    target_path = tmp_path / "target"
    source_path.mkdir()
    target_path.mkdir()
    source = _register_move_project(source_path, name="Source")
    target = _register_move_project(target_path, name="Target")
    move_state_db.create_session(
        session_id="move-between-projects",
        source="desktop",
        cwd=str(source_path),
        workspace_kind="project",
        project_id=source.id,
    )
    move_state_db.append_message(
        "move-between-projects", "user", "same conversation"
    )

    response = server.handle_request(
        _move_request("move-between-projects", target)
    )

    assert "error" not in response, response
    moved = move_state_db.get_session("move-between-projects")
    assert moved["workspace_kind"] == "project"
    assert moved["project_id"] == target.id
    assert moved["cwd"] == str(target_path)
    assert [
        message["content"]
        for message in move_state_db.get_messages("move-between-projects")
    ] == ["same conversation"]


def test_explicit_move_reassigns_project_session_to_recent(
    move_state_db, tmp_path, monkeypatch
):
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    monkeypatch.delenv("NEW_CC_PROJECTLESS_ROOT", raising=False)
    source_path = tmp_path / "source"
    source_path.mkdir()
    source = _register_move_project(source_path, name="Source")
    move_state_db.create_session(
        session_id="move-to-recent",
        source="desktop",
        cwd=str(source_path),
        workspace_kind="project",
        project_id=source.id,
    )
    move_state_db.append_message("move-to-recent", "assistant", "history remains")

    response = server.handle_request(_recent_request("move-to-recent"))

    assert "error" not in response, response
    assert response["result"]["workspace_kind"] == "projectless"
    assert response["result"]["project_id"] is None
    moved = move_state_db.get_session("move-to-recent")
    assert moved["workspace_kind"] == "projectless"
    assert moved["project_id"] is None
    managed_root = tmp_path / "Documents" / "Oria"
    work = Path(moved["cwd"])
    outputs = Path(moved["projectless_output_directory"])
    assert work.is_relative_to(managed_root)
    assert work.is_dir()
    assert outputs == work.with_name("outputs")
    assert outputs.is_dir()
    assert [
        message["content"]
        for message in move_state_db.get_messages("move-to-recent")
    ] == ["history remains"]


def test_explicit_move_rejects_unknown_project_without_mutating_row(
    move_state_db, tmp_path
):
    work, outputs = _create_projectless_session(move_state_db, tmp_path)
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
    unchanged = move_state_db.get_session("move-me")
    assert unchanged["workspace_kind"] == "projectless"
    assert unchanged["project_id"] is None
    assert unchanged["cwd"] == str(work)
    assert unchanged["projectless_output_directory"] == str(outputs)


def test_explicit_move_rejects_running_live_session_before_writing(
    move_state_db, tmp_path
):
    work, _outputs = _create_projectless_session(move_state_db, tmp_path)
    target = tmp_path / "target"
    target.mkdir()
    project = _register_move_project(target)
    server._sessions["live"] = {
        "session_key": "move-me",
        "running": True,
        "cwd": str(work),
        "workspace_kind": "projectless",
    }

    response = server.handle_request(_move_request("move-me", project))

    assert response["error"]["code"] == 4009
    assert move_state_db.get_session("move-me")["workspace_kind"] == "projectless"


def test_explicit_move_reanchors_idle_live_session(
    move_state_db, tmp_path, monkeypatch
):
    work, _outputs = _create_projectless_session(move_state_db, tmp_path)
    target = tmp_path / "target"
    target.mkdir()
    project = _register_move_project(target)
    live = {
        "session_key": "move-me",
        "running": False,
        "cwd": str(work),
        "workspace_kind": "projectless",
        "project_id": None,
        "projectless_output_directory": str(
            tmp_path / "move-me-managed" / "outputs"
        ),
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

    response = server.handle_request(_move_request("move-me", project))

    assert "error" not in response, response
    assert live["cwd"] == str(target)
    assert live["workspace_kind"] == "project"
    assert live["project_id"] == project.id
    assert live["projectless_output_directory"] is None


def test_cwd_only_legacy_move_keeps_existing_workspace_identity(
    move_state_db, tmp_path
):
    _work, outputs = _create_projectless_session(move_state_db, tmp_path)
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
    moved = move_state_db.get_session("move-me")
    assert moved["cwd"] == str(target)
    assert moved["workspace_kind"] == "projectless"
    assert moved["project_id"] is None
    assert moved["projectless_output_directory"] == str(outputs)

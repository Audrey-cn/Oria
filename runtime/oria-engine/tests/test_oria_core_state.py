"""NewCC state extensions against the refactored upstream SessionDB.

The upstream base test file was split into tests/oria_core_state; keep only the
local workspace/handoff/projection delta here, rather than duplicating its old
monolithic suite.
"""
import sqlite3
import time
import json
from pathlib import Path
from unittest import mock
import pytest
import oria_core_state
from oria_core_state import SCHEMA_SQL, SCHEMA_VERSION, SessionDB


@pytest.fixture()
def db(tmp_path):
    """Create a SessionDB with a temp database file."""
    db_path = tmp_path / "test_state.db"
    session_db = SessionDB(db_path=db_path)
    yield session_db
    session_db.close()


class TestSessionLifecycle:
    def test_workspace_identity_rejects_contradictory_values_before_writing(self, db):
        invalid_rows = (
            {
                "session_id": "projectless-project-id",
                "source": "desktop",
                "workspace_kind": "projectless",
                "project_id": "p_forbidden",
            },
            {
                "session_id": "project-with-empty-cwd",
                "source": "desktop",
                "workspace_kind": "project",
                "cwd": "",
            },
            {
                "session_id": "unknown-workspace-kind",
                "source": "desktop",
                "workspace_kind": "folder",
            },
        )

        for kwargs in invalid_rows:
            with pytest.raises(ValueError):
                db.create_session(**kwargs)
            assert db.get_session(kwargs["session_id"]) is None


    def test_move_session_workspace_updates_complete_identity_without_changing_history(
        self, db, tmp_path
    ):
        managed_work = tmp_path / "managed" / "work"
        managed_outputs = tmp_path / "managed" / "outputs"
        project = tmp_path / "project"
        managed_work.mkdir(parents=True)
        managed_outputs.mkdir(parents=True)
        project.mkdir()
        db.create_session(
            session_id="move-me",
            source="desktop",
            cwd=str(managed_work),
            workspace_kind="projectless",
            projectless_output_directory=str(managed_outputs),
        )
        db.append_message("move-me", "user", "keep this transcript")

        db.move_session_workspace(
            "move-me",
            cwd=str(project),
            workspace_kind="project",
            project_id="p_target",
            projectless_output_directory=None,
            git_branch="feature/move",
            git_repo_root=str(project),
        )

        moved = db.get_session("move-me")
        assert moved is not None
        assert moved["id"] == "move-me"
        assert moved["cwd"] == str(project)
        assert moved["workspace_kind"] == "project"
        assert moved["project_id"] == "p_target"
        assert moved["projectless_output_directory"] is None
        assert moved["git_branch"] == "feature/move"
        assert moved["git_repo_root"] == str(project)
        assert [message["content"] for message in db.get_messages("move-me")] == [
            "keep this transcript"
        ]


    def test_move_session_workspace_rejects_invalid_identity_without_partial_write(
        self, db, tmp_path
    ):
        managed_work = tmp_path / "managed" / "work"
        managed_outputs = tmp_path / "managed" / "outputs"
        project = tmp_path / "project"
        managed_work.mkdir(parents=True)
        managed_outputs.mkdir(parents=True)
        project.mkdir()
        db.create_session(
            session_id="stay-put",
            source="desktop",
            cwd=str(managed_work),
            workspace_kind="projectless",
            projectless_output_directory=str(managed_outputs),
        )

        with pytest.raises(ValueError, match="project workspace_kind cannot have"):
            db.move_session_workspace(
                "stay-put",
                cwd=str(project),
                workspace_kind="project",
                project_id="p_target",
                projectless_output_directory=str(managed_outputs),
                git_branch="feature/move",
                git_repo_root=str(project),
            )

        unchanged = db.get_session("stay-put")
        assert unchanged is not None
        assert unchanged["cwd"] == str(managed_work)
        assert unchanged["workspace_kind"] == "projectless"
        assert unchanged["project_id"] is None
        assert unchanged["projectless_output_directory"] == str(managed_outputs)
        assert unchanged["git_branch"] is None
        assert unchanged["git_repo_root"] is None


    def test_workspace_identity_rejects_explicit_blank_kinds_before_writing(self, db):
        for session_id, workspace_kind in (
            ("empty-workspace-kind", ""),
            ("whitespace-workspace-kind", "   "),
        ):
            with pytest.raises(ValueError):
                db.create_session(
                    session_id,
                    source="desktop",
                    cwd="/work/repo",
                    workspace_kind=workspace_kind,
                )
            assert db.get_session(session_id) is None


    def test_workspace_identity_conflict_enrichment_fails_without_corrupting_row(
        self, db, tmp_path
    ):
        db.create_session("provisional", source="desktop")
        before = db.get_session("provisional")

        with pytest.raises(ValueError, match="conflicting workspace identity"):
            db.create_session(
                "provisional",
                source="desktop",
                cwd=str(tmp_path / "repo"),
                workspace_kind="project",
                project_id="p_repo",
            )

        after = db.get_session("provisional")
        assert {
            field: after[field]
            for field in (
                "workspace_kind",
                "project_id",
                "cwd",
                "projectless_output_directory",
            )
        } == {
            field: before[field]
            for field in (
                "workspace_kind",
                "project_id",
                "cwd",
                "projectless_output_directory",
            )
        }


    def test_workspace_identity_conflict_enrichment_recovers_legacy_project_id(
        self, db, tmp_path
    ):
        repo = tmp_path / "legacy-project"
        db.create_session(
            "legacy-project",
            source="desktop",
            cwd=str(repo),
            workspace_kind="project",
        )

        db.create_session(
            "legacy-project",
            source="desktop",
            cwd=str(repo),
            workspace_kind="project",
            project_id="p_repo",
        )

        assert db.get_session("legacy-project")["project_id"] == "p_repo"


    def test_workspace_identity_conflict_enrichment_recovers_projectless_output_directory(
        self, db, tmp_path
    ):
        work_dir = tmp_path / "managed-work"
        outputs_dir = tmp_path / "managed-outputs"
        db.create_session(
            "managed-projectless",
            source="desktop",
            cwd=str(work_dir),
            workspace_kind="projectless",
        )

        db.create_session(
            "managed-projectless",
            source="desktop",
            cwd=str(work_dir),
            workspace_kind="projectless",
            projectless_output_directory=str(outputs_dir),
        )

        assert (
            db.get_session("managed-projectless")["projectless_output_directory"]
            == str(outputs_dir)
        )


    def test_workspace_identity_conflict_enrichment_recovers_missing_cwd(
        self, db, tmp_path
    ):
        work_dir = tmp_path / "managed-work"
        db.create_session("projectless-without-cwd", source="desktop")

        db.create_session(
            "projectless-without-cwd",
            source="desktop",
            cwd=str(work_dir),
        )

        assert db.get_session("projectless-without-cwd")["cwd"] == str(work_dir)


class TestWorkspaceIdentityMigration:
    @staticmethod
    def _seed_v28_database(db_path, *, home, repo):
        conn = sqlite3.connect(db_path)
        conn.executescript(
            """
            CREATE TABLE schema_version (version INTEGER NOT NULL);
            INSERT INTO schema_version VALUES (28);
            CREATE TABLE sessions (
                id TEXT PRIMARY KEY,
                source TEXT NOT NULL,
                started_at REAL NOT NULL,
                parent_session_id TEXT,
                cwd TEXT
            );
            """
        )
        conn.executemany(
            "INSERT INTO sessions (id, source, started_at, cwd) VALUES (?, ?, ?, ?)",
            (
                ("desktop-null", "desktop", 1.0, None),
                ("desktop-home", "desktop", 2.0, str(home)),
                ("desktop-repo", "desktop", 3.0, str(repo)),
                ("terminal-repo", "cli", 4.0, str(repo)),
            ),
        )
        conn.commit()
        conn.close()

    def test_workspace_migration_classifies_v28_rows_without_moving_cwds(
        self, tmp_path
    ):
        db_path = tmp_path / "legacy-v28.db"
        repo = tmp_path / "repo"
        repo.mkdir()
        home = Path.home()
        self._seed_v28_database(db_path, home=home, repo=repo)

        db = SessionDB(db_path=db_path)
        try:
            desktop_null = db.get_session("desktop-null")
            desktop_home = db.get_session("desktop-home")
            desktop_repo = db.get_session("desktop-repo")
            terminal_repo = db.get_session("terminal-repo")

            assert desktop_null["workspace_kind"] == "projectless"
            assert desktop_home["workspace_kind"] == "projectless"
            assert desktop_repo["workspace_kind"] == "project"
            assert terminal_repo["workspace_kind"] == "project"
            assert desktop_home["cwd"] == str(Path.home())
        finally:
            db.close()

    def test_workspace_identity_reconciles_pre_v29_writer_rows_after_version_stamp(
        self, tmp_path
    ):
        db_path = tmp_path / "legacy-v28.db"
        repo = tmp_path / "repo"
        repo.mkdir()
        self._seed_v28_database(db_path, home=Path.home(), repo=repo)

        old_writer = sqlite3.connect(db_path, isolation_level=None)
        try:
            migrated = SessionDB(db_path=db_path)
            migrated.close()
            assert old_writer.execute(
                "SELECT version FROM schema_version"
            ).fetchone()[0] == SCHEMA_VERSION

            old_writer.execute(
                "INSERT INTO sessions (id, source, started_at, cwd) VALUES (?, ?, ?, ?)",
                ("late-pre-v29-writer", "desktop", 5.0, str(Path.home())),
            )
            assert old_writer.execute(
                "SELECT workspace_kind FROM sessions WHERE id = ?",
                ("late-pre-v29-writer",),
            ).fetchone()[0] is None
        finally:
            old_writer.close()

        reopened = SessionDB(db_path=db_path)
        try:
            null_identity_count = reopened._conn.execute(
                "SELECT COUNT(*) FROM sessions WHERE workspace_kind IS NULL"
            ).fetchone()[0]
            assert null_identity_count == 0
            assert (
                reopened.get_session("late-pre-v29-writer")["workspace_kind"]
                == "projectless"
            )
        finally:
            reopened.close()

    def test_workspace_identity_reconciles_misstamped_cli_home_on_reopen(
        self, tmp_path
    ):
        db_path = tmp_path / "misstamped-home.db"
        repo = tmp_path / "repo"
        repo.mkdir()
        home = str(Path.home())

        db = SessionDB(db_path=db_path)
        db.create_session(
            "misstamped-cli-home",
            source="cli",
            cwd=home,
            workspace_kind="project",
        )
        db._conn.execute(
            "UPDATE sessions SET projectless_output_directory = ? WHERE id = ?",
            (str(tmp_path / "stale-outputs"), "misstamped-cli-home"),
        )
        db.create_session(
            "legacy-cli-repo",
            source="cli",
            cwd=str(repo),
            workspace_kind="project",
        )
        db.create_session(
            "explicit-home-project",
            source="desktop",
            cwd=home,
            workspace_kind="project",
            project_id="p_home",
        )
        db.close()

        for _ in range(2):
            reopened = SessionDB(db_path=db_path)
            try:
                healed = reopened.get_session("misstamped-cli-home")
                assert healed["workspace_kind"] == "projectless"
                assert healed["project_id"] is None
                assert healed["cwd"] == home
                assert healed["projectless_output_directory"] is None

                legacy_repo = reopened.get_session("legacy-cli-repo")
                assert legacy_repo["workspace_kind"] == "project"
                assert legacy_repo["project_id"] is None

                explicit_home = reopened.get_session("explicit-home-project")
                assert explicit_home["workspace_kind"] == "project"
                assert explicit_home["project_id"] == "p_home"
            finally:
                reopened.close()

    def test_workspace_identity_round_trips_reopen_export_and_child_inheritance(
        self, tmp_path
    ):
        db_path = tmp_path / "workspace-state.db"
        work_dir = tmp_path / "work"
        outputs_dir = tmp_path / "outputs"
        repo = tmp_path / "repo"
        for directory in (work_dir, outputs_dir, repo):
            directory.mkdir()

        db = SessionDB(db_path=db_path)
        db.create_session(
            "recent-1",
            source="desktop",
            cwd=str(work_dir),
            workspace_kind="projectless",
            projectless_output_directory=str(outputs_dir),
        )
        db.create_session(
            "project-1",
            source="desktop",
            cwd=str(repo),
            workspace_kind="project",
            project_id="p_repo",
        )
        db.create_session("project-child", source="desktop", parent_session_id="project-1")
        db.create_session(
            "explicit-projectless-child",
            source="desktop",
            parent_session_id="project-1",
            cwd=str(work_dir),
            workspace_kind="projectless",
            projectless_output_directory=str(outputs_dir),
        )

        assert db.get_session("recent-1")["project_id"] is None
        assert db.get_session("project-1")["project_id"] == "p_repo"
        assert db.get_session("project-child")["workspace_kind"] == "project"
        assert db.get_session("project-child")["project_id"] == "p_repo"
        assert db.get_session("explicit-projectless-child")["workspace_kind"] == "projectless"
        assert db.get_session("explicit-projectless-child")["project_id"] is None

        exported = [db.export_session("recent-1"), db.export_session("project-1")]
        db.close()

        reopened = SessionDB(db_path=db_path)
        try:
            assert reopened.get_session("recent-1")["workspace_kind"] == "projectless"
            assert reopened.get_session("recent-1")["projectless_output_directory"] == str(outputs_dir)
            assert reopened.get_session("project-1")["workspace_kind"] == "project"
            assert reopened.get_session("project-1")["project_id"] == "p_repo"
        finally:
            reopened.close()

        imported = SessionDB(db_path=tmp_path / "imported.db")
        try:
            assert imported.import_sessions(exported)["ok"] is True
            assert imported.get_session("recent-1")["workspace_kind"] == "projectless"
            assert imported.get_session("recent-1")["projectless_output_directory"] == str(outputs_dir)
            assert imported.get_session("project-1")["workspace_kind"] == "project"
            assert imported.get_session("project-1")["project_id"] == "p_repo"
        finally:
            imported.close()

    def test_workspace_identity_compression_child_with_cwd_inherits_projectless_scope(
        self, db, tmp_path
    ):
        work_dir = tmp_path / "managed-work"
        outputs_dir = tmp_path / "managed-outputs"
        work_dir.mkdir()
        outputs_dir.mkdir()
        db.create_session(
            "projectless-parent",
            source="desktop",
            cwd=str(work_dir),
            workspace_kind="projectless",
            projectless_output_directory=str(outputs_dir),
        )
        db.end_session("projectless-parent", "compression")

        db.create_session(
            "compression-child",
            source="desktop",
            parent_session_id="projectless-parent",
            cwd=str(work_dir),
        )

        child = db.get_session("compression-child")
        assert child["cwd"] == str(work_dir)
        assert child["workspace_kind"] == "projectless"
        assert child["project_id"] is None
        assert child["projectless_output_directory"] == str(outputs_dir)

    def test_publish_compression_child_inherits_projectless_identity_after_reopen(
        self, tmp_path
    ):
        db_path = tmp_path / "compression-workspace.db"
        parent_work_dir = tmp_path / "parent-work"
        child_work_dir = tmp_path / "child-work"
        outputs_dir = tmp_path / "outputs"
        for directory in (parent_work_dir, child_work_dir, outputs_dir):
            directory.mkdir()

        db = SessionDB(db_path=db_path)
        db.create_session(
            "projectless-parent",
            source="desktop",
            cwd=str(parent_work_dir),
            workspace_kind="projectless",
            projectless_output_directory=str(outputs_dir),
        )
        db.publish_compression_child(
            parent_session_id="projectless-parent",
            child_session_id="projectless-child",
            source="desktop",
            messages=[{"role": "user", "content": "compacted"}],
            cwd=str(child_work_dir),
            require_compression_lease=False,
        )

        child = db.get_session("projectless-child")
        assert child["cwd"] == str(child_work_dir)
        assert child["workspace_kind"] == "projectless"
        assert child["project_id"] is None
        assert child["projectless_output_directory"] == str(outputs_dir)
        db.close()

        reopened = SessionDB(db_path=db_path)
        try:
            child = reopened.get_session("projectless-child")
            assert child["cwd"] == str(child_work_dir)
            assert child["workspace_kind"] == "projectless"
            assert child["project_id"] is None
            assert child["projectless_output_directory"] == str(outputs_dir)
        finally:
            reopened.close()

    def test_publish_compression_child_inherits_project_identity(self, db, tmp_path):
        repo = tmp_path / "repo"
        child_work_dir = tmp_path / "child-work"
        repo.mkdir()
        child_work_dir.mkdir()
        db.create_session(
            "project-parent",
            source="desktop",
            cwd=str(repo),
            workspace_kind="project",
            project_id="p_repo",
        )

        db.publish_compression_child(
            parent_session_id="project-parent",
            child_session_id="project-child",
            source="desktop",
            messages=[{"role": "user", "content": "compacted"}],
            cwd=str(child_work_dir),
            require_compression_lease=False,
        )

        child = db.get_session("project-child")
        assert child["cwd"] == str(child_work_dir)
        assert child["workspace_kind"] == "project"
        assert child["project_id"] == "p_repo"
        assert child["projectless_output_directory"] is None

    def test_workspace_identity_import_migrates_pre_v29_rows(self, db, tmp_path):
        repo = tmp_path / "repo"
        repo.mkdir()
        payload = [
            {
                "id": "desktop-home-import",
                "source": "desktop",
                "cwd": str(Path.home()),
                "messages": [],
            },
            {
                "id": "desktop-repo-import",
                "source": "desktop",
                "cwd": str(repo),
                "messages": [],
            },
            {
                "id": "terminal-repo-import",
                "source": "cli",
                "cwd": str(repo),
                "messages": [],
            },
        ]

        assert db.import_sessions(payload)["ok"] is True
        assert db.get_session("desktop-home-import")["workspace_kind"] == "projectless"
        assert db.get_session("desktop-repo-import")["workspace_kind"] == "project"
        assert db.get_session("terminal-repo-import")["workspace_kind"] == "project"



















































class TestFTS5Search:
    def test_search_projection_skips_context_enrichment_queries(self, db):
        db.create_session(session_id="s1", source="cli")
        db.append_message("s1", role="user", content="before")
        db.append_message("s1", role="assistant", content="projectionneedle")
        db.append_message("s1", role="user", content="after")

        statements = []
        read_conn = db._get_read_conn() or db._conn
        traced_connections = [db._conn]
        if read_conn is not db._conn:
            traced_connections.append(read_conn)
            db._read_pool.put_nowait(read_conn)
        for conn in traced_connections:
            conn.set_trace_callback(statements.append)

        def context_query_count():
            normalized = (" ".join(sql.upper().split()) for sql in statements)
            return sum("WITH TARGET AS (" in sql for sql in normalized)

        try:
            projected = db.search_messages(
                "projectionneedle", fields=("session_id", "snippet")
            )
            assert len(projected) == 1
            assert context_query_count() == 0

            full = db.search_messages(
                "projectionneedle", fields=("session_id", "context")
            )
            assert len(full) == 1
            assert full[0]["context"]
            assert context_query_count() == 1

            default = db.search_messages("projectionneedle")
            assert len(default) == 1
            assert default[0]["context"]
            assert context_query_count() == 2
        finally:
            for conn in traced_connections:
                conn.set_trace_callback(None)


def test_profile_handoff_session_metadata_and_snapshot_are_profile_local(db):
    db.create_session(
        "target-session",
        "cli",
        handoff_metadata={
            "handoff_workflow_id": "workflow-1",
            "handoff_id": "handoff-1",
            "handoff_from_profile": "research",
            "handoff_from_session_id": "source-session",
            "handoff_ordinal": 2,
            "handoff_context_json": {"package_hash": "a" * 64},
        },
    )
    db.set_session_title("target-session", "Target review")
    db.append_message("target-session", "system", "System context", timestamp=10)
    user_id = db.append_message("target-session", "user", "Inspect claim", timestamp=11)
    db.append_message("target-session", "tool", "Tool output", timestamp=12)
    assistant_id = db.append_message("target-session", "assistant", "Looks sound", timestamp=13)

    snapshot = db.get_profile_handoff_snapshot("target-session")
    session = db.get_session("target-session")

    assert session["handoff_workflow_id"] == "workflow-1"
    assert session["handoff_id"] == "handoff-1"
    assert snapshot["title"] == "Target review"
    assert snapshot["workspace"] is None
    assert snapshot["messages"] == [
        {"row_id": user_id, "role": "user", "content": "Inspect claim", "timestamp": 11.0},
        {"row_id": assistant_id, "role": "assistant", "content": "Looks sound", "timestamp": 13.0},
    ]
    assert len(snapshot["revision"]) == 64

    original_revision = snapshot["revision"]
    db.append_message(
        "target-session",
        "assistant",
        "PRIVATE HIDDEN CONTINUATION CONTEXT",
        timestamp=13.5,
        display_kind="hidden",
    )
    snapshot_after_hidden = db.get_profile_handoff_snapshot("target-session")
    assert snapshot_after_hidden["revision"] != original_revision
    assert all(
        "PRIVATE HIDDEN CONTINUATION CONTEXT" not in message["content"]
        for message in snapshot_after_hidden["messages"]
    )

    db.append_message("target-session", "tool", "Changed tool result", timestamp=14)
    revision_after_tool = db.get_profile_handoff_snapshot("target-session")["revision"]
    assert revision_after_tool != snapshot_after_hidden["revision"]

    def update_display(conn):
        conn.execute(
            "UPDATE messages SET display_kind = ?, display_metadata = ? WHERE id = ?",
            ("markdown", '{"rendered":"changed"}', assistant_id),
        )

    db._execute_write(update_display)
    assert db.get_profile_handoff_snapshot("target-session")["revision"] == revision_after_tool


def test_profile_handoff_authority_repair_compares_before_rewriting(db):
    package = {"schema_version": 1, "objective": "Review claims"}
    stale = {
        "handoff_workflow_id": "workflow-1",
        "handoff_id": "handoff-1",
        "handoff_from_profile": None,
        "handoff_from_session_id": "source-1",
        "handoff_ordinal": 2,
        "handoff_context_json": package,
    }
    authoritative = {**stale, "handoff_ordinal": 1}
    db.create_session("legacy-target", source="desktop", handoff_metadata=stale)
    db.create_session("unrelated", source="desktop")

    repaired = db.repair_profile_handoff_metadata(
        "legacy-target",
        expected=stale,
        authoritative=authoritative,
    )

    assert repaired["handoff_ordinal"] == 1
    assert repaired["handoff_context_json"] == json.dumps(
        package, sort_keys=True, separators=(",", ":")
    )
    assert db.get_session("unrelated")["handoff_workflow_id"] is None
    with pytest.raises(RuntimeError, match="metadata changed"):
        db.repair_profile_handoff_metadata(
            "legacy-target",
            expected=stale,
            authoritative={**authoritative, "handoff_ordinal": 3},
        )
    assert db.get_session("legacy-target")["handoff_ordinal"] == 1


def test_profile_handoff_legacy_schema_enforces_unique_handoff_id(tmp_path):
    db_path = tmp_path / "legacy-state.db"
    conn = sqlite3.connect(db_path)
    conn.executescript(
        """
        CREATE TABLE schema_version (version INTEGER NOT NULL);
        INSERT INTO schema_version VALUES (26);
        CREATE TABLE sessions (
            id TEXT PRIMARY KEY,
            source TEXT,
            started_at REAL,
            ended_at REAL,
            message_count INTEGER DEFAULT 0,
            tool_call_count INTEGER DEFAULT 0,
            title TEXT,
            parent_session_id TEXT,
            model_config TEXT
        );
        CREATE TABLE messages (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            session_id TEXT NOT NULL,
            role TEXT NOT NULL,
            content TEXT,
            tool_call_id TEXT,
            tool_calls TEXT,
            tool_name TEXT,
            timestamp REAL NOT NULL,
            token_count INTEGER,
            finish_reason TEXT,
            reasoning TEXT,
            reasoning_content TEXT,
            reasoning_details TEXT,
            codex_reasoning_items TEXT,
            codex_message_items TEXT,
            platform_message_id TEXT,
            observed INTEGER DEFAULT 0
        );
        CREATE TABLE state_meta (key TEXT PRIMARY KEY, value TEXT);
        """
    )
    conn.close()

    db = SessionDB(db_path=db_path)
    try:
        db.create_session("target-1", "cli", handoff_metadata={"handoff_id": "handoff-1"})
        with pytest.raises(sqlite3.IntegrityError):
            db.create_session("target-2", "cli", handoff_metadata={"handoff_id": "handoff-1"})
    finally:
        db.close()

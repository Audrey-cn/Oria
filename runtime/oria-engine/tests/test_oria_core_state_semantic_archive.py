import pytest

from oria_core_state import SCHEMA_VERSION, SessionDB
from oria_core_state_schema import SessionSchemaMixin


RETENTION_SECONDS = 30 * 24 * 60 * 60


@pytest.fixture()
def db(tmp_path):
    database = SessionDB(tmp_path / "state.db")
    try:
        yield database
    finally:
        database.close()


def _create_logical_conversation(db: SessionDB) -> None:
    db.create_session("root", source="cli", cwd="/workspace")
    db.set_session_title("root", "Root topic")
    db.append_message("root", role="user", content="raw root objective")
    db.end_session("root", "compression")

    db.create_session("tip", source="cli", parent_session_id="root")
    db.append_message("tip", role="assistant", content="current outcome")

    db.create_session(
        "delegate",
        source="delegation",
        parent_session_id="tip",
        model_config={"_delegate_from": "tip"},
    )
    db.append_message("delegate", role="assistant", content="child finding")


def _save_preview(
    db: SessionDB,
    *,
    token: str = "preview-1",
    now: float = 1_000.0,
    overview: str = "A detailed semantic overview",
    ttl_seconds: float = 10_000,
):
    snapshot = db.snapshot_semantic_archive_source("tip")
    return db.save_semantic_archive_preview(
        snapshot=snapshot,
        content={
            "schema_version": 1,
            "overview": overview,
            "decisions": ["Keep Hermes authoritative"],
        },
        searchable_text=f"{overview}\nKeep Hermes authoritative",
        generator_provider="test-provider",
        generator_model="test-model",
        memory_sync_state="disabled",
        now=now,
        ttl_seconds=ttl_seconds,
        preview_token=token,
    )


def test_semantic_archive_schema_is_initialized_per_profile(tmp_path):
    profile_a = SessionDB(tmp_path / "profile-a" / "state.db")
    profile_b = SessionDB(tmp_path / "profile-b" / "state.db")
    try:
        tables_a = {
            row[0]
            for row in profile_a._conn.execute(
                "SELECT name FROM sqlite_master WHERE type IN ('table', 'view')"
            ).fetchall()
        }
        tables_b = {
            row[0]
            for row in profile_b._conn.execute(
                "SELECT name FROM sqlite_master WHERE type IN ('table', 'view')"
            ).fetchall()
        }
        version = profile_a._conn.execute(
            "SELECT version FROM schema_version LIMIT 1"
        ).fetchone()[0]

        assert version == SCHEMA_VERSION
        assert "session_semantic_archives" in tables_a
        assert "session_semantic_archive_previews" in tables_a
        assert "session_semantic_archives" in tables_b
        assert "session_semantic_archive_previews" in tables_b

        _create_logical_conversation(profile_a)
        _save_preview(profile_a)

        assert profile_a.get_semantic_archive_preview("preview-1", now=1_001)
        assert profile_b.get_semantic_archive_preview("preview-1", now=1_001) is None
    finally:
        profile_a.close()
        profile_b.close()


def test_source_snapshot_covers_compression_lineage_and_delegates(db):
    _create_logical_conversation(db)

    snapshot = db.snapshot_semantic_archive_source("tip")

    assert snapshot["logical_session_id"] == "root"
    assert snapshot["source_session_ids"] == ["root", "tip", "delegate"]
    assert snapshot["source_message_count"] == 3
    assert len(snapshot["source_digest"]) == 64
    assert snapshot["sessions"][0]["title"] == "Root topic"
    assert snapshot["sessions"][0]["cwd"] == "/workspace"
    assert isinstance(snapshot["messages"][0]["timestamp"], float)
    assert [message["session_id"] for message in snapshot["messages"]] == [
        "root",
        "tip",
        "delegate",
    ]

    original_digest = snapshot["source_digest"]
    db.append_message("tip", role="user", content="new source material")

    assert (
        db.snapshot_semantic_archive_source("root")["source_digest"]
        != original_digest
    )


def test_preview_round_trips_structured_content_and_expires(db):
    _create_logical_conversation(db)

    saved = _save_preview(db, ttl_seconds=600)
    loaded = db.get_semantic_archive_preview("preview-1", now=1_599)

    assert saved["preview_token"] == "preview-1"
    assert loaded["logical_session_id"] == "root"
    assert loaded["source_session_ids"] == ["root", "tip", "delegate"]
    assert loaded["content"]["overview"] == "A detailed semantic overview"
    assert loaded["generator_provider"] == "test-provider"
    assert loaded["generator_model"] == "test-model"
    assert loaded["memory_sync_state"] == "disabled"
    assert db.get_semantic_archive_preview("preview-1", now=1_601) is None


def test_preview_commit_rejects_changed_source_without_starting_retention(db):
    _create_logical_conversation(db)
    _save_preview(db)
    db.append_message("tip", role="user", content="changed after preview")

    with pytest.raises(ValueError, match="changed"):
        db.commit_semantic_archive_preview("preview-1", now=1_100)

    assert db.get_semantic_archive("tip") is None
    assert db.get_semantic_archive_preview("preview-1", now=1_101)


def test_commit_starts_retention_and_keeps_one_archive_per_conversation(db):
    _create_logical_conversation(db)
    _save_preview(db)

    first = db.commit_semantic_archive_preview("preview-1", now=2_000)

    assert first["logical_session_id"] == "root"
    assert first["source_session_ids"] == ["root", "tip", "delegate"]
    assert first["source_message_count"] == 3
    assert first["generated_at"] == 2_000
    assert first["purge_after"] == 2_000 + RETENTION_SECONDS
    assert first["retain_source"] is False
    assert first["source_purged_at"] is None
    assert first["content"]["overview"] == "A detailed semantic overview"
    assert db.get_semantic_archive_preview("preview-1", now=2_001) is None

    _save_preview(db, token="preview-2", now=2_100, overview="Regenerated overview")
    second = db.commit_semantic_archive_preview("preview-2", now=2_200)

    assert second["archive_id"] == first["archive_id"]
    assert second["content"]["overview"] == "Regenerated overview"
    assert len(db.list_semantic_archives()) == 1


def test_semantic_search_is_independent_and_has_a_bounded_fallback(db):
    _create_logical_conversation(db)
    _save_preview(db, overview="semantic-only-needle")
    committed = db.commit_semantic_archive_preview("preview-1", now=2_000)

    fts_result = db.search_semantic_archives("semantic-only-needle", limit=500)

    assert [row["archive_id"] for row in fts_result] == [committed["archive_id"]]
    assert all("content" not in row for row in fts_result)
    assert (
        db._conn.execute(
            "SELECT COUNT(*) FROM messages WHERE content LIKE ?",
            ("%semantic-only-needle%",),
        ).fetchone()[0]
        == 0
    )

    db._semantic_archive_fts_enabled = False
    fallback = db.search_semantic_archives("semantic-only-needle", limit=500)

    assert [row["archive_id"] for row in fallback] == [committed["archive_id"]]
    assert len(fallback) <= 100


def test_semantic_search_filters_candidates_before_limit_in_fts_and_fallback(db):
    def commit(session_id, token, generated_at):
        db.create_session(session_id, source="cli", cwd="/workspace")
        db.append_message(session_id, role="user", content=f"source for {session_id}")
        db.end_session(session_id, "completed")
        db.set_session_archived(session_id, True)
        snapshot = db.snapshot_semantic_archive_source(session_id)
        db.save_semantic_archive_preview(
            snapshot=snapshot,
            content={"schema_version": 1, "overview": "shared search needle"},
            searchable_text="shared search needle",
            generator_provider="test-provider",
            generator_model="test-model",
            memory_sync_state="disabled",
            preview_token=token,
            now=generated_at - 100,
        )
        return db.commit_semantic_archive_preview(token, now=generated_at)

    candidate = commit("candidate", "preview-candidate", 2_000)
    commit("newer-distractor", "preview-distractor", 3_000)

    fts_result = db.search_semantic_archives(
        "shared search needle", limit=1, session_ids=["candidate"]
    )

    assert [row["archive_id"] for row in fts_result] == [candidate["archive_id"]]

    db._semantic_archive_fts_enabled = False
    fallback = db.search_semantic_archives(
        "shared search needle", limit=1, session_ids=["candidate"]
    )

    assert [row["archive_id"] for row in fallback] == [candidate["archive_id"]]


def test_semantic_search_falls_back_when_fts5_is_unavailable(tmp_path, monkeypatch):
    monkeypatch.setattr(
        SessionSchemaMixin,
        "_sqlite_supports_fts5",
        lambda self, cursor: False,
    )
    database = SessionDB(tmp_path / "no-fts" / "state.db")
    try:
        _create_logical_conversation(database)
        _save_preview(database, overview="fallback archive result")
        committed = database.commit_semantic_archive_preview("preview-1", now=2_000)

        assert database._semantic_archive_fts_enabled is False
        assert database.search_semantic_archives("fallback archive") == [
            {
                "archive_id": committed["archive_id"],
                "logical_session_id": "root",
                "searchable_text": "fallback archive result\nKeep Hermes authoritative",
                "generated_at": 2_000.0,
            }
        ]
    finally:
        database.close()


def test_retain_and_cancel_update_only_semantic_archive_state(db):
    _create_logical_conversation(db)
    _save_preview(db)
    committed = db.commit_semantic_archive_preview("preview-1", now=2_000)
    raw_messages = db.message_count()

    retained = db.set_semantic_archive_retain_source("tip", True)

    assert retained["archive_id"] == committed["archive_id"]
    assert retained["retain_source"] is True
    assert db.message_count() == raw_messages

    assert db.cancel_semantic_archive("tip") is True
    assert db.get_semantic_archive("tip") is None
    assert db.search_semantic_archives("semantic overview") == []
    assert db.message_count() == raw_messages


def test_cancel_regeneration_preview_preserves_committed_archive(db):
    _create_logical_conversation(db)
    _save_preview(db)
    committed = db.commit_semantic_archive_preview("preview-1", now=2_000)
    _save_preview(db, token="preview-2", now=2_100, overview="Replacement")

    logical_session_id = db.cancel_semantic_archive_preview("preview-2", now=2_101)

    assert logical_session_id == "root"
    assert db.get_semantic_archive_preview("preview-2", now=2_101) is None
    assert db.get_semantic_archive("tip")["archive_id"] == committed["archive_id"]
    assert db.search_semantic_archives("semantic overview")
    assert db.message_count() == 3


def _commit_cleanup_ready_archive(db: SessionDB, *, now: float = 2_000):
    _create_logical_conversation(db)
    db.end_session("tip", "completed")
    db.end_session("delegate", "completed")
    db.set_session_archived("tip", True)
    _save_preview(db, now=now - 100)
    return db.commit_semantic_archive_preview("preview-1", now=now)


def test_source_purge_is_due_fenced_and_retain_source_wins(db, tmp_path):
    _commit_cleanup_ready_archive(db)

    early = db.purge_semantic_archive_source(
        "tip", now=2_100, sessions_dir=tmp_path / "sessions"
    )
    assert early["purged"] is False
    assert early["blocked_reason"] == "not_due"
    assert db.message_count() == 3

    db.set_semantic_archive_retain_source("tip", True)
    retained = db.purge_semantic_archive_source(
        "tip",
        now=2_100,
        bypass_due=True,
        sessions_dir=tmp_path / "sessions",
    )
    assert retained["blocked_reason"] == "retain_source"
    assert db.message_count() == 3


def test_source_purge_marks_changed_source_stale_and_preserves_artifact(db, tmp_path):
    committed = _commit_cleanup_ready_archive(db)
    db.append_message("tip", role="user", content="late change")

    result = db.purge_semantic_archive_source(
        "tip",
        now=2_100,
        bypass_due=True,
        sessions_dir=tmp_path / "sessions",
    )

    assert result["purged"] is False
    assert result["blocked_reason"] == "source_changed"
    archive = db.get_semantic_archive("tip")
    assert archive["archive_id"] == committed["archive_id"]
    assert archive["stale_reason"] == "source_changed"
    assert archive["purge_after"] is None
    assert db.message_count() == 4


def test_source_purge_removes_raw_rows_and_files_but_keeps_semantic_shell(db, tmp_path):
    committed = _commit_cleanup_ready_archive(db)
    sessions_dir = tmp_path / "sessions"
    sessions_dir.mkdir()
    for source_id in committed["source_session_ids"]:
        (sessions_dir / f"{source_id}.json").write_text("{}", encoding="utf-8")
        (sessions_dir / f"{source_id}.jsonl").write_text("{}\n", encoding="utf-8")
        (sessions_dir / f"request_dump_{source_id}_1.json").write_text(
            "{}", encoding="utf-8"
        )

    result = db.purge_semantic_archive_source(
        "tip", now=2_100, bypass_due=True, sessions_dir=sessions_dir
    )

    assert result["purged"] is True
    assert db.message_count() == 0
    assert all(db.get_session(source_id) for source_id in committed["source_session_ids"])
    assert not list(sessions_dir.iterdir())
    archive = db.get_semantic_archive("tip")
    assert archive["archive_id"] == committed["archive_id"]
    assert archive["source_purged_at"] == 2_100
    assert db.search_semantic_archives("semantic overview")
    assert db.purge_semantic_archive_source(
        "tip", now=2_200, bypass_due=True, sessions_dir=sessions_dir
    )["status"] == "already_purged"


def test_source_file_cleanup_failure_is_retryable_after_database_phase(
    db, tmp_path, monkeypatch
):
    _commit_cleanup_ready_archive(db)
    calls = []

    def fail_once(_sessions_dir, source_ids):
        calls.append(list(source_ids))
        return ["disk busy"] if len(calls) == 1 else []

    monkeypatch.setattr(db, "_remove_semantic_source_files", fail_once)

    first = db.purge_semantic_archive_source(
        "tip", now=2_100, bypass_due=True, sessions_dir=tmp_path / "sessions"
    )
    assert first["status"] == "cleanup_pending"
    assert first["retryable"] is True
    assert db.message_count() == 0
    assert db.get_semantic_archive("tip")["source_purged_at"] is None

    second = db.purge_semantic_archive_source(
        "tip", now=2_200, bypass_due=True, sessions_dir=tmp_path / "sessions"
    )
    assert second["purged"] is True
    assert db.get_semantic_archive("tip")["source_cleanup_error"] is None


def test_cleanup_pending_blocks_archive_lifecycle_mutations(db, tmp_path, monkeypatch):
    committed = _commit_cleanup_ready_archive(db)
    monkeypatch.setattr(
        db, "_remove_semantic_source_files", lambda _sessions_dir, _source_ids: ["busy"]
    )

    result = db.purge_semantic_archive_source(
        "tip", now=2_100, bypass_due=True, sessions_dir=tmp_path / "sessions"
    )

    assert result["status"] == "cleanup_pending"
    assert db.message_count() == 0
    with pytest.raises(ValueError, match="cleanup has started"):
        db.cancel_semantic_archive("tip")
    with pytest.raises(ValueError, match="cleanup has started"):
        db.set_semantic_archive_retain_source("tip", True)
    with pytest.raises(ValueError, match="cleanup has started"):
        _save_preview(db, token="replacement", now=2_200)
    assert db.get_semantic_archive("tip")["archive_id"] == committed["archive_id"]
    assert db.search_semantic_archives("semantic overview")


def test_cleanup_serializes_cancel_attempt_between_database_and_file_phases(
    db, tmp_path, monkeypatch
):
    committed = _commit_cleanup_ready_archive(db)
    cancel_errors = []

    def attempt_cancel(_sessions_dir, _source_ids):
        try:
            db.cancel_semantic_archive("tip")
        except ValueError as exc:
            cancel_errors.append(str(exc))
        return []

    monkeypatch.setattr(db, "_remove_semantic_source_files", attempt_cancel)

    result = db.purge_semantic_archive_source(
        "tip", now=2_100, bypass_due=True, sessions_dir=tmp_path / "sessions"
    )

    assert result["purged"] is True
    assert cancel_errors == [
        "semantic archive source cleanup has started; archive cannot be cancelled"
    ]
    assert db.get_semantic_archive("tip")["archive_id"] == committed["archive_id"]


def test_due_cleanup_is_bounded_and_full_source_export_fails_after_purge(db, tmp_path):
    _commit_cleanup_ready_archive(db, now=1_000)

    exported = db.export_semantic_archive_source("tip")
    assert exported["schema_version"] == 1
    assert exported["logical_session_id"] == "root"
    assert exported["lineage"]["lineage_session_ids"] == ["root", "tip"]
    assert exported["delegated_sessions"][0]["id"] == "delegate"

    due = db.purge_due_semantic_archives(
        now=1_000 + RETENTION_SECONDS + 1,
        batch_size=1,
        sessions_dir=tmp_path / "sessions",
    )
    assert due["processed"] == 1
    assert due["purged"] == 1

    with pytest.raises(ValueError, match="no longer available"):
        db.export_semantic_archive_source("tip")


@pytest.mark.parametrize(
    "mutation", ["append", "resume", "unarchive", "compression", "delegate"]
)
def test_continuation_revalidates_retained_source_and_marks_changes_stale(db, mutation):
    _commit_cleanup_ready_archive(db)

    if mutation == "append":
        db.append_message("tip", role="user", content="late source change")
    elif mutation == "resume":
        db.reopen_session("tip")
    elif mutation == "unarchive":
        db.set_session_archived("tip", False)
    elif mutation == "compression":
        db.reopen_session("tip")
        db.end_session("tip", "compression")
        db.create_session("next", source="cli", parent_session_id="tip")
        db.append_message("next", role="assistant", content="new compression tip")
    else:
        db.create_session(
            "late-delegate",
            source="delegation",
            parent_session_id="tip",
            model_config={"_delegate_from": "tip"},
        )
        db.append_message("late-delegate", role="assistant", content="late finding")

    with pytest.raises(ValueError, match="stale"):
        db.create_semantic_archive_continuation(
            "tip",
            new_session_id=f"continued-{mutation}",
            seed_content="semantic seed",
            source="tui",
            now=3_000,
        )

    archive = db.get_semantic_archive("tip")
    assert archive["stale_at"] == 3_000
    assert archive["stale_reason"] in {"source_changed", "source_reopened"}
    assert db.get_session(f"continued-{mutation}") is None


@pytest.mark.parametrize("workspace_kind", ["project", "projectless"])
def test_semantic_archive_continuation_inherits_workspace_identity_after_reopen(
    tmp_path, workspace_kind
):
    database_path = tmp_path / "state.db"
    project = tmp_path / "project"
    work = tmp_path / "managed" / "work"
    outputs = tmp_path / "managed" / "outputs"
    project.mkdir()
    work.mkdir(parents=True)
    outputs.mkdir()
    expected = {
        "workspace_kind": workspace_kind,
        "project_id": "p_source" if workspace_kind == "project" else None,
        "cwd": str(project if workspace_kind == "project" else work),
        "projectless_output_directory": (
            None if workspace_kind == "project" else str(outputs)
        ),
    }
    database = SessionDB(database_path)
    database.create_session(
        "root",
        source="desktop",
        cwd=expected["cwd"],
        workspace_kind=workspace_kind,
        project_id=expected["project_id"],
        projectless_output_directory=expected["projectless_output_directory"],
    )
    database.append_message("root", role="user", content="archive this")
    database.end_session("root", "completed")
    database.set_session_archived("root", True)
    snapshot = database.snapshot_semantic_archive_source("root")
    database.save_semantic_archive_preview(
        snapshot=snapshot,
        content={"schema_version": 1, "overview": "Durable result"},
        searchable_text="Durable result",
        memory_sync_state="disabled",
        preview_token="identity-preview",
        now=10,
    )
    database.commit_semantic_archive_preview("identity-preview", now=20)

    continued = database.create_semantic_archive_continuation(
        "root",
        new_session_id="continued",
        seed_content="LOSSY REFERENCE ONLY\nDurable result",
        source="desktop",
        cwd=str(tmp_path / "caller-must-not-rehome"),
        now=30,
    )
    row = database.get_session("continued")
    database.close()

    assert {field: continued[field] for field in expected} == expected
    assert {field: row[field] for field in expected} == expected

    reopened = SessionDB(database_path)
    try:
        durable = reopened.get_session("continued")
        assert {field: durable[field] for field in expected} == expected
    finally:
        reopened.close()


def test_delete_from_compression_tip_removes_complete_logical_archive(db, tmp_path):
    committed = _commit_cleanup_ready_archive(db)
    unrelated = "branch"
    db.create_session(
        unrelated,
        source="cli",
        parent_session_id="tip",
        model_config={"_branched_from": "tip"},
    )

    targets = db.get_session_delete_targets("tip")
    deleted = db.delete_session(
        "tip", sessions_dir=tmp_path / "sessions", expected_delete_ids=targets
    )

    assert deleted is True
    assert set(targets) == {"root", "tip", "delegate"}
    assert all(db.get_session(source_id) is None for source_id in targets)
    assert db.get_session(unrelated)["parent_session_id"] is None
    assert db.get_semantic_archive("tip") is None
    if db._semantic_archive_fts_enabled:
        assert db._conn.execute(
            "SELECT COUNT(*) FROM session_semantic_archives_fts WHERE archive_id = ?",
            (committed["archive_id"],),
        ).fetchone()[0] == 0

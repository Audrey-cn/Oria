import copy

from oria_core_state import SessionDB


RETENTION_SECONDS = 30 * 24 * 60 * 60


def _archive_content(source_session_ids, source_message_count):
    return {
        "schema_version": 1,
        "overview": "Durable semantic-search-needle outcome",
        "current_state": "The original source has completed.",
        "facts_and_constraints": ["Hermes owns archive persistence."],
        "decisions": ["Keep the semantic artifact after raw cleanup."],
        "completed_actions": ["Created a verified archive preview."],
        "artifacts": [{"path": "state.db", "kind": "sqlite"}],
        "technical_details": [{"retention_days": 30}],
        "subagent_results": [
            {"session_id": "delegate", "result": "Verified child result."}
        ],
        "unresolved_work": ["Continue in a distinct session if needed."],
        "timeline": ["raw", "compacted", "archived", "purged"],
        "coverage": {
            "source_session_ids": source_session_ids,
            "source_message_count": source_message_count,
            "sections_generated": [
                "overview",
                "current_state",
                "facts_and_constraints",
                "decisions",
                "completed_actions",
                "artifacts",
                "technical_details",
                "subagent_results",
                "unresolved_work",
                "timeline",
            ],
            "omitted_material_warning": "Conversational phrasing was omitted.",
        },
    }


def test_semantic_archive_reduces_hot_storage_and_survives_restart(tmp_path):
    profile_home = tmp_path / "profile"
    database_path = profile_home / "state.db"
    sessions_dir = profile_home / "sessions"
    sessions_dir.mkdir(parents=True)

    db = SessionDB(database_path)
    db.create_session("root", source="cli", cwd=str(tmp_path))
    db.set_session_title("root", "Storage lifecycle")
    db.append_message("root", role="user", content="coldsourcekeyword original request")
    db.append_message("root", role="assistant", content="raw implementation details")
    db.archive_and_compact(
        "root",
        [
            {
                "role": "assistant",
                "content": "Compacted checkpoint for the next physical session",
            }
        ],
    )
    db.end_session("root", "compression")

    db.create_session("tip", source="cli", parent_session_id="root")
    db.append_message("tip", role="assistant", content="current verified outcome")
    db.end_session("tip", "completed")
    db.create_session(
        "delegate",
        source="delegation",
        parent_session_id="tip",
        model_config={"_delegate_from": "tip"},
    )
    db.append_message("delegate", role="assistant", content="delegated verification")
    db.end_session("delegate", "completed")
    db.set_session_archived("tip", True)

    snapshot = db.snapshot_semantic_archive_source("tip")
    content = _archive_content(
        snapshot["source_session_ids"], snapshot["source_message_count"]
    )
    db.save_semantic_archive_preview(
        snapshot=snapshot,
        content=content,
        searchable_text="semantic-search-needle\nDurable outcome",
        generator_provider="integration-test",
        generator_model="deterministic",
        memory_sync_state="disabled",
        preview_token="storage-preview",
        now=1_000,
    )
    committed = db.commit_semantic_archive_preview("storage-preview", now=2_000)
    committed_content = copy.deepcopy(committed["content"])

    for source_id in committed["source_session_ids"]:
        (sessions_dir / f"{source_id}.json").write_text("{}", encoding="utf-8")
        (sessions_dir / f"{source_id}.jsonl").write_text("{}\n", encoding="utf-8")
        (sessions_dir / f"request_dump_{source_id}_1.json").write_text(
            "{}", encoding="utf-8"
        )

    before_rows = db._conn.execute("SELECT COUNT(*) FROM messages").fetchone()[0]
    compacted_rows = db._conn.execute(
        "SELECT COUNT(*) FROM messages WHERE compacted = 1"
    ).fetchone()[0]
    assert before_rows == snapshot["source_message_count"]
    assert compacted_rows > 0
    assert db.search_messages("coldsourcekeyword")
    assert db.search_semantic_archives("semantic-search-needle")

    due = db.purge_due_semantic_archives(
        now=2_000 + RETENTION_SECONDS + 1,
        batch_size=1,
        sessions_dir=sessions_dir,
    )

    assert due["processed"] == 1
    assert due["purged"] == 1
    assert db._conn.execute("SELECT COUNT(*) FROM messages").fetchone()[0] == 0
    assert db.search_messages("coldsourcekeyword") == []
    assert not list(sessions_dir.iterdir())
    assert all(db.get_session(source_id) for source_id in committed["source_session_ids"])
    assert db.search_semantic_archives("semantic-search-needle")
    db.close()

    restarted = SessionDB(database_path)
    try:
        archive = restarted.get_semantic_archive("tip")
        assert archive["source_purged_at"] == 2_000 + RETENTION_SECONDS + 1
        assert archive["content"] == committed_content
        assert restarted.search_semantic_archives("semantic-search-needle")

        continuation = restarted.create_semantic_archive_continuation(
            "tip",
            new_session_id="continued",
            seed_content="LOSSY REFERENCE ONLY\nDurable semantic outcome",
            source="desktop",
            now=2_000 + RETENTION_SECONDS + 2,
        )
        restarted.append_message(
            "continued", role="user", content="continue from the semantic outcome"
        )
        stored = restarted.get_messages_as_conversation("continued")
        assert stored[0]["display_kind"] == "hidden"
        assert stored[-1]["role"] == "user"
        assert continuation["archive_id"] == archive["archive_id"]
        assert restarted.get_semantic_archive("tip")["content"] == committed_content

        retry = restarted.purge_semantic_archive_source(
            "tip",
            now=2_000 + RETENTION_SECONDS + 3,
            bypass_due=True,
            sessions_dir=sessions_dir,
        )
        assert retry["status"] == "already_purged"

        delete_targets = restarted.get_session_delete_targets("tip")
        assert set(delete_targets) == {"root", "tip", "delegate"}
        assert restarted.delete_session(
            "tip",
            sessions_dir=sessions_dir,
            expected_delete_ids=delete_targets,
        )
        assert restarted.get_semantic_archive("tip") is None
        assert restarted.search_semantic_archives("semantic-search-needle") == []
        assert all(restarted.get_session(source_id) is None for source_id in delete_targets)
        assert restarted.get_session("continued")["parent_session_id"] is None
    finally:
        restarted.close()

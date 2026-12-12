"""NewCC gateway contract regressions migrated from the legacy root suite."""
from tests.tui_gateway.newcc_migration_support import *

def test_semantic_archive_create_snapshots_generates_and_saves_preview(monkeypatch):
    snapshots = []
    saves = []
    events = []

    class _DB:
        def resolve_logical_conversation(self, session_id):
            assert session_id == "tip"
            return {"logical_session_id": "root", "source_session_ids": ["root", "tip"]}

        def get_session(self, session_id):
            return {"id": session_id, "archived": 1, "ended_at": 100.0}

        def snapshot_semantic_archive_source(self, session_id):
            snapshots.append(session_id)
            return _semantic_source_snapshot()

        def save_semantic_archive_preview(self, **kwargs):
            saves.append(kwargs)
            return {
                "preview_token": "preview-1",
                "logical_session_id": "root",
                "source_session_ids": ["root", "tip"],
                "source_message_count": 2,
                "content": kwargs["content"],
                "generator_provider": kwargs["generator_provider"],
                "generator_model": kwargs["generator_model"],
                "memory_sync_state": kwargs["memory_sync_state"],
                "memory_sync_error": kwargs["memory_sync_error"],
                "created_at": 100.0,
                "expires_at": 200.0,
            }

    db = _DB()
    monkeypatch.setattr(server, "_get_db", lambda: db)
    monkeypatch.setattr(server, "_load_cfg", lambda: {"memory": {"memory_enabled": False}})
    monkeypatch.setattr(
        server, "_generate_semantic_archive", lambda snapshot, **kwargs: _semantic_generated_result()
    )
    monkeypatch.setattr(
        server, "_emit", lambda event, sid, payload=None: events.append((event, sid, payload))
    )

    resp = server.handle_request(
        {
            "id": "semantic-create",
            "method": "session.semantic_archive.create",
            "params": {"session_id": "tip"},
        }
    )

    assert resp["result"]["state"] == "preview"
    assert resp["result"]["preview"]["preview_token"] == "preview-1"
    assert snapshots == ["tip", "root"]
    assert saves[0]["snapshot"]["source_digest"] == "a" * 64
    assert saves[0]["memory_sync_state"] == "disabled"
    assert "messages" not in resp["result"]["preview"]
    progress = [item[2]["status"] for item in events if item[0] == "semantic_archive.progress"]
    assert progress == ["started", "generating", "validating", "completed"]
    operation_ids = {item[2]["operation_id"] for item in events}
    assert len(operation_ids) == 1


@pytest.mark.parametrize(
    "params, active, archived, ended_at, kind",
    [
        ({}, False, True, 100.0, "invalid_params"),
        ({"session_id": "tip"}, True, True, 100.0, "active_session"),
        ({"session_id": "tip"}, False, False, 100.0, "not_archived"),
        ({"session_id": "tip"}, False, True, None, "active_session"),
    ],
)
def test_semantic_archive_create_requires_inactive_archived_logical_conversation(
    monkeypatch, params, active, archived, ended_at, kind
):
    class _DB:
        def resolve_logical_conversation(self, _session_id):
            return {"logical_session_id": "root", "source_session_ids": ["root", "tip"]}

        def get_session(self, session_id):
            return {"id": session_id, "archived": int(archived), "ended_at": ended_at}

    monkeypatch.setattr(server, "_get_db", lambda: _DB())
    if active:
        monkeypatch.setitem(server._sessions, "live-semantic", {"session_key": "tip"})
    try:
        resp = server.handle_request(
            {"id": "semantic-invalid", "method": "session.semantic_archive.create", "params": params}
        )
    finally:
        server._sessions.pop("live-semantic", None)

    assert resp["error"]["data"]["kind"] == kind


def test_semantic_archive_create_failure_has_terminal_event_and_authoritative_error(monkeypatch):
    events = []

    class _DB:
        def resolve_logical_conversation(self, _session_id):
            return {"logical_session_id": "root", "source_session_ids": ["root"]}

        def get_session(self, session_id):
            return {"id": session_id, "archived": 1, "ended_at": 100.0}

        def snapshot_semantic_archive_source(self, _session_id):
            snapshot = _semantic_source_snapshot()
            snapshot["source_session_ids"] = ["root"]
            return snapshot

    monkeypatch.setattr(server, "_get_db", lambda: _DB())
    monkeypatch.setattr(
        server,
        "_generate_semantic_archive",
        lambda *_args, **_kwargs: (_ for _ in ()).throw(RuntimeError("provider offline")),
    )
    monkeypatch.setattr(
        server, "_emit", lambda event, sid, payload=None: events.append((event, sid, payload))
    )

    resp = server.handle_request(
        {
            "id": "semantic-fail",
            "method": "session.semantic_archive.create",
            "params": {"session_id": "root"},
        }
    )

    assert resp["error"]["data"]["kind"] == "generation_failed"
    assert events[-1][2]["status"] == "failed"
    assert events[-1][2]["error_kind"] == "generation_failed"


def test_semantic_archive_get_commit_cancel_and_retain_source(monkeypatch):
    calls = []
    preview = {
        "preview_token": "preview-1",
        "logical_session_id": "root",
        "source_session_ids": ["root", "tip"],
        "source_message_count": 2,
        "content": {"schema_version": 1, "overview": "Preview"},
        "searchable_text": "Preview",
        "created_at": 10.0,
        "expires_at": 20.0,
        "memory_sync_state": "disabled",
        "memory_sync_error": None,
    }
    committed = {
        "archive_id": "archive-1",
        "logical_session_id": "root",
        "source_session_ids": ["root", "tip"],
        "source_message_count": 2,
        "content": {"schema_version": 1, "overview": "Committed"},
        "searchable_text": "Committed",
        "generated_at": 30.0,
        "purge_after": 40.0,
        "retain_source": False,
        "source_purged_at": None,
        "stale_reason": None,
        "source_cleanup_error": None,
        "memory_sync_state": "disabled",
        "memory_sync_error": None,
    }

    class _DB:
        def get_semantic_archive_preview(self, token):
            return preview if token == "preview-1" else None

        def get_semantic_archive(self, session_id):
            return committed if session_id in {"root", "tip"} else None

        def commit_semantic_archive_preview(self, token):
            calls.append(("commit", token))
            return committed

        def cancel_semantic_archive(self, session_id):
            calls.append(("cancel", session_id))
            return True

        def cancel_semantic_archive_preview(self, preview_token):
            calls.append(("cancel_preview", preview_token))
            return "root"

        def set_semantic_archive_retain_source(self, session_id, retain):
            calls.append(("retain", session_id, retain))
            return {**committed, "retain_source": retain}

    monkeypatch.setattr(server, "_get_db", lambda: _DB())

    got_preview = server.handle_request(
        {
            "id": "get-preview",
            "method": "session.semantic_archive.get",
            "params": {"preview_token": "preview-1"},
        }
    )
    committed_resp = server.handle_request(
        {
            "id": "commit",
            "method": "session.semantic_archive.commit",
            "params": {"preview_token": "preview-1"},
        }
    )
    cancelled = server.handle_request(
        {
            "id": "cancel",
            "method": "session.semantic_archive.cancel",
            "params": {"preview_token": "preview-1"},
        }
    )
    retained = server.handle_request(
        {
            "id": "retain",
            "method": "session.semantic_archive.retain_source",
            "params": {"session_id": "tip", "retain": True},
        }
    )

    assert got_preview["result"]["state"] == "preview"
    assert "searchable_text" not in got_preview["result"]["preview"]
    assert committed_resp["result"]["state"] == "committed"
    assert cancelled["result"] == {"cancelled": True, "logical_session_id": "root"}
    assert retained["result"]["archive"]["retain_source"] is True
    assert calls == [
        ("commit", "preview-1"),
        ("cancel_preview", "preview-1"),
        ("retain", "tip", True),
    ]


def test_session_list_projects_semantic_status_without_archive_content(monkeypatch):
    class _DB:
        def list_sessions_rich(self, **_kwargs):
            return [
                {
                    "id": "tip",
                    "title": "Archived chat",
                    "source": "tui",
                    "archived": 1,
                    "message_count": 8,
                }
            ]

        def list_semantic_archives(self):
            return [
                {
                    "archive_id": "archive-1",
                    "logical_session_id": "root",
                    "source_session_ids": ["root", "tip"],
                    "content": {"overview": "must stay behind get"},
                    "searchable_text": "must stay behind get",
                    "generated_at": 10.0,
                    "purge_after": 20.0,
                    "retain_source": False,
                    "source_purged_at": None,
                    "stale_reason": None,
                    "source_message_count": 8,
                    "source_cleanup_error": None,
                    "memory_sync_state": "disabled",
                    "memory_sync_error": None,
                }
            ]

    monkeypatch.setattr(server, "_get_db", lambda: _DB())

    resp = server.handle_request(
        {
            "id": "semantic-list",
            "method": "session.list",
            "params": {"archived": "only"},
        }
    )

    semantic = resp["result"]["sessions"][0]["semantic_archive"]
    assert semantic == {
        "state": "committed",
        "archive_id": "archive-1",
        "generated_at": 10.0,
        "purge_after": 20.0,
        "retain_source": False,
        "source_purged_at": None,
        "stale_reason": None,
        "source_message_count": 8,
        "cleanup_error": None,
        "memory_sync_state": "disabled",
        "memory_sync_error": None,
    }
    assert "must stay behind get" not in json.dumps(resp)


def test_semantic_archive_purge_requires_confirmation_and_keeps_memory_warning(
    monkeypatch, tmp_path
):
    calls = []
    archive = {
        "archive_id": "archive-1",
        "logical_session_id": "root",
        "source_session_ids": ["root", "tip"],
        "memory_sync_state": "failed",
        "memory_sync_error": "memory offline",
        "memory_sync_attempted_at": 10.0,
    }

    class _DB:
        def get_semantic_archive(self, _session_id):
            return archive

        def purge_semantic_archive_source(self, session_id, **kwargs):
            calls.append((session_id, kwargs))
            return {"purged": True, "status": "purged", "archive_id": "archive-1"}

    monkeypatch.setattr(server, "_get_db", lambda: _DB())
    monkeypatch.setattr(server, "_semantic_archive_sessions_dir", lambda _params: tmp_path)
    monkeypatch.setattr(
        server,
        "_load_cfg",
        lambda: {"memory": {"memory_enabled": True, "provider": "fake"}},
    )

    refused = server.handle_request(
        {
            "id": "purge-refused",
            "method": "session.semantic_archive.purge_source",
            "params": {"session_id": "tip"},
        }
    )
    purged = server.handle_request(
        {
            "id": "purge-confirmed",
            "method": "session.semantic_archive.purge_source",
            "params": {"session_id": "tip", "confirmed": True, "now": 50.0},
        }
    )

    assert refused["error"]["data"]["kind"] == "confirmation_required"
    assert purged["result"]["result"]["status"] == "purged"
    assert purged["result"]["warnings"] == [
        {"kind": "memory_sync_warning", "message": "memory offline"}
    ]
    assert calls[0][1]["bypass_due"] is True


def test_semantic_archive_memory_retry_uses_stored_snapshot_without_live_agent(
    monkeypatch,
):
    from plugins import memory as memory_plugins

    lifecycle = []
    snapshot = {
        "logical_session_id": "root",
        "sessions": [{"id": "root", "title": "Archived topic"}],
        "messages": [
            {"session_id": "root", "role": "user", "content": "durable source"}
        ],
    }

    class _Provider:
        def is_available(self):
            return True

        def initialize(self, **kwargs):
            lifecycle.append(("initialize", kwargs))

        def on_session_end(self, messages):
            lifecycle.append(("commit", messages))

        def shutdown(self):
            lifecycle.append(("shutdown", None))

    class _DB:
        def snapshot_semantic_archive_source(self, session_id):
            assert session_id == "root"
            return snapshot

        def set_semantic_archive_memory_sync_state(self, session_id, **kwargs):
            assert session_id == "root"
            return {**archive, "memory_sync_state": kwargs["state"]}

    archive = {
        "archive_id": "archive-1",
        "logical_session_id": "root",
        "source_session_ids": ["root"],
        "memory_sync_state": "not_attempted",
        "memory_sync_error": None,
        "memory_sync_attempted_at": None,
    }
    monkeypatch.setattr(
        server,
        "_load_cfg",
        lambda: {"memory": {"memory_enabled": True, "provider": "fake"}},
    )
    monkeypatch.setattr(memory_plugins, "load_memory_provider", lambda _name: _Provider())
    with server._sessions_lock:
        server._sessions.clear()

    updated, warnings = server._retry_semantic_archive_memory_boundary(
        _DB(), archive, profile_name="team-blue"
    )

    assert updated["memory_sync_state"] == "completed"
    assert warnings == []
    assert lifecycle[0][0] == "initialize"
    assert lifecycle[0][1]["session_id"] == "root"
    assert lifecycle[0][1]["session_title"] == "Archived topic"
    assert lifecycle[0][1]["agent_identity"] == "team-blue"
    assert lifecycle[1] == ("commit", snapshot["messages"])
    assert lifecycle[2] == ("shutdown", None)


def test_semantic_archive_memory_retry_honors_disabled_gate_without_snapshot(
    monkeypatch,
):
    calls = []
    archive = {
        "logical_session_id": "root",
        "memory_sync_state": "not_attempted",
    }

    class _DB:
        def snapshot_semantic_archive_source(self, _session_id):
            calls.append("snapshot")
            raise AssertionError("disabled Memory must not read or send raw source")

        def set_semantic_archive_memory_sync_state(self, session_id, **kwargs):
            calls.append((session_id, kwargs))
            return {**archive, "memory_sync_state": kwargs["state"]}

    monkeypatch.setattr(
        server,
        "_load_cfg",
        lambda: {"memory": {"memory_enabled": False, "provider": "fake"}},
    )

    updated, warnings = server._retry_semantic_archive_memory_boundary(_DB(), archive)

    assert updated["memory_sync_state"] == "disabled"
    assert warnings == []
    assert calls[0][0] == "root"
    assert all(call != "snapshot" for call in calls)


def test_semantic_archive_due_cleanup_and_native_export_are_oria_core_owned(
    monkeypatch, tmp_path
):
    calls = []

    class _DB:
        def list_semantic_archives(self):
            return []

        def purge_due_semantic_archives(self, **kwargs):
            calls.append(("due", kwargs))
            return {"processed": 0, "purged": 0, "results": []}

        def export_semantic_archive_source(self, session_id):
            calls.append(("export", session_id))
            return {"schema_version": 1, "logical_session_id": "root"}

    monkeypatch.setattr(server, "_get_db", lambda: _DB())
    monkeypatch.setattr(server, "_semantic_archive_sessions_dir", lambda _params: tmp_path)

    due = server.handle_request(
        {
            "id": "purge-due",
            "method": "session.semantic_archive.purge_due",
            "params": {"batch_size": 500, "now": 100.0},
        }
    )
    exported = server.handle_request(
        {
            "id": "export-source",
            "method": "session.semantic_archive.export_source",
            "params": {"session_id": "tip"},
        }
    )

    assert due["result"]["result"]["processed"] == 0
    assert calls[0][1]["batch_size"] == 100
    assert exported["result"]["export"]["schema_version"] == 1
    assert calls[1] == ("export", "tip")


@pytest.mark.parametrize("purge_source", [False, True])
def test_semantic_archive_continue_creates_hidden_seeded_new_session(
    monkeypatch, tmp_path, purge_source
):
    from oria_core_state import SessionDB

    db = SessionDB(tmp_path / "state.db")
    db.create_session("root", source="tui", cwd=str(tmp_path))
    db.set_session_title("root", "Original topic")
    db.append_message("root", role="user", content="original raw request")
    db.end_session("root", "completed")
    db.set_session_archived("root", True)
    snapshot = db.snapshot_semantic_archive_source("root")
    db.save_semantic_archive_preview(
        snapshot=snapshot,
        content={"schema_version": 1, "overview": "Semantic outcome"},
        searchable_text="Semantic outcome\nDecision: keep the safe design",
        memory_sync_state="disabled",
        preview_token="continue-preview",
        now=10.0,
    )
    original_archive = db.commit_semantic_archive_preview(
        "continue-preview", now=20.0
    )
    if purge_source:
        db.purge_semantic_archive_source(
            "root", now=30.0, bypass_due=True, sessions_dir=tmp_path / "sessions"
        )
        original_archive = db.get_semantic_archive("root")

    monkeypatch.setattr(server, "_get_db", lambda: db)
    monkeypatch.setattr(server, "_new_session_key", lambda: "continued-session")
    monkeypatch.setattr(server, "_schedule_agent_build", lambda *_args: None)
    monkeypatch.setattr(server, "_schedule_session_cap_enforcement", lambda: None)
    try:
        resp = server.handle_request(
            {
                "id": "continue-archive",
                "method": "session.semantic_archive.continue",
                "params": {"session_id": "root"},
            }
        )

        assert resp["result"]["restored"] is False
        assert resp["result"]["lossy"] is True
        assert resp["result"]["stored_session_id"] == "continued-session"
        assert resp["result"]["messages"] == []
        assert "from archive" in resp["result"]["title"]

        row = db.get_session("continued-session")
        config = json.loads(row["model_config"])
        assert config["_continued_from_archive_id"] == original_archive["archive_id"]
        assert config["_continued_from_logical_session_id"] == "root"
        stored = db.get_messages_as_conversation("continued-session")
        assert len(stored) == 1
        assert stored[0]["display_kind"] == "hidden"
        assert "LOSSY REFERENCE ONLY" in stored[0]["content"]

        sid = resp["result"]["session_id"]
        live = server._sessions[sid]
        assert server._history_to_messages(live["history"]) == []
        server._persist_branch_seed(live)
        assert len(db.get_messages_as_conversation("continued-session")) == 1
        assert db.get_semantic_archive("root") == original_archive
    finally:
        for sid, session in list(server._sessions.items()):
            if session.get("session_key") == "continued-session":
                server._sessions.pop(sid, None)
        db.close()


def test_semantic_archive_continue_rejects_stale_archive(monkeypatch):
    class _DB:
        def get_semantic_archive(self, _session_id):
            return {
                "archive_id": "archive-stale",
                "logical_session_id": "root",
                "stale_at": 20.0,
                "stale_reason": "source_changed",
                "searchable_text": "stale",
            }

    monkeypatch.setattr(server, "_get_db", lambda: _DB())

    resp = server.handle_request(
        {
            "id": "continue-stale",
            "method": "session.semantic_archive.continue",
            "params": {"session_id": "root"},
        }
    )

    assert resp["error"]["data"]["kind"] == "archive_stale"


@pytest.mark.parametrize("workspace_kind", ["project", "projectless"])
def test_semantic_archive_continue_preserves_strict_scope_through_list_and_resume(
    monkeypatch, tmp_path, workspace_kind
):
    from oria_core_state import SessionDB

    db = SessionDB(tmp_path / "state.db")
    project = tmp_path / "project"
    work = tmp_path / "managed" / "work"
    outputs = tmp_path / "managed" / "outputs"
    project.mkdir()
    work.mkdir(parents=True)
    outputs.mkdir()
    effective_cwd = str(project if workspace_kind == "project" else work)
    project_id = "p_source" if workspace_kind == "project" else None
    output_directory = None if workspace_kind == "project" else str(outputs)
    db.create_session(
        "root",
        source="desktop",
        cwd=effective_cwd,
        workspace_kind=workspace_kind,
        project_id=project_id,
        projectless_output_directory=output_directory,
    )
    db.append_message("root", role="user", content="archive this")
    db.end_session("root", "completed")
    db.set_session_archived("root", True)
    snapshot = db.snapshot_semantic_archive_source("root")
    db.save_semantic_archive_preview(
        snapshot=snapshot,
        content={"schema_version": 1, "overview": "Semantic outcome"},
        searchable_text="Semantic outcome",
        memory_sync_state="disabled",
        preview_token="scope-preview",
        now=10,
    )
    db.commit_semantic_archive_preview("scope-preview", now=20)

    monkeypatch.setattr(server, "_get_db", lambda: db)
    monkeypatch.setattr(server, "_new_session_key", lambda: "continued-scope")
    monkeypatch.setattr(server, "_schedule_agent_build", lambda *_args: None)
    monkeypatch.setattr(server, "_schedule_session_cap_enforcement", lambda: None)
    try:
        continued = server.handle_request(
            {
                "id": "continue-scope",
                "method": "session.semantic_archive.continue",
                "params": {"session_id": "root", "source": "desktop"},
            }
        )["result"]
        assert continued["workspace_kind"] == workspace_kind
        assert continued["project_id"] == project_id
        assert continued["cwd"] == (
            effective_cwd if workspace_kind == "project" else None
        )
        assert continued["info"]["cwd"] == effective_cwd
        assert continued["info"]["projectless_output_directory"] == output_directory

        live = server._sessions[continued["session_id"]]
        assert live["workspace_kind"] == workspace_kind
        assert live["project_id"] == project_id
        assert live["cwd"] == effective_cwd
        assert live["projectless_output_directory"] == output_directory

        listed = server.handle_request(
            {
                "id": "list-scope",
                "method": "session.list",
                "params": {"archived": "include"},
            }
        )["result"]["sessions"]
        listed_continuation = next(
            row for row in listed if row["stored_session_id"] == "continued-scope"
        )
        assert listed_continuation["workspace_kind"] == workspace_kind
        assert listed_continuation["project_id"] == project_id
        assert listed_continuation["cwd"] == (
            effective_cwd if workspace_kind == "project" else None
        )

        server._sessions.pop(continued["session_id"], None)
        resumed = server.handle_request(
            {
                "id": "resume-scope",
                "method": "session.resume",
                "params": {
                    "session_id": "continued-scope",
                    "source": "desktop",
                    "omit_messages": True,
                },
            }
        )["result"]
        assert resumed["workspace_kind"] == workspace_kind
        assert resumed["project_id"] == project_id
        assert resumed["cwd"] == (
            effective_cwd if workspace_kind == "project" else None
        )
        assert resumed["info"]["cwd"] == effective_cwd
        assert resumed["info"].get("projectless_output_directory") == output_directory
    finally:
        for sid, session in list(server._sessions.items()):
            if session.get("session_key") == "continued-scope":
                server._sessions.pop(sid, None)
        db.close()


def test_semantic_archive_continuation_discard_removes_only_marked_live_continuation(
    monkeypatch, tmp_path
):
    from oria_core_state import SessionDB

    db = SessionDB(tmp_path / "state.db")
    db.create_session(
        "continued",
        source="desktop",
        model_config={"_continued_from_archive_id": "archive-1"},
        cwd=str(tmp_path),
        workspace_kind="project",
        project_id="p-source",
    )
    server._sessions["continued-live"] = _session(
        session_key="continued",
        source="desktop",
        cwd=str(tmp_path),
        workspace_kind="project",
        project_id="p-source",
    )
    monkeypatch.setattr(server, "_get_db", lambda: db)
    try:
        discarded = server.handle_request(
            {
                "id": "discard-continuation",
                "method": "session.semantic_archive.continuation.discard",
                "params": {"session_id": "continued-live"},
            }
        )

        assert discarded["result"] == {
            "discarded": True,
            "session_id": "continued-live",
        }
        assert "continued-live" not in server._sessions
        assert db.get_session("continued") is None
    finally:
        server._sessions.pop("continued-live", None)
        db.close()


def test_semantic_archive_continuation_discard_refuses_ordinary_session(
    monkeypatch, tmp_path
):
    from oria_core_state import SessionDB

    db = SessionDB(tmp_path / "state.db")
    db.create_session(
        "ordinary",
        source="desktop",
        cwd=str(tmp_path),
        workspace_kind="project",
        project_id="p-source",
    )
    server._sessions["ordinary-live"] = _session(
        session_key="ordinary",
        source="desktop",
        cwd=str(tmp_path),
        workspace_kind="project",
        project_id="p-source",
    )
    monkeypatch.setattr(server, "_get_db", lambda: db)
    try:
        rejected = server.handle_request(
            {
                "id": "discard-ordinary",
                "method": "session.semantic_archive.continuation.discard",
                "params": {"session_id": "ordinary-live"},
            }
        )

        assert rejected["error"]["code"] == 4007
        assert "ordinary-live" in server._sessions
        assert db.get_session("ordinary") is not None
    finally:
        server._sessions.pop("ordinary-live", None)
        db.close()


def test_hidden_seed_marker_is_preserved_for_guided_and_internal_seed_paths():
    supplied = [
        {
            "role": "assistant",
            "content": "model-facing archive context",
            "display_kind": "hidden",
        }
    ]

    public_seed = server._coerce_seed_history(supplied)
    internal_seed = server._coerce_seed_history(
        supplied, allow_internal_hidden=True
    )

    assert public_seed == supplied
    assert server._history_to_messages(public_seed) == []
    assert server._coerce_seed_history([{**supplied[0], "display_kind": "model_switch"}]) == [
        {"role": "assistant", "content": "model-facing archive context"}
    ]
    assert internal_seed[0]["display_kind"] == "hidden"
    assert server._history_to_messages(internal_seed) == []


def test_session_activity_tree_reports_idle_stored_root(monkeypatch):
    monkeypatch.setattr(
        server,
        "_get_db",
        lambda: _activity_tree_db({"stored-root": {"id": "stored-root", "parent_session_id": None}}),
    )
    monkeypatch.setattr(delegate_tool, "list_active_subagents", lambda: [])

    response = server.handle_request(
        {
            "id": "idle",
            "method": "session.activity.tree",
            "params": {"stored_session_id": "stored-root"},
        }
    )

    assert response["result"] == {
        "active": False,
        "reasons": [],
        "live_session_ids": [],
        "child_session_ids": [],
    }


def test_session_activity_tree_blocks_inflight_root(monkeypatch):
    monkeypatch.setattr(
        server,
        "_get_db",
        lambda: _activity_tree_db({"stored-root": {"id": "stored-root", "parent_session_id": None}}),
    )
    monkeypatch.setattr(delegate_tool, "list_active_subagents", lambda: [])
    monkeypatch.setitem(
        server._sessions,
        "live-root",
        {"session_key": "stored-root", "inflight_turn": {"status": "running"}, "running": True},
    )
    try:
        response = server.handle_request(
            {
                "id": "inflight",
                "method": "session.activity.tree",
                "params": {"stored_session_id": "stored-root"},
            }
        )
    finally:
        server._sessions.pop("live-root", None)

    assert response["result"]["active"] is True
    assert response["result"]["reasons"] == ["root-inflight"]
    assert response["result"]["live_session_ids"] == ["live-root"]


def test_session_activity_tree_blocks_live_child(monkeypatch):
    monkeypatch.setattr(
        server,
        "_get_db",
        lambda: _activity_tree_db(
            {
                "stored-root": {"id": "stored-root", "parent_session_id": None},
                "stored-child": {"id": "stored-child", "parent_session_id": "stored-root"},
            }
        ),
    )
    monkeypatch.setattr(delegate_tool, "list_active_subagents", lambda: [])
    monkeypatch.setitem(
        server._sessions,
        "live-child",
        {"session_key": "stored-child", "parent_session_id": "stored-root", "running": False},
    )
    try:
        response = server.handle_request(
            {
                "id": "child",
                "method": "session.activity.tree",
                "params": {"stored_session_id": "stored-root"},
            }
        )
    finally:
        server._sessions.pop("live-child", None)

    assert response["result"]["active"] is True
    assert response["result"]["reasons"] == ["live-descendant"]
    assert response["result"]["child_session_ids"] == ["stored-child"]


def test_session_activity_tree_blocks_active_delegated_child(monkeypatch):
    monkeypatch.setattr(
        server,
        "_get_db",
        lambda: _activity_tree_db({"stored-root": {"id": "stored-root", "parent_session_id": None}}),
    )
    monkeypatch.setattr(
        delegate_tool,
        "list_active_subagents",
        lambda: [{"subagent_id": "delegate-1", "parent_id": "stored-root", "status": "running"}],
    )

    response = server.handle_request(
        {
            "id": "delegate",
            "method": "session.activity.tree",
            "params": {"stored_session_id": "stored-root"},
        }
    )

    assert response["result"]["active"] is True
    assert response["result"]["reasons"] == ["active-subagent"]
    assert response["result"]["child_session_ids"] == ["delegate-1"]


def test_session_activity_tree_rejects_wrong_profile(monkeypatch):
    monkeypatch.setattr(server, "_profile_home", lambda profile: "/missing-profile")
    monkeypatch.setattr(server, "_get_db", lambda: None)
    response = server.handle_request(
        {
            "id": "profile",
            "method": "session.activity.tree",
            "params": {"profile": "other", "stored_session_id": "stored-root"},
        }
    )
    assert response["error"]["code"] in {4007, 5036}


def test_session_activity_tree_fails_closed_on_lookup_error(monkeypatch):
    monkeypatch.setattr(
        server,
        "_get_db",
        lambda: _activity_tree_db({"stored-root": RuntimeError("lookup exploded")}),
    )
    response = server.handle_request(
        {
            "id": "lookup",
            "method": "session.activity.tree",
            "params": {"stored_session_id": "stored-root"},
        }
    )
    assert response["error"]["code"] == 5036
    assert "lookup exploded" in response["error"]["message"]


def test_session_delete_refuses_when_any_logical_source_is_active(monkeypatch):
    called = []

    class _DB:
        def get_session_delete_targets(self, sid):
            assert sid == "tip"
            return ["root", "tip", "delegate"]

        def delete_session(self, *args, **kwargs):
            called.append((args, kwargs))
            return True

    monkeypatch.setattr(server, "_profile_db", _profile_db_stub(None, _DB()))
    monkeypatch.setitem(server._sessions, "live-root", {"session_key": "root"})
    try:
        resp = server.handle_request(
            {
                "id": "delete-logical-active",
                "method": "session.delete",
                "params": {"session_id": "tip", "profile": None},
            }
        )
    finally:
        server._sessions.pop("live-root", None)

    assert resp["error"]["code"] == 4023, resp
    assert "logical conversation" in resp["error"]["message"]
    assert called == []


def test_session_list_rejects_explicit_missing_profile_without_launch_sessions(
    monkeypatch, tmp_path
):
    """An invalid Profile must not fall back to launch-profile history."""
    from oria_core_state import SessionDB

    db = SessionDB(tmp_path / "state.db")
    db.create_session("launch-only", source="desktop", cwd=str(tmp_path))
    db.append_message("launch-only", "user", "launch-profile secret")
    monkeypatch.setattr(server, "_get_db", lambda: db)
    monkeypatch.setattr(server, "_profile_home", lambda _profile: None)
    monkeypatch.setattr("oria_core_cli.profiles.profile_exists", lambda _profile: False)

    try:
        response = server.handle_request(
            {
                "id": "missing-profile-list",
                "method": "session.list",
                "params": {"profile": "missing-profile", "limit": 5},
            }
        )

        assert response["error"]["code"] == 4064
        assert "launch-profile secret" not in str(response)
        assert db.get_session("launch-only") is not None
    finally:
        db.close()


def test_projects_tree_rejects_explicit_missing_profile_without_launch_sessions(
    monkeypatch, tmp_path
):
    """An invalid Profile must not project launch-profile sessions into its tree."""
    from oria_core_state import SessionDB

    db = SessionDB(tmp_path / "state.db")
    db.create_session("launch-only", source="desktop", cwd=str(tmp_path))
    db.append_message("launch-only", "user", "launch-profile project")
    monkeypatch.setattr(server, "_get_db", lambda: db)
    monkeypatch.setattr(server, "_profile_home", lambda _profile: None)
    monkeypatch.setattr("oria_core_cli.profiles.profile_exists", lambda _profile: False)

    try:
        response = server.handle_request(
            {
                "id": "missing-profile-tree",
                "method": "projects.tree",
                "params": {"profile": "missing-profile"},
            }
        )

        assert response["error"]["code"] == 4064
        assert "launch-only" not in str(response)
        assert db.get_session("launch-only") is not None
    finally:
        db.close()


def test_session_export_rejects_explicit_missing_profile_without_launch_data(
    monkeypatch, tmp_path
):
    """An invalid Profile must not export or mutate launch-profile data."""
    from oria_core_state import SessionDB

    db = SessionDB(tmp_path / "state.db")
    db.create_session("launch-only", source="desktop", cwd=str(tmp_path))
    db.append_message("launch-only", "user", "launch-profile export")
    monkeypatch.setattr(server, "_get_db", lambda: db)
    monkeypatch.setattr(server, "_profile_home", lambda _profile: None)
    monkeypatch.setattr("oria_core_cli.profiles.profile_exists", lambda _profile: False)

    try:
        before = db.get_session("launch-only")
        response = server.handle_request(
            {
                "id": "missing-profile-export",
                "method": "session.export",
                "params": {"profile": "missing-profile", "session_id": "launch-only"},
            }
        )

        assert response["error"]["code"] == 4006
        assert "launch-profile export" not in str(response)
        assert db.get_session("launch-only") == before
    finally:
        db.close()


def test_profiles_list_returns_the_authoritative_catalog(monkeypatch):
    class _Profile:
        def __init__(self, name):
            self.name = name
            self.path = f"/profiles/{name}"
            self.is_default = name == "default"
            self.gateway_running = False
            self.model = "model"
            self.provider = "provider"
            self.skill_count = 0
            self.description = None
            self.description_auto = False

    monkeypatch.setattr(
        "oria_core_cli.profiles.list_profiles",
        lambda: [_Profile("default"), _Profile("work"), _Profile("research")],
    )

    resp = server.handle_request(
        {"id": "profiles", "method": "newcc.profiles.catalog", "params": {}}
    )

    assert [row["name"] for row in resp["result"]["profiles"]] == [
        "default",
        "work",
        "research",
    ]


def test_profiles_active_get_and_set_use_oria_core_profile_authority(monkeypatch):
    calls = []

    monkeypatch.setattr("oria_core_cli.profiles.get_active_profile", lambda: "work")

    def set_active_profile(name):
        calls.append(name)

    monkeypatch.setattr("oria_core_cli.profiles.set_active_profile", set_active_profile)

    get_resp = server.handle_request(
        {"id": "get", "method": "newcc.profiles.active.get", "params": {}}
    )
    assert get_resp["result"] == {"active": "work"}

    set_resp = server.handle_request(
        {
            "id": "set",
            "method": "newcc.profiles.active.set",
            "params": {"profile": "default"},
        }
    )
    assert set_resp["result"] == {"active": "default"}
    assert calls == ["default"]


def test_profiles_active_rejects_unknown_params_and_invalid_names(monkeypatch):
    monkeypatch.setattr(
        "oria_core_cli.profiles.set_active_profile",
        lambda name: (_ for _ in ()).throw(ValueError("bad profile")),
    )

    extra = server.handle_request(
        {"id": "extra", "method": "newcc.profiles.active.get", "params": {"x": 1}}
    )
    assert extra["error"]["code"] == 4000

    invalid = server.handle_request(
        {
            "id": "invalid",
            "method": "newcc.profiles.active.set",
            "params": {"profile": "INVALID PROFILE"},
        }
    )
    assert invalid["error"]["code"] == 4006


def test_session_create_rejects_unknown_profile_before_projectless_allocation(
    monkeypatch, tmp_path
):
    from oria_core_cli import profiles

    managed_root = tmp_path / "managed"
    before = set(server._sessions)
    monkeypatch.setenv("NEW_CC_PROJECTLESS_ROOT", str(managed_root))
    monkeypatch.setattr(server, "_profile_home", lambda _profile: None)
    monkeypatch.setattr(profiles, "profile_exists", lambda _profile: False)

    response = server.handle_request(
        {
            "id": "missing-profile",
            "method": "session.create",
            "params": {
                "source": "desktop",
                "workspace_kind": "projectless",
                "profile": "definitely-missing-scope-profile",
            },
        }
    )

    assert response["error"]["code"] == 4064
    assert "does not exist" in response["error"]["message"]
    assert set(server._sessions) == before
    assert not managed_root.exists()


def test_named_profile_project_projection_stays_exact_across_create_resume_and_branch(
    monkeypatch, tmp_path
):
    """Every session.info projection must query the session's projects.db."""
    from oria_core_cli import projects_db as pdb
    from oria_core_state import SessionDB

    launch_home = tmp_path / "launch"
    named_home = tmp_path / "profiles" / "work"
    launch_repo = tmp_path / "launch-repo"
    named_repo = tmp_path / "named-repo"
    for directory in (launch_home, named_home, launch_repo, named_repo):
        directory.mkdir(parents=True)
    project_id = "p_shared"

    def seed_project(db_path, *, name, slug, root):
        with pdb.connect_closing(db_path) as conn:
            conn.execute(
                "INSERT INTO projects "
                "(id, slug, name, primary_path, created_at, archived) "
                "VALUES (?, ?, ?, ?, 1, 0)",
                (project_id, slug, name, str(root)),
            )
            conn.execute(
                "INSERT INTO project_folders "
                "(project_id, path, label, is_primary, added_at) "
                "VALUES (?, ?, NULL, 1, 1)",
                (project_id, str(root)),
            )
            conn.commit()

    seed_project(
        launch_home / "projects.db",
        name="Launch Project",
        slug="launch-project",
        root=launch_repo,
    )
    seed_project(
        named_home / "projects.db",
        name="Named Project",
        slug="named-project",
        root=named_repo,
    )

    launch_db = SessionDB(launch_home / "state.db")
    named_db = SessionDB(named_home / "state.db")
    named_db.create_session(
        "stored-profile-project",
        source="desktop",
        cwd=str(named_repo),
        workspace_kind="project",
        project_id=project_id,
        profile_name="work",
    )
    named_db.append_message("stored-profile-project", "user", "hello")
    named_db.close()

    emitted = []
    monkeypatch.setattr(server, "_oria_core_home", launch_home)
    monkeypatch.setattr(pdb, "projects_db_path", lambda: launch_home / "projects.db")
    monkeypatch.setattr(
        server, "_profile_home", lambda profile: named_home if profile == "work" else None
    )
    monkeypatch.setattr(server, "_get_db", lambda: launch_db)
    monkeypatch.setattr(server, "_enable_gateway_prompts", lambda: None)
    monkeypatch.setattr(server, "_schedule_agent_build", lambda *_args: None)
    monkeypatch.setattr(server, "_schedule_session_cap_enforcement", lambda: None)
    monkeypatch.setattr(server, "_claim_active_session_slot", lambda *_args: (None, None))
    monkeypatch.setattr(server, "_set_session_context", lambda *_args, **_kwargs: [])
    monkeypatch.setattr(server, "_clear_session_context", lambda *_args: None)
    monkeypatch.setattr(server, "_register_session_cwd", lambda *_args: None)
    monkeypatch.setattr(server, "_register_approval_notifiers", lambda *_args: None)
    monkeypatch.setattr(server, "_wire_callbacks", lambda *_args: None)
    monkeypatch.setattr(server, "_start_notification_poller", lambda *_args: None)
    monkeypatch.setattr(server, "_notify_session_boundary", lambda *_args: None)
    monkeypatch.setattr(server, "_schedule_mcp_late_refresh", lambda *_args: None)
    monkeypatch.setattr(server, "_probe_credentials", lambda *_args: None)
    monkeypatch.setattr(server, "_maybe_schedule_auto_continue", lambda *_args: None)
    monkeypatch.setattr(server, "_load_cfg", lambda: {})
    monkeypatch.setattr(server, "_load_approval_mode", lambda: "manual")
    monkeypatch.setattr(server, "_effective_terminal_backend", lambda: "local")
    monkeypatch.setattr(server, "_git_branch_for_cwd", lambda _cwd: "main")
    monkeypatch.setattr(server, "_session_live_title", lambda *_args: "")
    monkeypatch.setattr(server, "_get_usage", lambda _agent: {})
    monkeypatch.setattr(server, "_current_profile_name", lambda: "default")
    monkeypatch.setattr(server, "_resolve_model", lambda: "test-model")
    monkeypatch.setattr(
        server,
        "_make_agent",
        lambda *_args, **_kwargs: types.SimpleNamespace(
            model="test-model",
            provider="test-provider",
            tools=[],
            reasoning_config=None,
            service_tier=None,
        ),
    )
    monkeypatch.setattr(server, "_emit", lambda *args: emitted.append(args))

    created_sids = []
    try:
        created = server.handle_request(
            {
                "id": "create-profile-project",
                "method": "session.create",
                "params": {
                    "source": "desktop",
                    "workspace_kind": "project",
                    "profile": "work",
                    "project_id": project_id,
                    "cwd": str(named_repo),
                },
            }
        )
        assert "error" not in created, created.get("error")
        created_sid = created["result"]["session_id"]
        created_sids.append(created_sid)
        assert created["result"]["info"]["project"]["name"] == "Named Project"

        live = server._sessions[created_sid]
        live["agent"] = server._make_agent("live", "live")
        assert server._session_info(live["agent"], live)["project"]["name"] == (
            "Named Project"
        )

        resumed = server.handle_request(
            {
                "id": "resume-profile-project",
                "method": "session.resume",
                "params": {
                    "session_id": "stored-profile-project",
                    "profile": "work",
                    "eager_build": True,
                },
            }
        )
        assert "error" not in resumed, resumed.get("error")
        resumed_sid = resumed["result"]["session_id"]
        created_sids.append(resumed_sid)
        eager_event = next(
            event
            for event in emitted
            if event[0] == "session.info" and event[1] == resumed_sid
        )
        assert eager_event[2]["project"]["name"] == "Named Project"

        branched = server.handle_request(
            {
                "id": "branch-profile-project",
                "method": "session.branch",
                "params": {"session_id": resumed_sid},
            }
        )
        assert "error" not in branched, branched.get("error")
        branch_sid = branched["result"]["session_id"]
        created_sids.append(branch_sid)
        branch_event = next(
            event
            for event in emitted
            if event[0] == "session.info" and event[1] == branch_sid
        )
        assert branch_event[2]["project"]["name"] == "Named Project"
    finally:
        for sid in created_sids:
            session = server._sessions.pop(sid, None)
            owned_db = getattr((session or {}).get("agent"), "_session_db", None)
            if owned_db is not None:
                owned_db.close()
        launch_db.close()


def test_session_branch_discard_closes_live_branch_and_removes_durable_row(
    monkeypatch, tmp_path
):
    """A rejected desktop branch can be rolled back by live id alone."""
    from oria_core_state import SessionDB

    db = SessionDB(db_path=tmp_path / "state.db")
    db.create_session(
        "parent-key",
        source="desktop",
        cwd=str(tmp_path),
        workspace_kind="project",
        project_id="p-parent",
    )
    db.create_session(
        "branch-key",
        source="desktop",
        model_config={"_branched_from": "parent-key"},
        parent_session_id="parent-key",
        cwd=str(tmp_path),
        workspace_kind="project",
        project_id="p-parent",
    )
    db.append_message("branch-key", "user", "inherited transcript")
    server._sessions["branch-live"] = _session(
        session_key="branch-key",
        source="desktop",
        cwd=str(tmp_path),
        workspace_kind="project",
        project_id="p-parent",
    )
    monkeypatch.setattr(server, "_get_db", lambda: db)
    try:
        discarded = server.handle_request(
            {
                "id": "discard-branch",
                "method": "session.branch.discard",
                "params": {"session_id": "branch-live"},
            }
        )

        assert discarded.get("result") == {
            "discarded": True,
            "session_id": "branch-live",
        }
        assert "branch-live" not in server._sessions
        assert db.get_session("branch-key") is None
        listed = server.handle_request(
            {"id": "list-after-discard", "method": "session.list", "params": {}}
        )
        assert all(
            row["id"] != "branch-key" for row in listed["result"]["sessions"]
        )
    finally:
        server._sessions.pop("branch-live", None)
        db.close()


def test_session_branch_discard_refuses_a_non_branch_live_session(monkeypatch, tmp_path):
    """The internal rollback RPC cannot become arbitrary live-session delete."""
    from oria_core_state import SessionDB

    db = SessionDB(db_path=tmp_path / "state.db")
    db.create_session(
        "ordinary-key",
        source="desktop",
        cwd=str(tmp_path),
        workspace_kind="project",
        project_id="p-parent",
    )
    server._sessions["ordinary-live"] = _session(
        session_key="ordinary-key",
        source="desktop",
        cwd=str(tmp_path),
        workspace_kind="project",
        project_id="p-parent",
    )
    monkeypatch.setattr(server, "_get_db", lambda: db)
    try:
        rejected = server.handle_request(
            {
                "id": "discard-ordinary",
                "method": "session.branch.discard",
                "params": {"session_id": "ordinary-live"},
            }
        )

        assert rejected["error"]["code"] == 4007
        assert "ordinary-live" in server._sessions
        assert db.get_session("ordinary-key") is not None
    finally:
        server._sessions.pop("ordinary-live", None)
        db.close()


def test_session_branch_discard_by_stored_id_uses_named_profile_and_survives_reopen(
    monkeypatch, tmp_path
):
    """Stored-only rollback resolves both its row and live handle in the inherited Profile."""
    from oria_core_state import SessionDB

    profile_home = tmp_path / "profiles" / "research"
    profile_home.mkdir(parents=True)
    db_path = profile_home / "state.db"
    db = SessionDB(db_path=db_path)
    try:
        db.create_session(
            "parent-key",
            source="desktop",
            cwd=str(tmp_path),
            workspace_kind="project",
            project_id="p-parent",
        )
        db.create_session(
            "branch-key",
            source="desktop",
            model_config={"_branched_from": "parent-key"},
            parent_session_id="parent-key",
            cwd=str(tmp_path),
            workspace_kind="project",
            project_id="p-parent",
        )
    finally:
        db.close()
    server._sessions["branch-live"] = _session(
        session_key="branch-key",
        source="desktop",
        cwd=str(tmp_path),
        workspace_kind="project",
        project_id="p-parent",
        profile_home=str(profile_home),
    )
    monkeypatch.setattr(
        server,
        "_profile_home",
        lambda profile: profile_home if profile == "research" else None,
    )
    try:
        discarded = server.handle_request(
            {
                "id": "discard-stored-branch",
                "method": "session.branch.discard",
                "params": {
                    "stored_session_id": "branch-key",
                    "profile": "research",
                },
            }
        )

        assert discarded.get("result", {}).get("discarded") is True
        assert "branch-live" not in server._sessions
        reopened = SessionDB(db_path=db_path)
        try:
            assert reopened.get_session("branch-key") is None
        finally:
            reopened.close()
    finally:
        server._sessions.pop("branch-live", None)



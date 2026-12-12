"""NewCC gateway contract regressions migrated from the legacy root suite."""
from tests.tui_gateway.newcc_migration_support import *

def test_session_branch_discard_attempts_delete_before_reporting_teardown_failure(
    monkeypatch, tmp_path
):
    """A teardown exception cannot short-circuit durable branch deletion."""
    deleted = []

    class DB:
        def get_session_model_config_value(self, key, field):
            assert (key, field) == ("branch-key", "_branched_from")
            return "parent-key"

        def delete_session(self, key, **_kwargs):
            deleted.append(key)
            return True

    server._sessions["branch-live"] = _session(
        session_key="branch-key",
        source="desktop",
        cwd=str(tmp_path),
        workspace_kind="project",
        project_id="p-parent",
    )
    monkeypatch.setattr(server, "_get_db", lambda: DB())
    monkeypatch.setattr(
        server,
        "_teardown_popped_session",
        lambda *_args, **_kwargs: (_ for _ in ()).throw(RuntimeError("teardown failed")),
    )
    try:
        rejected = server.handle_request(
            {
                "id": "discard-teardown-failure",
                "method": "session.branch.discard",
                "params": {"session_id": "branch-live"},
            }
        )

        assert rejected["error"]["code"] == 5036
        assert deleted == ["branch-key"]
        assert "branch-live" not in server._sessions
    finally:
        server._sessions.pop("branch-live", None)


@pytest.mark.parametrize("failure", ["unavailable", "raise", "false"])
def test_session_branch_discard_delete_failure_keeps_retry_handle(
    monkeypatch, tmp_path, failure
):
    """Every durable-delete failure leaves the live branch addressable for retry."""
    state = {"failing": True, "delete_calls": 0}

    class DB:
        def get_session_model_config_value(self, key, field):
            assert (key, field) == ("branch-key", "_branched_from")
            return "parent-key"

        def delete_session(self, key, **_kwargs):
            assert key == "branch-key"
            state["delete_calls"] += 1
            if state["failing"] and failure == "raise":
                raise RuntimeError("delete failed")
            if state["failing"] and failure == "false":
                return False
            return True

    db = DB()
    server._sessions["branch-live"] = _session(
        session_key="branch-key",
        source="desktop",
        cwd=str(tmp_path),
        workspace_kind="project",
        project_id="p-parent",
    )
    monkeypatch.setattr(
        server,
        "_get_db",
        lambda: None if state["failing"] and failure == "unavailable" else db,
    )
    monkeypatch.setattr(server, "_teardown_popped_session", lambda *_args, **_kwargs: True)
    request = {
        "id": "discard-delete-failure",
        "method": "session.branch.discard",
        "params": {"session_id": "branch-live"},
    }
    try:
        rejected = server.handle_request(request)
        assert rejected["error"]["code"] in {4007, 5036}
        assert "branch-live" in server._sessions

        state["failing"] = False
        retried = server.handle_request({**request, "id": "discard-delete-retry"})
        assert retried.get("result", {}).get("discarded") is True
        assert "branch-live" not in server._sessions
        assert state["delete_calls"] == (1 if failure == "unavailable" else 2)
    finally:
        server._sessions.pop("branch-live", None)


def test_session_branch_discard_by_stored_id_refuses_ordinary_session(monkeypatch, tmp_path):
    """Stored-id rollback retains the same branch-lineage authorization check."""

    class DB:
        def get_session_model_config_value(self, key, field):
            assert (key, field) == ("ordinary-key", "_branched_from")
            return None

        def delete_session(self, *_args, **_kwargs):
            raise AssertionError("ordinary sessions must never be deleted")

    server._sessions["ordinary-live"] = _session(
        session_key="ordinary-key",
        source="desktop",
        cwd=str(tmp_path),
        workspace_kind="project",
        project_id="p-parent",
    )
    monkeypatch.setattr(server, "_get_db", lambda: DB())
    try:
        rejected = server.handle_request(
            {
                "id": "discard-stored-ordinary",
                "method": "session.branch.discard",
                "params": {"stored_session_id": "ordinary-key", "profile": None},
            }
        )

        assert rejected["error"]["code"] == 4007
        assert "ordinary-live" in server._sessions
    finally:
        server._sessions.pop("ordinary-live", None)


def test_profile_handoff_reconcile_rejects_corrupt_receipt_before_legacy_repair(
    profile_handoff_env,
):
    from oria_core_profile_handoff import ProfileHandoffStore

    legacy = _corrupt_legacy_profile_handoff_receipt_package(profile_handoff_env)
    before = _legacy_profile_handoff_local_row_bytes(legacy)

    reconciled = _profile_handoff_call("session.handoff.reconcile", {})

    receipt = ProfileHandoffStore(profile_handoff_env["root"]).get(
        legacy["preview"]["handoff_id"]
    )
    assert reconciled["repaired"] == []
    assert [item["handoff_id"] for item in reconciled["recovery_required"]] == [
        legacy["preview"]["handoff_id"]
    ]
    assert receipt["status"] == "recovery_required"
    assert _legacy_profile_handoff_local_row_bytes(legacy) == before
    assert receipt["error"] == "receipt package hash conflict"


def test_profile_handoff_commit_rejects_corrupt_receipt_before_legacy_repair(
    profile_handoff_env,
):
    from oria_core_profile_handoff import ProfileHandoffStore

    legacy = _corrupt_legacy_profile_handoff_receipt_package(profile_handoff_env)
    before = _legacy_profile_handoff_local_row_bytes(legacy)

    response = server._methods["session.handoff.commit"](
        "r", {"preview_token": legacy["preview"]["preview_token"]}
    )

    receipt = ProfileHandoffStore(profile_handoff_env["root"]).get(
        legacy["preview"]["handoff_id"]
    )
    assert receipt["status"] == "recovery_required"
    assert _legacy_profile_handoff_local_row_bytes(legacy) == before
    assert response["error"] == {
        "code": 4092,
        "message": "receipt package hash conflict",
    }


def test_profile_handoff_commit_rejects_corrupt_receipt_before_target_seed(
    profile_handoff_env,
):
    from oria_core_profile_handoff import ProfileHandoffStore
    from oria_core_state import SessionDB

    preview = _profile_handoff_call(
        "session.handoff.prepare",
        {
            "source_session_id": "stored-source",
            "target_profile": "compliance",
        },
    )["preview"]
    _corrupt_profile_handoff_receipt_package(
        profile_handoff_env["root"], preview["handoff_id"]
    )
    source_before = _profile_handoff_session_row_bytes(
        profile_handoff_env["root"] / "state.db", "stored-source"
    )
    target_id = "handoff_" + preview["handoff_id"][:24]

    response = server._methods["session.handoff.commit"](
        "r", {"preview_token": preview["preview_token"]}
    )

    target_db = SessionDB(db_path=profile_handoff_env["target_home"] / "state.db")
    try:
        target = target_db.get_session(target_id)
    finally:
        target_db.close()
    receipt = ProfileHandoffStore(profile_handoff_env["root"]).get(
        preview["handoff_id"]
    )
    assert target is None
    assert _profile_handoff_session_row_bytes(
        profile_handoff_env["root"] / "state.db", "stored-source"
    ) == source_before
    assert receipt["status"] == "recovery_required"
    assert response["error"] == {
        "code": 4092,
        "message": "receipt package hash conflict",
    }


def test_profile_handoff_prepare_rejects_corrupt_source_receipt_before_continuation(
    profile_handoff_env,
):
    import sqlite3

    legacy = _corrupt_legacy_profile_handoff_receipt_package(profile_handoff_env)
    before = _legacy_profile_handoff_local_row_bytes(legacy)
    ledger_path = profile_handoff_env["root"] / "profile-handoffs.db"
    with sqlite3.connect(ledger_path) as conn:
        handoffs_before = conn.execute(
            "SELECT COUNT(*) FROM profile_handoffs"
        ).fetchone()[0]

    response = server._methods["session.handoff.prepare"](
        "r",
        {
            "profile": "compliance",
            "source_session_id": legacy["committed"]["stored_session_id"],
            "target_profile": None,
        },
    )

    with sqlite3.connect(ledger_path) as conn:
        handoffs_after = conn.execute(
            "SELECT COUNT(*) FROM profile_handoffs"
        ).fetchone()[0]
    assert handoffs_after == handoffs_before
    assert _legacy_profile_handoff_local_row_bytes(legacy) == before
    assert response["error"] == {
        "code": 4092,
        "message": "receipt package hash conflict",
    }


@pytest.mark.parametrize(
    "source_profile,target_profile",
    [(None, "compliance"), ("compliance", None)],
)
def test_profile_handoff_reconcile_migrates_legacy_local_ordinals_and_retry(
    profile_handoff_env,
    source_profile,
    target_profile,
):
    legacy = _downgrade_committed_profile_handoff_to_pre_ordinal_state(
        profile_handoff_env,
        source_profile=source_profile,
        target_profile=target_profile,
    )

    reconciled = _profile_handoff_call("session.handoff.reconcile", {})
    retried = _profile_handoff_call(
        "session.handoff.commit",
        {"preview_token": legacy["preview"]["preview_token"]},
    )
    catalog = _profile_handoff_call("session.handoff.list", {})
    listed = _profile_handoff_call(
        "session.list",
        {
            **({"profile": target_profile} if target_profile else {}),
            "archived": "include",
        },
    )["sessions"]

    from oria_core_state import SessionDB

    source_db = SessionDB(db_path=legacy["source_path"])
    target_db = SessionDB(db_path=legacy["target_path"])
    try:
        root = source_db.get_session(legacy["source_id"])
        target = target_db.get_session(legacy["committed"]["stored_session_id"])
    finally:
        source_db.close()
        target_db.close()
    receipt = next(
        item
        for item in catalog["handoffs"]
        if item["handoff_id"] == legacy["preview"]["handoff_id"]
    )
    projected = next(
        item
        for item in listed
        if item["stored_session_id"] == legacy["committed"]["stored_session_id"]
    )

    assert not reconciled["recovery_required"], [
        item["error"] for item in reconciled["recovery_required"]
    ]
    assert [item["handoff_id"] for item in reconciled["repaired"]] == [
        legacy["preview"]["handoff_id"]
    ]
    assert receipt["handoff_ordinal"] == 1
    assert root["handoff_workflow_id"] == receipt["workflow_id"]
    assert root["handoff_ordinal"] == 0
    assert target["handoff_workflow_id"] == receipt["workflow_id"]
    assert target["handoff_id"] == receipt["handoff_id"]
    assert target["handoff_from_profile"] == source_profile
    assert target["handoff_from_session_id"] == legacy["source_id"]
    assert target["handoff_ordinal"] == 1
    assert json.loads(target["handoff_context_json"]) == receipt["package_json"]
    assert retried["stored_session_id"] == legacy["committed"]["stored_session_id"]
    assert projected["workflow_id"] == receipt["workflow_id"]
    assert projected["handoff_ordinal"] == receipt["handoff_ordinal"] == 1
    assert projected["handoff_context"] == receipt["package_json"]

    later = _profile_handoff_call(
        "session.handoff.prepare",
        {
            **({"profile": source_profile} if source_profile else {}),
            "source_session_id": legacy["source_id"],
            "target_profile": target_profile,
        },
    )["preview"]
    assert later["workflow_id"] == receipt["workflow_id"]
    assert later["handoff_ordinal"] == 2


@pytest.mark.parametrize(
    "corruption",
    [
        "target_profile",
        "target_session_id",
        "handoff_id",
        "workflow_id",
        "package",
        "source",
    ],
)
def test_profile_handoff_legacy_repair_validates_all_authority_before_writing(
    profile_handoff_env,
    corruption,
):
    import sqlite3

    legacy = _downgrade_committed_profile_handoff_to_pre_ordinal_state(
        profile_handoff_env,
        source_profile=None,
        target_profile="compliance",
    )
    if corruption in {"target_profile", "target_session_id"}:
        column = corruption
        value = None if corruption == "target_profile" else "forged-target"
        with sqlite3.connect(
            profile_handoff_env["root"] / "profile-handoffs.db"
        ) as conn:
            conn.execute(
                f"UPDATE profile_handoffs SET {column} = ? WHERE handoff_id = ?",
                (value, legacy["preview"]["handoff_id"]),
            )
    else:
        updates = {
            "handoff_id": ("handoff_id", "forged-handoff"),
            "workflow_id": ("handoff_workflow_id", "forged-workflow"),
            "package": ("handoff_context_json", '{"objective":"forged"}'),
            "source": ("handoff_from_session_id", "forged-source"),
        }
        column, value = updates[corruption]
        with sqlite3.connect(legacy["target_path"]) as conn:
            conn.execute(
                f"UPDATE sessions SET {column} = ? WHERE id = ?",
                (value, legacy["committed"]["stored_session_id"]),
            )

    reconciled = _profile_handoff_call("session.handoff.reconcile", {})

    from oria_core_profile_handoff import ProfileHandoffStore
    from oria_core_state import SessionDB

    source_db = SessionDB(db_path=legacy["source_path"])
    target_db = SessionDB(db_path=legacy["target_path"])
    try:
        root = source_db.get_session(legacy["source_id"])
        target = target_db.get_session(legacy["committed"]["stored_session_id"])
    finally:
        source_db.close()
        target_db.close()
    receipt = ProfileHandoffStore(profile_handoff_env["root"]).get(
        legacy["preview"]["handoff_id"]
    )

    assert reconciled["repaired"] == []
    assert [item["handoff_id"] for item in reconciled["recovery_required"]] == [
        legacy["preview"]["handoff_id"]
    ]
    assert receipt["status"] == "recovery_required"
    assert root["handoff_workflow_id"] is None
    assert root["handoff_ordinal"] is None
    assert target["handoff_ordinal"] == 2


def test_profile_handoff_legacy_repair_marks_unavailable_profile_for_recovery(
    profile_handoff_env,
):
    legacy = _downgrade_committed_profile_handoff_to_pre_ordinal_state(
        profile_handoff_env,
        source_profile=None,
        target_profile="compliance",
    )
    offline = profile_handoff_env["target_home"].with_name("compliance-offline")
    profile_handoff_env["target_home"].rename(offline)

    reconciled = _profile_handoff_call("session.handoff.reconcile", {})

    from oria_core_profile_handoff import ProfileHandoffStore

    receipt = ProfileHandoffStore(profile_handoff_env["root"]).get(
        legacy["preview"]["handoff_id"]
    )
    assert reconciled["repaired"] == []
    assert [item["handoff_id"] for item in reconciled["recovery_required"]] == [
        legacy["preview"]["handoff_id"]
    ]
    assert receipt["status"] == "recovery_required"
    assert receipt["target"] == {
        "profile": "compliance",
        "stored_session_id": legacy["committed"]["stored_session_id"],
    }
    assert not profile_handoff_env["target_home"].exists()
    assert (offline / "state.db").is_file()


def test_profile_handoff_commit_reuses_target_after_lost_response(profile_handoff_env):
    preview = _profile_handoff_call(
        "session.handoff.prepare",
        {
            "source_session_id": "stored-source",
            "target_profile": "compliance",
            "goal": "Review claims",
        },
    )["preview"]

    first = _profile_handoff_call(
        "session.handoff.commit", {"preview_token": preview["preview_token"]}
    )
    retry = _profile_handoff_call(
        "session.handoff.commit", {"preview_token": preview["preview_token"]}
    )

    assert preview["preview_token"] == preview["handoff_id"]
    assert retry["stored_session_id"] == first["stored_session_id"]
    assert retry["handoff"]["handoff_id"] == first["handoff"]["handoff_id"]
    assert retry["profile"] == "compliance"

    from oria_core_state import SessionDB

    target_db = SessionDB(db_path=profile_handoff_env["target_home"] / "state.db")
    try:
        target = target_db.get_session(first["stored_session_id"])
        history = target_db.get_messages_as_conversation(first["stored_session_id"])
    finally:
        target_db.close()
    assert target["parent_session_id"] is None
    assert target["handoff_id"] == preview["handoff_id"]
    assert target["cwd"] == str(profile_handoff_env["workspace"].resolve())
    assert preview["capabilities"]["same_workspace"] is True
    assert [message["role"] for message in history] == ["user", "assistant"]
    assert sum("PROFILE HANDOFF CONTEXT" in message["content"] for message in history) == 1


@pytest.mark.parametrize("workspace_kind", ["project", "projectless"])
def test_profile_handoff_changes_only_profile_and_freezes_workspace_scope(
    profile_handoff_env, workspace_kind
):
    from oria_core_cli import projects_db as pdb
    from oria_core_profile_handoff import ProfileHandoffStore
    from oria_core_state import SessionDB

    source_id = "stored-source" if workspace_kind == "project" else "stored-projectless"
    preview = _profile_handoff_call(
        "session.handoff.prepare",
        {
            "source_session_id": source_id,
            "target_profile": "compliance",
        },
    )["preview"]
    receipt = ProfileHandoffStore(profile_handoff_env["root"]).get(
        preview["preview_token"]
    )

    assert receipt["workspace_kind"] == workspace_kind
    if workspace_kind == "project":
        assert receipt["cwd"] == str(profile_handoff_env["workspace"].resolve())
        assert receipt["project_id"]
        assert receipt["projectless_output_directory"] is None
        with pdb.connect_closing(
            profile_handoff_env["target_home"] / "projects.db"
        ) as conn:
            target_project = pdb.get_project(conn, receipt["project_id"])
        assert target_project is not None
        assert target_project.primary_path == receipt["cwd"]
    else:
        assert receipt["project_id"] is None
        assert receipt["cwd"] != str(profile_handoff_env["source_projectless_work"])
        assert Path(receipt["cwd"]).is_dir()
        assert Path(receipt["projectless_output_directory"]).is_dir()

    committed = _profile_handoff_call(
        "session.handoff.commit", {"preview_token": preview["preview_token"]}
    )
    assert committed["workspace_kind"] == workspace_kind
    assert committed["project_id"] == receipt["project_id"]
    assert committed["cwd"] == (receipt["cwd"] if workspace_kind == "project" else None)
    assert committed["info"]["cwd"] == receipt["cwd"]
    assert (
        committed["info"]["projectless_output_directory"]
        == receipt["projectless_output_directory"]
    )

    target_db = SessionDB(profile_handoff_env["target_home"] / "state.db")
    try:
        target = target_db.get_session(committed["stored_session_id"])
    finally:
        target_db.close()
    for field in (
        "workspace_kind",
        "project_id",
        "cwd",
        "projectless_output_directory",
    ):
        assert target[field] == receipt[field]

    server._sessions.pop(committed["session_id"], None)
    listed = server.handle_request(
        {
            "id": "handoff-list-scope",
            "method": "session.list",
            "params": {"profile": "compliance", "archived": "include"},
        }
    )["result"]["sessions"]
    listed_target = next(
        row for row in listed if row["stored_session_id"] == committed["stored_session_id"]
    )
    assert listed_target["workspace_kind"] == workspace_kind
    assert listed_target["project_id"] == receipt["project_id"]
    assert listed_target["cwd"] == (
        receipt["cwd"] if workspace_kind == "project" else None
    )

    resumed = server.handle_request(
        {
            "id": "handoff-resume-scope",
            "method": "session.resume",
            "params": {
                "session_id": committed["stored_session_id"],
                "profile": "compliance",
                "source": "desktop",
                "omit_messages": True,
            },
        }
    )["result"]
    assert resumed["workspace_kind"] == workspace_kind
    assert resumed["project_id"] == receipt["project_id"]
    assert resumed["cwd"] == (receipt["cwd"] if workspace_kind == "project" else None)
    assert resumed["info"]["cwd"] == receipt["cwd"]
    assert (
        resumed["info"].get("projectless_output_directory")
        == receipt["projectless_output_directory"]
    )


def test_profile_handoff_post_commit_rollback_deletes_exact_target_and_remains_retryable(
    profile_handoff_env,
):
    from oria_core_profile_handoff import ProfileHandoffStore
    from oria_core_state import SessionDB

    preview = _profile_handoff_call(
        "session.handoff.prepare",
        {
            "source_session_id": "stored-projectless",
            "target_profile": "compliance",
            "attachments": [_profile_handoff_attachment()],
        },
    )["preview"]
    committed = _profile_handoff_call(
        "session.handoff.commit", {"preview_token": preview["preview_token"]}
    )

    rolled_back = _profile_handoff_call(
        "session.handoff.rollback", {"preview_token": preview["preview_token"]}
    )

    assert rolled_back == {
        "rolled_back": True,
        "preview_token": preview["preview_token"],
    }
    assert committed["session_id"] not in server._sessions
    target_db = SessionDB(profile_handoff_env["target_home"] / "state.db")
    try:
        assert target_db.get_session(committed["stored_session_id"]) is None
    finally:
        target_db.close()
    receipt = ProfileHandoffStore(profile_handoff_env["root"]).get(
        preview["preview_token"]
    )
    assert receipt["status"] == "prepared"
    assert receipt["target"] is None
    assert (
        profile_handoff_env["root"]
        / "profile-handoff-previews"
        / preview["preview_token"]
        / "manifest.json"
    ).is_file()

    retried = _profile_handoff_call(
        "session.handoff.commit", {"preview_token": preview["preview_token"]}
    )
    assert retried["stored_session_id"] == committed["stored_session_id"]


def test_profile_handoff_recovery_finishes_interrupted_rollback(profile_handoff_env, monkeypatch):
    from oria_core_profile_handoff import ProfileHandoffStore
    from oria_core_state import SessionDB

    preview = _profile_handoff_call(
        "session.handoff.prepare",
        {
            "source_session_id": "stored-projectless",
            "target_profile": "compliance",
            "attachments": [_profile_handoff_attachment()],
        },
    )["preview"]
    token = preview["preview_token"]
    committed = _profile_handoff_call("session.handoff.commit", {"preview_token": token})
    store = ProfileHandoffStore(profile_handoff_env["root"])

    def interrupted(*args):
        raise OSError("injected interruption before attachment recovery")

    with monkeypatch.context() as patch:
        patch.setattr(server._profile_handoff_runtime, "_finish_rollback", interrupted)
        failed = server.handle_request({
            "id": "interrupted-rollback",
            "method": "session.handoff.rollback",
            "params": {"preview_token": token},
        })
    assert failed["error"]["code"] == 5008
    assert store.get(token)["status"] == "recovery_required"
    target_db = SessionDB(profile_handoff_env["target_home"] / "state.db")
    try:
        assert target_db.get_session(committed["stored_session_id"]) is None
    finally:
        target_db.close()
    assert (profile_handoff_env["target_home"] / "handoffs" / token).is_dir()

    result = _profile_handoff_call("session.handoff.reconcile", {})
    assert result["recovery_required"] == []
    assert [receipt["handoff_id"] for receipt in result["repaired"]] == [token]
    assert store.get(token)["status"] == "prepared"
    assert (store.preview_root / token / "manifest.json").is_file()
    assert not (profile_handoff_env["target_home"] / "handoffs" / token).exists()
    retried = _profile_handoff_call("session.handoff.commit", {"preview_token": token})
    assert retried["stored_session_id"] == committed["stored_session_id"]


def test_profile_handoff_rollback_preserves_target_with_new_work(profile_handoff_env):
    from oria_core_profile_handoff import POST_COMMIT_ROLLBACK_ERROR, ProfileHandoffStore
    from oria_core_state import SessionDB

    preview = _profile_handoff_call(
        "session.handoff.prepare",
        {"source_session_id": "stored-projectless", "target_profile": "compliance"},
    )["preview"]
    token = preview["preview_token"]
    committed = _profile_handoff_call("session.handoff.commit", {"preview_token": token})
    target_id = committed["stored_session_id"]
    target_db = SessionDB(profile_handoff_env["target_home"] / "state.db")
    try:
        target_db.append_message(target_id, "user", "Work after handoff")
        before = target_db.get_messages_as_conversation(target_id, repair_alternation=False)
        rejected = server.handle_request({
            "id": "rollback-new-work",
            "method": "session.handoff.rollback",
            "params": {"preview_token": token},
        })
        assert rejected["error"]["code"] == 4092
        assert committed["session_id"] in server._sessions

        for _ in range(2):
            result = _profile_handoff_call("session.handoff.reconcile", {})
            assert result["repaired"] == []
            assert [item["handoff_id"] for item in result["recovery_required"]] == [token]
        receipt = ProfileHandoffStore(profile_handoff_env["root"]).get(token)
        assert receipt["status"] == "recovery_required"
        assert receipt["error"] == POST_COMMIT_ROLLBACK_ERROR
        assert target_db.get_messages_as_conversation(target_id, repair_alternation=False) == before
    finally:
        target_db.close()


@pytest.mark.parametrize(
    "params,error_text",
    [
        (
            {
                "source_session_id": "stored-source",
                "target_profile": "default",
            },
            "source and target Profiles must differ",
        ),
        (
            {
                "source_session_id": "stored-source",
                "target_profile": "missing",
            },
            "target Profile is unavailable",
        ),
        (
            {
                "source_session_id": "stored-source",
                "target_profile": "compliance",
                "forged_target_session_id": "forged",
            },
            "unsupported handoff field",
        ),
    ],
)
def test_profile_handoff_prepare_rejects_invalid_authority(
    profile_handoff_env, params, error_text
):
    response = server._methods["session.handoff.prepare"]("r", params)
    assert response["error"]["code"] == 4006
    assert error_text in response["error"]["message"]


def test_profile_handoff_prepare_rejects_attachment_hash_mismatch(profile_handoff_env):
    response = server._methods["session.handoff.prepare"](
        "r",
        {
            "source_session_id": "stored-source",
            "target_profile": "compliance",
            "attachments": [
                {
                    "id": "sha256:" + "0" * 64,
                    "filename": "claims.pdf",
                    "mime": "application/pdf",
                    "bytes_base64": "Y2xhaW1z",
                }
            ],
        },
    )
    assert response["error"]["code"] == 4006
    assert "attachment hash mismatch" in response["error"]["message"]
    assert not any(profile_handoff_env["root"].glob("profile-handoff-previews/*"))


def test_profile_handoff_commit_rejects_source_revision_drift(profile_handoff_env):
    preview = _profile_handoff_call(
        "session.handoff.prepare",
        {
            "source_session_id": "stored-source",
            "target_profile": "compliance",
        },
    )["preview"]
    profile_handoff_env["source_db"].append_message(
        "stored-source", "user", "The source changed"
    )

    response = server._methods["session.handoff.commit"](
        "r", {"preview_token": preview["preview_token"]}
    )

    assert response["error"] == {
        "code": 4091,
        "message": "Source conversation changed; regenerate the handoff preview",
    }


def test_profile_handoff_cancel_and_expiry_remove_staged_attachments(
    profile_handoff_env, monkeypatch
):
    payload = b"reviewed attachment"
    import base64
    import hashlib

    attachment = {
        "id": "sha256:" + hashlib.sha256(payload).hexdigest(),
        "filename": "claims.pdf",
        "mime": "application/pdf",
        "bytes_base64": base64.b64encode(payload).decode("ascii"),
    }
    preview = _profile_handoff_call(
        "session.handoff.prepare",
        {
            "source_session_id": "stored-source",
            "target_profile": "compliance",
            "attachments": [attachment],
        },
    )["preview"]
    staged = profile_handoff_env["root"] / "profile-handoff-previews" / preview[
        "preview_token"
    ]
    assert staged.is_dir()

    assert _profile_handoff_call(
        "session.handoff.cancel", {"preview_token": preview["preview_token"]}
    ) == {"cancelled": True}
    assert not staged.exists()

    monkeypatch.setattr(server, "_PROFILE_HANDOFF_PREVIEW_TTL_S", -1, raising=False)
    expired = _profile_handoff_call(
        "session.handoff.prepare",
        {
            "source_session_id": "stored-source",
            "target_profile": "compliance",
            "attachments": [attachment],
        },
    )["preview"]
    expired_dir = profile_handoff_env["root"] / "profile-handoff-previews" / expired[
        "preview_token"
    ]
    response = server._methods["session.handoff.commit"](
        "r", {"preview_token": expired["preview_token"]}
    )
    assert response["error"]["code"] == 4101
    assert not expired_dir.exists()


def test_profile_handoff_expiry_cleanup_removes_only_token_scoped_orphans(
    profile_handoff_env,
):
    preview_root = profile_handoff_env["root"] / "profile-handoff-previews"
    missing_manifest = preview_root / ("a" * 32)
    malformed_manifest = preview_root / ("b" * 32)
    non_token_directory = preview_root / "operator-files"
    outside = profile_handoff_env["root"].parent / "outside-preview-root"
    for directory in (
        missing_manifest,
        malformed_manifest,
        non_token_directory,
        outside,
    ):
        directory.mkdir(parents=True)
        (directory / "raw-attachment").write_bytes(b"private payload")
    (malformed_manifest / "manifest.json").write_text("{malformed", encoding="utf-8")

    _profile_handoff_call("session.handoff.list", {})

    assert not missing_manifest.exists()
    assert not malformed_manifest.exists()
    assert non_token_directory.is_dir()
    assert outside.is_dir()


def test_profile_handoff_expiry_cleanup_cancels_missing_manifest_receipt(
    profile_handoff_env,
):
    preview = _profile_handoff_call(
        "session.handoff.prepare",
        {
            "source_session_id": "stored-source",
            "target_profile": "compliance",
            "attachments": [_profile_handoff_attachment()],
        },
    )["preview"]
    stage = (
        profile_handoff_env["root"]
        / "profile-handoff-previews"
        / preview["preview_token"]
    )
    (stage / "manifest.json").unlink()

    catalog = _profile_handoff_call("session.handoff.list", {})

    receipt = next(
        item
        for item in catalog["handoffs"]
        if item["handoff_id"] == preview["handoff_id"]
    )
    assert receipt["status"] == "cancelled"
    assert not stage.exists()


def test_expiry_preserves_attachments_when_commit_claims_preview(profile_handoff_env, monkeypatch):
    from oria_core_profile_handoff import ProfileHandoffStore

    preview = _profile_handoff_call(
        "session.handoff.prepare",
        {
            "source_session_id": "stored-source",
            "target_profile": "compliance",
            "attachments": [_profile_handoff_attachment()],
        },
    )["preview"]
    store = ProfileHandoffStore(profile_handoff_env["root"])
    token = preview["preview_token"]
    stage = store.preview_root / token
    manifest = stage / "manifest.json"
    contents = json.loads(manifest.read_text())
    contents["expires_at"] = 0
    manifest.write_text(json.dumps(contents))
    cancel = ProfileHandoffStore.cancel

    def claim_before_cancel(ledger, handoff_id):
        ledger.mark_committing(handoff_id)
        return cancel(ledger, handoff_id)

    monkeypatch.setattr(ProfileHandoffStore, "cancel", claim_before_cancel)
    _profile_handoff_call("session.handoff.list", {})
    assert store.get(token)["status"] == "committing"
    assert manifest.is_file()
    assert any((stage / "attachments").iterdir())


def test_profile_handoff_recovers_target_row_after_receipt_commit_crash(
    profile_handoff_env, monkeypatch
):
    from oria_core_profile_handoff import ProfileHandoffStore

    preview = _profile_handoff_call(
        "session.handoff.prepare",
        {
            "source_session_id": "stored-source",
            "target_profile": "compliance",
        },
    )["preview"]
    real_commit = ProfileHandoffStore.commit
    calls = 0

    def fail_once(self, handoff_id, target):
        nonlocal calls
        calls += 1
        if calls == 1:
            raise RuntimeError("simulated lost receipt write")
        return real_commit(self, handoff_id, target)

    monkeypatch.setattr(ProfileHandoffStore, "commit", fail_once)
    first = server._methods["session.handoff.commit"](
        "r", {"preview_token": preview["preview_token"]}
    )
    assert first["error"]["code"] == 5008

    recovered = _profile_handoff_call(
        "session.handoff.commit", {"preview_token": preview["preview_token"]}
    )
    assert recovered["handoff"]["status"] == "committed"

    from oria_core_state import SessionDB

    db = SessionDB(db_path=profile_handoff_env["target_home"] / "state.db")
    try:
        rows = [
            row
            for row in db.list_sessions_rich(include_children=True, include_archived=True)
            if row.get("handoff_id") == preview["handoff_id"]
        ]
    finally:
        db.close()
    assert len(rows) == 1


def test_profile_handoff_list_and_session_projection_survive_relaunch(profile_handoff_env):
    preview = _profile_handoff_call(
        "session.handoff.prepare",
        {
            "source_session_id": "stored-source",
            "target_profile": "compliance",
        },
    )["preview"]
    committed = _profile_handoff_call(
        "session.handoff.commit", {"preview_token": preview["preview_token"]}
    )
    server._sessions.clear()

    retried = _profile_handoff_call(
        "session.handoff.commit", {"preview_token": preview["preview_token"]}
    )
    catalog = _profile_handoff_call("session.handoff.list", {})
    listed = _profile_handoff_call(
        "session.list", {"profile": "compliance", "archived": "include"}
    )["sessions"]

    assert retried["stored_session_id"] == committed["stored_session_id"]
    assert preview["handoff_ordinal"] == 1
    assert retried["handoff"]["handoff_ordinal"] == 1
    assert len(catalog["workflows"]) == 1
    assert len(catalog["handoffs"]) == 1
    assert catalog["tombstones"] == []
    target = next(row for row in listed if row["stored_session_id"] == committed["stored_session_id"])
    assert target["workflow_id"] == preview["workflow_id"]
    assert target["handoff_id"] == preview["handoff_id"]
    assert target["handoff_from"] == {
        "profile": None,
        "stored_session_id": "stored-source",
    }
    assert target["handoff_ordinal"] == 1
    assert target["handoff_context"] == preview["package"]
    root = profile_handoff_env["source_db"].get_session("stored-source")
    assert root["handoff_workflow_id"] == preview["workflow_id"]
    assert root["handoff_ordinal"] == 0


def test_profile_handoff_ordinals_follow_workflow_creation_order_not_source_depth(
    profile_handoff_env,
):
    first_preview = _profile_handoff_call(
        "session.handoff.prepare",
        {
            "source_session_id": "stored-source",
            "target_profile": "compliance",
        },
    )["preview"]
    first = _profile_handoff_call(
        "session.handoff.commit",
        {"preview_token": first_preview["preview_token"]},
    )
    second_preview = _profile_handoff_call(
        "session.handoff.prepare",
        {
            "profile": "compliance",
            "source_session_id": first["stored_session_id"],
            "target_profile": None,
        },
    )["preview"]
    second = _profile_handoff_call(
        "session.handoff.commit",
        {"preview_token": second_preview["preview_token"]},
    )
    profile_handoff_env["source_db"].set_session_title(
        second["stored_session_id"], "Second chronological target"
    )
    later_preview = _profile_handoff_call(
        "session.handoff.prepare",
        {
            "profile": "compliance",
            "source_session_id": first["stored_session_id"],
            "target_profile": None,
        },
    )["preview"]
    later = _profile_handoff_call(
        "session.handoff.commit",
        {"preview_token": later_preview["preview_token"]},
    )

    assert {
        first_preview["workflow_id"],
        second_preview["workflow_id"],
        later_preview["workflow_id"],
    } == {first_preview["workflow_id"]}
    assert [
        first_preview["handoff_ordinal"],
        second_preview["handoff_ordinal"],
        later_preview["handoff_ordinal"],
    ] == [1, 2, 3]
    root = profile_handoff_env["source_db"].get_session("stored-source")
    second_row = profile_handoff_env["source_db"].get_session(
        second["stored_session_id"]
    )
    later_row = profile_handoff_env["source_db"].get_session(
        later["stored_session_id"]
    )

    from oria_core_state import SessionDB

    compliance_db = SessionDB(
        db_path=profile_handoff_env["target_home"] / "state.db"
    )
    try:
        first_row = compliance_db.get_session(first["stored_session_id"])
    finally:
        compliance_db.close()
    assert [
        root["handoff_ordinal"],
        first_row["handoff_ordinal"],
        second_row["handoff_ordinal"],
        later_row["handoff_ordinal"],
    ] == [0, 1, 2, 3]


def test_profile_handoff_can_target_launch_profile_from_named_profile(profile_handoff_env):
    from oria_core_state import SessionDB

    named_db = SessionDB(db_path=profile_handoff_env["target_home"] / "state.db")
    try:
        named_db.create_session("named-source", source="desktop")
        named_db.append_message("named-source", "user", "Return this to default")
    finally:
        named_db.close()

    preview = _profile_handoff_call(
        "session.handoff.prepare",
        {
            "profile": "compliance",
            "source_session_id": "named-source",
            "target_profile": None,
        },
    )["preview"]
    committed = _profile_handoff_call(
        "session.handoff.commit", {"preview_token": preview["preview_token"]}
    )

    assert preview["source"]["profile"] == "compliance"
    assert committed["profile"] is None
    assert profile_handoff_env["source_db"].get_session(
        committed["stored_session_id"]
    )["handoff_from_profile"] == "compliance"


def test_profile_handoff_conflicting_committed_target_identity_fails_closed(
    profile_handoff_env,
):
    preview = _profile_handoff_call(
        "session.handoff.prepare",
        {
            "source_session_id": "stored-source",
            "target_profile": "compliance",
        },
    )["preview"]
    _profile_handoff_call(
        "session.handoff.commit", {"preview_token": preview["preview_token"]}
    )
    import sqlite3

    with sqlite3.connect(profile_handoff_env["root"] / "profile-handoffs.db") as conn:
        conn.execute(
            "UPDATE profile_handoffs SET target_session_id = 'forged-target' "
            "WHERE handoff_id = ?",
            (preview["handoff_id"],),
        )

    response = server._methods["session.handoff.commit"](
        "r", {"preview_token": preview["preview_token"]}
    )

    assert response["error"]["code"] == 4092
    assert "identity conflict" in response["error"]["message"]


def test_profile_handoff_target_id_collision_does_not_reassign_existing_session(
    profile_handoff_env, monkeypatch
):
    from oria_core_state import SessionDB

    collision_id = "handoff_" + "c" * 24
    db = SessionDB(db_path=profile_handoff_env["target_home"] / "state.db")
    try:
        db.create_session(collision_id, source="desktop")
    finally:
        db.close()
    monkeypatch.setattr(
        "tui_gateway.methods_profile_handoff.uuid.uuid4",
        lambda: types.SimpleNamespace(hex="c" * 32),
    )
    preview = _profile_handoff_call(
        "session.handoff.prepare",
        {
            "source_session_id": "stored-source",
            "target_profile": "compliance",
        },
    )["preview"]

    response = server._methods["session.handoff.commit"](
        "r", {"preview_token": preview["preview_token"]}
    )

    assert response["error"]["code"] == 4092
    db = SessionDB(db_path=profile_handoff_env["target_home"] / "state.db")
    try:
        untouched = db.get_session(collision_id)
    finally:
        db.close()
    assert untouched["handoff_id"] is None


def test_profile_handoff_reconcile_repairs_target_created_before_receipt(
    profile_handoff_env, monkeypatch
):
    from oria_core_profile_handoff import ProfileHandoffStore

    preview = _profile_handoff_call(
        "session.handoff.prepare",
        {
            "source_session_id": "stored-source",
            "target_profile": "compliance",
        },
    )["preview"]
    real_commit = ProfileHandoffStore.commit
    monkeypatch.setattr(
        ProfileHandoffStore,
        "commit",
        lambda *args, **kwargs: (_ for _ in ()).throw(RuntimeError("crash window")),
    )
    failed = server._methods["session.handoff.commit"](
        "r", {"preview_token": preview["preview_token"]}
    )
    assert failed["error"]["code"] == 5008

    monkeypatch.setattr(ProfileHandoffStore, "commit", real_commit)
    result = _profile_handoff_call("session.handoff.reconcile", {})

    assert [item["handoff_id"] for item in result["repaired"]] == [
        preview["handoff_id"]
    ]
    assert result["recovery_required"] == []


def test_profile_handoff_retry_repairs_context_seed_after_target_row_crash(
    profile_handoff_env, monkeypatch
):
    from oria_core_state import SessionDB

    preview = _profile_handoff_call(
        "session.handoff.prepare",
        {
            "source_session_id": "stored-source",
            "target_profile": "compliance",
        },
    )["preview"]
    real_append = SessionDB.append_message
    calls = 0

    def fail_first_target_append(self, session_id, *args, **kwargs):
        nonlocal calls
        if session_id.startswith("handoff_"):
            calls += 1
            if calls == 1:
                raise RuntimeError("crash after target row")
        return real_append(self, session_id, *args, **kwargs)

    monkeypatch.setattr(SessionDB, "append_message", fail_first_target_append)
    failed = server._methods["session.handoff.commit"](
        "r", {"preview_token": preview["preview_token"]}
    )
    assert failed["error"]["code"] == 5008

    recovered = _profile_handoff_call(
        "session.handoff.commit", {"preview_token": preview["preview_token"]}
    )
    db = SessionDB(db_path=profile_handoff_env["target_home"] / "state.db")
    try:
        history = db.get_messages_as_conversation(recovered["stored_session_id"])
    finally:
        db.close()
    assert [message["role"] for message in history] == ["user", "assistant"]
    assert sum("PROFILE HANDOFF CONTEXT" in message["content"] for message in history) == 1


def test_profile_handoff_retry_rejects_changed_moved_attachment_receipt(
    profile_handoff_env,
):
    preview = _profile_handoff_call(
        "session.handoff.prepare",
        {
            "source_session_id": "stored-source",
            "target_profile": "compliance",
        },
    )["preview"]
    _profile_handoff_call(
        "session.handoff.commit", {"preview_token": preview["preview_token"]}
    )
    receipt_path = (
        profile_handoff_env["target_home"]
        / "handoffs"
        / preview["handoff_id"]
        / "receipt.json"
    )
    moved = json.loads(receipt_path.read_text(encoding="utf-8"))
    moved["package_hash"] = "f" * 64
    receipt_path.write_text(json.dumps(moved), encoding="utf-8")

    response = server._methods["session.handoff.commit"](
        "r", {"preview_token": preview["preview_token"]}
    )

    assert response["error"]["code"] == 4092
    assert "attachment package conflict" in response["error"]["message"]


def test_profile_handoff_attachment_move_waits_for_target_row(
    profile_handoff_env, monkeypatch
):
    from oria_core_state import SessionDB

    preview = _profile_handoff_call(
        "session.handoff.prepare",
        {
            "source_session_id": "stored-source",
            "target_profile": "compliance",
            "attachments": [_profile_handoff_attachment()],
        },
    )["preview"]
    real_create = SessionDB.create_session
    calls = 0

    def fail_first_target_create(self, session_id, *args, **kwargs):
        nonlocal calls
        if session_id.startswith("handoff_"):
            calls += 1
            if calls == 1:
                raise RuntimeError("crash before target row")
        return real_create(self, session_id, *args, **kwargs)

    monkeypatch.setattr(SessionDB, "create_session", fail_first_target_create)
    failed = server._methods["session.handoff.commit"](
        "r", {"preview_token": preview["preview_token"]}
    )
    final = (
        profile_handoff_env["target_home"]
        / "handoffs"
        / preview["handoff_id"]
    )
    staged = (
        profile_handoff_env["root"]
        / "profile-handoff-previews"
        / preview["preview_token"]
    )

    assert failed["error"]["code"] == 5008
    assert not final.exists()
    assert staged.is_dir()
    recovered = _profile_handoff_call(
        "session.handoff.commit", {"preview_token": preview["preview_token"]}
    )
    assert recovered["handoff"]["status"] == "committed"


def test_profile_handoff_attachment_publish_recovers_from_persisted_target_row(
    profile_handoff_env, monkeypatch
):
    preview = _profile_handoff_call(
        "session.handoff.prepare",
        {
            "source_session_id": "stored-source",
            "target_profile": "compliance",
            "attachments": [_profile_handoff_attachment()],
        },
    )["preview"]
    runtime = server._profile_handoff_runtime
    real_move = runtime._move_attachments
    calls = 0

    def fail_first_publish(*args, **kwargs):
        nonlocal calls
        calls += 1
        if calls == 1:
            raise RuntimeError("crash after target row")
        return real_move(*args, **kwargs)

    monkeypatch.setattr(runtime, "_move_attachments", fail_first_publish)
    failed = server._methods["session.handoff.commit"](
        "r", {"preview_token": preview["preview_token"]}
    )

    from oria_core_state import SessionDB

    db = SessionDB(db_path=profile_handoff_env["target_home"] / "state.db")
    try:
        target = db.get_session("handoff_" + preview["handoff_id"][:24])
    finally:
        db.close()
    assert failed["error"]["code"] == 5008
    assert target["handoff_id"] == preview["handoff_id"]

    recovered = _profile_handoff_call(
        "session.handoff.commit", {"preview_token": preview["preview_token"]}
    )
    assert recovered["handoff"]["status"] == "committed"


def test_profile_handoff_reconcile_publishes_attachments_for_persisted_target_row(
    profile_handoff_env, monkeypatch
):
    preview = _profile_handoff_call(
        "session.handoff.prepare",
        {
            "source_session_id": "stored-source",
            "target_profile": "compliance",
            "attachments": [_profile_handoff_attachment()],
        },
    )["preview"]
    runtime = server._profile_handoff_runtime
    real_move = runtime._move_attachments
    monkeypatch.setattr(
        runtime,
        "_move_attachments",
        lambda *args, **kwargs: (_ for _ in ()).throw(
            RuntimeError("crash after target row")
        ),
    )
    failed = server._methods["session.handoff.commit"](
        "r", {"preview_token": preview["preview_token"]}
    )
    assert failed["error"]["code"] == 5008

    monkeypatch.setattr(runtime, "_move_attachments", real_move)
    reconciled = _profile_handoff_call("session.handoff.reconcile", {})

    assert [item["handoff_id"] for item in reconciled["repaired"]] == [
        preview["handoff_id"]
    ]
    assert reconciled["recovery_required"] == []


def test_profile_handoff_retry_rehashes_published_attachment_bytes(
    profile_handoff_env,
):
    attachment = _profile_handoff_attachment()
    preview = _profile_handoff_call(
        "session.handoff.prepare",
        {
            "source_session_id": "stored-source",
            "target_profile": "compliance",
            "attachments": [attachment],
        },
    )["preview"]
    _profile_handoff_call(
        "session.handoff.commit", {"preview_token": preview["preview_token"]}
    )
    published = (
        profile_handoff_env["target_home"]
        / "handoffs"
        / preview["handoff_id"]
        / "attachments"
        / attachment["id"].removeprefix("sha256:")
    )
    published.write_bytes(b"tampered")

    response = server._methods["session.handoff.commit"](
        "r", {"preview_token": preview["preview_token"]}
    )

    assert response["error"]["code"] == 4092
    assert "attachment hash conflict" in response["error"]["message"]


def test_profile_handoff_retry_verifies_published_target_identity(
    profile_handoff_env,
):
    preview = _profile_handoff_call(
        "session.handoff.prepare",
        {
            "source_session_id": "stored-source",
            "target_profile": "compliance",
            "attachments": [_profile_handoff_attachment()],
        },
    )["preview"]
    _profile_handoff_call(
        "session.handoff.commit", {"preview_token": preview["preview_token"]}
    )
    receipt_path = (
        profile_handoff_env["target_home"]
        / "handoffs"
        / preview["handoff_id"]
        / "receipt.json"
    )
    moved = json.loads(receipt_path.read_text(encoding="utf-8"))
    moved["target"] = {"profile": "compliance", "stored_session_id": "wrong"}
    receipt_path.write_text(json.dumps(moved), encoding="utf-8")

    response = server._methods["session.handoff.commit"](
        "r", {"preview_token": preview["preview_token"]}
    )

    assert response["error"]["code"] == 4092
    assert "attachment target identity conflict" in response["error"]["message"]


def test_profile_handoff_workflow_rename_and_archive_are_authoritative(
    profile_handoff_env,
):
    preview = _profile_handoff_call(
        "session.handoff.prepare",
        {
            "source_session_id": "stored-source",
            "target_profile": "compliance",
        },
    )["preview"]
    renamed = _profile_handoff_call(
        "session.handoff.workflow.rename",
        {"workflow_id": preview["workflow_id"], "title": "Compliance workflow"},
    )["workflow"]
    archived = _profile_handoff_call(
        "session.handoff.workflow.archive",
        {"workflow_id": preview["workflow_id"], "archived": True},
    )["workflow"]
    committed = _profile_handoff_call(
        "session.handoff.commit", {"preview_token": preview["preview_token"]}
    )

    assert renamed["title"] == "Compliance workflow"
    assert archived["title"] == "Compliance workflow"
    assert archived["archived"] is True
    assert committed["workflow"]["title"] == "Compliance workflow"


def test_profile_handoff_tombstone_records_exact_lineage_identity_idempotently(
    profile_handoff_env,
):
    preview = _profile_handoff_call(
        "session.handoff.prepare",
        {
            "source_session_id": "stored-source",
            "target_profile": "compliance",
        },
    )["preview"]
    committed = _profile_handoff_call(
        "session.handoff.commit", {"preview_token": preview["preview_token"]}
    )
    params = {
        "profile": "compliance",
        "stored_session_id": committed["stored_session_id"],
    }
    from oria_core_state import SessionDB

    target_db = SessionDB(db_path=profile_handoff_env["target_home"] / "state.db")
    try:
        assert target_db.delete_session(committed["stored_session_id"])
    finally:
        target_db.close()

    first = _profile_handoff_call("session.handoff.tombstone", params)
    retry = _profile_handoff_call("session.handoff.tombstone", params)
    catalog = _profile_handoff_call("session.handoff.list", {})

    assert retry == first
    assert first["tombstone"] == {
        "profile": "compliance",
        "stored_session_id": committed["stored_session_id"],
        "title": "Claims review",
        "recorded_at": first["tombstone"]["recorded_at"],
    }
    assert catalog["tombstones"] == [first["tombstone"]]



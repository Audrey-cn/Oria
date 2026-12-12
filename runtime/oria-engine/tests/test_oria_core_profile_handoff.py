"""Behavioral tests for the Hermes-owned profile handoff lineage ledger."""

from concurrent.futures import ThreadPoolExecutor
import sqlite3
import threading

import pytest

from oria_core_profile_handoff import (
    HandoffConflictError,
    HandoffStateError,
    ProfileHandoffStore,
    ProfileSessionIdentity,
)


def _receipt(**overrides):
    receipt = {
        "handoff_id": "handoff-1",
        "workflow_id": "workflow-1",
        "source": {"profile": None, "stored_session_id": "source-1"},
        "target_profile": "compliance",
        "workspace_kind": "project",
        "project_id": "p_target",
        "cwd": "/workspace",
        "projectless_output_directory": None,
        "package_json": {"schema_version": 1, "objective": "Review claims"},
        "package_hash": "a" * 64,
        "source_revision": "b" * 64,
        "title": "Compliance review",
    }
    receipt.update(overrides)
    return receipt


def test_handoff_commit_is_idempotent_and_conflicts_fail_closed(tmp_path):
    store = ProfileHandoffStore(tmp_path)
    store.prepare(_receipt())
    target = ProfileSessionIdentity("compliance", "target-1")

    first = store.commit("handoff-1", target)
    retry = store.commit("handoff-1", target)

    assert retry == first
    with pytest.raises(HandoffConflictError):
        store.commit("handoff-1", ProfileSessionIdentity("compliance", "target-2"))


@pytest.mark.parametrize(
    "scope",
    [
        {
            "workspace_kind": "project",
            "project_id": "p_target",
            "cwd": "/workspace",
            "projectless_output_directory": None,
        },
        {
            "workspace_kind": "projectless",
            "project_id": None,
            "cwd": "/managed/work",
            "projectless_output_directory": "/managed/outputs",
        },
    ],
)
def test_profile_handoff_receipt_freezes_target_workspace_scope_across_reopen(
    tmp_path, scope
):
    prepared = ProfileHandoffStore(tmp_path).prepare(_receipt(**scope))
    reopened = ProfileHandoffStore(tmp_path).get("handoff-1")

    assert {field: prepared[field] for field in scope} == scope
    assert {field: reopened[field] for field in scope} == scope


def test_profile_handoff_can_target_the_default_profile(tmp_path):
    store = ProfileHandoffStore(tmp_path)
    store.prepare(_receipt(target_profile=None))

    committed = store.commit("handoff-1", ProfileSessionIdentity(None, "target-1"))

    assert committed["target_profile"] is None
    assert committed["target"] == {"profile": None, "stored_session_id": "target-1"}


def test_profile_handoff_migrates_legacy_non_nullable_default_target(tmp_path):
    store = ProfileHandoffStore(tmp_path)
    conn = sqlite3.connect(store.db_path)
    conn.executescript(
        """
        PRAGMA foreign_keys=OFF;
        ALTER TABLE profile_handoffs RENAME TO profile_handoffs_nullable;
        CREATE TABLE profile_handoffs (
            handoff_id TEXT PRIMARY KEY,
            workflow_id TEXT NOT NULL REFERENCES profile_handoff_workflows(workflow_id),
            source_profile TEXT,
            source_profile_key TEXT NOT NULL,
            source_session_id TEXT NOT NULL,
            target_profile TEXT NOT NULL,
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
        DROP TABLE profile_handoffs_nullable;
        PRAGMA foreign_keys=ON;
        """
    )
    conn.close()

    reopened = ProfileHandoffStore(tmp_path)
    reopened.prepare(_receipt(target_profile=None))

    assert reopened.get("handoff-1")["target_profile"] is None


def test_profile_handoff_prepared_workflow_can_be_cancelled(tmp_path):
    store = ProfileHandoffStore(tmp_path)
    store.prepare(_receipt())

    cancelled = store.cancel("handoff-1")

    assert cancelled["status"] == "cancelled"
    with pytest.raises(HandoffStateError):
        store.mark_committing("handoff-1")


def test_profile_handoff_post_commit_rollback_restores_prepared_receipt(tmp_path):
    store = ProfileHandoffStore(tmp_path)
    store.prepare(_receipt())
    target = ProfileSessionIdentity("compliance", "target-1")
    store.commit("handoff-1", target)

    recovering = store.mark_post_commit_rollback_required("handoff-1")
    reset = store.reset_after_post_commit_rollback("handoff-1", target)

    assert recovering["status"] == "recovery_required"
    assert reset["status"] == "prepared"
    assert reset["target"] is None
    assert reset["error"] is None
    assert reset["committed_at"] is None


def test_profile_handoff_cancellation_after_commit_is_rejected(tmp_path):
    store = ProfileHandoffStore(tmp_path)
    store.prepare(_receipt())
    store.commit("handoff-1", ProfileSessionIdentity("compliance", "target-1"))

    with pytest.raises(HandoffStateError):
        store.cancel("handoff-1")


@pytest.mark.parametrize(
    "profile,session_id",
    [("Uppercase", "session-1"), ("../escape", "session-1"), (None, ""), (None, "../session")],
)
def test_profile_handoff_identity_rejects_invalid_profile_and_session_identifiers(profile, session_id):
    with pytest.raises(ValueError):
        ProfileSessionIdentity(profile, session_id)


def test_profile_handoff_workflow_title_survives_source_tombstone(tmp_path):
    store = ProfileHandoffStore(tmp_path)
    store.prepare(_receipt())

    store.record_tombstone(ProfileSessionIdentity(None, "source-1"), "Deleted source title")

    workflow = store.list_workflows()[0]
    assert workflow["workflow_id"] == "workflow-1"
    assert workflow["title"] == "Compliance review"
    assert workflow["source_tombstone_title"] == "Deleted source title"


def test_profile_handoff_tombstone_is_durably_idempotent_under_concurrency(
    tmp_path,
    monkeypatch,
):
    import oria_core_profile_handoff

    store = ProfileHandoffStore(tmp_path)
    store.prepare(_receipt())
    identity = ProfileSessionIdentity(None, "source-1")
    barrier = threading.Barrier(2)
    clock_lock = threading.Lock()
    clock_values = iter((111.0, 222.0))

    def fake_time():
        with clock_lock:
            return next(clock_values)

    monkeypatch.setattr(oria_core_profile_handoff.time, "time", fake_time)

    def record(title):
        barrier.wait(timeout=5)
        return store.record_tombstone(identity, title)

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(record, ("First title", "Second title")))

    assert results[0] == results[1]
    assert results[0]["recorded_at"] == 111.0
    with sqlite3.connect(store.db_path) as conn:
        conn.row_factory = sqlite3.Row
        rows = conn.execute(
            "SELECT profile, stored_session_id, title, recorded_at "
            "FROM profile_handoff_tombstones"
        ).fetchall()
        workflow = conn.execute(
            "SELECT source_tombstone_title, updated_at "
            "FROM profile_handoff_workflows WHERE workflow_id = 'workflow-1'"
        ).fetchone()
    assert [dict(row) for row in rows] == [results[0]]
    assert workflow["source_tombstone_title"] == results[0]["title"]
    assert workflow["updated_at"] == results[0]["recorded_at"]


def test_profile_handoff_default_and_named_sources_do_not_collide_on_raw_session_id(tmp_path):
    store = ProfileHandoffStore(tmp_path)
    store.prepare(_receipt(handoff_id="default", workflow_id="default-workflow"))
    store.prepare(
        _receipt(
            handoff_id="named",
            workflow_id="named-workflow",
            source={"profile": "compliance", "stored_session_id": "source-1"},
        )
    )

    workflows = {workflow["workflow_id"]: workflow for workflow in store.list_workflows()}
    assert workflows["default-workflow"]["source"] == {
        "profile": None,
        "stored_session_id": "source-1",
    }
    assert workflows["named-workflow"]["source"] == {
        "profile": "compliance",
        "stored_session_id": "source-1",
    }


def test_profile_handoff_prepare_allocates_workflow_ordinals_atomically(tmp_path):
    store = ProfileHandoffStore(tmp_path)
    barrier = threading.Barrier(2)

    def prepare(handoff_id):
        barrier.wait()
        return store.prepare(_receipt(handoff_id=handoff_id))

    with ThreadPoolExecutor(max_workers=2) as executor:
        first_future = executor.submit(prepare, "handoff-a")
        second_future = executor.submit(prepare, "handoff-b")
        prepared = [first_future.result(), second_future.result()]

    assert sorted(receipt["handoff_ordinal"] for receipt in prepared) == [1, 2]
    retried = store.prepare(
        _receipt(handoff_id=prepared[0]["handoff_id"])
    )
    assert retried["handoff_ordinal"] == prepared[0]["handoff_ordinal"]

    store.cancel(prepared[1]["handoff_id"])
    later = store.prepare(_receipt(handoff_id="handoff-c"))
    assert later["handoff_ordinal"] == 3


def test_profile_handoff_migrates_legacy_receipts_to_chronological_ordinals(
    tmp_path,
):
    store = ProfileHandoffStore(tmp_path)
    store.prepare(_receipt(handoff_id="legacy-a"))
    store.prepare(_receipt(handoff_id="legacy-b"))
    with sqlite3.connect(store.db_path) as conn:
        conn.executescript(
            """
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

    reopened = ProfileHandoffStore(tmp_path)

    assert reopened.get("legacy-a")["handoff_ordinal"] == 1
    assert reopened.get("legacy-b")["handoff_ordinal"] == 2


def test_catalog_heads_and_receipts_share_a_snapshot(tmp_path, monkeypatch):
    store = ProfileHandoffStore(tmp_path)
    store.prepare(_receipt())
    writer = ProfileHandoffStore(tmp_path)
    read_heads = store._list_workflows

    def commit_during_read(conn):
        writer.commit("handoff-1", ProfileSessionIdentity("compliance", "target-1"))
        return read_heads(conn)

    with monkeypatch.context() as patch:
        patch.setattr(store, "_list_workflows", commit_during_read)
        catalog = store.catalog_snapshot()
    assert catalog["workflows"][0]["status"] == "prepared"
    assert catalog["handoffs"][0]["status"] == "prepared"
    assert catalog["tombstones"] == []

    updated = store.catalog_snapshot()
    assert updated["workflows"][0]["status"] == "committed"
    assert updated["handoffs"][0]["status"] == "committed"


def test_handoff_writes_refuse_replaced_gateway_epoch(tmp_path):
    from contextlib import closing

    from oria_core_state import SessionDB
    from oria_core_state_runtime import RuntimeStoreError, begin_runtime_epoch

    with closing(SessionDB(tmp_path / "state.db")) as db:
        db.create_session("seed", source="desktop")
        previous = begin_runtime_epoch(db, instance_id="previous")
        current = begin_runtime_epoch(db, instance_id="current")
        metadata = {
            "handoff_workflow_id": None,
            "handoff_id": None,
            "handoff_from_profile": None,
            "handoff_from_session_id": None,
            "handoff_ordinal": None,
            "handoff_context_json": None,
        }
        updated = {**metadata, "handoff_workflow_id": "workflow-1", "handoff_id": "handoff-1"}
        with pytest.raises(RuntimeStoreError, match="stale_epoch"):
            db.repair_profile_handoff_metadata(
                "seed", expected=metadata, authoritative=updated, epoch=previous,
            )
        with pytest.raises(RuntimeStoreError, match="stale_epoch"):
            db.discard_profile_handoff_seed(
                "seed", handoff_id="handoff-1", seed_message_limit=2, epoch=previous,
            )
        assert db.get_session("seed")["handoff_workflow_id"] is None
        repaired = db.repair_profile_handoff_metadata(
            "seed", expected=metadata, authoritative=updated, epoch=current,
        )
        assert repaired["handoff_workflow_id"] == "workflow-1"
        assert db.discard_profile_handoff_seed(
            "seed", handoff_id="handoff-1", seed_message_limit=2, epoch=current,
        )
        assert db.get_session("seed") is None


def test_pending_rollback_cannot_be_overwritten_by_recovery_or_commit(tmp_path):
    store = ProfileHandoffStore(tmp_path)
    competitor = ProfileHandoffStore(tmp_path)
    target = ProfileSessionIdentity("compliance", "target-1")
    store.prepare(_receipt())
    store.commit("handoff-1", target)
    pending = store.mark_post_commit_rollback_required("handoff-1")

    assert competitor.mark_recovery_required("handoff-1", "competing diagnosis") == pending
    with pytest.raises(HandoffStateError, match="rollback is pending"):
        competitor.commit("handoff-1", target)
    assert store.get("handoff-1") == pending

    store.reset_after_post_commit_rollback("handoff-1", target)
    assert competitor.commit("handoff-1", target)["status"] == "committed"


def test_complete_handoff_seed_is_fenced_and_preserves_conflicting_text(tmp_path):
    from contextlib import closing

    from oria_core_state import SessionDB
    from oria_core_state_runtime import RuntimeStoreError, begin_runtime_epoch

    seed = [{"role": "user", "content": "Reviewed context"},
            {"role": "assistant", "content": "Ready", "display_kind": "hidden"}]
    with closing(SessionDB(tmp_path / "state.db")) as db:
        prior = begin_runtime_epoch(db, instance_id="prior")
        epoch = begin_runtime_epoch(db, instance_id="current")
        for sid, initial in (("partial", "Reviewed context"), ("other", "New work")):
            db.create_session(sid, source="desktop", handoff_metadata={"handoff_id": sid})
            db.append_message(sid, "user", initial)
        with pytest.raises(RuntimeStoreError, match="stale_epoch"):
            db.complete_profile_handoff_seed("partial", handoff_id="partial", messages=seed, epoch=prior)
        with pytest.raises(RuntimeError, match="prefix changed"):
            db.complete_profile_handoff_seed("other", handoff_id="other", messages=seed, epoch=epoch)
        assert [m["content"] for m in db.get_messages("other")] == ["New work"]
        db.set_session_title("other", "Review")
        for _ in range(2):
            db.complete_profile_handoff_seed(
                "partial", handoff_id="partial", messages=seed, epoch=epoch, title="Review",
            )
        assert [m["content"] for m in db.get_messages("partial")] == ["Reviewed context", "Ready"]
        assert db.get_session_title("other") == "Review"
        assert db.get_session_title("partial") == "Review #2"

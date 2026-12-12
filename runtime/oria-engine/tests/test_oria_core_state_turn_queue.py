"""Durable Hermes-native turn queue storage tests."""

import sqlite3

import pytest

from oria_core_state import SCHEMA_SQL, SCHEMA_VERSION, SessionDB
from oria_core_state_turn_queue import (
    TurnQueueMutationRejected,
    TurnQueueRevisionConflict,
)


@pytest.fixture()
def db(tmp_path):
    database = SessionDB(db_path=tmp_path / "state.db")
    database.create_session("stored-1", source="cli")
    yield database
    database.close()


def test_default_snapshot_is_created_and_survives_reopen(db, tmp_path):
    snapshot = db.get_turn_queue_snapshot("stored-1")

    assert snapshot == {
        "stored_session_id": "stored-1",
        "state": "active",
        "revision": 0,
        "pause_reason": None,
        "items": [],
    }

    db.close()
    reopened = SessionDB(db_path=tmp_path / "state.db")
    try:
        assert reopened.get_turn_queue_snapshot("stored-1") == snapshot
    finally:
        reopened.close()


def test_schema_migration_adds_queue_without_rewriting_existing_rows(tmp_path):
    db_path = tmp_path / "pre-queue.db"
    legacy = sqlite3.connect(db_path)
    try:
        legacy.executescript(SCHEMA_SQL)
        legacy.execute("DROP INDEX IF EXISTS idx_turn_queue_active_position")
        legacy.execute("DROP INDEX IF EXISTS idx_turn_queue_session_turn")
        legacy.execute("DROP INDEX IF EXISTS idx_turn_queue_session_status_position")
        legacy.execute("DROP TABLE IF EXISTS session_turn_queue_idempotency_ledger")
        legacy.execute("DROP TABLE IF EXISTS session_turn_queue_items")
        legacy.execute("DROP TABLE IF EXISTS session_turn_queue_controllers")
        legacy.execute("INSERT INTO schema_version (version) VALUES (26)")
        legacy.execute(
            "INSERT INTO sessions (id, source, started_at) VALUES (?, ?, ?)",
            ("stored-1", "cli", 1.0),
        )
        legacy.execute(
            "INSERT INTO messages (session_id, role, content, timestamp) "
            "VALUES (?, ?, ?, ?)",
            ("stored-1", "user", "preserve this message", 2.0),
        )
        legacy.commit()
    finally:
        legacy.close()

    migrated = SessionDB(db_path=db_path)
    try:
        assert migrated.get_session("stored-1")["source"] == "cli"
        assert migrated.get_messages("stored-1")[0]["content"] == "preserve this message"
        assert migrated.get_turn_queue_snapshot("stored-1")["items"] == []
        assert migrated._conn.execute(
            "SELECT version FROM schema_version"
        ).fetchone()[0] == SCHEMA_VERSION
    finally:
        migrated.close()


def test_enqueue_is_idempotent_and_preserves_distinct_identical_text(db):
    first = db.enqueue_turn_queue_item(
        "stored-1", text="first", idempotency_key="request-1", expected_revision=0
    )
    same = db.enqueue_turn_queue_item(
        "stored-1", text="first", idempotency_key="request-1", expected_revision=0
    )
    second = db.enqueue_turn_queue_item(
        "stored-1", text="first", idempotency_key="request-2", expected_revision=1
    )

    assert same == first
    assert [item["text"] for item in second["items"]] == ["first", "first"]
    assert second["items"][0]["queue_item_id"] != second["items"][1]["queue_item_id"]
    assert [item["position"] for item in second["items"]] == [0, 1]
    assert second["revision"] == 2


def test_enqueue_rejects_mismatched_idempotent_replay(db):
    db.enqueue_turn_queue_item(
        "stored-1", text="first", idempotency_key="request-1", expected_revision=0
    )

    with pytest.raises(TurnQueueMutationRejected) as rejected:
        db.enqueue_turn_queue_item(
            "stored-1", text="changed", idempotency_key="request-1", expected_revision=1
        )

    assert rejected.value.snapshot["revision"] == 1


def test_idempotent_replay_after_edit_uses_original_request_fingerprint(db):
    created = db.enqueue_turn_queue_item(
        "stored-1", text="original", idempotency_key="request-1", expected_revision=0
    )
    item_id = created["items"][0]["queue_item_id"]
    edited = db.edit_turn_queue_item(
        "stored-1", item_id, text="edited", expected_revision=1
    )

    replay = db.enqueue_turn_queue_item(
        "stored-1", text="original", idempotency_key="request-1", expected_revision=2
    )

    assert replay == edited
    assert replay["items"][0]["queue_item_id"] == item_id
    assert replay["revision"] == 2
    with pytest.raises(TurnQueueMutationRejected):
        db.enqueue_turn_queue_item(
            "stored-1", text="different original", idempotency_key="request-1", expected_revision=2
        )


def test_idempotent_replay_after_remove_does_not_revive_item(db):
    created = db.enqueue_turn_queue_item(
        "stored-1", text="original", idempotency_key="request-1", expected_revision=0
    )
    item_id = created["items"][0]["queue_item_id"]
    removed = db.remove_turn_queue_item("stored-1", item_id, expected_revision=1)

    replay = db.enqueue_turn_queue_item(
        "stored-1", text="original", idempotency_key="request-1", expected_revision=2
    )

    assert replay == removed
    assert replay["items"] == []
    assert replay["revision"] == 2
    with pytest.raises(TurnQueueMutationRejected):
        db.enqueue_turn_queue_item(
            "stored-1", text="different original", idempotency_key="request-1", expected_revision=2
        )


def test_read_only_snapshot_reads_existing_controller_without_writing(db, tmp_path):
    expected = db.get_turn_queue_snapshot("stored-1")
    db.close()
    read_only = SessionDB(db_path=tmp_path / "state.db", read_only=True)
    try:
        assert read_only.get_turn_queue_snapshot("stored-1") == expected
    finally:
        read_only.close()


def test_read_only_snapshot_without_controller_returns_default_projection(db, tmp_path):
    db.close()
    read_only = SessionDB(db_path=tmp_path / "state.db", read_only=True)
    try:
        assert read_only.get_turn_queue_snapshot("stored-1") == {
            "stored_session_id": "stored-1",
            "state": "active",
            "revision": 0,
            "pause_reason": None,
            "items": [],
        }
    finally:
        read_only.close()


def test_edit_move_and_remove_use_cas_and_compact_positions(db):
    first = db.enqueue_turn_queue_item(
        "stored-1", text="first", idempotency_key="request-1", expected_revision=0
    )
    second = db.enqueue_turn_queue_item(
        "stored-1", text="second", idempotency_key="request-2", expected_revision=1
    )
    third = db.enqueue_turn_queue_item(
        "stored-1", text="third", idempotency_key="request-3", expected_revision=2
    )
    first_id = first["items"][0]["queue_item_id"]
    second_id = second["items"][1]["queue_item_id"]
    third_id = third["items"][2]["queue_item_id"]

    edited = db.edit_turn_queue_item(
        "stored-1", second_id, text="second edited", expected_revision=3
    )
    moved_up = db.move_turn_queue_item(
        "stored-1", third_id, position=0, expected_revision=4
    )
    moved_down = db.move_turn_queue_item(
        "stored-1", third_id, position=2, expected_revision=5
    )
    removed = db.remove_turn_queue_item("stored-1", second_id, expected_revision=6)

    assert [item["text"] for item in edited["items"]] == [
        "first",
        "second edited",
        "third",
    ]
    assert [item["queue_item_id"] for item in moved_up["items"]] == [
        third_id,
        first_id,
        second_id,
    ]
    assert [item["queue_item_id"] for item in moved_down["items"]] == [
        first_id,
        second_id,
        third_id,
    ]
    assert [item["position"] for item in removed["items"]] == [0, 1]
    assert [item["queue_item_id"] for item in removed["items"]] == [first_id, third_id]
    assert removed["revision"] == 7


def test_dispatching_item_is_immutable_and_conflicts_return_latest_snapshot(db):
    created = db.enqueue_turn_queue_item(
        "stored-1", text="first", idempotency_key="request-1", expected_revision=0
    )
    item_id = created["items"][0]["queue_item_id"]
    db._execute_write(
        lambda conn: conn.execute(
            "UPDATE session_turn_queue_items SET status = 'dispatching' "
            "WHERE queue_item_id = ?",
            (item_id,),
        )
    )

    with pytest.raises(TurnQueueMutationRejected) as rejected:
        db.edit_turn_queue_item(
            "stored-1", item_id, text="cannot edit", expected_revision=1
        )
    assert rejected.value.snapshot == db.get_turn_queue_snapshot("stored-1")

    with pytest.raises(TurnQueueRevisionConflict) as conflict:
        db.set_turn_queue_state(
            "stored-1",
            state="paused-by-stop",
            pause_reason="stopped",
            expected_revision=0,
        )
    assert conflict.value.snapshot == db.get_turn_queue_snapshot("stored-1")


def test_removing_queued_item_keeps_position_fence_with_dispatching_head(db):
    first = db.enqueue_turn_queue_item(
        "stored-1", text="first", idempotency_key="request-1", expected_revision=0
    )
    second = db.enqueue_turn_queue_item(
        "stored-1", text="second", idempotency_key="request-2", expected_revision=1
    )
    first_id = first["items"][0]["queue_item_id"]
    second_id = second["items"][1]["queue_item_id"]
    db._execute_write(
        lambda conn: conn.execute(
            "UPDATE session_turn_queue_items SET status = 'dispatching' "
            "WHERE queue_item_id = ?",
            (first_id,),
        )
    )

    snapshot = db.remove_turn_queue_item("stored-1", second_id, expected_revision=2)

    assert [item["queue_item_id"] for item in snapshot["items"]] == [first_id]


def test_set_turn_queue_state_increments_revision_and_keeps_items(db):
    queued = db.enqueue_turn_queue_item(
        "stored-1", text="first", idempotency_key="request-1", expected_revision=0
    )

    paused = db.set_turn_queue_state(
        "stored-1",
        state="paused-by-stop",
        pause_reason="user stopped current turn",
        expected_revision=queued["revision"],
    )

    assert paused["state"] == "paused-by-stop"
    assert paused["pause_reason"] == "user stopped current turn"
    assert [item["text"] for item in paused["items"]] == ["first"]
    assert paused["revision"] == 2


def test_pause_for_stop_is_storage_owned_idempotent_and_preserves_new_items(
    db,
):
    first = db.enqueue_turn_queue_item(
        "stored-1", text="first", idempotency_key="request-1", expected_revision=0
    )
    second_writer = SessionDB(db_path=db.db_path)
    try:
        second_writer.enqueue_turn_queue_item(
            "stored-1",
            text="concurrent",
            idempotency_key="request-concurrent",
            expected_revision=first["revision"],
        )
    finally:
        second_writer.close()

    paused = db.pause_turn_queue_for_stop("stored-1")
    repeated = db.pause_turn_queue_for_stop("stored-1")

    assert paused["state"] == "paused-by-stop"
    assert paused["pause_reason"] == "interrupted"
    assert [item["text"] for item in paused["items"]] == ["first", "concurrent"]
    assert repeated == paused


def test_interrupted_terminal_replay_is_idempotent_and_stays_paused(db):
    db.enqueue_turn_queue_item(
        "stored-1", text="running", idempotency_key="request-1", expected_revision=0
    )
    db.enqueue_turn_queue_item(
        "stored-1", text="must wait", idempotency_key="request-2", expected_revision=1
    )
    claim = db.claim_turn_queue_item("stored-1")
    db.mark_turn_queue_dispatch_started(
        claim["queue_item_id"], claim["dispatch_token"], claim["turn_id"]
    )

    paused = db.finish_turn_queue_dispatch(
        claim["queue_item_id"],
        claim["dispatch_token"],
        "interrupted",
        pause_state="paused-by-stop",
        pause_reason="interrupted",
    )
    repeated = db.finish_turn_queue_dispatch(
        claim["queue_item_id"],
        claim["dispatch_token"],
        "interrupted",
        pause_state="paused-by-stop",
        pause_reason="interrupted",
    )

    assert repeated == paused
    assert repeated["state"] == "paused-by-stop"
    assert [(item["text"], item["status"]) for item in repeated["items"]] == [
        ("must wait", "queued")
    ]


def test_claim_fences_a_stale_claimant_after_safe_requeue(db):
    queued = db.enqueue_turn_queue_item(
        "stored-1", text="first", idempotency_key="request-1", expected_revision=0
    )

    claim_a = db.claim_turn_queue_item("stored-1")
    requeued = db.reconcile_turn_queue_dispatch(
        claim_a["queue_item_id"], claim_a["dispatch_token"], "not-started"
    )
    claim_b = db.claim_turn_queue_item("stored-1")

    assert claim_a["turn_id"] != claim_b["turn_id"]
    assert claim_a["dispatch_token"] != claim_b["dispatch_token"]
    assert requeued["items"][0]["status"] == "queued"
    with pytest.raises(TurnQueueMutationRejected):
        db.finish_turn_queue_dispatch(
            claim_a["queue_item_id"], claim_a["dispatch_token"], "complete"
        )
    assert db.finish_turn_queue_dispatch(
        claim_b["queue_item_id"], claim_b["dispatch_token"], "complete"
    )["items"] == []
    assert queued["items"][0]["queue_item_id"] == claim_a["queue_item_id"]


def test_claim_allows_only_one_dispatching_item_per_session(db):
    db.enqueue_turn_queue_item(
        "stored-1", text="first", idempotency_key="request-1", expected_revision=0
    )
    db.enqueue_turn_queue_item(
        "stored-1", text="second", idempotency_key="request-2", expected_revision=1
    )

    first_claim = db.claim_turn_queue_item("stored-1")

    assert first_claim["text"] == "first"
    assert db.claim_turn_queue_item("stored-1") is None
    assert [item["status"] for item in first_claim["snapshot"]["items"]] == [
        "dispatching",
        "queued",
    ]


def test_claim_selected_item_sends_now_without_reordering_other_items(db):
    first = db.enqueue_turn_queue_item(
        "stored-1", text="first", idempotency_key="request-1", expected_revision=0
    )
    second = db.enqueue_turn_queue_item(
        "stored-1", text="second", idempotency_key="request-2", expected_revision=1
    )
    third = db.enqueue_turn_queue_item(
        "stored-1", text="third", idempotency_key="request-3", expected_revision=2
    )

    sent_now = db.claim_turn_queue_item(
        "stored-1", queue_item_id=second["items"][1]["queue_item_id"]
    )

    assert sent_now["text"] == "second"
    assert [item["text"] for item in sent_now["snapshot"]["items"]] == [
        "first",
        "second",
        "third",
    ]
    assert [item["queue_item_id"] for item in sent_now["snapshot"]["items"]] == [
        first["items"][0]["queue_item_id"],
        second["items"][1]["queue_item_id"],
        third["items"][2]["queue_item_id"],
    ]


def test_mark_started_requires_current_dispatch_token(db):
    db.enqueue_turn_queue_item(
        "stored-1", text="first", idempotency_key="request-1", expected_revision=0
    )
    claim = db.claim_turn_queue_item("stored-1")

    started = db.mark_turn_queue_dispatch_started(
        claim["queue_item_id"], claim["dispatch_token"], claim["turn_id"]
    )

    assert started["items"][0]["dispatch_phase"] == "started"
    with pytest.raises(TurnQueueMutationRejected):
        db.mark_turn_queue_dispatch_started(
            claim["queue_item_id"], "obsolete-token", claim["turn_id"]
        )


def test_reconcile_prepared_not_started_requeues_for_a_new_claim(db):
    db.enqueue_turn_queue_item(
        "stored-1", text="first", idempotency_key="request-1", expected_revision=0
    )
    prepared = db.claim_turn_queue_item("stored-1")

    requeued = db.reconcile_turn_queue_dispatch(
        prepared["queue_item_id"], prepared["dispatch_token"], "not-started"
    )
    future_claim = db.claim_turn_queue_item("stored-1")

    assert requeued["items"][0]["status"] == "queued"
    assert future_claim["dispatch_token"] != prepared["dispatch_token"]
    assert future_claim["turn_id"] != prepared["turn_id"]


def test_reconcile_prepared_not_started_is_idempotent_before_a_new_claim(db):
    db.enqueue_turn_queue_item(
        "stored-1", text="first", idempotency_key="request-1", expected_revision=0
    )
    prepared = db.claim_turn_queue_item("stored-1")

    requeued = db.reconcile_turn_queue_dispatch(
        prepared["queue_item_id"], prepared["dispatch_token"], "not-started"
    )
    repeated = db.reconcile_turn_queue_dispatch(
        prepared["queue_item_id"], prepared["dispatch_token"], "not-started"
    )

    assert repeated == requeued


def test_reconcile_rejects_stale_token_without_changing_a_new_claim(db):
    db.enqueue_turn_queue_item(
        "stored-1", text="first", idempotency_key="request-1", expected_revision=0
    )
    claim_a = db.claim_turn_queue_item("stored-1")
    db.reconcile_turn_queue_dispatch(
        claim_a["queue_item_id"], claim_a["dispatch_token"], "not-started"
    )
    claim_b = db.claim_turn_queue_item("stored-1")

    with pytest.raises(TurnQueueMutationRejected):
        db.reconcile_turn_queue_dispatch(
            claim_a["queue_item_id"], claim_a["dispatch_token"], "uncertain"
        )

    snapshot = db.get_turn_queue_snapshot("stored-1")
    assert snapshot["state"] == "active"
    assert snapshot["items"][0]["dispatch_token"] == claim_b["dispatch_token"]


def test_reconcile_started_existing_turn_consumes_item_idempotently(db):
    db.enqueue_turn_queue_item(
        "stored-1", text="first", idempotency_key="request-1", expected_revision=0
    )
    claim = db.claim_turn_queue_item("stored-1")
    db.mark_turn_queue_dispatch_started(
        claim["queue_item_id"], claim["dispatch_token"], claim["turn_id"]
    )

    consumed = db.reconcile_turn_queue_dispatch(
        claim["queue_item_id"], claim["dispatch_token"], "turn-exists"
    )
    repeated = db.reconcile_turn_queue_dispatch(
        claim["queue_item_id"], claim["dispatch_token"], "turn-exists"
    )

    assert consumed["items"] == []
    assert repeated == consumed
    row = db._conn.execute(
        "SELECT status, terminal_status FROM session_turn_queue_items WHERE queue_item_id = ?",
        (claim["queue_item_id"],),
    ).fetchone()
    assert dict(row) == {"status": "consumed", "terminal_status": "turn-exists"}


def test_reconcile_uncertain_dispatch_pauses_and_preserves_item_idempotently(db):
    db.enqueue_turn_queue_item(
        "stored-1", text="first", idempotency_key="request-1", expected_revision=0
    )
    claim = db.claim_turn_queue_item("stored-1")
    db.mark_turn_queue_dispatch_started(
        claim["queue_item_id"], claim["dispatch_token"], claim["turn_id"]
    )

    uncertain = db.reconcile_turn_queue_dispatch(
        claim["queue_item_id"], claim["dispatch_token"], "uncertain"
    )
    repeated = db.reconcile_turn_queue_dispatch(
        claim["queue_item_id"], claim["dispatch_token"], "uncertain"
    )

    assert uncertain["state"] == "paused-by-error"
    assert uncertain["pause_reason"] == "uncertain-dispatch"
    assert uncertain["items"][0]["status"] == "dispatching"
    assert repeated == uncertain
    with pytest.raises(TurnQueueMutationRejected):
        db.finish_turn_queue_dispatch(claim["queue_item_id"], "obsolete-token", "complete")


def test_prune_consumed_items_never_deletes_active_queue_items(db):
    db.enqueue_turn_queue_item(
        "stored-1", text="consumed", idempotency_key="request-1", expected_revision=0
    )
    db.enqueue_turn_queue_item(
        "stored-1", text="queued", idempotency_key="request-2", expected_revision=1
    )
    consumed_claim = db.claim_turn_queue_item("stored-1")
    db.finish_turn_queue_dispatch(
        consumed_claim["queue_item_id"], consumed_claim["dispatch_token"], "complete"
    )
    queued_item = db.get_turn_queue_snapshot("stored-1")["items"][0]
    db._execute_write(
        lambda conn: conn.execute(
            "UPDATE session_turn_queue_items SET updated_at = ? WHERE queue_item_id = ?",
            (1.0, consumed_claim["queue_item_id"]),
        )
    )
    db.create_session("stored-2", source="cli")
    db.enqueue_turn_queue_item(
        "stored-2", text="dispatching", idempotency_key="request-3", expected_revision=0
    )
    dispatching_claim = db.claim_turn_queue_item("stored-2")

    assert db.prune_consumed_turn_queue_items(older_than=2.0) == 1
    assert db.get_turn_queue_snapshot("stored-1")["items"] == [queued_item]
    assert db.get_turn_queue_snapshot("stored-2")["items"][0]["queue_item_id"] == (
        dispatching_claim["queue_item_id"]
    )


def test_queue_writes_reject_replaced_gateway_epoch(db):
    from oria_core_state_runtime import RuntimeStoreError, begin_runtime_epoch

    previous = begin_runtime_epoch(db, instance_id="previous")
    current = begin_runtime_epoch(db, instance_id="current")
    baseline = db.enqueue_turn_queue_item(
        "stored-1", text="original", idempotency_key="seed", expected_revision=0
    )
    item = baseline["items"][0]["queue_item_id"]
    revision = baseline["revision"]
    writes = [
        lambda epoch: db.edit_turn_queue_item("stored-1", item, text="edited",
                                               expected_revision=revision, epoch=epoch),
        lambda epoch: db.move_turn_queue_item("stored-1", item, position=0,
                                               expected_revision=revision, epoch=epoch),
        lambda epoch: db.remove_turn_queue_item("stored-1", item,
                                                 expected_revision=revision, epoch=epoch),
        lambda epoch: db.set_turn_queue_state("stored-1", state="paused-by-stop",
                                               pause_reason="user-paused",
                                               expected_revision=revision, epoch=epoch),
    ]
    for write in writes:
        with pytest.raises(RuntimeStoreError, match="stale_epoch"):
            write(previous)
        assert db.read_turn_queue_snapshot("stored-1") == baseline
    assert writes[0](current)["items"][0]["text"] == "edited"


@pytest.mark.parametrize(("outcome", "state"), [
    ("completed", "active"), ("failed", "paused-by-error"), ("interrupted", "paused-by-stop"),
])
def test_native_queue_reservation_and_admission_share_a_transaction(db, outcome, state):
    from oria_core_state_runtime import (
        admit_session_input,
        begin_runtime_epoch,
        claim_session_input,
        list_session_admissions,
        settle_session_input,
    )

    epoch = begin_runtime_epoch(db, instance_id="canonical")
    baseline = db.enqueue_turn_queue_item(
        "stored-1", text="pending", idempotency_key="seed", expected_revision=0
    )
    queue_id = baseline["items"][0]["queue_item_id"]
    request_id = "desktop-queue:" + queue_id

    def reserve(conn):
        db.reserve_native_turn_queue_item(
            conn, "stored-1", queue_item_id=queue_id, text="pending", request_id=request_id,
            expected_revision=baseline["revision"],
        )

    def fail_after_reserve(conn):
        reserve(conn)
        raise RuntimeError("interrupted before admission")

    def admit(guard, key=request_id):
        return admit_session_input(
            db, epoch=epoch, principal_id="owner", session_id="stored-1", request_id=key,
            payload={"text": "pending"}, _authorize_write=guard,
        )

    with pytest.raises(RuntimeError, match="interrupted before admission"):
        admit(fail_after_reserve)
    assert db.read_turn_queue_snapshot("stored-1") == baseline
    assert list_session_admissions(db, session_id="stored-1") == []

    accepted = admit(reserve)
    assert admit(fail_after_reserve) == accepted
    item = db.read_turn_queue_snapshot("stored-1")["items"][0]
    assert item["status"] == "dispatching"
    assert item["turn_id"] == accepted["request_id"] == request_id
    assert len(list_session_admissions(db, session_id="stored-1")) == 1
    claimed = claim_session_input(db, epoch=epoch, session_id="stored-1")
    settle_session_input(db, epoch=epoch, admission_id=accepted["admission_id"],
                         generation=claimed["generation"], outcome=outcome)
    settled_queue = db.read_turn_queue_snapshot("stored-1")
    assert settled_queue["items"] == []
    assert settled_queue["state"] == state
    assert settled_queue["revision"] == baseline["revision"] + 2

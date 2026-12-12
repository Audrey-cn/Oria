"""Durable, Hermes-owned text turn queue persistence.

This module owns queue state, dispatch fencing, and transactional recovery.
"""

from __future__ import annotations

import sqlite3
import time
import uuid
from typing import Any, Dict, Optional


_QUEUE_STATES = {"active", "paused-by-stop", "paused-by-error"}
_MUTABLE_ITEM_STATUS = "queued"
NATIVE_QUEUE_REQUEST_PREFIX = "desktop-queue:"
_TERMINAL_DISPATCH_STATUSES = {"complete", "interrupted", "error"}
_RECONCILIATION_VERDICTS = {"turn-exists", "not-started", "uncertain"}


class TurnQueueRevisionConflict(Exception):
    """A queue mutation raced another writer; refresh from ``snapshot``."""

    def __init__(self, snapshot: Dict[str, Any]):
        self.snapshot = snapshot
        super().__init__("turn queue revision conflict")


class TurnQueueMutationRejected(Exception):
    """A queue mutation is invalid; ``snapshot`` is safe projection state."""

    def __init__(self, message: str, snapshot: Dict[str, Any]):
        self.snapshot = snapshot
        super().__init__(message)


class SessionTurnQueueMixin:
    """SessionDB mixin implementing durable queue snapshots and CAS writes."""

    @staticmethod
    def _turn_queue_item(row: sqlite3.Row) -> Dict[str, Any]:
        return dict(row)

    @staticmethod
    def _default_turn_queue_snapshot(stored_session_id: str) -> Dict[str, Any]:
        return {
            "stored_session_id": stored_session_id,
            "state": "active",
            "revision": 0,
            "pause_reason": None,
            "items": [],
        }

    def _turn_queue_snapshot(
        self, conn: sqlite3.Connection, stored_session_id: str
    ) -> Dict[str, Any]:
        controller = conn.execute(
            "SELECT state, revision, pause_reason FROM session_turn_queue_controllers "
            "WHERE session_id = ?",
            (stored_session_id,),
        ).fetchone()
        if controller is None:
            raise RuntimeError("turn queue controller was not initialized")
        rows = conn.execute(
            "SELECT queue_item_id, position, text, status, idempotency_key, "
            "dispatch_token, turn_id, dispatch_phase, terminal_status, created_at, updated_at "
            "FROM session_turn_queue_items "
            "WHERE session_id = ? AND status IN ('queued', 'dispatching') "
            "ORDER BY position ASC, created_at ASC, queue_item_id ASC",
            (stored_session_id,),
        ).fetchall()
        return {
            "stored_session_id": stored_session_id,
            "state": controller["state"],
            "revision": controller["revision"],
            "pause_reason": controller["pause_reason"],
            "items": [self._turn_queue_item(row) for row in rows],
        }

    @staticmethod
    def _require_session(conn: sqlite3.Connection, stored_session_id: str) -> None:
        if conn.execute(
            "SELECT 1 FROM sessions WHERE id = ?", (stored_session_id,)
        ).fetchone() is None:
            raise ValueError(f"unknown stored session '{stored_session_id}'")

    def _ensure_turn_queue_controller(
        self, conn: sqlite3.Connection, stored_session_id: str
    ) -> None:
        self._require_session(conn, stored_session_id)
        conn.execute(
            "INSERT INTO session_turn_queue_controllers "
            "(session_id, state, revision, pause_reason, updated_at) "
            "VALUES (?, 'active', 0, NULL, ?) "
            "ON CONFLICT(session_id) DO NOTHING",
            (stored_session_id, time.time()),
        )
        # v27 stored idempotency only on mutable queue rows. Backfill the
        # v28 ledger before any new mutation so an upgraded store preserves
        # its existing retry contract; newly removed historical rows cannot
        # be reconstructed and correctly remain outside this additive repair.
        conn.execute(
            "INSERT INTO session_turn_queue_idempotency_ledger "
            "(session_id, idempotency_key, original_text, queue_item_id, created_at) "
            "SELECT session_id, idempotency_key, text, queue_item_id, created_at "
            "FROM session_turn_queue_items WHERE session_id = ? "
            "ON CONFLICT(session_id, idempotency_key) DO NOTHING",
            (stored_session_id,),
        )

    def _turn_queue_snapshot_for_mutation(
        self, conn: sqlite3.Connection, stored_session_id: str
    ) -> Dict[str, Any]:
        self._ensure_turn_queue_controller(conn, stored_session_id)
        return self._turn_queue_snapshot(conn, stored_session_id)

    @staticmethod
    def _ensure_expected_revision(
        expected_revision: int, snapshot: Dict[str, Any]
    ) -> None:
        if not isinstance(expected_revision, int) or isinstance(expected_revision, bool):
            raise TurnQueueMutationRejected("expected revision must be an integer", snapshot)
        if expected_revision != snapshot["revision"]:
            raise TurnQueueRevisionConflict(snapshot)

    @staticmethod
    def _increment_revision(
        conn: sqlite3.Connection, stored_session_id: str
    ) -> None:
        conn.execute(
            "UPDATE session_turn_queue_controllers "
            "SET revision = revision + 1, updated_at = ? WHERE session_id = ?",
            (time.time(), stored_session_id),
        )

    @staticmethod
    def _compact_queued_positions(
        conn: sqlite3.Connection, stored_session_id: str
    ) -> None:
        dispatching = conn.execute(
            "SELECT COALESCE(MAX(position), -1) AS last_position "
            "FROM session_turn_queue_items "
            "WHERE session_id = ? AND status = 'dispatching'",
            (stored_session_id,),
        ).fetchone()
        rows = conn.execute(
            "SELECT queue_item_id FROM session_turn_queue_items "
            "WHERE session_id = ? AND status = 'queued' "
            "ORDER BY position ASC, created_at ASC, queue_item_id ASC",
            (stored_session_id,),
        ).fetchall()
        # Move through a disjoint temporary range before assigning compact
        # positions so SQLite's active-position uniqueness fence never sees a
        # transient swap collision.
        for offset, row in enumerate(rows):
            conn.execute(
                "UPDATE session_turn_queue_items SET position = ? WHERE queue_item_id = ?",
                (1_000_000 + offset, row["queue_item_id"]),
            )
        for position, row in enumerate(rows):
            conn.execute(
                "UPDATE session_turn_queue_items SET position = ?, updated_at = ? "
                "WHERE queue_item_id = ?",
                (
                    int(dispatching["last_position"]) + 1 + position,
                    time.time(),
                    row["queue_item_id"],
                ),
            )

    def read_turn_queue_snapshot(self, stored_session_id: str) -> Dict[str, Any]:
        """Read one exact durable owner without creating controller state."""

        with self._read_ctx() as conn:
            self._require_session(conn, stored_session_id)
            controller = conn.execute(
                "SELECT 1 FROM session_turn_queue_controllers WHERE session_id = ?",
                (stored_session_id,),
            ).fetchone()
            if controller is None:
                return self._default_turn_queue_snapshot(stored_session_id)
            return self._turn_queue_snapshot(conn, stored_session_id)

    def get_turn_queue_snapshot(self, stored_session_id: str) -> Dict[str, Any]:
        """Return the authoritative queue snapshot, creating it only when writable."""

        if self.read_only:
            return self.read_turn_queue_snapshot(stored_session_id)

        def _do(conn: sqlite3.Connection) -> Dict[str, Any]:
            return self._turn_queue_snapshot_for_mutation(conn, stored_session_id)

        return self._execute_write(_do)

    def enqueue_turn_queue_item(
        self,
        stored_session_id: str,
        *,
        text: str,
        idempotency_key: str,
        expected_revision: int,
        epoch: int | None = None,
        oria_context: str | None = None,
    ) -> Dict[str, Any]:
        """Persist only a desktop surface selection. Its private context is resolved at claim."""
        if oria_context not in (None, "workbench", "engineering"):
            raise ValueError("invalid queue context")

        def _do(conn: sqlite3.Connection) -> Dict[str, Any]:
            if epoch is not None:
                from oria_core_state_runtime import _epoch
                _epoch(conn, epoch)
            snapshot = self._turn_queue_snapshot_for_mutation(conn, stored_session_id)
            existing = conn.execute(
                "SELECT original_text FROM session_turn_queue_idempotency_ledger "
                "WHERE session_id = ? AND idempotency_key = ?",
                (stored_session_id, idempotency_key),
            ).fetchone()
            if existing is not None:
                if existing["original_text"] != text:
                    raise TurnQueueMutationRejected(
                        "idempotency key was already used for different text", snapshot
                    )
                return snapshot
            self._ensure_expected_revision(expected_revision, snapshot)
            if not isinstance(text, str) or not text:
                raise TurnQueueMutationRejected("queue item text must be non-empty", snapshot)
            if not isinstance(idempotency_key, str) or not idempotency_key:
                raise TurnQueueMutationRejected("idempotency key must be non-empty", snapshot)
            position_row = conn.execute(
                "SELECT COALESCE(MAX(position), -1) AS last_position "
                "FROM session_turn_queue_items "
                "WHERE session_id = ? AND status IN ('queued', 'dispatching')",
                (stored_session_id,),
            ).fetchone()
            now = time.time()
            queue_item_id = uuid.uuid4().hex
            conn.execute(
                "INSERT INTO session_turn_queue_items "
                "(queue_item_id, session_id, position, text, status, idempotency_key, oria_context, "
                "created_at, updated_at) VALUES (?, ?, ?, ?, 'queued', ?, ?, ?, ?)",
                (
                    queue_item_id,
                    stored_session_id,
                    int(position_row["last_position"]) + 1,
                    text,
                    idempotency_key,
                    oria_context,
                    now,
                    now,
                ),
            )
            conn.execute(
                "INSERT INTO session_turn_queue_idempotency_ledger "
                "(session_id, idempotency_key, original_text, queue_item_id, created_at) "
                "VALUES (?, ?, ?, ?, ?)",
                (stored_session_id, idempotency_key, text, queue_item_id, now),
            )
            self._increment_revision(conn, stored_session_id)
            return self._turn_queue_snapshot(conn, stored_session_id)

        return self._execute_write(_do)

    def _mutable_queue_item(
        self,
        conn: sqlite3.Connection,
        stored_session_id: str,
        queue_item_id: str,
        snapshot: Dict[str, Any],
    ) -> sqlite3.Row:
        row = conn.execute(
            "SELECT queue_item_id, status, text FROM session_turn_queue_items "
            "WHERE session_id = ? AND queue_item_id = ?",
            (stored_session_id, queue_item_id),
        ).fetchone()
        if row is None:
            raise TurnQueueMutationRejected("queue item does not exist", snapshot)
        if row["status"] != _MUTABLE_ITEM_STATUS:
            raise TurnQueueMutationRejected("queue item is immutable", snapshot)
        return row

    def edit_turn_queue_item(
        self, stored_session_id: str, queue_item_id: str, *, text: str, expected_revision: int, epoch: int | None = None
    ) -> Dict[str, Any]:
        def _do(conn: sqlite3.Connection) -> Dict[str, Any]:
            if epoch is not None:
                from oria_core_state_runtime import _epoch
                _epoch(conn, epoch)
            snapshot = self._turn_queue_snapshot_for_mutation(conn, stored_session_id)
            self._ensure_expected_revision(expected_revision, snapshot)
            self._mutable_queue_item(conn, stored_session_id, queue_item_id, snapshot)
            if not isinstance(text, str) or not text:
                raise TurnQueueMutationRejected("queue item text must be non-empty", snapshot)
            conn.execute(
                "UPDATE session_turn_queue_items SET text = ?, updated_at = ? "
                "WHERE queue_item_id = ?",
                (text, time.time(), queue_item_id),
            )
            self._increment_revision(conn, stored_session_id)
            return self._turn_queue_snapshot(conn, stored_session_id)

        return self._execute_write(_do)

    def move_turn_queue_item(
        self, stored_session_id: str, queue_item_id: str, *, position: int, expected_revision: int, epoch: int | None = None
    ) -> Dict[str, Any]:
        def _do(conn: sqlite3.Connection) -> Dict[str, Any]:
            if epoch is not None:
                from oria_core_state_runtime import _epoch
                _epoch(conn, epoch)
            snapshot = self._turn_queue_snapshot_for_mutation(conn, stored_session_id)
            self._ensure_expected_revision(expected_revision, snapshot)
            self._mutable_queue_item(conn, stored_session_id, queue_item_id, snapshot)
            if not isinstance(position, int) or isinstance(position, bool):
                raise TurnQueueMutationRejected("position must be an integer", snapshot)
            queued = [item for item in snapshot["items"] if item["status"] == "queued"]
            queue_item_ids = [item["queue_item_id"] for item in queued]
            queue_item_ids.remove(queue_item_id)
            target = max(0, min(position, len(queue_item_ids)))
            queue_item_ids.insert(target, queue_item_id)
            for offset, item_id in enumerate(queue_item_ids):
                conn.execute(
                    "UPDATE session_turn_queue_items SET position = ? WHERE queue_item_id = ?",
                    (1_000_000 + offset, item_id),
                )
            self._compact_queued_positions(conn, stored_session_id)
            self._increment_revision(conn, stored_session_id)
            return self._turn_queue_snapshot(conn, stored_session_id)

        return self._execute_write(_do)

    def remove_turn_queue_item(
        self, stored_session_id: str, queue_item_id: str, *, expected_revision: int, epoch: int | None = None
    ) -> Dict[str, Any]:
        def _do(conn: sqlite3.Connection) -> Dict[str, Any]:
            if epoch is not None:
                from oria_core_state_runtime import _epoch
                _epoch(conn, epoch)
            snapshot = self._turn_queue_snapshot_for_mutation(conn, stored_session_id)
            self._ensure_expected_revision(expected_revision, snapshot)
            self._mutable_queue_item(conn, stored_session_id, queue_item_id, snapshot)
            conn.execute(
                "DELETE FROM session_turn_queue_items WHERE queue_item_id = ?",
                (queue_item_id,),
            )
            self._compact_queued_positions(conn, stored_session_id)
            self._increment_revision(conn, stored_session_id)
            return self._turn_queue_snapshot(conn, stored_session_id)

        return self._execute_write(_do)

    def set_turn_queue_state(
        self,
        stored_session_id: str,
        *,
        state: str,
        pause_reason: Optional[str],
        expected_revision: int,
        epoch: int | None = None,
    ) -> Dict[str, Any]:
        def _do(conn: sqlite3.Connection) -> Dict[str, Any]:
            if epoch is not None:
                from oria_core_state_runtime import _epoch
                _epoch(conn, epoch)
            snapshot = self._turn_queue_snapshot_for_mutation(conn, stored_session_id)
            self._ensure_expected_revision(expected_revision, snapshot)
            if state not in _QUEUE_STATES:
                raise TurnQueueMutationRejected("invalid queue state", snapshot)
            if state == "active":
                pause_reason_value = None
            elif not isinstance(pause_reason, str) or not pause_reason:
                raise TurnQueueMutationRejected("paused queue requires a reason", snapshot)
            else:
                pause_reason_value = pause_reason
            conn.execute(
                "UPDATE session_turn_queue_controllers "
                "SET state = ?, pause_reason = ?, updated_at = ? WHERE session_id = ?",
                (state, pause_reason_value, time.time(), stored_session_id),
            )
            self._increment_revision(conn, stored_session_id)
            return self._turn_queue_snapshot(conn, stored_session_id)

        return self._execute_write(_do)

    def pause_active_turn_queue(
        self,
        stored_session_id: str,
        *,
        state: str,
        pause_reason: str,
    ) -> Optional[Dict[str, Any]]:
        """Atomically pause an active controller that still owns runnable work."""

        def _do(conn: sqlite3.Connection) -> Optional[Dict[str, Any]]:
            snapshot = self._turn_queue_snapshot_for_mutation(conn, stored_session_id)
            if state not in {"paused-by-stop", "paused-by-error"}:
                raise TurnQueueMutationRejected("invalid paused queue state", snapshot)
            if not isinstance(pause_reason, str) or not pause_reason:
                raise TurnQueueMutationRejected("paused queue requires a reason", snapshot)
            if snapshot["state"] != "active" or not snapshot["items"]:
                return None
            conn.execute(
                "UPDATE session_turn_queue_controllers "
                "SET state = ?, pause_reason = ?, updated_at = ? WHERE session_id = ?",
                (state, pause_reason, time.time(), stored_session_id),
            )
            self._increment_revision(conn, stored_session_id)
            return self._turn_queue_snapshot(conn, stored_session_id)

        return self._execute_write(_do)

    def pause_turn_queue_for_stop(
        self, stored_session_id: str, *, epoch: int | None = None
    ) -> Dict[str, Any]:
        """Idempotently persist an accepted Stop without caller-side CAS."""

        def _do(conn: sqlite3.Connection) -> Dict[str, Any]:
            if epoch is not None:
                from oria_core_state_runtime import _epoch
                _epoch(conn, epoch)
            snapshot = self._turn_queue_snapshot_for_mutation(conn, stored_session_id)
            if (
                snapshot["state"] == "paused-by-stop"
                and snapshot["pause_reason"] == "interrupted"
            ):
                return snapshot
            conn.execute(
                "UPDATE session_turn_queue_controllers "
                "SET state = 'paused-by-stop', pause_reason = 'interrupted', updated_at = ? "
                "WHERE session_id = ?",
                (time.time(), stored_session_id),
            )
            self._increment_revision(conn, stored_session_id)
            return self._turn_queue_snapshot(conn, stored_session_id)

        return self._execute_write(_do)

    def _dispatching_queue_item(
        self,
        conn: sqlite3.Connection, queue_item_id: str, dispatch_token: str
    ) -> sqlite3.Row:
        row = conn.execute(
            "SELECT queue_item_id, session_id, text, status, dispatch_token, turn_id, "
            "dispatch_phase, terminal_status FROM session_turn_queue_items "
            "WHERE queue_item_id = ?",
            (queue_item_id,),
        ).fetchone()
        if row is None:
            raise TurnQueueMutationRejected(
                "queue item does not exist", {"items": []}
            )
        snapshot = self._turn_queue_snapshot_for_mutation(conn, row["session_id"])
        if row["dispatch_token"] != dispatch_token:
            raise TurnQueueMutationRejected("stale dispatch token", snapshot)
        return row

    def reserve_native_turn_queue_item(
        self,
        conn: sqlite3.Connection,
        stored_session_id: str,
        *,
        queue_item_id: str,
        text: str,
        request_id: str,
        expected_revision: int,
        active_only: bool = False,
    ) -> None:
        """Fence the selected queue item inside the native admission transaction."""
        snapshot = self._turn_queue_snapshot_for_mutation(conn, stored_session_id)
        self._ensure_expected_revision(expected_revision, snapshot)
        if active_only and snapshot["state"] != "active":
            raise TurnQueueMutationRejected("queue is paused", snapshot)
        item = self._mutable_queue_item(conn, stored_session_id, queue_item_id, snapshot)
        if item["text"] != text:
            raise TurnQueueMutationRejected("queue item text changed", snapshot)
        if conn.execute(
            "SELECT 1 FROM session_turn_queue_items WHERE session_id = ? AND status = 'dispatching' "
            "UNION ALL SELECT 1 FROM session_admissions WHERE target_session_id = ? "
            "AND status IN ('queued','started','unknown') LIMIT 1",
            (stored_session_id, stored_session_id),
        ).fetchone():
            raise TurnQueueMutationRejected("session is not idle", snapshot)
        conn.execute(
            "UPDATE session_turn_queue_items SET status = 'dispatching', dispatch_token = ?, "
            "turn_id = ?, dispatch_phase = 'started', terminal_status = NULL, updated_at = ? "
            "WHERE queue_item_id = ?",
            (request_id, request_id, time.time(), queue_item_id),
        )
        self._increment_revision(conn, stored_session_id)

    def settle_native_turn_queue_admission(self, conn, admission, outcome):
        """Retire the queue item linked to a native admission in its settlement transaction."""
        request_id = admission["request_id"]
        if not request_id.startswith(NATIVE_QUEUE_REQUEST_PREFIX):
            return
        session_id = admission["target_session_id"]
        terminal = {"completed": "complete", "interrupted": "interrupted",
                    "cancelled": "interrupted"}.get(outcome, "error")
        updated = conn.execute(
            "UPDATE session_turn_queue_items SET status = 'consumed', terminal_status = ?, updated_at = ? "
            "WHERE session_id = ? AND queue_item_id = ? AND status = 'dispatching' AND dispatch_token = ?",
            (terminal, time.time(), session_id, request_id[len(NATIVE_QUEUE_REQUEST_PREFIX):], request_id),
        )
        if updated.rowcount:
            if outcome in {"failed", "rejected", "interrupted"}:
                pause = "paused-by-stop" if outcome == "interrupted" else "paused-by-error"
                conn.execute(
                    "UPDATE session_turn_queue_controllers SET state = ?, pause_reason = ?, updated_at = ? "
                    "WHERE session_id = ? AND state = 'active'",
                    (pause, "turn-" + outcome, time.time(), session_id),
                )
            self._compact_queued_positions(conn, session_id)
            self._increment_revision(conn, session_id)

    def _claim_turn_queue_item(
        self,
        stored_session_id: str,
        *,
        queue_item_id: Optional[str] = None,
        expected_revision: Optional[int] = None,
        active_only: bool,
    ) -> Optional[Dict[str, Any]]:
        """Atomically fence one queued item for a single durable turn creation."""

        def _do(conn: sqlite3.Connection) -> Optional[Dict[str, Any]]:
            snapshot = self._turn_queue_snapshot_for_mutation(conn, stored_session_id)
            if expected_revision is not None:
                self._ensure_expected_revision(expected_revision, snapshot)
            if active_only and snapshot["state"] != "active":
                return None
            existing = conn.execute(
                "SELECT 1 FROM session_turn_queue_items "
                "WHERE session_id = ? AND status = 'dispatching' LIMIT 1",
                (stored_session_id,),
            ).fetchone()
            if existing is not None:
                return None
            if queue_item_id is None:
                item = conn.execute(
                    "SELECT queue_item_id, text FROM session_turn_queue_items "
                    "WHERE session_id = ? AND status = 'queued' "
                    "ORDER BY position ASC, created_at ASC, queue_item_id ASC LIMIT 1",
                    (stored_session_id,),
                ).fetchone()
            else:
                item = conn.execute(
                    "SELECT queue_item_id, text FROM session_turn_queue_items "
                    "WHERE session_id = ? AND queue_item_id = ? AND status = 'queued'",
                    (stored_session_id, queue_item_id),
                ).fetchone()
            if item is None:
                if queue_item_id is not None:
                    raise TurnQueueMutationRejected("queue item is not claimable", snapshot)
                return None

            dispatch_token = uuid.uuid4().hex
            turn_id = uuid.uuid4().hex
            conn.execute(
                "UPDATE session_turn_queue_items SET status = 'dispatching', "
                "dispatch_token = ?, turn_id = ?, dispatch_phase = 'prepared', "
                "terminal_status = NULL, updated_at = ? WHERE queue_item_id = ?",
                (dispatch_token, turn_id, time.time(), item["queue_item_id"]),
            )
            self._increment_revision(conn, stored_session_id)
            claimed_snapshot = self._turn_queue_snapshot(conn, stored_session_id)
            return {
                "queue_item_id": item["queue_item_id"],
                "text": item["text"],
                "dispatch_token": dispatch_token,
                "turn_id": turn_id,
                "snapshot": claimed_snapshot,
            }

        return self._execute_write(_do)

    def claim_turn_queue_item(
        self,
        stored_session_id: str,
        *,
        queue_item_id: Optional[str] = None,
        expected_revision: Optional[int] = None,
    ) -> Optional[Dict[str, Any]]:
        """Claim an explicitly selected item, including while paused (send-now)."""

        return self._claim_turn_queue_item(
            stored_session_id,
            queue_item_id=queue_item_id,
            expected_revision=expected_revision,
            active_only=False,
        )

    def claim_active_turn_queue_item(
        self, stored_session_id: str
    ) -> Optional[Dict[str, Any]]:
        """Claim the queue head only while its controller is active."""

        return self._claim_turn_queue_item(
            stored_session_id,
            active_only=True,
        )

    def mark_turn_queue_dispatch_started(
        self, queue_item_id: str, dispatch_token: str, turn_id: str
    ) -> Dict[str, Any]:
        """Durably record that the fenced prompt submission is about to run."""

        def _do(conn: sqlite3.Connection) -> Dict[str, Any]:
            row = self._dispatching_queue_item(conn, queue_item_id, dispatch_token)
            snapshot = self._turn_queue_snapshot_for_mutation(conn, row["session_id"])
            if row["status"] != "dispatching":
                raise TurnQueueMutationRejected("queue item is not dispatching", snapshot)
            if row["turn_id"] != turn_id:
                raise TurnQueueMutationRejected("dispatch turn does not match", snapshot)
            if row["dispatch_phase"] == "started":
                return snapshot
            if row["dispatch_phase"] != "prepared":
                raise TurnQueueMutationRejected("queue item has no prepared dispatch", snapshot)
            conn.execute(
                "UPDATE session_turn_queue_items SET dispatch_phase = 'started', updated_at = ? "
                "WHERE queue_item_id = ?",
                (time.time(), queue_item_id),
            )
            self._increment_revision(conn, row["session_id"])
            return self._turn_queue_snapshot(conn, row["session_id"])

        return self._execute_write(_do)

    def finish_turn_queue_dispatch(
        self,
        queue_item_id: str,
        dispatch_token: str,
        terminal_status: str,
        *,
        pause_state: Optional[str] = None,
        pause_reason: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Consume a fenced item and apply any terminal pause in one transaction."""

        def _do(conn: sqlite3.Connection) -> Dict[str, Any]:
            row = self._dispatching_queue_item(conn, queue_item_id, dispatch_token)
            snapshot = self._turn_queue_snapshot_for_mutation(conn, row["session_id"])
            if terminal_status not in _TERMINAL_DISPATCH_STATUSES:
                raise TurnQueueMutationRejected("invalid terminal dispatch status", snapshot)
            if pause_state is not None:
                if pause_state not in {"paused-by-stop", "paused-by-error"}:
                    raise TurnQueueMutationRejected("invalid terminal pause state", snapshot)
                if not isinstance(pause_reason, str) or not pause_reason:
                    raise TurnQueueMutationRejected(
                        "terminal pause requires a reason", snapshot
                    )
            if row["status"] == "consumed":
                if row["terminal_status"] != terminal_status:
                    raise TurnQueueMutationRejected(
                        "dispatch is already settled", snapshot
                    )
                if pause_state is not None and not (
                    snapshot["state"] == pause_state
                    and snapshot["pause_reason"] == pause_reason
                ):
                    raise TurnQueueMutationRejected(
                        "terminal pause is already settled", snapshot
                    )
                return snapshot
            if row["status"] != "dispatching":
                raise TurnQueueMutationRejected("queue item is not dispatching", snapshot)
            conn.execute(
                "UPDATE session_turn_queue_items SET status = 'consumed', terminal_status = ?, "
                "updated_at = ? WHERE queue_item_id = ?",
                (terminal_status, time.time(), queue_item_id),
            )
            self._compact_queued_positions(conn, row["session_id"])
            if pause_state is not None:
                conn.execute(
                    "UPDATE session_turn_queue_controllers "
                    "SET state = ?, pause_reason = ?, updated_at = ? WHERE session_id = ?",
                    (pause_state, pause_reason, time.time(), row["session_id"]),
                )
            self._increment_revision(conn, row["session_id"])
            return self._turn_queue_snapshot(conn, row["session_id"])

        return self._execute_write(_do)

    def reconcile_turn_queue_dispatch(
        self, queue_item_id: str, dispatch_token: str, verdict: str
    ) -> Dict[str, Any]:
        """Recover one durable dispatch window without allowing token replay."""

        def _do(conn: sqlite3.Connection) -> Dict[str, Any]:
            row = self._dispatching_queue_item(conn, queue_item_id, dispatch_token)
            snapshot = self._turn_queue_snapshot_for_mutation(conn, row["session_id"])
            if verdict not in _RECONCILIATION_VERDICTS:
                raise TurnQueueMutationRejected("invalid dispatch reconciliation verdict", snapshot)
            if row["status"] == "consumed":
                if row["terminal_status"] == verdict:
                    return snapshot
                raise TurnQueueMutationRejected("dispatch is already reconciled", snapshot)
            if row["status"] == "queued":
                if row["terminal_status"] == "not-started" and verdict == "not-started":
                    return snapshot
                raise TurnQueueMutationRejected("dispatch is already reconciled", snapshot)
            if row["status"] != "dispatching":
                raise TurnQueueMutationRejected("queue item is not dispatching", snapshot)

            if verdict == "not-started":
                if row["dispatch_phase"] != "prepared":
                    raise TurnQueueMutationRejected("started dispatch cannot be safely requeued", snapshot)
                conn.execute(
                    "UPDATE session_turn_queue_items SET status = 'queued', "
                    "terminal_status = 'not-started', updated_at = ? "
                    "WHERE queue_item_id = ?",
                    (time.time(), queue_item_id),
                )
                self._compact_queued_positions(conn, row["session_id"])
                self._increment_revision(conn, row["session_id"])
                return self._turn_queue_snapshot(conn, row["session_id"])

            if verdict == "turn-exists":
                if row["dispatch_phase"] != "started":
                    raise TurnQueueMutationRejected("unstarted dispatch cannot have a turn", snapshot)
                conn.execute(
                    "UPDATE session_turn_queue_items SET status = 'consumed', "
                    "terminal_status = 'turn-exists', updated_at = ? WHERE queue_item_id = ?",
                    (time.time(), queue_item_id),
                )
                self._compact_queued_positions(conn, row["session_id"])
                self._increment_revision(conn, row["session_id"])
                return self._turn_queue_snapshot(conn, row["session_id"])

            if (
                snapshot["state"] == "paused-by-error"
                and snapshot["pause_reason"] == "uncertain-dispatch"
            ):
                return snapshot
            conn.execute(
                "UPDATE session_turn_queue_controllers SET state = 'paused-by-error', "
                "pause_reason = 'uncertain-dispatch', updated_at = ? WHERE session_id = ?",
                (time.time(), row["session_id"]),
            )
            self._increment_revision(conn, row["session_id"])
            return self._turn_queue_snapshot(conn, row["session_id"])

        return self._execute_write(_do)

    def prune_consumed_turn_queue_items(self, older_than: float) -> int:
        """Remove only aged consumed audit rows; active queue state is retained."""

        if not isinstance(older_than, (int, float)) or isinstance(older_than, bool):
            raise ValueError("older_than must be a timestamp")

        def _do(conn: sqlite3.Connection) -> int:
            cursor = conn.execute(
                "DELETE FROM session_turn_queue_items "
                "WHERE status = 'consumed' AND updated_at < ?",
                (float(older_than),),
            )
            return cursor.rowcount

        return self._execute_write(_do)

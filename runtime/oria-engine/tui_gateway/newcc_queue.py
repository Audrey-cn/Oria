"""NewCC queue extensions, bound onto the upstream server namespace."""
from __future__ import annotations
import base64
import contextlib
import contextvars
import copy
import hashlib
import hmac
import inspect
import json
import os
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Callable, NamedTuple, Optional
from tui_gateway import git_probe
from agent.profile_handoff import generate_profile_handoff_package
from agent.replay_cleanup import sanitize_replay_history
from .method_ctx import bind_module


def _queue_snapshot_profile(session: dict) -> str | None:
    profile_home = session.get("profile_home")
    return Path(profile_home).name if profile_home else _current_profile_name()


def _emit_durable_queue_snapshot(sid: str, session: dict, snapshot: dict) -> None:
    """Publish one storage-owned queue projection; transport health is advisory."""

    _emit(
        "session.queue.updated",
        sid,
        _turn_queue_project_snapshot(snapshot, _queue_snapshot_profile(session)),
    )


def _turn_stop_fence_generation_locked(session: dict) -> int | None:
    generation = session.get("_turn_stop_fence_generation")
    return generation if isinstance(generation, int) and generation > 0 else None


def _turn_stop_handshake_lock(session: dict) -> threading.Lock:
    """Return the per-session mutex serializing one complete Stop handshake."""

    with session["history_lock"]:
        lock = session.get("_turn_stop_handshake_lock")
        if lock is None:
            lock = threading.Lock()
            session["_turn_stop_handshake_lock"] = lock
        return lock


def _install_turn_stop_fence(session: dict) -> int:
    """Fence automatic follow-ups before asking the runtime to interrupt."""

    with session["history_lock"]:
        existing = _turn_stop_fence_generation_locked(session)
        if existing is not None:
            return existing
        generation = int(session.get("_turn_stop_generation", 0)) + 1
        session["_turn_stop_generation"] = generation
        session["_turn_stop_fence_generation"] = generation
        session.pop("_turn_stop_accepted_generation", None)
        return generation


def _defer_automatic_followup_for_stop(session: dict) -> bool:
    """Record that a terminal path yielded to the current Stop generation."""

    with session["history_lock"]:
        generation = _turn_stop_fence_generation_locked(session)
        if generation is None:
            return False
        session["_turn_stop_deferred_advance_generation"] = generation
        return True


def _accept_turn_stop_fence(session: dict, generation: int) -> None:
    """Retain an accepted fence while discarding its now-durable handoff marker."""

    with session["history_lock"]:
        if _turn_stop_fence_generation_locked(session) != generation:
            return
        if session.get("_turn_stop_deferred_advance_generation") == generation:
            session.pop("_turn_stop_deferred_advance_generation", None)


def _mark_turn_stop_fence_accepted(session: dict, generation: int) -> None:
    with session["history_lock"]:
        if _turn_stop_fence_generation_locked(session) == generation:
            session["_turn_stop_accepted_generation"] = generation


def _rollback_turn_stop_fence(sid: str, session: dict, generation: int) -> None:
    """Roll back only this rejected Stop and release a deferred completion."""

    with session["history_lock"]:
        if _turn_stop_fence_generation_locked(session) != generation:
            return
        if session.get("_turn_stop_accepted_generation") == generation:
            return
        session.pop("_turn_stop_fence_generation", None)
        deferred = (
            session.pop("_turn_stop_deferred_advance_generation", None)
            == generation
        )
    if deferred:
        _dispatch_active_durable_queue_after_live_turn(sid, session)


def _clear_turn_stop_fence_locked(session: dict) -> None:
    session.pop("_turn_stop_fence_generation", None)
    session.pop("_turn_stop_accepted_generation", None)
    session.pop("_turn_stop_deferred_advance_generation", None)


def _pause_durable_queue_for_stop(sid: str, session: dict) -> dict | None:
    """Pause a real durable owner after its runtime accepted Stop."""

    with _session_db(session) as db:
        if db is None:
            raise RuntimeError("state.db unavailable")
        # Lightweight legacy test/adaptor stores predate the queue contract.
        if not hasattr(db, "pause_turn_queue_for_stop"):
            return None
        try:
            snapshot = db.pause_turn_queue_for_stop(session["session_key"])
        except ValueError:
            # A never-persisted draft has no durable queue owner to pause.
            return None
    _emit_durable_queue_snapshot(sid, session, snapshot)
    return snapshot


def _pause_durable_queue_after_interrupted_turn(sid: str, session: dict) -> bool:
    """Idempotent terminal backstop when interrupted arrives outside Stop RPC."""

    try:
        return _pause_durable_queue_for_stop(sid, session) is not None
    except Exception:
        logger.exception("failed to pause durable queue after interrupted turn")
        return False


def _begin_claimed_durable_queue_item(session: dict, claimed: dict) -> dict:
    """Mark one SessionDB-owned prepared fence started under history_lock."""

    with _session_db(session) as db:
        if db is None:
            raise RuntimeError("state.db unavailable")
        started = db.mark_turn_queue_dispatch_started(
            claimed["queue_item_id"],
            claimed["dispatch_token"],
            claimed["turn_id"],
        )
    session["_queue_dispatch"] = {
        "queue_item_id": claimed["queue_item_id"],
        "dispatch_token": claimed["dispatch_token"],
        "turn_id": claimed["turn_id"],
    }
    session["_turn_cancel_requested"] = False
    session["running"] = True
    session["last_active"] = time.time()
    _start_inflight_turn(session, claimed["text"])
    return started


def _submit_claimed_durable_queue_item(
    sid: str,
    session: dict,
    claimed: dict,
    started: dict,
    *,
    use_compute_host: bool,
) -> dict:
    _emit_durable_queue_snapshot(sid, session, started)
    metadata = {
        "queue_item_id": claimed["queue_item_id"],
        "dispatch_token": claimed["dispatch_token"],
        "turn_id": claimed["turn_id"],
    }
    try:
        if use_compute_host:
            response = _submit_prompt_to_compute_host(
                claimed["turn_id"],
                sid,
                session,
                claimed["text"],
                display_kind="queued_turn",
                display_metadata=metadata,
            )
            if response.get("error"):
                raise RuntimeError(
                    response["error"].get("message")
                    or "compute-host durable queue dispatch failed"
                )
        else:
            admitted = _run_prompt_submit(
                claimed["turn_id"],
                sid,
                session,
                claimed["text"],
                display_kind="queued_turn",
                display_metadata=metadata,
            )
            if admitted is False:
                raise RuntimeError("durable queue turn admission was refused")
    except Exception:
        with session["history_lock"]:
            session["running"] = False
            _clear_inflight_turn(session)
        try:
            _advance_durable_turn_queue(claimed["turn_id"], sid, session, "error")
        except Exception:
            logger.exception("failed to settle durable queue dispatcher exception")
        raise
    return started


def _reconcile_prepared_durable_queue_item(
    sid: str, session: dict, prepared: dict
) -> dict | None:
    dispatch_token = prepared.get("dispatch_token")
    if not isinstance(dispatch_token, str) or not dispatch_token:
        return None
    with _session_db(session) as db:
        if db is None:
            raise RuntimeError("state.db unavailable")
        snapshot = db.reconcile_turn_queue_dispatch(
            prepared["queue_item_id"], dispatch_token, "not-started"
        )
    _emit_durable_queue_snapshot(sid, session, snapshot)
    return snapshot


def _reconcile_deferred_durable_queue_for_stop(
    sid: str, session: dict
) -> dict | None:
    """Clear a deferred handoff only after its exact durable fence reconciles."""

    with session["history_lock"]:
        pending = session.get("_durable_queue_dispatch_after_build")
        if not isinstance(pending, dict):
            return None
        snapshot = _reconcile_prepared_durable_queue_item(sid, session, pending)
        if session.get("_durable_queue_dispatch_after_build") is pending:
            session.pop("_durable_queue_dispatch_after_build", None)
        return snapshot


def _dispatch_durable_queue_after_build(sid: str, session: dict) -> dict | None:
    """Start exactly the fence reserved by cold send-now admission."""

    with session["history_lock"]:
        pending = session.pop("_durable_queue_dispatch_after_build", None)
    if not isinstance(pending, dict):
        return None
    if session.get("agent") is None:
        try:
            _reconcile_prepared_durable_queue_item(sid, session, pending)
        finally:
            _pause_failed_durable_queue_recovery(sid, session)
        return None
    if not pending.get("dispatch_token"):
        return _dispatch_durable_queue_item(
            sid, session, queue_item_id=pending.get("queue_item_id")
        )

    with session["history_lock"]:
        if (
            session.get("_finalized")
            or session.get("running")
            or session.get("_queue_claiming")
            or session.get("_turn_cancel_requested")
            or _turn_stop_fence_generation_locked(session) is not None
        ):
            blocked = True
        else:
            blocked = False
            session["_queue_claiming"] = True
            try:
                started = _begin_claimed_durable_queue_item(session, pending)
            finally:
                session.pop("_queue_claiming", None)
    if blocked:
        return _reconcile_prepared_durable_queue_item(sid, session, pending)
    return _submit_claimed_durable_queue_item(
        sid, session, pending, started, use_compute_host=False
    )


def _dispatch_durable_queue_item(
    sid: str,
    session: dict,
    *,
    queue_item_id: str | None = None,
    expected_revision: int | None = None,
) -> dict | None:
    """Claim and start one fenced queue item on its existing live session."""

    use_compute_host = bool(
        session.get("agent") is None and _session_uses_compute_host(session)
    )
    if session.get("agent") is None and not use_compute_host:
        with session["history_lock"]:
            if (
                session.get("_finalized")
                or session.get("running")
                or session.get("_queue_claiming")
                or session.get("_turn_cancel_requested")
                or (
                    queue_item_id is None
                    and _turn_stop_fence_generation_locked(session) is not None
                )
            ):
                return None
            session["_queue_claiming"] = True
            try:
                existing_pending = session.get(
                    "_durable_queue_dispatch_after_build"
                )
                if (
                    queue_item_id is None
                    and isinstance(existing_pending, dict)
                    and isinstance(existing_pending.get("dispatch_token"), str)
                    and bool(existing_pending["dispatch_token"])
                ):
                    pending = existing_pending
                    with _session_db(session) as db:
                        if db is None:
                            raise RuntimeError("state.db unavailable")
                        snapshot = db.get_turn_queue_snapshot(session["session_key"])
                elif queue_item_id is None:
                    pending = {"queue_item_id": None}
                    with _session_db(session) as db:
                        if db is None:
                            raise RuntimeError("state.db unavailable")
                        snapshot = db.get_turn_queue_snapshot(session["session_key"])
                else:
                    with _session_db(session) as db:
                        if db is None:
                            raise RuntimeError("state.db unavailable")
                        before = db.get_turn_queue_snapshot(session["session_key"])
                        claimed = db.claim_turn_queue_item(
                            session["session_key"],
                            queue_item_id=queue_item_id,
                            expected_revision=expected_revision,
                        )
                    if claimed is None:
                        from oria_core_state_turn_queue import TurnQueueMutationRejected

                        raise TurnQueueMutationRejected(
                            "queue item is not claimable", before
                        )
                    pending = {
                        "queue_item_id": claimed["queue_item_id"],
                        "dispatch_token": claimed["dispatch_token"],
                        "turn_id": claimed["turn_id"],
                        "text": claimed["text"],
                    }
                    snapshot = claimed["snapshot"]
                session["_durable_queue_dispatch_after_build"] = pending
            finally:
                session.pop("_queue_claiming", None)
        try:
            _start_agent_build(sid, session)
        except Exception:
            with session["history_lock"]:
                current = session.get("_durable_queue_dispatch_after_build")
                if current == pending:
                    session.pop("_durable_queue_dispatch_after_build", None)
            _reconcile_prepared_durable_queue_item(sid, session, pending)
            raise
        return snapshot

    claimed = None
    started = None
    with session["history_lock"]:
        if (
            session.get("_finalized")
            or session.get("running")
            or session.get("_queue_claiming")
            or session.get("_turn_cancel_requested")
            or (
                queue_item_id is None
                and _turn_stop_fence_generation_locked(session) is not None
            )
        ):
            return None
        session["_queue_claiming"] = True
        try:
            with _session_db(session) as db:
                if db is None:
                    raise RuntimeError("state.db unavailable")
                before = db.get_turn_queue_snapshot(session["session_key"])
                if queue_item_id is None:
                    claimed = db.claim_active_turn_queue_item(
                        session["session_key"]
                    )
                else:
                    claimed = db.claim_turn_queue_item(
                        session["session_key"],
                        queue_item_id=queue_item_id,
                        expected_revision=expected_revision,
                    )
                if claimed is None:
                    if queue_item_id is not None:
                        from oria_core_state_turn_queue import TurnQueueMutationRejected

                        raise TurnQueueMutationRejected(
                            "queue item is not claimable", before
                        )
                    return db.get_turn_queue_snapshot(session["session_key"])
            started = _begin_claimed_durable_queue_item(session, claimed)
        finally:
            session.pop("_queue_claiming", None)
    return _submit_claimed_durable_queue_item(
        sid, session, claimed, started, use_compute_host=use_compute_host
    )


def _advance_durable_turn_queue(
    rid,
    sid: str,
    session: dict,
    terminal_status: str,
) -> bool:
    """Settle the exact active fence and conditionally start one successor."""

    if terminal_status not in {"complete", "interrupted", "error"}:
        terminal_status = "error"

    deferred_for_stop = False
    with session["history_lock"]:
        dispatch = session.get("_queue_dispatch")
        if not isinstance(dispatch, dict):
            return False
        generation = _turn_stop_fence_generation_locked(session)
        stop_accepted = (
            generation is not None
            and session.get("_turn_stop_accepted_generation") == generation
        )
        pause_state = None
        pause_reason = None
        if terminal_status == "interrupted" or stop_accepted:
            pause_state = "paused-by-stop"
            pause_reason = "interrupted"
        elif terminal_status == "error":
            pause_state = "paused-by-error"
            pause_reason = "turn-error"

        with _session_db(session) as db:
            if db is None:
                raise RuntimeError("state.db unavailable")
            snapshot = db.finish_turn_queue_dispatch(
                dispatch["queue_item_id"],
                dispatch["dispatch_token"],
                terminal_status,
                pause_state=pause_state,
                pause_reason=pause_reason,
            )
        current = session.get("_queue_dispatch")
        if current == dispatch:
            session.pop("_queue_dispatch", None)
        if terminal_status == "complete" and generation is not None:
            session["_turn_stop_deferred_advance_generation"] = generation
            deferred_for_stop = True
    _emit_durable_queue_snapshot(sid, session, snapshot)

    if (
        terminal_status == "complete"
        and snapshot.get("state") == "active"
        and not deferred_for_stop
    ):
        _dispatch_durable_queue_item(sid, session)
    return True


def _dispatch_active_durable_queue_after_live_turn(
    sid: str, session: dict
) -> bool:
    """Let an ordinary terminal turn hand idle ownership to the durable head."""

    try:
        with _session_db(session) as db:
            if db is None or not hasattr(db, "get_turn_queue_snapshot"):
                return False
            snapshot = db.get_turn_queue_snapshot(session["session_key"])
    except ValueError:
        return False
    except Exception:
        logger.exception("failed to inspect durable queue after live turn")
        return False
    if snapshot.get("state") != "active" or not any(
        item.get("status") == "queued" for item in snapshot.get("items", [])
    ):
        return False
    try:
        _dispatch_durable_queue_item(sid, session)
    except Exception:
        logger.exception("failed to dispatch durable queue after live turn")
        return False
    return isinstance(session.get("_queue_dispatch"), dict)


def _pause_active_durable_queue_after_live_turn(
    sid: str, session: dict, *, reason: str
) -> bool:
    """Persist a service-owned failure pause before restart can revive work."""

    try:
        with _session_db(session) as db:
            if db is None or not hasattr(db, "pause_active_turn_queue"):
                return False
            snapshot = db.pause_active_turn_queue(
                session["session_key"],
                state="paused-by-error",
                pause_reason=reason,
            )
    except ValueError:
        return False
    except Exception:
        logger.exception("failed to pause durable queue after live turn error")
        return False
    if snapshot is None:
        return False
    _emit_durable_queue_snapshot(sid, session, snapshot)
    return True


def _durable_queue_recovery_dispatches(db) -> list[dict]:
    """Read restart candidates from the authoritative SessionDB tables."""

    with db._read_ctx() as conn:
        rows = conn.execute(
            "SELECT queue_item_id, session_id, dispatch_token, turn_id, "
            "dispatch_phase FROM session_turn_queue_items "
            "WHERE status = 'dispatching' "
            "ORDER BY session_id, position, queue_item_id"
        ).fetchall()
    return [dict(row) for row in rows]


def _durable_queue_active_owners(db) -> list[str]:
    with db._read_ctx() as conn:
        rows = conn.execute(
            "SELECT c.session_id FROM session_turn_queue_controllers AS c "
            "WHERE c.state = 'active' AND EXISTS ("
            "SELECT 1 FROM session_turn_queue_items AS i "
            "WHERE i.session_id = c.session_id AND i.status = 'queued') "
            "ORDER BY c.session_id"
        ).fetchall()
    return [str(row["session_id"]) for row in rows]


def _durable_queue_has_turn_evidence(db, row: dict) -> bool:
    expected = {
        "queue_item_id": row.get("queue_item_id"),
        "dispatch_token": row.get("dispatch_token"),
        "turn_id": row.get("turn_id"),
    }
    for message in db.get_messages(row["session_id"], include_inactive=True):
        if message.get("display_kind") != "queued_turn":
            continue
        metadata = message.get("display_metadata")
        if isinstance(metadata, dict) and all(
            metadata.get(key) == value for key, value in expected.items()
        ):
            return True
    return False


def _emit_durable_queue_recovery_snapshot(
    stored_session_id: str,
    *,
    profile: str,
    profile_home: Path | None,
    snapshot: dict,
) -> None:
    live = _find_live_session_by_key(
        stored_session_id, profile_home=profile_home
    )
    sid = live[0] if live is not None else stored_session_id
    _emit(
        "session.queue.updated",
        sid,
        _turn_queue_project_snapshot(snapshot, profile),
    )


def _resume_durable_queue_owner(
    stored_session_id: str,
    profile: str,
    profile_home: Path | None,
) -> tuple[str, dict] | None:
    """Reuse the normal resume record/build path, then detach its transport."""

    live = _find_live_session_by_key(
        stored_session_id, profile_home=profile_home
    )
    if live is None:
        params = {
            "session_id": stored_session_id,
            "profile": profile,
            "lazy": True,
            "omit_messages": True,
            "source": "desktop",
        }
        response = _methods["session.resume"]("__queue_recovery__", params)
        result = response.get("result") if isinstance(response, dict) else None
        if not isinstance(result, dict) or not result.get("session_id"):
            logger.warning(
                "durable queue recovery could not resume profile=%s session=%s",
                profile,
                stored_session_id,
            )
            return None
        sid = str(result["session_id"])
        session = _sessions.get(sid)
        if (
            session is None
            or str(session.get("session_key") or "") != stored_session_id
            or _find_live_session_by_key(
                stored_session_id, profile_home=profile_home
            )
            != (sid, session)
        ):
            logger.error(
                "durable queue recovery refused mismatched profile/session owner"
            )
            return None
        live = sid, session

    sid, session = live
    session["transport"] = _detached_ws_transport
    return sid, session


def _pause_failed_durable_queue_recovery(sid: str, session: dict) -> None:
    try:
        with _session_db(session) as db:
            if db is None:
                return
            snapshot = db.get_turn_queue_snapshot(session["session_key"])
            if snapshot.get("state") != "paused-by-error":
                snapshot = db.set_turn_queue_state(
                    session["session_key"],
                    state="paused-by-error",
                    pause_reason="recovery-resume-failed",
                    expected_revision=snapshot["revision"],
                )
        _emit_durable_queue_snapshot(sid, session, snapshot)
    except Exception:
        logger.exception("failed to park durable queue after recovery build failure")


def _durable_queue_has_live_owner(stored_session_id, profile_home):
    """Startup reconciliation must never steal an admitted in-process turn."""
    try:
        live = _find_live_session_by_key(stored_session_id, profile_home=profile_home)
        if live is None:
            return False
        _sid, session = live
        return bool(session.get("running") or session.get("_queue_dispatch")
                    or session.get("_durable_queue_dispatch_after_build"))
    except Exception:
        logger.exception("could not verify durable queue live ownership")
        return True


def _recover_durable_turn_queue_store(
    db,
    *,
    profile: str,
    profile_home: Path | None,
) -> None:
    """Reconcile one authoritative store, then revive its active queue owners."""

    if not hasattr(db, "get_turn_queue_snapshot"):
        return
    reconciled: set[str] = set()
    for row in _durable_queue_recovery_dispatches(db):
        if _durable_queue_has_live_owner(row["session_id"], profile_home):
            continue
        if row.get("dispatch_phase") == "prepared":
            verdict = "not-started"
        elif _durable_queue_has_turn_evidence(db, row):
            verdict = "turn-exists"
        else:
            verdict = "uncertain"
        snapshot = db.reconcile_turn_queue_dispatch(
            row["queue_item_id"], row["dispatch_token"], verdict
        )
        reconciled.add(row["session_id"])
        _emit_durable_queue_recovery_snapshot(
            row["session_id"],
            profile=profile,
            profile_home=profile_home,
            snapshot=snapshot,
        )

    for stored_session_id in _durable_queue_active_owners(db):
        if _durable_queue_has_live_owner(stored_session_id, profile_home):
            continue
        if stored_session_id not in reconciled:
            snapshot = db.get_turn_queue_snapshot(stored_session_id)
            _emit_durable_queue_recovery_snapshot(
                stored_session_id,
                profile=profile,
                profile_home=profile_home,
                snapshot=snapshot,
            )
        live = _resume_durable_queue_owner(
            stored_session_id, profile, profile_home
        )
        if live is None:
            snapshot = db.get_turn_queue_snapshot(stored_session_id)
            if snapshot.get("state") == "active":
                snapshot = db.set_turn_queue_state(
                    stored_session_id,
                    state="paused-by-error",
                    pause_reason="recovery-resume-failed",
                    expected_revision=snapshot["revision"],
                )
            _emit_durable_queue_recovery_snapshot(
                stored_session_id,
                profile=profile,
                profile_home=profile_home,
                snapshot=snapshot,
            )
            continue
        sid, session = live
        _dispatch_durable_queue_item(sid, session)


def _recover_durable_turn_queues(*, launch_db=None) -> None:
    """Gateway startup worker for launch and every named profile state store."""

    launch_profile = _current_profile_name()
    if launch_db is None:
        launch_db = _get_db()
    if launch_db is not None:
        try:
            _recover_durable_turn_queue_store(
                launch_db, profile=launch_profile, profile_home=None
            )
        except Exception:
            logger.exception(
                "durable queue startup recovery failed for profile=%s",
                launch_profile,
            )

    try:
        from oria_core_cli.profiles import _iter_named_profile_dirs
        from oria_core_state import SessionDB

        profiles = _iter_named_profile_dirs()
    except Exception:
        logger.exception("durable queue startup profile enumeration failed")
        return

    launch_home = Path(_oria_core_home).resolve()
    for profile_home in profiles:
        try:
            profile_home = Path(profile_home)
            if profile_home.resolve() == launch_home:
                continue
            db = SessionDB(db_path=profile_home / "state.db")
            try:
                _recover_durable_turn_queue_store(
                    db, profile=profile_home.name, profile_home=profile_home
                )
            finally:
                db.close()
        except Exception:
            logger.exception(
                "durable queue startup recovery failed for profile=%s",
                getattr(profile_home, "name", "unknown"),
            )


_durable_turn_queue_recovery_started = False


def _start_durable_turn_queue_recovery() -> None:
    global _durable_turn_queue_recovery_started
    if os.environ.get("ORIA_CORE_COMPUTE_HOST_CHILD") == "1":
        return
    if _durable_turn_queue_recovery_started:
        return
    _durable_turn_queue_recovery_started = True
    # Startup owns a dedicated handle. Touching the lazy process-global _db
    # from this thread races the first request's launch-store initialization.
    launch_path = _launch_state_db_path()
    def recover():
        from oria_core_state import SessionDB
        db = None
        try:
            db = SessionDB(db_path=launch_path)
            _recover_durable_turn_queues(launch_db=db)
        except Exception:
            logger.exception("durable queue startup launch-store open failed")
        finally:
            if db is not None:
                db.close()
    from agent.memory_provider import spawn_context_thread
    spawn_context_thread(recover, name="durable-turn-queue-recovery").start()


def _durable_queue_requires_parking(session: dict) -> bool:
    """Fail closed if an active durable controller still owns runnable work."""

    if not session or not session.get("session_key"):
        return False
    try:
        with _session_db(session) as db:
            if db is None or not hasattr(db, "get_turn_queue_snapshot"):
                return False
            snapshot = db.get_turn_queue_snapshot(session["session_key"])
    except ValueError:
        return False
    except Exception:
        logger.exception("could not verify durable queue before session close")
        return True
    return snapshot.get("state") == "active" and any(
        item.get("status") in {"queued", "dispatching"}
        for item in snapshot.get("items", [])
    )


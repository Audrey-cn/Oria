"""Strict, profile-scoped JSON-RPC handlers for Hermes' durable turn queue."""

from __future__ import annotations

import types

from .method_ctx import HandlerRegistry


_registry = HandlerRegistry()
method = _registry.method
_profile_scoped = _registry.profile_scoped


def _turn_queue_error(
    rid,
    code: int,
    kind: str,
    message: str,
    *,
    queue: dict | None = None,
) -> dict:
    data = {"kind": kind}
    if queue is not None:
        data["queue"] = queue
    return {"jsonrpc": "2.0", "id": rid, "error": {"code": code, "message": message, "data": data}}


def _turn_queue_validate_params(
    rid,
    params,
    *,
    required: set[str],
    optional: set[str] | None = None,
) -> dict | None:
    if not isinstance(params, dict):
        return _turn_queue_error(
            rid, 4400, "turn_queue_invalid_request", "queue params must be an object"
        )
    allowed = required | (optional or set())
    unknown = sorted(set(params) - allowed)
    missing = sorted(required - set(params))
    if unknown:
        return _turn_queue_error(
            rid,
            4400,
            "turn_queue_invalid_request",
            f"unknown queue field: {unknown[0]}",
        )
    if missing:
        return _turn_queue_error(
            rid,
            4400,
            "turn_queue_invalid_request",
            f"missing queue field: {missing[0]}",
        )

    for identity_key in ("session_id", "stored_session_id"):
        if identity_key not in required:
            continue
        identity = params.get(identity_key)
        if not isinstance(identity, str) or not identity.strip():
            return _turn_queue_error(
                rid,
                4400,
                "turn_queue_invalid_request",
                f"{identity_key} must be non-empty",
            )
    if "profile" in params and (
        not isinstance(params.get("profile"), str) or not params["profile"].strip()
    ):
        return _turn_queue_error(
            rid, 4400, "turn_queue_invalid_request", "profile must be non-empty"
        )
    if "expected_revision" in params:
        revision = params.get("expected_revision")
        if (
            not isinstance(revision, int)
            or isinstance(revision, bool)
            or revision < 0
        ):
            return _turn_queue_error(
                rid,
                4400,
                "turn_queue_invalid_request",
                "expected_revision must be a non-negative integer",
            )
    if "text" in params:
        text = params.get("text")
        if not isinstance(text, str) or not text.strip() or len(text) > 1_000_000:
            return _turn_queue_error(
                rid,
                4400,
                "turn_queue_invalid_request",
                "text must contain 1..1000000 characters",
            )
    for key in ("idempotency_key", "queue_item_id"):
        if key in params:
            value = params.get(key)
            if not isinstance(value, str) or not value.strip() or len(value) > 256:
                return _turn_queue_error(
                    rid,
                    4400,
                    "turn_queue_invalid_request",
                    f"{key} must contain 1..256 characters",
                )
    if "dispatch_when_idle" in params and not isinstance(params["dispatch_when_idle"], bool):
        return _turn_queue_error(
            rid, 4400, "turn_queue_invalid_request", "dispatch_when_idle must be boolean"
        )
    if "direction" in params and params.get("direction") not in ("up", "down"):
        return _turn_queue_error(
            rid,
            4400,
            "turn_queue_invalid_request",
            "direction must be 'up' or 'down'",
        )
    return None


def _turn_queue_profile_name(session: dict) -> str | None:
    profile_home = session.get("profile_home")
    return Path(profile_home).name if profile_home else _current_profile_name()


def _turn_queue_project_snapshot(snapshot: dict, profile: str | None) -> dict:
    return {
        "profile": profile,
        "stored_session_id": str(snapshot.get("stored_session_id") or ""),
        "state": snapshot.get("state"),
        "revision": snapshot.get("revision"),
        "pause_reason": snapshot.get("pause_reason"),
        "items": [
            {
                "queue_item_id": item.get("queue_item_id"),
                "position": item.get("position"),
                "text": item.get("text"),
                "status": item.get("status"),
                "dispatch_token": item.get("dispatch_token"),
                "turn_id": item.get("turn_id"),
                "created_at": item.get("created_at"),
                "updated_at": item.get("updated_at"),
            }
            for item in (snapshot.get("items") or [])
        ],
    }


def _turn_queue_owner(rid, params: dict):
    """Resolve one exact profile + stored-session live owner, or fail closed."""

    public_session_id = params["session_id"].strip()
    requested_profile = (
        params.get("profile", "").strip() if isinstance(params.get("profile"), str) else ""
    )
    requested_home = None
    if requested_profile:
        requested_home = _profile_home(requested_profile)
        if requested_home is None and requested_profile != _current_profile_name():
            return None, _turn_queue_error(
                rid,
                4404,
                "turn_queue_owner_mismatch",
                "queue profile is not served by this Gateway",
            )

    with _sessions_lock:
        session = _sessions.get(public_session_id)
    if session is None or session.get("_finalized"):
        return None, _turn_queue_error(
            rid,
            4404,
            "turn_queue_owner_mismatch",
            "queue public session owner is missing",
        )
    session_home = session.get("profile_home")
    if requested_profile:
        if requested_home is None:
            profile_matches = not session_home
        elif not session_home:
            profile_matches = False
        else:
            try:
                profile_matches = (
                    Path(session_home).resolve() == Path(requested_home).resolve()
                )
            except Exception:
                profile_matches = False
    else:
        # A named-profile live id is not sufficient authority by itself: the
        # caller must carry its public profile identity too.
        profile_matches = not session_home
    if not profile_matches or not str(session.get("session_key") or ""):
        return None, _turn_queue_error(
            rid,
            4404,
            "turn_queue_owner_mismatch",
            "queue profile/public/stored session identity does not match",
        )

    profile = requested_profile or _turn_queue_profile_name(session)
    return (public_session_id, session, profile), None


def _turn_queue_handle_exception(rid, exc: Exception, profile: str | None) -> dict:
    from oria_core_state_turn_queue import (
        TurnQueueMutationRejected,
        TurnQueueRevisionConflict,
    )

    if isinstance(exc, TurnQueueRevisionConflict):
        return _turn_queue_error(
            rid,
            4409,
            "turn_queue_revision_conflict",
            str(exc),
            queue=_turn_queue_project_snapshot(exc.snapshot, profile),
        )
    if isinstance(exc, TurnQueueMutationRejected):
        snapshot = exc.snapshot if "stored_session_id" in exc.snapshot else None
        return _turn_queue_error(
            rid,
            4402,
            "turn_queue_rejected",
            str(exc),
            queue=(
                _turn_queue_project_snapshot(snapshot, profile)
                if snapshot is not None
                else None
            ),
        )
    if isinstance(exc, ValueError):
        return _turn_queue_error(
            rid, 4404, "turn_queue_owner_mismatch", str(exc)
        )
    logger.exception("durable turn queue operation failed")
    return _turn_queue_error(rid, 4500, "turn_queue_error", str(exc))


def _turn_queue_emit(sid: str, snapshot: dict) -> None:
    _emit("session.queue.updated", sid, snapshot)


def _turn_queue_load(rid, params: dict):
    owner, error = _turn_queue_owner(rid, params)
    if error:
        return None, None, None, error
    sid, session, profile = owner
    try:
        with _session_db(session) as db:
            if db is None:
                return None, None, None, _turn_queue_error(
                    rid, 4500, "turn_queue_error", "state.db unavailable"
                )
            stored_session_id = session["session_key"]
            if hasattr(db, "get_session") and db.get_session(stored_session_id) is None:
                snapshot = {
                    "stored_session_id": stored_session_id,
                    "state": "active",
                    "revision": 0,
                    "pause_reason": None,
                    "items": [],
                }
            else:
                snapshot = db.get_turn_queue_snapshot(stored_session_id)
    except Exception as exc:
        return None, None, None, _turn_queue_handle_exception(rid, exc, profile)
    return sid, session, _turn_queue_project_snapshot(snapshot, profile), None


def _turn_queue_load_durable(rid, params: dict):
    """Read one Electron-listed durable owner without creating a live session."""

    requested_profile = params.get("profile", "").strip()
    if (
        requested_profile
        and _profile_home(requested_profile) is None
        and requested_profile != _current_profile_name()
    ):
        return None, _turn_queue_error(
            rid,
            4404,
            "turn_queue_owner_mismatch",
            "queue profile is not served by this Gateway",
        )
    profile = requested_profile or _current_profile_name()
    try:
        with _profile_db(params, writer=True) as db:
            if db is None:
                return None, _turn_queue_error(
                    rid, 4500, "turn_queue_error", "state.db unavailable"
                )
            snapshot = db.read_turn_queue_snapshot(
                params["stored_session_id"].strip()
            )
    except Exception as exc:
        return None, _turn_queue_handle_exception(rid, exc, profile)
    return _turn_queue_project_snapshot(snapshot, profile), None


def _turn_queue_mutate(rid, params: dict, operation):
    owner, error = _turn_queue_owner(rid, params)
    if error:
        return None, None, None, error
    sid, session, profile = owner
    try:
        with _session_db(session) as db:
            if db is None:
                return None, None, None, _turn_queue_error(
                    rid, 4500, "turn_queue_error", "state.db unavailable"
                )
            snapshot = operation(db, session["session_key"])
    except Exception as exc:
        return None, None, None, _turn_queue_handle_exception(rid, exc, profile)
    projected = _turn_queue_project_snapshot(snapshot, profile)
    _turn_queue_emit(sid, projected)
    return sid, session, projected, None


@method("session.queue.list")
@_profile_scoped
def _(rid, params: dict) -> dict:
    if isinstance(params, dict) and "stored_session_id" in params:
        if error := _turn_queue_validate_params(
            rid, params, required={"stored_session_id"}, optional={"profile"}
        ):
            return error
        queue, error = _turn_queue_load_durable(rid, params)
        return error or _ok(rid, {"queue": queue})
    if error := _turn_queue_validate_params(
        rid, params, required={"session_id"}, optional={"profile"}
    ):
        return error
    _sid, _session, queue, error = _turn_queue_load(rid, params)
    return error or _ok(rid, {"queue": queue})


@method("session.queue.enqueue")
@_profile_scoped
def _(rid, params: dict) -> dict:
    if error := _turn_queue_validate_params(
        rid,
        params,
        required={"session_id", "text", "idempotency_key", "expected_revision"},
        optional={"profile", "dispatch_when_idle"},
    ):
        return error
    sid, session, queue, error = _turn_queue_mutate(
        rid,
        params,
        lambda db, stored: db.enqueue_turn_queue_item(
            stored,
            text=params["text"],
            idempotency_key=params["idempotency_key"],
            expected_revision=params["expected_revision"],
        ),
    )
    if not error and params.get("dispatch_when_idle") is True:
        _dispatch_active_durable_queue_after_live_turn(sid, session)
    return error or _ok(rid, {"queue": queue})


@method("session.queue.edit")
@_profile_scoped
def _(rid, params: dict) -> dict:
    if error := _turn_queue_validate_params(
        rid,
        params,
        required={"session_id", "queue_item_id", "text", "expected_revision"},
        optional={"profile"},
    ):
        return error
    _sid, _session, queue, error = _turn_queue_mutate(
        rid,
        params,
        lambda db, stored: db.edit_turn_queue_item(
            stored,
            params["queue_item_id"],
            text=params["text"],
            expected_revision=params["expected_revision"],
        ),
    )
    return error or _ok(rid, {"queue": queue})


@method("session.queue.move")
@_profile_scoped
def _(rid, params: dict) -> dict:
    if error := _turn_queue_validate_params(
        rid,
        params,
        required={"session_id", "queue_item_id", "direction", "expected_revision"},
        optional={"profile"},
    ):
        return error

    def move(db, stored):
        snapshot = db.get_turn_queue_snapshot(stored)
        queued_ids = [
            item["queue_item_id"]
            for item in snapshot["items"]
            if item["status"] == "queued"
        ]
        try:
            index = queued_ids.index(params["queue_item_id"])
        except ValueError:
            from oria_core_state_turn_queue import TurnQueueMutationRejected

            raise TurnQueueMutationRejected("queue item does not exist", snapshot)
        position = index + (-1 if params["direction"] == "up" else 1)
        return db.move_turn_queue_item(
            stored,
            params["queue_item_id"],
            position=position,
            expected_revision=params["expected_revision"],
        )

    _sid, _session, queue, error = _turn_queue_mutate(rid, params, move)
    return error or _ok(rid, {"queue": queue})


@method("session.queue.remove")
@_profile_scoped
def _(rid, params: dict) -> dict:
    if error := _turn_queue_validate_params(
        rid,
        params,
        required={"session_id", "queue_item_id", "expected_revision"},
        optional={"profile"},
    ):
        return error
    _sid, _session, queue, error = _turn_queue_mutate(
        rid,
        params,
        lambda db, stored: db.remove_turn_queue_item(
            stored,
            params["queue_item_id"],
            expected_revision=params["expected_revision"],
        ),
    )
    return error or _ok(rid, {"queue": queue})


@method("session.queue.pause")
@_profile_scoped
def _(rid, params: dict) -> dict:
    if error := _turn_queue_validate_params(
        rid,
        params,
        required={"session_id", "expected_revision"},
        optional={"profile"},
    ):
        return error
    _sid, _session, queue, error = _turn_queue_mutate(
        rid,
        params,
        lambda db, stored: db.set_turn_queue_state(
            stored,
            state="paused-by-stop",
            pause_reason="user-paused",
            expected_revision=params["expected_revision"],
        ),
    )
    return error or _ok(rid, {"queue": queue})


@method("session.queue.resume")
@_profile_scoped
def _(rid, params: dict) -> dict:
    if error := _turn_queue_validate_params(
        rid,
        params,
        required={"session_id", "expected_revision"},
        optional={"profile"},
    ):
        return error
    sid, session, queue, error = _turn_queue_mutate(
        rid,
        params,
        lambda db, stored: db.set_turn_queue_state(
            stored,
            state="active",
            pause_reason=None,
            expected_revision=params["expected_revision"],
        ),
    )
    if error:
        return error
    with session["history_lock"]:
        session["_turn_cancel_requested"] = False
        _clear_turn_stop_fence_locked(session)
    try:
        dispatched = _dispatch_durable_queue_item(sid, session)
    except Exception as exc:
        return _turn_queue_handle_exception(rid, exc, queue["profile"])
    if dispatched is not None:
        queue = _turn_queue_project_snapshot(dispatched, queue["profile"])
    return _ok(rid, {"queue": queue})


@method("session.queue.send_now")
@_profile_scoped
def _(rid, params: dict) -> dict:
    if error := _turn_queue_validate_params(
        rid,
        params,
        required={"session_id", "queue_item_id", "expected_revision"},
        optional={"profile"},
    ):
        return error
    sid, session, queue, error = _turn_queue_load(rid, params)
    if error:
        return error
    with session["history_lock"]:
        session["_turn_cancel_requested"] = False
    try:
        dispatched = _dispatch_durable_queue_item(
            sid,
            session,
            queue_item_id=params["queue_item_id"],
            expected_revision=params["expected_revision"],
        )
    except Exception as exc:
        return _turn_queue_handle_exception(rid, exc, queue["profile"])
    if dispatched is None:
        _sid, _session, latest, load_error = _turn_queue_load(rid, params)
        if load_error:
            return load_error
        return _turn_queue_error(
            rid,
            4402,
            "turn_queue_rejected",
            "session is not idle",
            queue=latest,
        )
    queue = _turn_queue_project_snapshot(dispatched, queue["profile"])
    return _ok(rid, {"queue": queue})


def register(server) -> None:
    """Publish helper seams, then bind this module's handlers once."""

    for name in (
        "_turn_queue_error",
        "_turn_queue_validate_params",
        "_turn_queue_profile_name",
        "_turn_queue_project_snapshot",
        "_turn_queue_owner",
        "_turn_queue_handle_exception",
        "_turn_queue_emit",
        "_turn_queue_load",
        "_turn_queue_load_durable",
        "_turn_queue_mutate",
    ):
        fn = globals()[name]
        rebound = types.FunctionType(
            fn.__code__, vars(server), fn.__name__, fn.__defaults__, fn.__closure__
        )
        rebound.__kwdefaults__ = fn.__kwdefaults__
        setattr(server, name, rebound)
    for _name, _handler in _registry._pending:
        _handler._oria_core_profile_scoped = True
    _registry.install(server)

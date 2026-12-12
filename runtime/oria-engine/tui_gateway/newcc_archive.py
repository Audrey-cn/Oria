"""NewCC archive extensions, bound onto the upstream server namespace."""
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


def _semantic_archive_error(rid, code: int, kind: str, message: str) -> dict:
    """Return a typed JSON-RPC error for archive-management clients."""
    response = _err(rid, code, message)
    response["error"]["data"] = {"kind": kind}
    return response


def _semantic_archive_state(archive: dict) -> str:
    if archive.get("stale_at") is not None or archive.get("stale_reason"):
        return "stale"
    if archive.get("source_purged_at") is not None:
        return "semantic_only"
    return "committed"


def _semantic_archive_projection(archive: dict) -> dict:
    """Shape the bounded status embedded in ``session.list`` rows."""
    return {
        "state": _semantic_archive_state(archive),
        "archive_id": archive.get("archive_id"),
        "generated_at": archive.get("generated_at"),
        "purge_after": archive.get("purge_after"),
        "retain_source": bool(archive.get("retain_source")),
        "source_purged_at": archive.get("source_purged_at"),
        "stale_reason": archive.get("stale_reason"),
        "source_message_count": archive.get("source_message_count") or 0,
        "cleanup_error": archive.get("source_cleanup_error"),
        "memory_sync_state": archive.get("memory_sync_state") or "not_attempted",
        "memory_sync_error": archive.get("memory_sync_error"),
    }


def _public_semantic_archive(record: dict) -> dict:
    """Remove raw/search implementation fields from detailed RPC payloads."""
    hidden = {"searchable_text", "source_digest", "content_json"}
    return {key: value for key, value in record.items() if key not in hidden}


def _emit_semantic_archive_progress(
    operation_id: str,
    logical_session_id: str,
    status: str,
    **payload: Any,
) -> None:
    """Emit advisory progress without making transport health authoritative."""
    try:
        _emit(
            "semantic_archive.progress",
            logical_session_id,
            {"operation_id": operation_id, "status": status, **payload},
        )
    except Exception:
        logger.debug("semantic archive progress transport write failed", exc_info=True)


def _generate_semantic_archive(snapshot: dict, **kwargs) -> dict:
    """Lazy import seam used by the worker-pooled create RPC and tests."""
    from agent.semantic_archive import generate_semantic_archive

    return generate_semantic_archive(snapshot, **kwargs)


def _semantic_archive_memory_status(*, config=None) -> tuple[str, str | None, float | None]:
    """Describe the existing end-of-session Memory boundary conservatively.

    Semantic generation never writes its payload to global Memory. An archived,
    inactive conversation has already crossed the normal close boundary, but
    Hermes does not persist a success receipt for that best-effort extraction.
    Keep ``not_attempted`` visible when Memory is enabled so source purge can
    retry it later instead of claiming success.
    """
    from utils import is_truthy_value

    try:
        cfg = (_load_cfg() if config is None else config) or {}
        memory_cfg = cfg.get("memory") if isinstance(cfg, dict) else None
        enabled = bool(
            isinstance(memory_cfg, dict)
            and is_truthy_value(memory_cfg.get("memory_enabled", False))
            and str(memory_cfg.get("provider") or "").strip()
        )
    except Exception:
        enabled = False
    if not enabled:
        return "disabled", None, None
    return (
        "not_attempted",
        "Memory extraction has no durable success receipt; it will be retried before source purge.",
        None,
    )


def _semantic_archive_sessions_dir(params: dict) -> Path:
    profile = (params.get("profile") or "").strip() or None
    profile_home = _profile_home(profile)
    return (
        Path(profile_home) / "sessions"
        if profile_home is not None
        else get_oria_core_home() / "sessions"
    )


def _commit_semantic_archive_memory_snapshot(
    snapshot: dict, *, profile_name: str | None = None, config=None, home: Path | None = None
) -> None:
    """Commit a stored transcript through the configured Memory provider.

    This path deliberately does not require a resumable live ``AIAgent``. The
    archive owns a verified database snapshot, so cleanup can reach the normal
    provider boundary even after the interactive agent has been released.
    """
    from utils import is_truthy_value

    cfg = (_load_cfg() if config is None else config) or {}
    memory_cfg = cfg.get("memory") if isinstance(cfg, dict) else None
    if not (
        isinstance(memory_cfg, dict)
        and is_truthy_value(memory_cfg.get("memory_enabled", False))
    ):
        raise RuntimeError("Automatic Memory is disabled.")
    provider_name = (
        str(memory_cfg.get("provider") or "").strip()
        if isinstance(memory_cfg, dict)
        else ""
    )
    if not provider_name:
        raise RuntimeError("No automatic Memory provider is configured.")

    from plugins.memory import load_memory_provider

    provider = load_memory_provider(provider_name)
    if provider is None or not provider.is_available():
        raise RuntimeError(f"Memory provider '{provider_name}' is unavailable.")

    sessions = snapshot.get("sessions") or []
    first_session = sessions[0] if sessions and isinstance(sessions[0], dict) else {}
    init_kwargs = {
        "session_id": snapshot["logical_session_id"],
        "platform": "desktop",
        "hermes_home": str(get_oria_core_home() if home is None else home),
        "agent_context": "primary",
        "agent_identity": profile_name or _current_profile_name(),
        "agent_workspace": "hermes",
    }
    if first_session.get("title"):
        init_kwargs["session_title"] = first_session["title"]
    initialized = False
    try:
        provider.initialize(**init_kwargs)
        initialized = True
        provider.on_session_end(snapshot.get("messages") or [])
    finally:
        if initialized:
            provider.shutdown()


def _retry_semantic_archive_memory_boundary(
    db: Any, archive: dict, *, profile_name: str | None = None, config=None,
    home: Path | None = None, epoch: int | None = None
) -> tuple[dict, list[dict]]:
    """Retry Memory from Hermes' stored source snapshot once."""
    state = archive.get("memory_sync_state") or "not_attempted"
    configured_state, _, _ = (_semantic_archive_memory_status() if config is None
                               else _semantic_archive_memory_status(config=config))
    fence = {} if epoch is None else {"epoch": epoch, "expected_archive_id": archive["archive_id"]}
    if configured_state == "disabled":
        updated = db.set_semantic_archive_memory_sync_state(
            archive["logical_session_id"],
            state="disabled",
            error=None,
            attempted_at=time.time(),
            **fence,
        )
        return updated or archive, []
    if state in {"disabled", "completed"}:
        return archive, []
    if state == "failed" and archive.get("memory_sync_attempted_at") is not None:
        message = archive.get("memory_sync_error") or "Memory extraction retry failed"
        return archive, [{"kind": "memory_sync_warning", "message": message}]

    attempted_at = time.time()
    error = None
    try:
        snapshot = db.snapshot_semantic_archive_source(
            archive["logical_session_id"]
        )
        _commit_semantic_archive_memory_snapshot(
            snapshot, profile_name=profile_name,
            **({} if config is None else {"config": config, "home": home}),
        )
    except Exception as exc:
        error = str(exc) or exc.__class__.__name__

    updated = db.set_semantic_archive_memory_sync_state(
        archive["logical_session_id"],
        state="failed" if error else "completed",
        error=error,
        attempted_at=attempted_at,
        **fence,
    )
    archive = updated or archive
    warnings = (
        [{"kind": "memory_sync_warning", "message": error}] if error else []
    )
    return archive, warnings


def _register_semantic_archive_continuation(
    persisted: dict,
    *,
    params: dict,
) -> tuple[str, dict]:
    """Register an already-persisted archive continuation in live Gateway state."""
    sid = uuid.uuid4().hex[:8]
    key = persisted["session_id"]
    seed = _coerce_seed_history(
        [persisted["seed"]], allow_internal_hidden=True
    )
    ready = threading.Event()
    now = time.time()
    profile = (params.get("profile") or "").strip() or None
    profile_home = _profile_home(profile)
    selected_model = str(params.get("model") or "").strip()
    model_override = (
        {
            "model": selected_model,
            "provider": str(params.get("provider") or "").strip() or None,
        }
        if selected_model
        else None
    )
    with _sessions_lock:
        _sessions[sid] = {
            "agent": None,
            "agent_error": None,
            "agent_ready": ready,
            "attached_images": [],
            "close_on_disconnect": is_truthy_value(
                params.get("close_on_disconnect", False)
            ),
            "active_session_lease": None,
            "cols": int(params.get("cols", 80)),
            "created_at": now,
            "edit_snapshots": {},
            "explicit_cwd": bool(persisted.get("cwd")),
            "history": seed,
            "history_lock": threading.Lock(),
            "history_version": 0,
            "image_counter": 0,
            "cwd": persisted.get("cwd") or _completion_cwd(params),
            "workspace_kind": persisted.get("workspace_kind"),
            "project_id": persisted.get("project_id"),
            "projectless_output_directory": persisted.get(
                "projectless_output_directory"
            ),
            "inflight_turn": None,
            "last_active": now,
            "model_override": model_override,
            "create_reasoning_override": None,
            "create_service_tier_override": None,
            "parent_session_id": persisted["logical_session_id"],
            "pending_title": None,
            "profile_home": str(profile_home) if profile_home is not None else None,
            "running": False,
            "session_key": key,
            "show_reasoning": _load_show_reasoning(),
            "source": persisted.get("source") or "tui",
            "slash_worker": None,
            "tool_progress_mode": _load_tool_progress_mode(),
            "tool_started_at": {},
            "transport": current_transport() or _stdio_transport,
            "_branch_seed_persisted": True,
            "continued_from_archive_id": persisted["archive_id"],
            "continued_from_logical_session_id": persisted[
                "logical_session_id"
            ],
        }
        _register_session_cwd(_sessions[sid])
    _schedule_agent_build(sid)
    _schedule_session_cap_enforcement()
    return sid, _sessions[sid]


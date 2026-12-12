"""NewCC semantic archive RPC methods."""
from __future__ import annotations
from .method_ctx import HandlerRegistry, bind_module
_registry = HandlerRegistry()
method = _registry.method
_profile_scoped = _registry.profile_scoped


@method("session.semantic_archive.create")
@_profile_scoped
def _(rid, params: dict) -> dict:
    """Generate a fenced semantic-archive preview for an archived conversation."""
    target = str(params.get("session_id") or "").strip()
    if not target:
        return _semantic_archive_error(
            rid, 4006, "invalid_params", "session_id required"
        )

    operation_id = str(params.get("operation_id") or "").strip() or uuid.uuid4().hex
    if len(operation_id) > 128:
        return _semantic_archive_error(
            rid, 4006, "invalid_params", "operation_id is too long"
        )
    logical_session_id = target
    with _profile_db(params, writer=True) as db:
        if db is None:
            return _semantic_archive_error(
                rid, 5036, "db_unavailable", _db_error or "state.db unavailable"
            )
        try:
            resolved = db.resolve_logical_conversation(target)
        except ValueError as exc:
            return _semantic_archive_error(rid, 4007, "not_found", str(exc))
        except Exception as exc:
            return _semantic_archive_error(
                rid, 5036, "state_read_failed", f"archive lookup failed: {exc}"
            )

        logical_session_id = resolved["logical_session_id"]
        source_ids = list(resolved["source_session_ids"])
        try:
            with _sessions_lock:
                live_records = list(_sessions.values())
        except Exception as exc:
            return _semantic_archive_error(
                rid,
                5036,
                "state_read_failed",
                f"could not enumerate active sessions: {exc}",
            )
        active_ids = set()
        for session in live_records:
            if session.get("session_key"):
                active_ids.add(session["session_key"])
            agent = session.get("agent")
            agent_session_id = getattr(agent, "session_id", None)
            if agent_session_id:
                active_ids.add(agent_session_id)
        if active_ids.intersection(source_ids):
            return _semantic_archive_error(
                rid,
                4023,
                "active_session",
                "semantic archive requires an inactive conversation",
            )

        try:
            source_rows = [db.get_session(source_id) for source_id in source_ids]
        except Exception as exc:
            return _semantic_archive_error(
                rid, 5036, "state_read_failed", f"session state read failed: {exc}"
            )
        if any(row is None for row in source_rows):
            return _semantic_archive_error(
                rid, 4007, "not_found", "logical conversation is incomplete"
            )
        if any(row.get("ended_at") is None for row in source_rows):
            return _semantic_archive_error(
                rid,
                4023,
                "active_session",
                "semantic archive requires every source session to be ended",
            )
        internal_sources = {"delegation", "tool", "kanban"}
        if any(
            not bool(row.get("archived"))
            and str(row.get("source") or "").strip().lower()
            not in internal_sources
            for row in source_rows
        ):
            return _semantic_archive_error(
                rid,
                4091,
                "not_archived",
                "archive the complete logical conversation before semantic compression",
            )

        _emit_semantic_archive_progress(
            operation_id, logical_session_id, "started"
        )
        try:
            snapshot = db.snapshot_semantic_archive_source(target)
        except Exception as exc:
            _emit_semantic_archive_progress(
                operation_id,
                logical_session_id,
                "failed",
                error_kind="snapshot_failed",
            )
            return _semantic_archive_error(
                rid, 5036, "snapshot_failed", f"source snapshot failed: {exc}"
            )

        _emit_semantic_archive_progress(
            operation_id, logical_session_id, "generating"
        )
        try:
            generated = _generate_semantic_archive(snapshot)
        except ValueError as exc:
            _emit_semantic_archive_progress(
                operation_id,
                logical_session_id,
                "failed",
                error_kind="validation_failed",
            )
            return _semantic_archive_error(
                rid, 4221, "validation_failed", f"archive validation failed: {exc}"
            )
        except Exception as exc:
            _emit_semantic_archive_progress(
                operation_id,
                logical_session_id,
                "failed",
                error_kind="generation_failed",
            )
            return _semantic_archive_error(
                rid, 5037, "generation_failed", f"archive generation failed: {exc}"
            )

        _emit_semantic_archive_progress(
            operation_id, logical_session_id, "validating"
        )
        try:
            current = db.snapshot_semantic_archive_source(logical_session_id)
        except Exception as exc:
            _emit_semantic_archive_progress(
                operation_id,
                logical_session_id,
                "failed",
                error_kind="snapshot_failed",
            )
            return _semantic_archive_error(
                rid, 5036, "snapshot_failed", f"source recheck failed: {exc}"
            )
        snapshot_identity = (
            snapshot.get("source_session_ids"),
            snapshot.get("source_message_count"),
            snapshot.get("source_digest"),
        )
        current_identity = (
            current.get("source_session_ids"),
            current.get("source_message_count"),
            current.get("source_digest"),
        )
        if current_identity != snapshot_identity:
            _emit_semantic_archive_progress(
                operation_id,
                logical_session_id,
                "failed",
                error_kind="source_changed",
            )
            return _semantic_archive_error(
                rid,
                4092,
                "source_changed",
                "conversation changed during generation; generate again",
            )

        memory_state, memory_error, memory_attempted_at = (
            _semantic_archive_memory_status()
        )
        try:
            preview = db.save_semantic_archive_preview(
                snapshot=snapshot,
                content=generated["content"],
                searchable_text=generated["searchable_text"],
                generator_provider=generated.get("generator_provider"),
                generator_model=generated.get("generator_model"),
                memory_sync_state=memory_state,
                memory_sync_error=memory_error,
                memory_sync_attempted_at=memory_attempted_at,
            )
        except Exception as exc:
            _emit_semantic_archive_progress(
                operation_id,
                logical_session_id,
                "failed",
                error_kind="preview_save_failed",
            )
            return _semantic_archive_error(
                rid, 5038, "preview_save_failed", f"preview save failed: {exc}"
            )

        warnings = []
        if memory_error:
            warnings.append({"kind": "memory_sync_warning", "message": memory_error})
        _emit_semantic_archive_progress(
            operation_id, logical_session_id, "completed"
        )
        return _ok(
            rid,
            {
                "operation_id": operation_id,
                "state": "preview",
                "preview": _public_semantic_archive(preview),
                "warnings": warnings,
                "diagnostics": generated.get("diagnostics") or {},
            },
        )


@method("session.semantic_archive.get")
@_profile_scoped
def _(rid, params: dict) -> dict:
    preview_token = str(params.get("preview_token") or "").strip()
    session_id = str(params.get("session_id") or "").strip()
    if not preview_token and not session_id:
        return _semantic_archive_error(
            rid, 4006, "invalid_params", "preview_token or session_id required"
        )
    with _profile_db(params, writer=True) as db:
        if db is None:
            return _semantic_archive_error(
                rid, 5036, "db_unavailable", _db_error or "state.db unavailable"
            )
        try:
            if preview_token:
                preview = db.get_semantic_archive_preview(preview_token)
                if preview is None:
                    return _semantic_archive_error(
                        rid, 4007, "preview_not_found", "preview expired or not found"
                    )
                return _ok(
                    rid,
                    {"state": "preview", "preview": _public_semantic_archive(preview)},
                )
            archive = db.get_semantic_archive(session_id)
            if archive is None:
                return _semantic_archive_error(
                    rid, 4007, "archive_not_found", "semantic archive not found"
                )
            return _ok(
                rid,
                {
                    "state": _semantic_archive_state(archive),
                    "archive": _public_semantic_archive(archive),
                },
            )
        except Exception as exc:
            return _semantic_archive_error(
                rid, 5036, "state_read_failed", f"archive read failed: {exc}"
            )


@method("session.semantic_archive.search")
def _(rid, params: dict) -> dict:
    allowed = {"query", "limit", "profile", "session_ids"}
    extra = set(params) - allowed
    if extra:
        return _semantic_archive_error(
            rid, 4006, "invalid_params", f"unsupported search field: {sorted(extra)[0]}"
        )
    query = str(params.get("query") or "").strip()
    limit = params.get("limit", 200)
    if not query or not isinstance(limit, int) or isinstance(limit, bool) or not 1 <= limit <= 500:
        return _semantic_archive_error(rid, 4006, "invalid_params", "invalid archive search")
    session_ids = params.get("session_ids")
    if session_ids is not None:
        if (
            not isinstance(session_ids, list)
            or not 1 <= len(session_ids) <= 500
            or not all(isinstance(session_id, str) and session_id.strip() for session_id in session_ids)
        ):
            return _semantic_archive_error(
                rid, 4006, "invalid_params", "invalid archive search session ids"
            )
        session_ids = [session_id.strip() for session_id in session_ids]
        if len(set(session_ids)) != len(session_ids):
            return _semantic_archive_error(
                rid, 4006, "invalid_params", "archive search session ids must be unique"
            )
    profile = str(params.get("profile") or "").strip()
    if profile:
        try:
            from oria_core_cli.profiles import profile_exists

            profile_is_known = profile_exists(profile)
        except Exception:
            profile_is_known = False
        if not profile_is_known:
            return _semantic_archive_error(
                rid, 4007, "profile_not_found", "profile not found"
            )
    with _profile_db(params) as db:
        if db is None:
            return _db_unavailable_error(rid, code=5006)
        try:
            search_kwargs = {"limit": limit}
            if session_ids is not None:
                search_kwargs["session_ids"] = session_ids
            return _ok(
                rid,
                {"matches": db.search_semantic_archives(query, **search_kwargs)},
            )
        except Exception as exc:
            return _semantic_archive_error(rid, 5006, "search_failed", str(exc))


@method("session.semantic_archive.commit")
@_profile_scoped
def _(rid, params: dict) -> dict:
    preview_token = str(params.get("preview_token") or "").strip()
    if not preview_token:
        return _semantic_archive_error(
            rid, 4006, "invalid_params", "preview_token required"
        )
    with _profile_db(params, writer=True) as db:
        if db is None:
            return _semantic_archive_error(
                rid, 5036, "db_unavailable", _db_error or "state.db unavailable"
            )
        try:
            archive = db.commit_semantic_archive_preview(preview_token)
        except ValueError as exc:
            kind = "source_changed" if "source changed" in str(exc) else "preview_not_found"
            code = 4092 if kind == "source_changed" else 4007
            return _semantic_archive_error(rid, code, kind, str(exc))
        except Exception as exc:
            return _semantic_archive_error(
                rid, 5038, "commit_failed", f"archive commit failed: {exc}"
            )
        return _ok(
            rid,
            {
                "state": _semantic_archive_state(archive),
                "archive": _public_semantic_archive(archive),
            },
        )


@method("session.semantic_archive.cancel")
@_profile_scoped
def _(rid, params: dict) -> dict:
    preview_token = str(params.get("preview_token") or "").strip()
    session_id = str(params.get("session_id") or "").strip()
    if not preview_token and not session_id:
        return _semantic_archive_error(
            rid, 4006, "invalid_params", "preview_token or session_id required"
        )
    with _profile_db(params, writer=True) as db:
        if db is None:
            return _semantic_archive_error(
                rid, 5036, "db_unavailable", _db_error or "state.db unavailable"
            )
        preview = None
        try:
            if preview_token:
                logical_session_id = db.cancel_semantic_archive_preview(preview_token)
                if logical_session_id is None:
                    return _semantic_archive_error(
                        rid, 4007, "preview_not_found", "preview expired or not found"
                    )
                session_id = logical_session_id
                cancelled = True
            else:
                cancelled = db.cancel_semantic_archive(session_id)
        except ValueError as exc:
            message = str(exc)
            kind = (
                "cleanup_in_progress"
                if "cleanup has started" in message
                else "source_already_purged"
            )
            return _semantic_archive_error(
                rid, 4093, kind, message
            )
        except Exception as exc:
            return _semantic_archive_error(
                rid, 5038, "cancel_failed", f"archive cancel failed: {exc}"
            )
        if not cancelled and preview is None:
            return _semantic_archive_error(
                rid, 4007, "archive_not_found", "semantic archive not found"
            )
        return _ok(
            rid,
            {"cancelled": True, "logical_session_id": session_id},
        )


@method("session.semantic_archive.retain_source")
@_profile_scoped
def _(rid, params: dict) -> dict:
    session_id = str(params.get("session_id") or "").strip()
    retain = params.get("retain")
    if not session_id or not isinstance(retain, bool):
        return _semantic_archive_error(
            rid, 4006, "invalid_params", "session_id and retain boolean required"
        )
    with _profile_db(params, writer=True) as db:
        if db is None:
            return _semantic_archive_error(
                rid, 5036, "db_unavailable", _db_error or "state.db unavailable"
            )
        try:
            archive = db.set_semantic_archive_retain_source(session_id, retain)
        except Exception as exc:
            return _semantic_archive_error(
                rid, 5038, "retain_source_failed", f"retention update failed: {exc}"
            )
        if archive is None:
            return _semantic_archive_error(
                rid, 4007, "archive_not_found", "semantic archive not found"
            )
        return _ok(
            rid,
            {
                "state": _semantic_archive_state(archive),
                "archive": _public_semantic_archive(archive),
            },
        )


@method("session.semantic_archive.purge_source")
@_profile_scoped
def _(rid, params: dict) -> dict:
    session_id = str(params.get("session_id") or "").strip()
    if not session_id or params.get("confirmed") is not True:
        return _semantic_archive_error(
            rid,
            4006,
            "confirmation_required",
            "session_id and confirmed: true required",
        )
    with _profile_db(params, writer=True) as db:
        if db is None:
            return _semantic_archive_error(
                rid, 5036, "db_unavailable", _db_error or "state.db unavailable"
            )
        try:
            archive = db.get_semantic_archive(session_id)
            if archive is None:
                return _semantic_archive_error(
                    rid, 4007, "archive_not_found", "semantic archive not found"
                )
            archive, warnings = _retry_semantic_archive_memory_boundary(
                db,
                archive,
                profile_name=_response_profile_name(
                    (params.get("profile") or "").strip() or None
                ),
            )
            result = db.purge_semantic_archive_source(
                session_id,
                now=params.get("now"),
                bypass_due=True,
                sessions_dir=_semantic_archive_sessions_dir(params),
            )
        except Exception as exc:
            return _semantic_archive_error(
                rid, 5038, "purge_failed", f"source purge failed: {exc}"
            )
        if result.get("status") == "blocked":
            response = _semantic_archive_error(
                rid,
                4094,
                "purge_blocked",
                f"source purge blocked: {result.get('blocked_reason')}",
            )
            response["error"]["data"]["reason"] = result.get("blocked_reason")
            return response
        return _ok(rid, {"result": result, "warnings": warnings})


@method("session.semantic_archive.purge_due")
@_profile_scoped
def _(rid, params: dict) -> dict:
    try:
        batch_size = max(1, min(int(params.get("batch_size") or 20), 100))
        current = float(params.get("now") or time.time())
    except (TypeError, ValueError):
        return _semantic_archive_error(
            rid, 4006, "invalid_params", "invalid batch_size or now"
        )
    with _profile_db(params, writer=True) as db:
        if db is None:
            return _semantic_archive_error(
                rid, 5036, "db_unavailable", _db_error or "state.db unavailable"
            )
        warnings = []
        try:
            due = [
                archive
                for archive in db.list_semantic_archives()
                if archive.get("source_purged_at") is None
                and not archive.get("retain_source")
                and archive.get("stale_at") is None
                and archive.get("purge_after") is not None
                and archive["purge_after"] <= current
            ][:batch_size]
            for archive in due:
                _, archive_warnings = _retry_semantic_archive_memory_boundary(
                    db,
                    archive,
                    profile_name=_response_profile_name(
                        (params.get("profile") or "").strip() or None
                    ),
                )
                warnings.extend(archive_warnings)
            result = db.purge_due_semantic_archives(
                now=current,
                batch_size=batch_size,
                sessions_dir=_semantic_archive_sessions_dir(params),
            )
        except Exception as exc:
            return _semantic_archive_error(
                rid, 5038, "purge_due_failed", f"due cleanup failed: {exc}"
            )
        return _ok(rid, {"result": result, "warnings": warnings})


@method("session.semantic_archive.export_source")
@_profile_scoped
def _(rid, params: dict) -> dict:
    session_id = str(params.get("session_id") or "").strip()
    if not session_id:
        return _semantic_archive_error(
            rid, 4006, "invalid_params", "session_id required"
        )
    with _profile_db(params, writer=True) as db:
        if db is None:
            return _semantic_archive_error(
                rid, 5036, "db_unavailable", _db_error or "state.db unavailable"
            )
        try:
            exported = db.export_semantic_archive_source(session_id)
        except ValueError as exc:
            return _semantic_archive_error(
                rid, 4095, "source_export_unavailable", str(exc)
            )
        except Exception as exc:
            return _semantic_archive_error(
                rid, 5038, "source_export_failed", f"source export failed: {exc}"
            )
        return _ok(rid, {"export": exported})


@method("session.semantic_archive.continue")
@_profile_scoped
def _(rid, params: dict) -> dict:
    """Create a new task from a lossy archive without restoring its source."""
    from oria_core_state_semantic_archive import semantic_archive_continuation_seed

    session_id = str(params.get("session_id") or "").strip()
    if not session_id:
        return _semantic_archive_error(
            rid, 4006, "invalid_params", "session_id required"
        )
    with _profile_db(params, writer=True) as db:
        if db is None:
            return _semantic_archive_error(
                rid, 5036, "db_unavailable", _db_error or "state.db unavailable"
            )
        try:
            archive = db.get_semantic_archive(session_id)
        except Exception as exc:
            return _semantic_archive_error(
                rid, 5036, "state_read_failed", f"archive read failed: {exc}"
            )
        if archive is None:
            return _semantic_archive_error(
                rid, 4007, "archive_not_found", "semantic archive not found"
            )
        if archive.get("stale_at") is not None or archive.get("stale_reason"):
            return _semantic_archive_error(
                rid,
                4096,
                "archive_stale",
                "stale semantic archive must be regenerated before continuing",
            )

        new_key = _new_session_key()
        profile = (params.get("profile") or "").strip() or None
        profile_home = _profile_home(profile)
        source = _resolve_session_source(
            str(params.get("source") or "").strip() or "tui"
        )
        selected_model = str(params.get("model") or "").strip() or _resolve_model()
        try:
            seed = semantic_archive_continuation_seed(archive)
            persisted = db.create_semantic_archive_continuation(
                session_id,
                new_session_id=new_key,
                seed_content=seed,
                source=source,
                model=selected_model,
                title=str(params.get("title") or "").strip() or None,
                profile_name=(Path(profile_home).name if profile_home else None),
            )
            public_sid, live_session = _register_semantic_archive_continuation(
                persisted,
                params=params,
            )
        except ValueError as exc:
            return _semantic_archive_error(
                rid, 4096, "archive_not_continuable", str(exc)
            )
        except Exception as exc:
            # The state helper commits before live registration. If the latter
            # fails, remove only the brand-new continuation so the RPC cannot
            # report failure while leaving a phantom task behind.
            try:
                db.delete_session(new_key)
            except Exception:
                logger.debug("failed to roll back archive continuation", exc_info=True)
            return _semantic_archive_error(
                rid, 5038, "continue_failed", f"archive continuation failed: {exc}"
            )

        workspace_kind = persisted["workspace_kind"]
        project_id = persisted["project_id"]
        effective_cwd = persisted["cwd"]
        output_directory = persisted["projectless_output_directory"]
        info = _fallback_session_info(live_session)
        info["cwd"] = effective_cwd
        info["projectless_output_directory"] = output_directory
        if workspace_kind == "projectless":
            info["project"] = None
        return _ok(
            rid,
            {
                "session_id": public_sid,
                "stored_session_id": new_key,
                "archive_id": persisted["archive_id"],
                "continued_from_logical_session_id": persisted[
                    "logical_session_id"
                ],
                "title": persisted["title"],
                "workspace_kind": workspace_kind,
                "project_id": project_id,
                "cwd": effective_cwd if workspace_kind == "project" else None,
                "info": info,
                "messages": [],
                "lossy": True,
                "restored": False,
            },
        )


@method("session.semantic_archive.continuation.discard")
def _(rid, params: dict) -> dict:
    """Delete a rejected archive continuation without exposing generic deletion."""
    sid = str(params.get("session_id") or "").strip()
    stored_sid = str(params.get("stored_session_id") or "").strip()
    if bool(sid) == bool(stored_sid):
        return _err(rid, 4006, "exactly one continuation session identifier is required")

    if sid:
        if set(params) - {"session_id", "profile"}:
            return _err(rid, 4006, "invalid live continuation parameters")
        session, err = _sess_nowait({"session_id": sid}, rid)
        if err:
            return err
        session_key = str(session.get("session_key") or "").strip()
        profile_home = session.get("profile_home")
        if "profile" in params:
            with _profile_authority_scope(params) as authority:
                if (str(authority.home) if authority.home is not None else None) != profile_home:
                    return _err(rid, 4007, "archive continuation not found")
        db_context = _session_db(session)
    else:
        if set(params) != {"stored_session_id", "profile"}:
            return _err(
                rid,
                4006,
                "stored_session_id rollback requires the inherited profile",
            )
        with _profile_authority_scope(params) as authority:
            profile_home = authority.home
        session_key = stored_sid
        try:
            live_match = _find_live_session_by_identity(session_key, profile_home)
        except Exception as exc:
            return _err(rid, 5036, f"continuation live-session lookup failed: {exc}")
        if live_match is None:
            sid, session = "", None
        else:
            sid, session = live_match
        db_context = _profile_db(params, writer=True)

    if not session_key:
        return _err(rid, 4007, "archive continuation not found")
    sessions_dir = (
        Path(profile_home) / "sessions"
        if profile_home
        else get_oria_core_home() / "sessions"
    )
    with db_context as db:
        if db is None:
            return _db_unavailable_error(rid, code=5036)
        try:
            archive_id = db.get_session_model_config_value(
                session_key, "_continued_from_archive_id"
            )
        except Exception as exc:
            return _err(rid, 5036, f"archive continuation validation failed: {exc}")
        if not isinstance(archive_id, str) or not archive_id.strip():
            return _err(rid, 4007, "session is not an archive continuation")
        try:
            deleted = db.delete_session(session_key, sessions_dir=sessions_dir)
        except Exception as exc:
            return _err(rid, 5036, f"archive continuation discard failed: {exc}")
        if not deleted:
            return _err(rid, 4007, "archive continuation not found")

    if session is not None:
        with _session_resume_lock:
            popped = _pop_session_by_id(sid) if _sessions.get(sid) is session else None
        try:
            _teardown_popped_session(
                popped, end_reason="semantic_archive_continuation_discarded"
            )
        except Exception as exc:
            return _err(
                rid,
                5036,
                f"archive continuation live teardown failed after durable delete: {exc}",
            )

    result = {"discarded": True}
    if sid:
        result["session_id"] = sid
    if stored_sid:
        result["stored_session_id"] = stored_sid
    return _ok(rid, result)


def register(server):
    bind_module(globals(), server, skip=("_",))

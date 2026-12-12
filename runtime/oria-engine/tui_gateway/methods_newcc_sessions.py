"""NewCC session, approval and durable queue RPC extensions."""
from __future__ import annotations
from .method_ctx import HandlerRegistry, bind_module
_SESSION_MODES = {
    "default": {
        "id": "default",
        "name": "Strict",
        "description": "Ask before edits.",
        "approval_mode": "manual",
    },
    "accept_edits": {
        "id": "accept_edits",
        "name": "Standard",
        "description": "Use Hermes smart approvals for routine workspace edits.",
        "approval_mode": "smart",
    },
    "dont_ask": {
        "id": "dont_ask",
        "name": "Full access",
        "description": "Allow this Hermes session to run without approval prompts except hard safety blocks.",
        "approval_mode": "off",
    },
}

_registry = HandlerRegistry()
method = _registry.method
_profile_scoped = _registry.profile_scoped




@method('approval.respond')
def _(rid, params: dict) -> dict:
    session, err = _sess(params, rid)
    if err:
        return err
    choice = str(params.get('choice', 'deny')).strip().lower()
    if choice not in {'once', 'session', 'always', 'deny'}:
        return _err(rid, 4004, 'invalid approval choice')
    approval_id = params.get('approval_id')
    request_id = params.get('request_id')
    if approval_id is not None and (not str(approval_id).strip()):
        return _err(rid, 4004, 'approval_id must be non-empty')
    if request_id is not None and (not str(request_id).strip()):
        return _err(rid, 4004, 'request_id must be non-empty')
    relayed = _relay_compute_host_legacy_response(rid, params, 'approval')
    if relayed is not None:
        return relayed
    try:
        from tools.approval import resolve_gateway_approval
        identity_kwargs = {}
        if approval_id is not None:
            identity_kwargs['approval_id'] = str(approval_id).strip()
        elif request_id is not None:
            identity_kwargs['request_id'] = str(request_id).strip()
        resolved = resolve_gateway_approval(session['session_key'], choice, resolve_all=params.get('all', False), **identity_kwargs)
        result = {'resolved': resolved}
        if approval_id is not None:
            result.update(approval_id=str(approval_id).strip(), choice=choice)
        return _ok(rid, result)
    except Exception as e:
        return _err(rid, 5004, str(e))


@method("approval.list")
def _(rid, params: dict) -> dict:
    session, err = _sess_nowait(params, rid)
    if err:
        return err
    try:
        from tools.approval import list_gateway_approvals

        return _ok(
            rid,
            {"approvals": list_gateway_approvals(session["session_key"])},
        )
    except Exception as e:
        return _err(rid, 5004, str(e))


def _session_mode_state(session: dict) -> dict:
    current = str(session.get("permission_mode") or "default").strip()
    if current not in _SESSION_MODES:
        current = "default"
    return {
        "current_mode_id": current,
        "available_modes": [
            {
                "id": entry["id"],
                "name": entry["name"],
                "description": entry["description"],
            }
            for entry in _SESSION_MODES.values()
        ],
    }


def _set_session_mode(session: dict, mode_id: str) -> None:
    from tools.approval import (
        clear_session_approval_mode,
        disable_session_yolo,
        enable_session_yolo,
        set_session_approval_mode,
    )

    session_key = str(session.get("session_key") or "")
    session["permission_mode"] = mode_id
    if mode_id == "default":
        disable_session_yolo(session_key)
        clear_session_approval_mode(session_key)
    else:
        set_session_approval_mode(session_key, str(_SESSION_MODES[mode_id]["approval_mode"]))
        if mode_id == "dont_ask":
            enable_session_yolo(session_key)
        else:
            disable_session_yolo(session_key)


@method("session.mode.get")
def _(rid, params: dict, _state=_session_mode_state) -> dict:
    session = _sessions.get(str(params.get("session_id") or ""))
    if not session:
        return _err(rid, 4001, "no active session")
    return _ok(rid, _state(session))


@method("session.mode.set")
def _(
    rid,
    params: dict,
    _modes=_SESSION_MODES,
    _apply=_set_session_mode,
    _state=_session_mode_state,
) -> dict:
    sid = str(params.get("session_id") or "")
    session = _sessions.get(sid)
    if not session:
        return _err(rid, 4001, "no active session")
    mode_id = str(params.get("mode_id") or "").strip()
    if mode_id not in _modes:
        return _err(
            rid,
            4002,
            f"unknown session mode: {mode_id}; pick one of default|accept_edits|dont_ask",
        )
    _apply(session, mode_id)
    agent = session.get("agent")
    if agent is not None:
        _emit("session.info", sid, _session_info(agent, session))
    return _ok(rid, _state(session))


@method('session.create')
def _(rid, params: dict) -> dict:
    sid = uuid.uuid4().hex[:8]
    key = _new_session_key()
    cols = int(params.get('cols', 80))
    history = _coerce_seed_history(params.get('messages'))
    title = str(params.get('title') or '').strip()
    parent_session_id = str(params.get('parent_session_id') or '').strip() or None
    source = _resolve_session_source(str(params.get('source') or '').strip() or None)
    try:
        skills = _create_skill_names(params)
        profile_authority = _resolve_profile_authority(params.get('profile'))
    except ValueError as exc:
        return _err(rid, 4006, str(exc))
    profile = profile_authority.name
    profile_home = profile_authority.home
    explicit_workspace_identity = _request_requires_explicit_workspace_identity(params)
    if explicit_workspace_identity:
        try:
            workspace = _desktop_workspace_identity(params, session_key=key, profile_home=profile_home, profile_name=profile)
        except ValueError as exc:
            return _err(rid, 4006, str(exc))
        explicit_cwd = workspace['workspace_kind'] == 'project'
        resolved_cwd = workspace['cwd']
    else:
        explicit_cwd, resolved_cwd, _remote_cwd = _resolve_create_cwd(params, source, profile_home)
        workspace = {'workspace_kind': 'project' if explicit_cwd else 'projectless', 'project_id': None, 'cwd': resolved_cwd, 'projectless_output_directory': None}
    _enable_gateway_prompts()
    create_model = str(params.get('model') or '').strip()
    session_model_override = {'model': create_model, 'provider': str(params.get('provider') or '').strip() or None} if create_model else None
    composer_override_profile = None
    if session_model_override and is_truthy_value(params.get("follow_profile_config", False)):
        with _session_profile_runtime_scope({"profile_home": str(profile_home) if profile_home else None}):
            profile_model, profile_provider = _config_model_target()
        composer_override_profile = {"model": profile_model, "provider": profile_provider}
    create_reasoning_override = None
    if (effort := str(params.get('reasoning_effort') or '').strip()):
        try:
            from oria_core_constants import parse_reasoning_effort
            create_reasoning_override = parse_reasoning_effort(effort)
        except Exception:
            create_reasoning_override = None
    create_service_tier_override = None
    if 'fast' in params:
        create_service_tier_override = 'priority' if is_truthy_value(params.get('fast')) else ''
    ready = threading.Event()
    now = time.time()
    lease = None
    with _sessions_lock:
        _sessions[sid] = {'agent': None, 'agent_error': None, 'agent_ready': ready, 'attached_images': [], 'close_on_disconnect': is_truthy_value(params.get('close_on_disconnect', False)), 'active_session_lease': lease, 'cols': cols, 'created_at': now, 'edit_snapshots': {}, 'explicit_cwd': explicit_cwd, 'history': history, 'history_lock': threading.Lock(), 'history_version': 0, 'image_counter': 0, 'cwd': resolved_cwd, 'inflight_turn': None, 'last_active': now, 'model_override': session_model_override, 'composer_override_profile': composer_override_profile, 'follow_profile_config': is_truthy_value(params.get('follow_profile_config', False)), 'seeded': bool(history), 'auth_user_id': _transport_auth_user_id(current_transport()), 'create_reasoning_override': create_reasoning_override, 'create_service_tier_override': create_service_tier_override, 'parent_session_id': parent_session_id, 'pending_title': title or None, 'pending_hidden': is_truthy_value(params.get('hidden', False)), 'profile_home': str(profile_home) if profile_home is not None else None, 'running': False, 'session_key': key, 'show_reasoning': _load_show_reasoning(), 'source': source, 'workspace_kind': workspace['workspace_kind'], 'project_id': workspace['project_id'], 'projectless_output_directory': workspace['projectless_output_directory'], '_explicit_workspace_identity': explicit_workspace_identity, 'slash_worker': None, 'tool_progress_mode': _load_tool_progress_mode(), 'tool_started_at': {}, 'transport': current_transport() or _stdio_transport}
        _sessions[sid]["skills"] = skills
        _register_session_cwd(_sessions[sid])
    _schedule_agent_build(sid)
    _schedule_session_cap_enforcement()
    return _ok(rid, {'session_id': sid, 'stored_session_id': key, 'workspace_kind': workspace['workspace_kind'], 'project_id': workspace['project_id'], 'cwd': resolved_cwd if workspace['workspace_kind'] == 'project' else None, 'message_count': len(history), 'messages': _history_to_messages(history), 'info': {'model': session_model_override.get('model') if session_model_override else _resolve_model(), **({'provider': session_model_override['provider']} if session_model_override and session_model_override.get('provider') else {}), 'tools': {}, 'skills': {}, 'cwd': _sessions[sid]['cwd'], 'branch': _git_branch_for_cwd(_sessions[sid]['cwd']), 'project': _project_info_for_cwd(_sessions[sid]['cwd'], _profile_projects_db_path(profile_home)) if workspace['workspace_kind'] == 'project' else None, 'lazy': True, 'desktop_contract': DESKTOP_BACKEND_CONTRACT, 'profile_name': _response_profile_name(profile)}})


@method('session.list')
@_profile_scoped
def _(rid, params: dict) -> dict:
    with _profile_db(params, writer=True) as db:
        if db is None:
            return _db_unavailable_error(rid, code=5006)
        try:
            archived = str(params.get('archived') or 'exclude')
            if archived not in {'exclude', 'only', 'include'}:
                return _err(rid, 4006, 'archived must be exclude, only, or include')
            deny = frozenset({'kanban', 'tool'})
            title_lookup = str(params.get('title') or '').strip()
            if title_lookup:
                row = db.get_session_by_title(title_lookup)
                if not row or row.get('archived') or (row.get('source') or '').strip().lower() in deny:
                    return _ok(rid, {'sessions': []})
                try:
                    tip = db.resolve_resume_session_id(row['id']) or row['id']
                except Exception:
                    tip = row['id']
                tip_row = db.get_session(tip) or row if tip != row['id'] else row
                return _ok(rid, {'sessions': [{'id': row['id'], 'resolved_id': tip, 'title': row.get('title') or '', 'preview': tip_row.get('preview') or '', 'started_at': row.get('started_at') or 0, 'message_count': tip_row.get('message_count') or 0, 'source': row.get('source') or ''}]})
            limit = int(params.get('limit', 200) or 200)
            include_hidden = is_truthy_value(params.get('include_hidden', False))
            fetch_limit = max(limit * 2, 200)
            rows = [s for s in db.list_sessions_rich(source=None, limit=fetch_limit, order_by_last_active=True, compact_rows=True, include_archived=archived == 'include', archived_only=archived == 'only', **{'include_hidden': True} if include_hidden else {}) if (s.get('source') or '').strip().lower() not in deny][:limit]
            requested_profile = params.get('profile')
            profile = requested_profile.strip() if isinstance(requested_profile, str) and requested_profile.strip() else None
            configured_catalog = _configured_provider_catalog(profile)
            semantic_by_session = {}
            list_archives = getattr(db, 'list_semantic_archives', None)
            if callable(list_archives):
                try:
                    for archive in list_archives():
                        for source_id in archive.get('source_session_ids') or []:
                            semantic_by_session[source_id] = archive
                except Exception:
                    logger.debug('session.list semantic archive projection failed', exc_info=True)
            from oria_core_session_workspace import migrate_legacy_workspace_identity, normalize_workspace_identity
            sessions = []
            for row in rows:
                if row.get('workspace_kind') is None:
                    identity = migrate_legacy_workspace_identity(source=str(row.get('source') or ''), cwd=row.get('cwd'))
                else:
                    identity = normalize_workspace_identity(source=str(row.get('source') or ''), cwd=row.get('cwd'), workspace_kind=row.get('workspace_kind'), project_id=row.get('project_id'), projectless_output_directory=row.get('projectless_output_directory'))
                public_project_id = identity.project_id
                if identity.workspace_kind == 'project' and public_project_id is None:
                    public_project_id = str(row.get('git_repo_root') or identity.cwd or '').strip() or None
                item = {'id': row['id'], 'stored_session_id': row['id'], 'parent_session_id': row.get('parent_session_id'), 'profile': _response_profile_name((params.get('profile') or '').strip() or None), 'title': row.get('title') or '', 'preview': row.get('preview') or '', 'started_at': row.get('started_at') or 0, 'message_count': row.get('message_count') or 0, 'source': row.get('source') or '', 'archived': bool(row.get('archived')), 'pinned': bool(row.get('pinned')), 'workspace_kind': identity.workspace_kind, 'project_id': public_project_id, 'cwd': identity.cwd if identity.workspace_kind == 'project' else None}
                if (archive := semantic_by_session.get(row['id'])):
                    item['semantic_archive'] = _semantic_archive_projection(archive)
                if row.get('handoff_workflow_id'):
                    item['workflow_id'] = row['handoff_workflow_id']
                if row.get('handoff_id'):
                    item['handoff_id'] = row['handoff_id']
                if row.get('handoff_from_session_id'):
                    item['handoff_from'] = {'profile': row.get('handoff_from_profile'), 'stored_session_id': row['handoff_from_session_id']}
                if row.get('handoff_ordinal') is not None:
                    item['handoff_ordinal'] = row['handoff_ordinal']
                raw_context = row.get('handoff_context_json')
                if raw_context is not None:
                    try:
                        context = json.loads(raw_context) if isinstance(raw_context, str) else raw_context
                    except (TypeError, json.JSONDecodeError):
                        context = None
                    if isinstance(context, dict):
                        item['handoff_context'] = context
                provider_identity = _session_provider_identity_projection(profile=profile, row=row, db=db, configured_catalog=configured_catalog)
                if provider_identity is not None:
                    item['provider_identity'] = provider_identity
                sessions.append(item)
            return _ok(rid, {'sessions': sessions})
        except Exception as e:
            return _err(rid, 5006, str(e))


@method("session.metadata.update")
def _(rid, params: dict) -> dict:
    """Update user-owned metadata on an inactive or live durable session."""
    allowed = {"session_id", "title", "pinned", "profile"}
    extra = set(params) - allowed
    if extra:
        return _err(rid, 4006, f"unsupported metadata field: {sorted(extra)[0]}")

    target = params.get("session_id")
    if not isinstance(target, str) or not target.strip():
        return _err(rid, 4006, "session_id required")
    target = target.strip()
    if "title" not in params and "pinned" not in params:
        return _err(rid, 4006, "title or pinned required")

    title = params.get("title")
    if "title" in params and (not isinstance(title, str) or not title.strip()):
        return _err(rid, 4006, "non-empty title required")
    pinned = params.get("pinned")
    if "pinned" in params and not isinstance(pinned, bool):
        return _err(rid, 4006, "pinned boolean required")

    with _profile_db(params, writer=True) as db:
        if db is None:
            return _db_unavailable_error(rid, code=5036)
        try:
            row = db.get_session(target)
            if row is None:
                return _err(rid, 4007, "session not found")
            if "title" in params:
                cleaned_title = db.sanitize_title(title)
                if not cleaned_title:
                    return _err(rid, 4006, "non-empty title required")
            if "title" in params and "pinned" in params:
                db.set_session_title_and_pinned(target, cleaned_title, pinned)
            elif "title" in params:
                db.set_session_title(target, cleaned_title)
            elif "pinned" in params:
                db.set_session_pinned(target, pinned)
            row = db.get_session(target)
        except ValueError as e:
            return _err(rid, 4006, str(e))
        except Exception as e:
            return _err(rid, 5036, f"metadata update failed: {e}")
        if row is None:
            return _err(rid, 4007, "session not found")
        return _ok(
            rid,
            {
                "session": {
                    "id": row["id"],
                    "title": row.get("title") or "",
                    "pinned": bool(row.get("pinned")),
                }
            },
        )


@method("session.export")
def _(rid, params: dict) -> dict:
    """Return a versioned, allow-listed JSON projection of one conversation."""
    allowed = {"session_id", "profile"}
    extra = set(params) - allowed
    if extra:
        return _err(rid, 4006, f"unsupported export field: {sorted(extra)[0]}")
    target = params.get("session_id")
    if not isinstance(target, str) or not target.strip():
        return _err(rid, 4006, "session_id required")
    target = target.strip()

    with _profile_db(params, writer=True) as db:
        if db is None:
            return _db_unavailable_error(rid, code=5036)
        try:
            row = db.get_session(target)
            if row is None:
                return _err(rid, 4007, "session not found")
            history = db.get_messages_as_conversation(
                target, include_ancestors=True, include_row_ids=True
            )
        except Exception as e:
            return _err(rid, 5036, f"session export failed: {e}")

    from datetime import timezone

    profile = (params.get("profile") or "").strip() or None
    return _ok(
        rid,
        {
            "export": {
                "schema_version": 1,
                "exported_at": datetime.now(timezone.utc).isoformat(),
                "session": {
                    "id": row["id"],
                    "title": row.get("title") or "",
                    "cwd": row.get("cwd"),
                    "profile": _response_profile_name(profile),
                    "source": row.get("source") or "",
                    "started_at": row.get("started_at"),
                    "updated_at": row.get("last_activity_at") or row.get("started_at"),
                    "archived": bool(row.get("archived")),
                    "pinned": bool(row.get("pinned")),
                },
                "messages": _history_to_messages(history),
            }
        },
    )






@method('session.workspace.move')
def _(rid, params: dict) -> dict:
    """Re-home a STORED session's workspace into another folder/project.

    Unlike ``session.cwd.set`` (which acts on a live runtime session by its UI
    id), this targets a persisted row by ``session_key`` so the desktop can fix
    a session that was created in the wrong directory — no live agent required.
    The git branch/root columns are REPLACED (not merely enriched), because the
    whole point of the move is to change which project claims the session; a
    stale ``git_repo_root`` would keep it grouped under the project it left.

    A live agent bound to the row follows through the runtime path too, so its
    terminal/file tools re-anchor immediately once the current turn is idle.
    """
    target = str(params.get('session_key') or '').strip()
    if not target:
        return _err(rid, 4007, 'session_key required')
    explicit_workspace_move = 'workspace_kind' in params
    target_workspace_kind = params.get('workspace_kind')
    project_id = str(params.get('project_id') or '').strip()
    project_is_auto = params.get('project_is_auto')
    if explicit_workspace_move:
        if target_workspace_kind not in {'project', 'projectless'}:
            return _err(rid, 4017, 'workspace move target must be project or projectless')
        if target_workspace_kind == 'project':
            if not project_id:
                return _err(rid, 4017, 'project_id required')
            if type(project_is_auto) is not bool:
                return _err(rid, 4017, 'project_is_auto must be a boolean')
        elif project_id or params.get('cwd') not in (None, ''):
            return _err(rid, 4017, 'projectless target cannot provide project_id or cwd')
    raw = str(params.get('cwd', '') or '').strip()
    if target_workspace_kind != 'projectless' and (not raw):
        return _err(rid, 4016, 'cwd required')
    resolved = ''
    projectless_output_directory = None
    if target_workspace_kind != 'projectless':
        from oria_core_constants import translate_cwd_for_wsl_backend
        resolved = os.path.abspath(os.path.expanduser(translate_cwd_for_wsl_backend(raw)))
        if not os.path.isdir(resolved):
            return _err(rid, 4017, f'working directory does not exist: {raw}')
    live = None
    live_sid = ''
    with _sessions_lock:
        for sid, sess in list(_sessions.items()):
            if sess.get('session_key') == target:
                live, live_sid = (sess, sid)
                break
    if live is not None and live.get('running'):
        return _err(rid, 4009, 'session busy')
    if target_workspace_kind == 'projectless':
        from oria_core_session_workspace import create_managed_projectless_workspace
        managed = create_managed_projectless_workspace(target)
        resolved = str(managed.work)
        projectless_output_directory = str(managed.outputs)
    branch = _git_branch_for_cwd(resolved)
    root = _git_common_repo_root_for_cwd(resolved)
    with _profile_db(params, writer=True) as db:
        if db is None:
            return _db_unavailable_error(rid, code=5007)
        row_exists = bool(db.get_session(target))
        if not row_exists and live is None:
            return _err(rid, 4007, 'session not found')
        if row_exists:
            try:
                if explicit_workspace_move:
                    if target_workspace_kind == 'project':
                        from tui_gateway.project_tree import _path_key
                        tree, _active_id = _build_project_tree(db, preview_limit=0, hydrate=False, session_limit=2000, include_discovered=True, profile=str(params.get('profile') or '').strip() or None)
                        target_node = next((item for item in tree['projects'] if item.get('id') == project_id and bool(item.get('isAuto')) is project_is_auto and (_path_key(str(item.get('path') or '')) == _path_key(resolved))), None)
                        if target_node is None:
                            return _err(rid, 4017, 'project id/path mismatch')
                    db.move_session_workspace(target, cwd=resolved, workspace_kind=target_workspace_kind, project_id=project_id or None, projectless_output_directory=projectless_output_directory, git_branch=branch, git_repo_root=root)
                else:
                    db.update_session_cwd(target, resolved, branch, root, replace_git_meta=True)
            except Exception as e:
                return _err(rid, 5007, f'move failed: {e}')
    if live is not None:
        try:
            _set_session_cwd(live, resolved)
        except ValueError as e:
            return _err(rid, 4017, str(e))
        if explicit_workspace_move:
            live['workspace_kind'] = target_workspace_kind
            live['project_id'] = project_id or None
            live['projectless_output_directory'] = projectless_output_directory
            live['_explicit_workspace_identity'] = True
        agent = live.get('agent')
        info = _session_info(agent, live) if agent is not None else {'cwd': resolved, 'branch': branch, 'project': _project_info_for_cwd(resolved, _profile_projects_db_path(live.get('profile_home'))), 'lazy': True}
        _emit('session.info', live_sid, info)
    return _ok(rid, {'cwd': resolved, 'branch': branch, 'git_repo_root': root, **({'workspace_kind': target_workspace_kind, 'project_id': project_id or None, 'projectless_output_directory': projectless_output_directory} if explicit_workspace_move else {})})


























@method("session.activity.tree")
def _(rid, params: dict) -> dict:
    """Fail-closed activity snapshot for one durable session tree."""
    allowed = {"stored_session_id", "profile"}
    extra = set(params) - allowed
    if extra:
        return _err(rid, 4006, f"unsupported activity field: {sorted(extra)[0]}")
    target = params.get("stored_session_id")
    if not isinstance(target, str) or not target.strip():
        return _err(rid, 4006, "stored_session_id required")
    target = target.strip()

    with _profile_db(params, writer=True) as db:
        if db is None:
            return _db_unavailable_error(rid, code=5036)
        try:
            if db.get_session(target) is None:
                return _err(rid, 4007, "session not found")
        except Exception as e:
            return _err(rid, 5036, f"activity tree lookup failed: {e}")

    try:
        with _sessions_lock:
            snapshot = list(_sessions.items())
        from tools.delegate_tool import list_active_subagents

        active_subagents = list_active_subagents()
    except Exception as e:
        return _err(rid, 5036, f"activity tree enumeration failed: {e}")

    identities = {target}
    child_ids = set()
    live_ids = []
    live_records = []
    changed = True
    while changed:
        changed = False
        for live_id, session in snapshot:
            stored_id = str(session.get("session_key") or "").strip()
            agent_id = str(getattr(session.get("agent"), "session_id", "") or "").strip()
            parent_id = str(session.get("parent_session_id") or "").strip()
            if stored_id in identities or agent_id in identities or parent_id in identities:
                before = len(identities)
                identities.update(value for value in (live_id, stored_id, agent_id) if value)
                if parent_id in identities and stored_id and stored_id != target:
                    child_ids.add(stored_id)
                if len(identities) != before:
                    changed = True
                if not session.get("_finalized") and live_id not in live_ids:
                    live_ids.append(live_id)
                    live_records.append((live_id, session, stored_id))

    reasons = []
    for _live_id, session, stored_id in live_records:
        if stored_id == target and (
            session.get("running")
            or (
                isinstance(session.get("inflight_turn"), dict)
                and session["inflight_turn"].get("status") != "error"
            )
        ):
            if "root-inflight" not in reasons:
                reasons.append("root-inflight")
        elif stored_id != target and "live-descendant" not in reasons:
            reasons.append("live-descendant")

    for subagent in active_subagents:
        parent_id = str(subagent.get("parent_id") or "").strip()
        child_id = str(subagent.get("subagent_id") or "").strip()
        if parent_id in identities or child_id in identities:
            if child_id:
                identities.add(child_id)
                child_ids.add(child_id)
            if "active-subagent" not in reasons:
                reasons.append("active-subagent")

    return _ok(
        rid,
        {
            "active": bool(reasons),
            "reasons": reasons,
            "live_session_ids": sorted(live_ids),
            "child_session_ids": sorted(child_ids),
        },
    )


@method('session.delete')
def _(rid, params: dict) -> dict:
    """Delete a stored session and its on-disk transcript files.

    Used by the TUI resume picker (``d`` key) so users can prune old
    sessions without dropping to the CLI.  Refuses to delete a session
    that is currently active in this gateway process — those rows are
    still being written to and removing them out from under the live
    agent corrupts message ordering and trips FK constraints when the
    next message append flushes.

    Honors ``params.profile`` so app-global remote mode deletes from the
    focused profile's ``state.db`` + sessions dir (mirrors ``session.resume``).
    """
    target = params.get('session_id', '')
    if not target:
        return _err(rid, 4006, 'session_id required')
    try:
        with _sessions_lock:
            snapshot = list(_sessions.values())
    except Exception as e:
        return _err(rid, 5036, f'could not enumerate active sessions: {e}')
    active = {s.get('session_key') for s in snapshot if s.get('session_key')}
    active.update((agent_session_id for session in snapshot if (agent_session_id := getattr(session.get('agent'), 'session_id', None))))
    profile = (params.get('profile') or '').strip() or None
    profile_home = _profile_home(profile)
    with _profile_db(params, writer=True) as db:
        if db is None:
            return _db_unavailable_error(rid, code=5036)
        get_targets = getattr(db, 'get_session_delete_targets', None)
        try:
            delete_targets = list(get_targets(target)) if callable(get_targets) else [target]
        except Exception as e:
            return _err(rid, 5036, f'delete target resolution failed: {e}')
        if not delete_targets:
            return _err(rid, 4007, 'session not found')
        if active.intersection(delete_targets):
            return _err(rid, 4023, 'cannot delete an active session in the logical conversation')
        if profile_home is not None:
            sessions_dir = Path(profile_home) / 'sessions'
        else:
            sessions_dir = get_oria_core_home() / 'sessions'
        try:
            delete_kwargs = {'sessions_dir': sessions_dir}
            if callable(get_targets):
                delete_kwargs['expected_delete_ids'] = delete_targets
            deleted = db.delete_session(target, **delete_kwargs)
        except Exception as e:
            return _err(rid, 5036, f'delete failed: {e}')
        if not deleted:
            return _err(rid, 4007, 'session not found')
        return _ok(rid, {'deleted': target})


@method('session.compress')
def _(rid, params: dict) -> dict:
    session, err = _sess_nowait(params, rid)
    if err:
        return err
    assert session is not None
    if _session_uses_compute_host(session):
        sid = str(params.get('session_id') or '')
        focus_topic = str(params.get('focus_topic', '') or '').strip()
        command = '/compress' + (f' {focus_topic}' if focus_topic else '')
        try:
            ack = _send_compute_host_control(sid, route_name='session.compress', command=command, wait=True, timeout=120.0)
        except Exception as exc:
            return _err(rid, 5019, f'compute-host compress failed: {exc}')
        if ack.get('type') in {'control.error', 'error'}:
            return _err(rid, 4009, str(ack.get('message') or 'compute-host compress failed'))
        _apply_compute_host_metadata_mirror(session, ack)
        host_result = ack.get('result')
        if isinstance(host_result, dict):
            return _ok(rid, {**host_result, 'turn_isolation': True})
        host_info = ack.get('session_info') if isinstance(ack.get('session_info'), dict) else {}
        host_messages = _history_to_transcript_replacement_messages(ack.get('messages')) if isinstance(ack.get('messages'), list) else []
        host_ack = {key: value for key, value in ack.items() if key != 'messages'}
        return _ok(rid, {'status': 'compressed', 'turn_isolation': True, 'host_ack': host_ack, 'info': host_info, 'messages': host_messages, 'usage': host_info.get('usage') if isinstance(host_info.get('usage'), dict) else {}})
    session, err = _sess(params, rid)
    if err:
        return err
    if session.get('running'):
        return _err(rid, 4009, 'session busy — /interrupt the current turn before /compress')
    from agent.conversation_compression import finalize_context_engine_compression_notification
    sid = params.get('session_id', '')
    focus_topic = str(params.get('focus_topic', '') or '').strip()
    try:
        from agent.manual_compression_feedback import summarize_manual_compression
        from agent.model_metadata import estimate_request_tokens_rough
        with session['history_lock']:
            before_messages = list(session.get('history', []))
            history_version = int(session.get('history_version', 0))
        before_count = len(before_messages)
        _agent = session['agent']
        _sys_prompt = getattr(_agent, '_cached_system_prompt', '') or ''
        _tools = getattr(_agent, 'tools', None) or None
        before_tokens = estimate_request_tokens_rough(before_messages, system_prompt=_sys_prompt, tools=_tools) if before_count else 0
        if before_count >= 4:
            focus_suffix = f', focus: "{focus_topic}"' if focus_topic else ''
            _status_update(sid, 'compressing', f'⠋ compressing {before_count} messages (~{before_tokens:,} tok){focus_suffix}…')
        try:
            removed, usage = _compress_session_history(session, focus_topic, approx_tokens=before_tokens, before_messages=before_messages, history_version=history_version)
            with session['history_lock']:
                messages = list(session.get('history', []))
            after_count = len(messages)
            _sys_prompt_after = getattr(_agent, '_cached_system_prompt', '') or _sys_prompt
            _tools_after = getattr(_agent, 'tools', None) or _tools
            after_tokens = estimate_request_tokens_rough(messages, system_prompt=_sys_prompt_after, tools=_tools_after) if after_count else 0
            agent = session['agent']
            _sync_session_key_after_compress(sid, session)
            summary = summarize_manual_compression(before_messages, messages, before_tokens, after_tokens, compression_state=getattr(agent, 'context_compressor', None))
            info = _session_info(agent, session)
            _emit('session.info', sid, info)
            finalize_context_engine_compression_notification(agent, committed=True)
            return _ok(rid, {'status': 'aborted' if summary['aborted'] else 'compressed', 'removed': removed, 'before_messages': before_count, 'after_messages': after_count, 'before_tokens': before_tokens, 'after_tokens': after_tokens, 'summary': summary, 'usage': usage, 'info': info, 'messages': _history_to_messages(messages)})
        finally:
            _status_update(sid, 'ready')
    except CompressionLockHeld as e:
        _status_update(sid, 'ready')
        from agent.manual_compression_feedback import describe_compression_lock_skip
        return _ok(rid, {'compressed': False, 'lock_held': True, 'message': describe_compression_lock_skip(e.holder)})
    except Exception as e:
        finalize_context_engine_compression_notification(session['agent'], committed=False)
        return _err(rid, 5005, str(e))


@method('session.close')
def _(rid, params: dict) -> dict:
    sid = params.get('session_id', '')
    with _session_resume_lock:
        current = _sessions.get(sid)
        if current is not None and _durable_queue_requires_parking(current):
            current['transport'] = _detached_ws_transport
            _schedule_ws_orphan_reap(sid)
            return _ok(rid, {'closed': False, 'parked': True})
        session = _pop_session_by_id(sid)
    closed = _teardown_popped_session(session, end_reason='tui_close')
    return _ok(rid, {'closed': closed})


@method('session.branch')
def _(rid, params: dict) -> dict:
    session, err = _sess(params, rid)
    if err:
        return err
    anchor_row_id = params.get('anchor_row_id')
    count = params.get('count')
    if anchor_row_id is not None and (
        type(anchor_row_id) is not int or anchor_row_id <= 0 or count is not None
    ):
        return _err(rid, 4023, 'branch requires one positive anchor row ID or a message count')
    branch_row = None
    with _session_db(session) as db:
        if db is None:
            return _db_unavailable_error(rid, code=5008)
        old_key = session['session_key']

        def _visible_branch_history(messages):
            visible = []
            for message in messages or []:
                if not isinstance(message, dict) or message.get('role') not in {'user', 'assistant'}:
                    continue
                if not _coerce_message_text(message.get('content')).strip():
                    continue
                visible.append(dict(message))
            return visible
        if anchor_row_id is not None:
            from .session_workdir import _submit_row_target_key

            # Select from a single durable display read. Live tail rows and
            # positional approximations cannot influence the branch boundary.
            _, display_history = db.get_resume_conversations(_submit_row_target_key(session) or old_key)
            history = _visible_branch_history(display_history)
            for index, message in enumerate(history):
                if message.get('_row_id') == anchor_row_id and message.get('display_kind') != 'hidden':
                    history = history[:index + 1]
                    break
            else:
                return _err(rid, 4008, 'branch anchor is no longer in the session history')
        else:
            with session['history_lock']:
                in_memory_history = [dict(msg) for msg in list(session.get('display_history_prefix') or []) + list(session.get('history', [])) if isinstance(msg, dict)]

            history = None
            get_resume_conversations = getattr(db, 'get_resume_conversations', None)
            if callable(get_resume_conversations):
                try:
                    _, display_history = get_resume_conversations(old_key)
                    display_history = _reconcile_display_with_live(display_history, in_memory_history)
                    history = _visible_branch_history(display_history)
                except Exception:
                    logger.debug('branch display projection read failed', exc_info=True)
            if not history:
                history = _visible_branch_history(in_memory_history)
            if not history:
                return _err(rid, 4008, 'nothing to branch — send a message first')
            if isinstance(count, int) and count > 0:
                history = history[:count]
        new_key = _new_session_key()
        new_sid = uuid.uuid4().hex[:8]
        source = _session_source(session)
        lease = None
        branch_name = params.get('name', '')
        try:
            if branch_name:
                title = branch_name
            else:
                current = db.get_session_title(old_key) or 'branch'
                title = db.get_next_title_in_lineage(current) if hasattr(db, 'get_next_title_in_lineage') else f'{current} (branch)'
            db.create_session(new_key, source=source, model=_resolve_model(), model_config={'_branched_from': old_key}, parent_session_id=old_key, cwd=_session_cwd(session), workspace_kind=session.get('workspace_kind'), project_id=session.get('project_id'), projectless_output_directory=session.get('projectless_output_directory'), profile_name=profile_name_for_home(session.get('profile_home')) or _current_profile_name())
            db.append_messages_batch(new_key, [{'role': msg.get('role', 'user'), 'content': msg.get('content'), 'reasoning': msg.get('reasoning'), 'reasoning_content': msg.get('reasoning_content'), 'reasoning_details': msg.get('reasoning_details'), 'codex_reasoning_items': msg.get('codex_reasoning_items'), 'codex_message_items': msg.get('codex_message_items'), 'display_kind': msg.get('display_kind'), 'display_metadata': msg.get('display_metadata'), 'timestamp': msg.get('timestamp')} for msg in history], chunk_rows=500)
            db.set_session_title(new_key, title)
            branch_row = db.get_session(new_key)
        except Exception as e:
            if lease is not None:
                lease.release()
            return _err(rid, 5008, f'branch failed: {e}')
    branch_db = None
    branch_owns_db = False
    try:
        parent_home = session.get('profile_home')
        if parent_home:
            from oria_core_state import SessionDB
            branch_db = SessionDB(db_path=Path(parent_home) / 'state.db')
            branch_owns_db = True
        home_token = set_oria_core_home_override(parent_home) if parent_home else None
        secret_token = set_secret_scope(build_profile_secret_scope(Path(parent_home))) if parent_home else None
        try:
            tokens = _set_session_context(new_key)
            try:
                agent = _make_agent(new_sid, new_key, session_id=new_key, session_db=branch_db, platform_override=source)
            finally:
                _clear_session_context(tokens)
            _init_session(new_sid, new_key, agent, list(history), cols=session.get('cols', 80), cwd=_session_cwd(session), session_db=branch_db, source=source, profile_home=parent_home, workspace_kind=(branch_row or {}).get('workspace_kind'), project_id=(branch_row or {}).get('project_id'), projectless_output_directory=(branch_row or {}).get('projectless_output_directory'))
            _transfer_db_to_agent(agent, branch_db)
            branch_owns_db = False
        finally:
            if secret_token is not None:
                reset_secret_scope(secret_token)
            if home_token is not None:
                reset_oria_core_home_override(home_token)
        if new_sid in _sessions:
            _sessions[new_sid]['active_session_lease'] = lease
            _sessions[new_sid]['workspace_kind'] = (branch_row or {}).get('workspace_kind')
            _sessions[new_sid]['project_id'] = (branch_row or {}).get('project_id')
            _sessions[new_sid]['projectless_output_directory'] = (branch_row or {}).get('projectless_output_directory')
    except Exception as e:
        if lease is not None:
            lease.release()
        return _err(rid, 5000, f'agent init failed on branch: {e}')
    finally:
        if branch_owns_db and branch_db is not None:
            with contextlib.suppress(Exception):
                branch_db.close()
    branched_session = _sessions.get(new_sid)
    branch_kind = (branch_row or {}).get('workspace_kind') or 'project'
    branch_project_id = (branch_row or {}).get('project_id')
    return _ok(rid, {'session_id': new_sid, 'stored_session_id': new_key, 'title': title, 'parent': old_key, 'workspace_kind': branch_kind, 'project_id': branch_project_id, 'cwd': _session_cwd(branched_session) if branch_kind == 'project' else None, 'message_count': len(history), 'messages': _history_to_messages(history), 'info': _session_info(agent, branched_session)})


@method("session.branch.discard")
def _(rid, params: dict) -> dict:
    """Delete a rejected branch while retaining a retry handle on DB failure.

    Desktop validates the branch response before exposing it to a renderer. If
    either public id is missing, rollback can use the other internal id. A
    stored-id rollback requires the inherited Profile so lookup cannot fall
    through to another profile's state. Only durable rows carrying Hermes'
    branch lineage marker are eligible.
    """
    sid = str(params.get("session_id") or "").strip()
    stored_sid = str(params.get("stored_session_id") or "").strip()
    if bool(sid) == bool(stored_sid):
        return _err(rid, 4006, "exactly one branch session identifier is required")

    if sid:
        if set(params) != {"session_id"}:
            return _err(rid, 4006, "session_id is the only accepted live parameter")
        session, err = _sess_nowait({"session_id": sid}, rid)
        if err:
            return err
        session_key = str(session.get("session_key") or "").strip()
        profile_home = session.get("profile_home")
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
            return _err(rid, 5036, f"branch live-session lookup failed: {exc}")
        if live_match is None:
            sid, session = "", None
        else:
            sid, session = live_match
        db_context = _profile_db(params, writer=True)

    if not session_key:
        return _err(rid, 4007, "branch session not found")
    sessions_dir = (
        Path(profile_home) / "sessions"
        if profile_home
        else get_oria_core_home() / "sessions"
    )
    with db_context as db:
        if db is None:
            return _db_unavailable_error(rid, code=5036)
        try:
            branched_from = db.get_session_model_config_value(
                session_key, "_branched_from"
            )
        except Exception as exc:
            return _err(rid, 5036, f"branch validation failed: {exc}")
        if not isinstance(branched_from, str) or not branched_from.strip():
            return _err(rid, 4007, "session is not a branch")
        try:
            deleted = db.delete_session(session_key, sessions_dir=sessions_dir, include_compression_chain=True)
        except Exception as exc:
            return _err(rid, 5036, f"branch discard failed: {exc}")
        if not deleted:
            return _err(rid, 4007, "branch session not found")

    if session is not None:
        with _session_resume_lock:
            if _sessions.get(sid) is session:
                popped = _pop_session_by_id(sid)
            else:
                popped = None
        try:
            _teardown_popped_session(popped, end_reason="branch_discarded")
        except Exception as exc:
            return _err(rid, 5036, f"branch live teardown failed after durable delete: {exc}")

    result = {"discarded": True}
    if sid:
        result["session_id"] = sid
    if stored_sid:
        result["stored_session_id"] = stored_sid
    return _ok(rid, result)


@method('session.interrupt')
def _(rid, params: dict) -> dict:
    _tts_stream_stop()
    session, err = _sess_nowait(params, rid)
    if err:
        return err
    if _session_uses_compute_host(session):
        sid = str(params.get('session_id') or '')
        with _turn_stop_handshake_lock(session):
            stop_generation = _install_turn_stop_fence(session)
            if session.get('running'):
                try:
                    ack = _get_compute_host_supervisor().interrupt(sid, request_id=f'interrupt-{rid}')
                except Exception as exc:
                    _rollback_turn_stop_fence(sid, session, stop_generation)
                    response = _err(rid, 5019, f'compute-host interrupt failed: {exc}')
                    response['error']['data'] = {'kind': 'turn_interrupt_rejected'}
                    return response
                if not isinstance(ack, dict) or ack.get('applied') is not True:
                    message = str(ack.get('message') or 'compute-host interrupt was not applied') if isinstance(ack, dict) else 'compute-host interrupt returned no acknowledgement'
                    _rollback_turn_stop_fence(sid, session, stop_generation)
                    response = _err(rid, 5019, message)
                    response['error']['data'] = {'kind': 'turn_interrupt_rejected'}
                    return response
            _mark_turn_stop_fence_accepted(session, stop_generation)
            try:
                queue = _pause_durable_queue_for_stop(sid, session)
            except Exception as exc:
                return _turn_queue_error(rid, 4500, 'turn_queue_error', f'failed to pause turn queue: {exc}')
            with session['history_lock']:
                session['_turn_cancel_requested'] = True
                session['queued_prompt'] = None
                session.pop('queued_prompts', None)
                session['_queued_prompt_generation'] = int(session.get('_queued_prompt_generation', 0)) + 1
            _accept_turn_stop_fence(session, stop_generation)
        try:
            reconciled = _reconcile_deferred_durable_queue_for_stop(sid, session)
            if reconciled is not None:
                queue = reconciled
        except Exception as exc:
            return _turn_queue_error(rid, 4500, 'turn_queue_error', f'failed to reconcile deferred turn queue dispatch: {exc}')
        _clear_pending(sid)
        try:
            from tools.approval import interrupt_gateway_approvals
            interrupt_gateway_approvals(session['session_key'])
        except Exception:
            pass
        result = {'status': 'interrupted', 'turn_isolation': True}
        if queue is not None:
            result['queue'] = _turn_queue_project_snapshot(queue, _queue_snapshot_profile(session))
        return _ok(rid, result)
    session, err = _sess(params, rid)
    if err:
        return err
    sid = str(params.get('session_id') or '')
    with _turn_stop_handshake_lock(session):
        stop_generation = _install_turn_stop_fence(session)
        run_thread = session.get('_run_thread')
        run_thread_alive = run_thread is not None and run_thread.is_alive()
        should_interrupt = bool(session.get('running'))
        if should_interrupt and session.get('agent') is not None:
            from agent.interrupt_compat import request_hard_interrupt
            try:
                accepted = request_hard_interrupt(session['agent'])
            except Exception as exc:
                _rollback_turn_stop_fence(sid, session, stop_generation)
                response = _err(rid, 5019, f'interrupt failed: {exc}')
                response['error']['data'] = {'kind': 'turn_interrupt_rejected'}
                return response
            if not accepted:
                _rollback_turn_stop_fence(sid, session, stop_generation)
                response = _err(rid, 5019, 'interrupt was not accepted')
                response['error']['data'] = {'kind': 'turn_interrupt_rejected'}
                return response
        _mark_turn_stop_fence_accepted(session, stop_generation)
        try:
            queue = _pause_durable_queue_for_stop(sid, session)
        except Exception as exc:
            return _turn_queue_error(rid, 4500, 'turn_queue_error', f'failed to pause turn queue: {exc}')
        with session['history_lock']:
            session['_turn_cancel_requested'] = True
            session['queued_prompt'] = None
            session.pop('queued_prompts', None)
            session['_queued_prompt_generation'] = int(session.get('_queued_prompt_generation', 0)) + 1
        _accept_turn_stop_fence(session, stop_generation)
    try:
        reconciled = _reconcile_deferred_durable_queue_for_stop(sid, session)
        if reconciled is not None:
            queue = reconciled
    except Exception as exc:
        return _turn_queue_error(rid, 4500, 'turn_queue_error', f'failed to reconcile deferred turn queue dispatch: {exc}')
    forced_terminal = False
    if not run_thread_alive:
        with session['history_lock']:
            if session.get('running'):
                session['running'] = False
                _clear_inflight_turn(session)
                forced_terminal = True
    _clear_pending(params.get('session_id', ''))
    try:
        from tools.approval import interrupt_gateway_approvals
        interrupt_gateway_approvals(session['session_key'])
    except Exception:
        pass
    if forced_terminal:
        _emit('message.complete', sid, {'text': '', 'status': 'interrupted'})
    result = {'status': 'interrupted'}
    if queue is not None:
        result['queue'] = _turn_queue_project_snapshot(queue, _queue_snapshot_profile(session))
    return _ok(rid, result)


def register(server):
    original = dict(server._methods)
    bind_module(globals(), server, skip=("_",))
    # Upstream owns the core turn/admission/rewind and resume pipelines. NewCC
    # specializes only the explicit workspace and durable queue lifecycle seams.
    for name in ("prompt.submit", "session.resume", "session.cwd.set", "session.archive"):
        if name in original:
            server.register_method(name, original[name])
    for name in ("approval.respond", "session.create", "session.list", "session.interrupt", "session.compress", "session.close", "session.branch", "session.delete", "session.workspace.move"):
        if name not in original:
            continue
        newcc = server._methods[name]
        target = original[name]
        def route(rid, params, _name=name, _newcc=newcc, _target=target):
            try:
                record = server._sessions.get(params.get("session_id")) or {}
            except Exception:
                return _target(rid, params)
            workspace_request = any(key in params for key in ("workspace_kind", "project_id", "projectless_output_directory"))
            if _name == "approval.respond":
                use_newcc = "approval_id" in params
            elif _name == "session.create":
                use_newcc = workspace_request or bool(server._managed_worktree_secret)
            elif _name == "session.workspace.move":
                use_newcc = workspace_request or record.get("workspace_kind") is not None
            elif _name == "session.list":
                use_newcc = "profile" in params or "archived" in params
            elif _name in {"session.interrupt", "session.compress", "session.close"}:
                if _name == "session.compress":
                    use_newcc = server._durable_queue_requires_parking(record)
                else:
                    use_newcc = bool(record.get("_explicit_workspace_identity") or record.get("_queue_dispatch") or record.get("_durable_queue_dispatch_after_build"))
                    if not use_newcc and record.get("session_key"):
                        try:
                            with server._session_db(record) as db:
                                snapshot = db.get_turn_queue_snapshot(record["session_key"]) if db is not None and hasattr(db, "get_turn_queue_snapshot") else {}
                            use_newcc = bool(snapshot.get("items") or snapshot.get("revision", 0))
                        except Exception:
                            use_newcc = bool(record.get("_newcc_queue_owner"))
            else:
                use_newcc = workspace_request or bool(server._managed_worktree_secret) or record.get("workspace_kind") is not None or "profile" in params
            return (_newcc if use_newcc else _target)(rid, params)
        server.register_method(name, route)

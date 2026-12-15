"""NewCC lifecycle extensions, bound onto the upstream server namespace."""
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


def _project_info_for_cwd(
    cwd: str, projects_db_path: Path | str | None = None
) -> dict | None:
    """Return the first-class Project owning ``cwd`` for UI status surfaces.

    Backed by the per-profile projects.db (the same store the desktop's project
    tree caches), so the TUI status label, the desktop status bar, and ``/status``
    all name the session's workspace identically. Only explicit, named projects
    resolve here — an auto-discovered repo root has no projects.db row, so it
    falls back to the cwd leaf on every surface.
    """
    if not str(cwd or "").strip():
        return None
    try:
        from oria_core_cli import projects_db as pdb

        db_path = Path(projects_db_path) if projects_db_path is not None else None
        connection = (
            pdb.connect_closing(db_path)
            if db_path is not None
            else pdb.connect_closing()
        )
        with connection as conn:
            project = pdb.project_for_path(conn, cwd)
        if project is None:
            return None
        return {
            "id": project.id,
            "slug": project.slug,
            "name": project.name,
            "primary_path": project.primary_path,
        }
    except Exception:
        logger.debug("failed to resolve project for cwd", exc_info=True)
        return None


def _project_info_for_id(
    project_id: str | None, projects_db_path: Path | str | None = None
) -> dict | None:
    if not str(project_id or "").strip():
        return None
    try:
        from oria_core_cli import projects_db as pdb

        db_path = Path(projects_db_path) if projects_db_path is not None else None
        connection = (
            pdb.connect_closing(db_path)
            if db_path is not None
            else pdb.connect_closing()
        )
        with connection as conn:
            project = pdb.get_project(conn, str(project_id))
        if project is None:
            return None
        return {
            "id": project.id,
            "slug": project.slug,
            "name": project.name,
            "primary_path": project.primary_path,
        }
    except Exception:
        logger.debug("failed to resolve project by id", exc_info=True)
        return None


def _history_to_transcript_replacement_messages(history: list[dict]) -> list[dict]:
    """Project history for whole-transcript replacement without raw tool output."""

    messages = _history_to_messages(history)
    for message in messages:
        if message.get("role") == "tool":
            message.pop("result", None)
    return messages


def _claim_or_reuse_live(sid, session_key, record, lease, *, profile_home=...):
    if profile_home is not ...:
        record["profile_home"] = str(profile_home) if profile_home is not None else None
    return _newcc_upstream_claim_or_reuse_live(sid, session_key, record, lease)


_ANY_PROFILE_HOME = object()


def _find_live_session_by_key(
    session_key: str, profile_home: Path | None | object = _ANY_PROFILE_HOME
) -> tuple[str, dict] | None:
    for sid, session in list(_sessions.items()):
        if session.get("_finalized"):
            continue
        if _session_lookup_key(session, fallback=sid) == session_key:
            if profile_home is not _ANY_PROFILE_HOME:
                session_home = session.get("profile_home")
                if profile_home is None:
                    if session_home:
                        continue
                elif not session_home:
                    continue
                else:
                    try:
                        if Path(session_home).resolve() != Path(profile_home).resolve():
                            continue
                    except Exception:
                        continue
            return sid, session
    return None


def _profile_home_identity(profile_home) -> str | None:
    if profile_home is None or profile_home == "":
        return None
    return os.path.normcase(str(Path(profile_home).resolve()))


def _find_live_session_by_identity(
    session_key: str, profile_home
) -> tuple[str, dict] | None:
    expected_home = _profile_home_identity(profile_home)
    matches = []
    for sid, session in list(_sessions.items()):
        if session.get("_finalized"):
            continue
        if _session_lookup_key(session, fallback=sid) != session_key:
            continue
        if _profile_home_identity(session.get("profile_home")) == expected_home:
            matches.append((sid, session))
    if len(matches) > 1:
        raise RuntimeError("ambiguous live session identity")
    return matches[0] if matches else None


def _fallback_session_info(session: dict) -> dict:
    agent = session.get("agent")
    if agent is not None:
        return _session_info(agent, session)
    # The SESSION's own workspace, not the gateway's launch directory. Reporting
    # `_default_session_cwd()` here told a lazily-resumed session's client that
    # its workspace was wherever the gateway process happened to start, so the
    # desktop Files pane painted the wrong project even after the renderer
    # rebound correctly (#71254). `branch` is always emitted ("" outside a git
    # repo) so a client can clear a stale label instead of retaining it — the
    # same contract `_lazy_session_info` above already follows.
    cwd = _session_cwd(session)
    return {
        "cwd": cwd,
        "branch": git_probe.branch(cwd),
        "project": (
            None
            if session.get("workspace_kind") == "projectless"
            else _project_info_for_cwd(
                cwd,
                _profile_projects_db_path(session.get("profile_home")),
            )
        ),
        "lazy": True,
        "model": _resolve_model(),
        "skills": {},
        "tools": {},
        # A lazy session (agent not built yet) is still served by *this* backend,
        # so it must advertise the current contract. Desktop feeds this straight
        # into reportBackendContract(); a missing field is read as contract 0 and
        # a current backend is falsely flagged "out of date" (#68392). The sibling
        # session.create shape (_lazy_resume_info) already carries it (#36112).
        "desktop_contract": DESKTOP_BACKEND_CONTRACT,
    }


def _project_tree_row(r: dict) -> dict:
    """Project a SessionDB row to the minimal shape the sidebar renders.

    Keeps the fields the grouping needs (cwd / git_branch / git_repo_root) plus
    everything ``SidebarSessionRow`` reads, and drops the heavy columns
    (system_prompt, model_config, ...) so the tree payload stays lean.
    """
    return {
        "id": r.get("id"),
        "_lineage_root_id": r.get("_lineage_root_id"),
        # The sidebar nests branch/fork sessions under their parent
        # (flattenSessionsWithBranches keys on this); without it, lane rows can't
        # draw the └─ connector the flat Recents list shows.
        "parent_session_id": r.get("parent_session_id"),
        "title": r.get("title"),
        "preview": r.get("preview"),
        "started_at": r.get("started_at") or 0,
        "ended_at": r.get("ended_at"),
        "last_active": r.get("last_active") or r.get("started_at") or 0,
        "source": r.get("source"),
        "archived": bool(r.get("archived")),
        "message_count": r.get("message_count") or 0,
        "tool_call_count": r.get("tool_call_count") or 0,
        "input_tokens": r.get("input_tokens") or 0,
        "output_tokens": r.get("output_tokens") or 0,
        # Cost is one of the fields SidebarSessionRow renders, so a lane row has
        # to carry it too — without it, switching Show → cost filled in every
        # figure in Recents and left the same sessions blank under a project.
        "actual_cost_usd": r.get("actual_cost_usd"),
        "estimated_cost_usd": r.get("estimated_cost_usd"),
        "model": r.get("model"),
        "is_active": False,
        "cwd": r.get("cwd"),
        "workspace_kind": r.get("workspace_kind"),
        "project_id": r.get("project_id"),
        # Required by the workspace-identity validator in project_tree.  If
        # this is dropped, a corrupt project row carrying a projectless output
        # boundary is silently normalized as valid at the RPC boundary.
        "projectless_output_directory": r.get("projectless_output_directory"),
        "git_branch": r.get("git_branch"),
        "git_repo_root": r.get("git_repo_root"),
    }


def _project_tree_inputs(
    db, session_limit: int, *, include_discovered: bool
) -> tuple[list[dict], list[dict], list[dict], str | None, list[str]]:
    """Gather sessions, projects, discovered repos, active id, and hidden paths.

    ``include_discovered`` is the zero-session-repo overview tier; the entered
    view (drill-in) skips it entirely — it only needs the project it's showing,
    which already has sessions — avoiding the distinct-cwd scan + git probes on
    that per-turn path. One projects.db connection serves both reads.
    """
    rows = db.list_sessions_rich(
        limit=session_limit,
        offset=0,
        order_by_last_active=True,
        min_message_count=1,
        include_children=False,
        exclude_sources=_PROJECT_TREE_EXCLUDED_SOURCES,
        include_archived=False,
        # `_project_tree_row` keeps ~18 fields and drops the rest, so selecting
        # the system-prompt blob only to discard it costs tens of MB of B-tree
        # reads per build on a long-lived database.
        compact_rows=True,
    )
    sessions = [_project_tree_row(r) for r in rows]
    # Parallel-warm the git cache so build_tree's resolver reads it instead of
    # cold-probing each cwd in sequence (matters on the drill-in path, which
    # skips the discovery warm-up below).
    git_probe.warm_roots(s["cwd"] for s in sessions if s.get("cwd"))

    from oria_core_cli import projects_db as pdb

    policy = _repo_discovery_policy()
    policy_key = _repo_discovery_policy_key(policy)
    with pdb.connect_closing() as conn:
        if include_discovered:
            pdb.reconcile_discovered_repos_policy(
                conn,
                policy_key,
                preserve_unversioned=_repo_discovery_policy_is_default(policy),
            )
        projects = [p.to_dict() for p in pdb.list_projects(conn)]
        hidden_paths = pdb.list_hidden_project_paths(conn)
        active_id = pdb.get_active_id(conn)
        # backfill stays off the hot tree path — grouping uses the live resolver.
        discovered = (
            _discover_repos_payload(
                db,
                conn=conn,
                backfill=False,
                include_cached=policy["enabled"],
            )
            if include_discovered
            else []
        )

    return sessions, projects, discovered, active_id, hidden_paths


def _build_project_tree(
    db,
    *,
    preview_limit: int,
    hydrate: bool,
    session_limit: int,
    include_discovered: bool,
    profile: str | None = None,
) -> tuple[dict, str | None]:
    """Gather inputs and run the one authoritative builder. Returns (tree, active_id)."""
    from tui_gateway import project_tree

    _DIR_EXISTS_CACHE.clear()
    sessions, projects, discovered, active_id, hidden_paths = _project_tree_inputs(
        db, session_limit, include_discovered=include_discovered
    )
    # build_tree resolves every declared project folder and every discovered
    # repo root too, and those paths are not session cwds — without this they
    # are the one part of the build still probing git one directory at a time.
    git_probe.warm_roots(
        [str(f.get("path") or "") for p in projects for f in (p.get("folders") or [])]
        + [str(r.get("root") or "") for r in discovered]
    )
    tree = project_tree.build_tree(
        projects,
        sessions,
        discovered,
        _resolve_cwd_git,
        preview_limit=preview_limit,
        hydrate=hydrate,
        is_junk_root=_is_repo_junk,
        is_junk_cwd=_is_session_cwd_junk,
        exists=_dir_exists_cached,
        hidden_paths=hidden_paths,
        profile=profile,
    )
    return tree, active_id


def _ensure_session_db_row(session: dict) -> bool:
    """Idempotently persist the session's DB row on first real activity (prompt.submit), so abandoned drafts never
    leave an empty "Untitled" session. INSERT OR IGNORE: re-calls and the AIAgent's lazy create are no-ops. Returns
    False only when the store is unavailable (no openable state.db) — prompt.submit fails the send loudly instead of
    streaming into a store that will never save it; no key / best-effort / success are all True.

    A cwd the user *chose* is always persisted. Otherwise the launch directory stands in only for terminal sessions
    (the user deliberately ``cd``'d there; dropping it left the sidebar with no cwd AND no git_repo_root); desktop
    launch dirs (``/``, home) stay null -> "No workspace".

    See #98924.
    """
    if not (key := session.get("session_key")):
        return
    # Persist into the session's own profile db (global remote mode), not the launch profile's — otherwise the unified
    # list mis-tags the row and resume 404s ("session not found").
    profile_home = session.get("profile_home")
    with _workdir_owner_db(session, "failed to open profile db for session row") as db:
        if db is _WORKDIR_DB_OPEN_FAILED:
            if session.get("_explicit_workspace_identity"):
                raise RuntimeError("session storage is unavailable")
            return False
        if db is None:
            if session.get("_explicit_workspace_identity"):
                raise RuntimeError("session storage is unavailable")
            # Fail loud ONLY when the store failed to open (_db_error records the SessionDB open exception); None with
            # no recorded error means "no store in this context" -> True.
            # A None db with no recorded error means "no store in this context" (degraded harness, store
            # deliberately absent) — that keeps the pinned best-effort contract and stays True. See #98924.
            return _db_error is None
        row_model, model_config = _workdir_row_model_config(session)
        try:
            db.create_session(
                key, source=_session_source(session), model=row_model, model_config=model_config or None,
                parent_session_id=session.get("parent_session_id") or None, cwd=_persisted_session_cwd(session),
                **({"workspace_kind": session.get("workspace_kind"),
                    "project_id": session.get("project_id"),
                    "projectless_output_directory": session.get("projectless_output_directory")}
                   if session.get("workspace_kind") is not None or session.get("_explicit_workspace_identity") else {}),
                # The login this session was opened under, in the same ``<provider>:<id>`` form the agent is
                # built with — the row is the only place the identity reaches the store, and the upsert can't
                # add it later (user_id is set at insert). None (no password provider, legacy token, stdio)
                # leaves the column empty exactly as before.
                user_id=_session_auth_user_id(session),
                # Self-describing rows: aggregators merging several profile DBs can't rely on which file a row came
                # from; a NULL is only repaired by the one-shot backfill.
                # Stamp the launch profile explicitly instead of leaving NULL — NULL is exactly what the
                # #94724 legacy-owner backfill exists to repair, and rows minted AFTER that one-shot
                # backfill ran stayed NULL forever: profile-keyed matching then drops them from the sidebar
                # and deep links can't resolve them (#99222).
                profile_name=profile_name_for_home(profile_home) or _current_profile_name())
            # Born hidden (session.create hidden=true, or set_hidden before the row existed): apply the deferred intent.
            if session.get("pending_hidden"):
                try:
                    if db.set_session_hidden(key, True):
                        session.pop("pending_hidden", None)
                except Exception:
                    logger.debug("failed to apply pending hidden flag", exc_info=True)
            # Same deferral for session.archive before the row existed (mirrors pending_hidden).
            if session.get("pending_archived"):
                try:
                    if db.set_session_archived(key, True):
                        session.pop("pending_archived", None)
                except Exception:
                    logger.debug("failed to apply pending archived flag", exc_info=True)
            _schedule_row_git_meta(session, key, db)
        except Exception as exc:
            # Disk-full is not a soft failure: swallowed here, prompt.submit returns {"status":"streaming"} and the
            # message vanishes silently.
            if session.get("_explicit_workspace_identity"):
                raise
            _workdir_reraise_disk_full(exc, "failed to persist desktop session row")
    return True


def _persist_branch_seed(session: dict) -> None:
    """Persist a seeded transcript once its row exists. Seeded messages (a branch's copied parent, a client's
    opening turns) live only in ``session["history"]`` (ridden into the agent as ``conversation_history``, which
    ``_flush_messages_to_session_db`` skips by identity), so the row would otherwise resume without them. Runs
    once: at create for a seeded session, else at the first submit after ``_ensure_session_db_row`` wrote the
    row. ``seeded`` is stamped by session.create; a resumed session carries its stored transcript in
    ``history`` and must never re-append it."""
    if not (key := session.get("session_key")) or not session.get("seeded") or session.get("_branch_seed_persisted"):
        return
    from agent.message_metadata import message_identity
    from agent.transcript_repair import sync_flushed_message_markers
    with session["history_lock"]:  # message_identity stamps the live dicts
        live = list(session.get("history") or [])
        seed = [{"role": msg.get("role", "user"), **{f: msg.get(f) for f in _WORKDIR_SEED_FIELDS},
                 **message_identity(msg)} for msg in live]
    if not seed:
        return
    with _session_db(session) as db:
        if db is None:
            if session.get("_explicit_workspace_identity"):
                raise RuntimeError("branch session storage is unavailable")
            return
        try:
            # Chunked so each BEGIN IMMEDIATE stays short (a seed can be hundreds of rows); a mid-copy failure leaves a
            # partial seed with _branch_seed_persisted unset.
            # Bounded-chunk transactions (see #23254): a branch seed can be hundreds of rows; chunking keeps
            # each BEGIN IMMEDIATE short so concurrent writers aren't starved.
            db.append_messages_batch(key, seed, chunk_rows=500)
            with session["history_lock"]:
                sync_flushed_message_markers(live, seed)
            session["_branch_seed_persisted"] = True
        except Exception as exc:
            if session.get("_explicit_workspace_identity"):
                raise
            _workdir_reraise_disk_full(exc, "branch seed persist failed")


def _sync_session_key_after_compress(
    sid: str, session: dict, *, clear_pending_title: bool = True, restart_slash_worker: bool = True
) -> None:
    """Re-anchor the gateway-side ``session_key`` when _compress_context rotates ``agent.session_id``;
    otherwise approval routing, slash worker, DB lookups and yolo state keep targeting the ended parent.
    ``clear_pending_title``: True for manual /compress (title belongs to the old session), False for
    post-turn auto-compression. ``restart_slash_worker``: False only when the caller manages the worker."""
    agent = session.get("agent")
    new_session_id = getattr(agent, "session_id", None) or ""
    old_key = session.get("session_key", "") or ""
    if not new_session_id or new_session_id == old_key:
        return
    if not _transfer_active_session_slot(sid, session, new_session_id=new_session_id):
        logger.warning(
            "Compression session lease did not re-anchor: sid=%s old_session_id=%s new_session_id=%s",
            sid, old_key, new_session_id,
        )
    # Even if the approval module fails to import, anchor session_key on the continuation id.
    session["session_key"] = new_session_id
    with contextlib.suppress(Exception):
        from tools import approval
        with contextlib.suppress(Exception):
            approval._unregister_approval_notifiers(old_key)
        from tools.approval_yolo import transfer_session_yolo
        transfer_session_yolo(old_key, new_session_id)
        with contextlib.suppress(Exception):
            approval._register_approval_notifiers(sid, new_session_id)
    # Invalidate any in-flight ``_drain_queued_prompt`` claim taken under the pre-rotation key: a raced
    # drain must not dispatch on the continuation (its envelope is restored to the queue).
    session["_queued_prompt_generation"] = int(session.get("_queued_prompt_generation", 0)) + 1
    if clear_pending_title:
        session["pending_title"] = None
    if restart_slash_worker:
        with contextlib.suppress(Exception):
            _restart_slash_worker(sid, session)


def _session_info(agent, session: dict | None = None) -> dict:
    if session is None:
        session = next((c for c in _sessions.values() if c.get("agent") is agent), None)
    agent = session_runtime_view(agent)
    sess = session or {}
    mirror = _metadata_mirror(session)
    cwd = _display_session_cwd(session)
    session_key = str(sess.get("session_key") or getattr(agent, "session_id", "") or "")
    personality = sess.get("personality", _display_cfg().get("personality") or "")
    reasoning_config = getattr(agent, "reasoning_config", None)
    reasoning_effort = ""
    if isinstance(reasoning_config, dict):
        # Disabled must differ from unset ("" = provider default) or the desktop loses "thinking off" after turn 1.
        reasoning_effort = "none" if reasoning_config.get("enabled") is False else str(reasoning_config.get("effort", "") or "")
    service_tier = getattr(agent, "service_tier", None) or mirror.get("service_tier") or ""
    # yolo ORs the same three sources check_all_command_guards() does (approvals.mode=off, the process
    # --yolo env, the per-session flag): the session flag alone would show "off" while config auto-approves.
    try:
        from tools.approval import _YOLO_MODE_FROZEN, is_session_yolo_enabled
        session_yolo = bool(is_session_yolo_enabled(session_key)) if session_key else False
        approval_mode = _load_approval_mode()
        yolo = bool(_YOLO_MODE_FROZEN) or session_yolo or approval_mode == "off"
    except Exception:
        yolo, approval_mode = False, "manual"
    # A switch queued mid-turn applies at next turn start (agent.model still reads the OLD model); report the
    # pending pick so the end-of-turn settle doesn't blip the UI back first.
    pending_switch = sess.get("pending_model_switch") or {}
    pending_model = str(pending_switch.get("display_model") or "").strip()
    pending_provider = str(pending_switch.get("display_provider") or "").strip()
    provider = mirror.get("provider", getattr(agent, "provider", ""))
    if provider == "custom" and "provider" not in mirror and agent is not None:
        provider = _scoped_session_provider(agent, sess)
    model = pending_model or mirror.get("model", getattr(agent, "model", ""))
    # The level the route's entry clamp actually sends (== reasoning_effort when verbatim), so the
    # Desktop can say "ultra sends max on this route" like `/reasoning` does instead of presenting a
    # Hermes-internal step (#61634) as a wire level the route does not have.
    reasoning_effort_wire = ""
    if reasoning_effort and reasoning_effort != "none":
        reasoning_effort_wire = str(clamp_effort(reasoning_effort, route_supported_efforts(
            pending_provider or provider, model, getattr(agent, "api_mode", None))) or "")
    projects_path = _profile_projects_db_path(sess.get("profile_home")) if "profile_home" in sess else None
    info: dict = {
        "model": model,
        "provider": pending_provider or provider,
        "reasoning_effort": reasoning_effort, "reasoning_effort_wire": reasoning_effort_wire,
        "service_tier": service_tier,
        "fast": service_tier in STATIC_TIERS and _fast_tier_applies(agent, model, pending_provider or provider,
                                                                    route_known=not pending_provider, tier=service_tier),
        "yolo": yolo, "approval_mode": approval_mode,
        "tools": dict(mirror.get("tools") or {}) if isinstance(mirror.get("tools"), dict) else {},
        "skills": dict(mirror.get("skills") or {}) if isinstance(mirror.get("skills"), dict) else {},
        "cwd": cwd, "branch": git_probe.branch(cwd), "project": (None if sess.get("workspace_kind") == "projectless" else _project_info_for_id(sess.get("project_id"), projects_path) if sess.get("project_id") else _project_info_for_cwd(cwd, projects_path)),
        "terminal_backend": _effective_terminal_backend(), "personality": str(personality or ""),
        "running": bool(sess.get("running")), "turn_started_at": _turn_started_at(session),
        "title": _session_live_title(sess, session_key) if session_key else "",
        "stored_session_id": session_key or "", "desktop_contract": DESKTOP_BACKEND_CONTRACT,
        "version": "", "release_date": "", "update_behind": None, "update_command": "",
        "usage": _session_usage_snapshot(session),
        "profile_name": profile_name_for_home(sess.get("profile_home")) or _current_profile_name(),
    }
    with contextlib.suppress(Exception):
        from oria_core_cli import __release_date__
        from oria_core_cli.version_info import get_version_info

        info.update(version=get_version_info().base_version, release_date=__release_date__)
    live_agent = agent is not None and not sess.get("_compute_host_active")
    if live_agent:
        with contextlib.suppress(Exception):
            from model_tools import get_toolset_for_tool
            info["tools"] = {}
            for t in getattr(agent, "tools", []) or []:
                name = t["function"]["name"]
                info["tools"].setdefault(get_toolset_for_tool(name) or "other", []).append(name)
        with contextlib.suppress(Exception):
            from oria_core_cli.banner import get_available_skills
            info["skills"] = get_available_skills()
    info["mcp_servers"] = []
    with contextlib.suppress(Exception):
        from tools.mcp_tool_discovery import get_mcp_status
        info["mcp_servers"] = get_mcp_status()
    with contextlib.suppress(Exception):
        info["system_prompt"] = (
            mirror.get("system_prompt") if "system_prompt" in mirror else getattr(agent, "_cached_system_prompt", "") or "")
    with contextlib.suppress(Exception):
        from oria_core_cli.banner import get_update_result
        from oria_core_cli.config import recommended_update_command
        # Two assignments (not one info.update): if recommended_update_command() raises,
        # update_behind must still be reported, as on main.
        info["update_behind"] = get_update_result(timeout=0.5)
        info["update_command"] = recommended_update_command()
    if live_agent and (warn := _probe_credentials(agent)):
        info["credential_warning"] = warn
    info["base_url"] = "" if pending_model else str(mirror.get("base_url", getattr(agent, "base_url", "")) or "")
    info["api_mode"] = "" if pending_model else str(mirror.get("api_mode", getattr(agent, "api_mode", "")) or "")
    if sess.get("projectless_output_directory") is not None:
        info["projectless_output_directory"] = sess["projectless_output_directory"]
    return info


def _compute_host_turn_frame(
    rid: str, sid: str, session: dict, text: Any, image_paths: list[str] | None = None,
    queued_prompt_generation: int | None = None, display_kind: str | None = None,
    display_metadata: dict | None = None) -> dict:
    with session["history_lock"]:
        history = list(session.get("history", []))
        history_version = int(session.get("history_version", 0))
        attached_images = list(image_paths if image_paths is not None else session.get("attached_images", []))
    return {
        "type": "turn.start", "sid": sid, "request_id": rid,
        "interactive_preview": (_current_rpc_method.get() == "prompt.submit" and not display_kind
                                and session.get("transport") is _stdio_transport),
        "session_key": session.get("session_key") or sid, "text": text,
        **({"display_kind": display_kind} if display_kind else {}), "history": history,
        **({"display_metadata": display_metadata} if display_metadata else {}),
        "history_version": history_version, "cols": int(session.get("cols", 80) or 80),
        "cwd": _session_cwd(session),
        # Workspace provenance rides with the cwd: a sandbox backend registers an unpicked host cwd as nothing.
        "explicit_cwd": bool(session.get("explicit_cwd")),
        "context_cwd_is_launch_artifact": _context_cwd_is_launch_artifact(session),
        "profile_home": session.get("profile_home") or "",
        "workspace_kind": session.get("workspace_kind"), "project_id": session.get("project_id"),
        "projectless_output_directory": session.get("projectless_output_directory"),
        "parent_session_id": session.get("parent_session_id"),
        "branch_seed_persisted": bool(session.get("_branch_seed_persisted")),
        "model_override": session.get("model_override"),
        # A model switch queued while the session was busy (config.set model ->
        # pending_model_switch) must cross the process boundary — the live agent is in
        # the compute host, and the server-side _apply_pending_model_switch would
        # pop-and-drop it against agent=None. COPIED (not popped): the stash is
        # cleared only after a successful isolated turn (_on_compute_host_turn_done),
        # so the fail-open in-process path can still apply it if the host dispatch fails.
        "pending_model_switch": session.get("pending_model_switch"),
        "reasoning_config_override": session.get("create_reasoning_override"),
        "service_tier_override": session.get("create_service_tier_override"),
        "source": _session_source(session), "attached_images": attached_images,
        "auth_user_id": _session_auth_user_id(session),
        "queued_prompt_generation": queued_prompt_generation,
        # #101416: vouch that this process already holds the registry lease for this session, so
        # the child adopts it as an inert token instead of re-claiming and being fenced out by
        # our own entry ("Session ... already has a live owner"). No lease held = no vouch, and
        # the child keeps its legacy self-claim path (fail-closed refusal on conflict).
        "active_session_lease": _active_session_lease_vouch(session)}


def _on_compute_host_turn_done(rid: str, sid: str, session: dict, frame: dict) -> None:
    reported_status = frame.get("status")
    terminal_status = ("error" if frame.get("type") == "turn.error" else "interrupted" if frame.get("interrupted") else reported_status if reported_status in {"complete", "interrupted", "error"} else "error")
    with session["history_lock"]:
        _compute_host_adopt_frame_meta(session, frame)
        session["running"] = False
        session["last_active"] = time.time()
        _clear_inflight_turn(session)
        session.pop("_compute_host_open_request", None)
    # The isolated turn carried the queued model switch to the compute host, whose
    # turn thread applied it. Clear the server-side stash so it isn't re-forwarded
    # (kept on error so the fail-open in-process path can still apply it).
    if frame.get("type") != "turn.error":
        session.pop("pending_model_switch", None)
    if frame.get("type") == "turn.error":
        message = str(frame.get("message") or "compute host turn failed")
        _emit("message.complete", sid, {"text": f"Error: {message}", "status": "error"})
    _apply_compute_host_metadata_mirror(session, frame)
    # Settlement of a turn whose session was closed mid-flight: the real lease was held for it.
    _release_deferred_active_session_lease(session)
    info = _compute_host_session_info(session)
    if not frame.get("session_info_emitted"):
        _emit("session.info", sid, info)
    if isinstance(session.get("_queue_dispatch"), dict):
        try:
            if _advance_durable_turn_queue(rid, sid, session, terminal_status):
                return
        except Exception:
            logger.exception("compute-host durable queue settlement failed")
            return
    if terminal_status == "interrupted":
        _pause_durable_queue_after_interrupted_turn(sid, session)
    elif terminal_status == "error":
        _pause_active_durable_queue_after_live_turn(sid, session, reason="turn-error")
    if _defer_automatic_followup_for_stop(session):
        return
    if terminal_status == "complete" and _dispatch_active_durable_queue_after_live_turn(sid, session):
        return
    _drain_queued_prompt(rid, sid, session)


def _history_to_messages(history: list[dict], *, profile_home=None, image_urls: bool = True) -> list[dict]:
    """Use the shared transcript projection and retain desktop tool-result cards."""
    return _newcc_upstream_history_to_messages(
        history, profile_home=profile_home, image_urls=image_urls, include_tool_results=True)


def handle_request(req: dict) -> dict:
    """Resolve profile authority once around upstream dispatch and validation."""
    params = req.get("params") or {}
    contract = _contracts.METHODS.get(req.get("method"))
    if (contract is None or "profile" not in contract.params.model_fields
            or req.get("method") in {"setup.status", "setup.runtime_check"}
            or (req.get("method") == "model.options" and isinstance(params, dict) and "profile" in params)):
        return _newcc_upstream_handle_request(req)
    if not isinstance(params, dict):
        return _newcc_upstream_handle_request(req)
    try:
        authority = _resolve_profile_authority(params.get("profile"))
    except ValueError as exc:
        message = str(exc)
        missing = message.startswith("Profile '") and message.endswith("' does not exist")
        code = 4064 if req.get("method") in _newcc_native_method_names else 4006
        return _err(req.get("id"), code, message)
    token = _profile_authorities.set({**_profile_authorities.get(), id(params): authority})
    try:
        return _newcc_upstream_handle_request(req)
    finally:
        _profile_authorities.reset(token)


def _profile_scoped(handler):
    upstream = _newcc_upstream_profile_scoped(handler)
    def scoped(rid, params):
        try:
            with _profile_authority_scope(params):
                return upstream(rid, params)
        except ValueError as exc:
            return _err(rid, 4006, str(exc))
    return scoped


_newcc_init_fields = contextvars.ContextVar("newcc_init_fields", default={})

def _init_session(sid, key, agent, history, *args, workspace_kind=None,
                  project_id=None, projectless_output_directory=None,
                  parent_session_id=None, branch_seed_persisted=False, history_version=0, **kwargs):
    if workspace_kind is None and _newcc_resume_workspace.get():
        owner = {"session_key": key, "profile_home": kwargs.get("profile_home")}
        with _session_db(owner) as db:
            row = db.get_session(key) if db is not None else None
        if row is not None and row.get("workspace_kind") is not None:
            workspace_kind = row.get("workspace_kind")
            project_id = row.get("project_id")
            projectless_output_directory = row.get("projectless_output_directory")
    fields = dict(workspace_kind=workspace_kind, project_id=project_id,
                  projectless_output_directory=projectless_output_directory,
                  parent_session_id=parent_session_id, _branch_seed_persisted=branch_seed_persisted,
                  history_version=history_version)
    token = _newcc_init_fields.set(fields)
    try:
        result = _newcc_upstream_init_session(sid, key, agent, history, *args, **kwargs)
    finally:
        _newcc_init_fields.reset(token)
    session = _sessions[sid]
    session.update(workspace_kind=workspace_kind, project_id=project_id,
                   projectless_output_directory=projectless_output_directory,
                   parent_session_id=parent_session_id, _branch_seed_persisted=branch_seed_persisted)
    _register_approval_notifiers(sid, key)
    return result


def _deferred_session_record(session_key, *, workspace_kind=None, project_id=None,
                             projectless_output_directory=None, **kwargs):
    record = _newcc_upstream_deferred_session_record(session_key, **kwargs)
    record.update(workspace_kind=workspace_kind, project_id=project_id,
                  projectless_output_directory=projectless_output_directory)
    if _newcc_resume_workspace.get():
        _hydrate_newcc_workspace_record(record)
    return record


def _lazy_resume_info(cwd, *, profile_home=None, **kwargs):
    info = _newcc_upstream_lazy_resume_info(cwd, **kwargs)
    info["project"] = _project_info_for_cwd(cwd, _profile_projects_db_path(profile_home))
    return info


def _coerce_seed_history(value, *, allow_internal_hidden=False):
    history = _newcc_upstream_coerce_seed_history(value)
    if allow_internal_hidden and isinstance(value, list):
        # Internal continuation seeds carry hidden handoff context; callers without this
        # explicit permission keep upstream's client-history sanitation.
        valid = [item for item in value if isinstance(item, dict) and item.get("role") in {"user", "assistant"}
                 and isinstance(item.get("content", item.get("text")), str)
                 and item.get("content", item.get("text", "")).strip()]
        for message, original in zip(history, valid):
            if original.get("display_kind") == "hidden":
                message["display_kind"] = "hidden"
                if isinstance(original.get("display_metadata"), dict):
                    message["display_metadata"] = dict(original["display_metadata"])
    return history


def _teardown_session(session, *args, **kwargs):
    if session:
        with contextlib.suppress(Exception):
            from agent.model_runtime import close_model_runtime_owner
            if session.get("agent") is not None:
                close_model_runtime_owner(session["agent"])
                session.pop("one_turn_model_restore", None)
    result = _newcc_upstream_teardown_session(session, *args, **kwargs)
    if session and session.get("session_key") and not session.get("_lease_taken_over"):
        from tools.approval import unregister_gateway_resolution_notify
        unregister_gateway_resolution_notify(session["session_key"])
    return result


def _ws_session_is_orphaned(session):
    return _newcc_upstream_ws_session_is_orphaned(session) and not _durable_queue_requires_parking(session)


def _reset_session_agent(sid, session):
    _dispose_session_one_turn_restore(session)
    session.pop("_deferred_model_override", None)
    return _newcc_upstream_reset_session_agent(sid, session)


def _deferred_build_agent_kwargs(current, session_db):
    kwargs = _newcc_upstream_deferred_build_agent_kwargs(current, session_db)
    current["_newcc_build_generation"] = int(current.get("_deferred_model_generation", 0))
    if current.get("_deferred_model_override"):
        kwargs["model_override"] = current["_deferred_model_override"]
    return kwargs


def _attach_built_agent(sid, current, agent):
    with current.setdefault("agent_build_lock", threading.Lock()):
        if int(current.get("_deferred_model_generation", 0)) != current.get("_newcc_build_generation", 0):
            with contextlib.suppress(Exception):
                agent.close()
            raise RuntimeError("Agent initialization was superseded by a newer model selection.")
        result = _newcc_upstream_attach_built_agent(sid, current, agent)
        if result:
            current.pop("_deferred_model_override", None)
        return result


def _wire_session_agent(sid, key, agent):
    if (fields := _newcc_init_fields.get()) and sid in _sessions:
        _sessions[sid].update(fields)
    result = _newcc_upstream_wire_session_agent(sid, key, agent)
    _register_approval_notifiers(sid, key)
    return result


def _start_agent_build(sid, session):
    was_started = bool(session.get("agent_build_started"))
    result = _newcc_upstream_start_agent_build(sid, session)
    if not was_started and session.get("agent_build_started") and session.get("_durable_queue_dispatch_after_build"):
        def settle():
            ready = session.get("agent_ready")
            if ready is not None:
                ready.wait()
            if _sessions.get(sid) is not session:
                return
            if session.get("agent_error"):
                _pause_failed_durable_queue_recovery(sid, session)
            else:
                _dispatch_durable_queue_after_build(sid, session)
        from agent.memory_provider import spawn_context_thread
        spawn_context_thread(settle, name=f"newcc-build-settle-{sid}").start()
    return result


def _run_prompt_submit(rid, sid, session, text, *, defer_durable_queue_terminal_control=False,
                       interactive_preview=False, **kwargs):
    # Wakeups, durable queues, goal continuations and crash recovery never inherit foreground consent.
    session["_oria_interactive_preview"] = interactive_preview
    session["_newcc_defer_terminal_control"] = bool(defer_durable_queue_terminal_control or session.get("_compute_host_child_turn"))
    return _newcc_upstream_run_prompt_submit(rid, sid, session, text, **kwargs)


def _run_post_turn_followups(rid, sid, session, result, goal_followup):
    if session.pop("_newcc_queue_refusal_settled", False):
        return
    if session.pop("_newcc_defer_terminal_control", False):
        return
    status = _result_status(result) if isinstance(result, dict) else "error"
    if isinstance(session.get("_queue_dispatch"), dict):
        try:
            if _advance_durable_turn_queue(rid, sid, session, status):
                return
        except Exception:
            logger.exception("durable queue settlement failed")
            return
    if status == "interrupted":
        _pause_durable_queue_after_interrupted_turn(sid, session)
    elif status == "error":
        _pause_active_durable_queue_after_live_turn(sid, session, reason="turn-error")
    if _defer_automatic_followup_for_stop(session):
        return
    if status == "complete" and _dispatch_active_durable_queue_after_live_turn(sid, session):
        return
    return _newcc_upstream_run_post_turn_followups(rid, sid, session, result, goal_followup)


def _release_turn_scopes(sid, session, st):
    restore = st.one_turn_restore
    if restore is not None:
        from agent.model_runtime import PreviousRuntimeHandle
        if isinstance(restore, PreviousRuntimeHandle):
            _restore_one_turn_model_runtime(sid, session, restore)
            st.one_turn_restore = None
    return _newcc_upstream_release_turn_scopes(sid, session, st)



def _emit_approval_request(sid, data):
    if isinstance(data, dict) and data.get("approval_id") and not data.get("request_id"):
        if _uses_newcc_prompt_events(sid):
            _emit("approval.request", sid, data)
            return
        from tools.approval import list_gateway_approvals
        key = str((_sessions.get(sid) or {}).get("session_key") or "")
        pending = list_gateway_approvals(key, _include_request_ids=True)
        record = next((entry for entry in pending if entry.get("approval_id") == data["approval_id"]), {})
        data = {**data, "request_id": record.get("request_id") or data["approval_id"]}
    return _newcc_upstream_emit_approval_request(sid, data)


def _prepare_turn_input(sid, session, st, text, images):
    # A queued --once is claimed by this turn and its retained handle belongs to
    # the same finally block, including preparation/agent failures.
    if not st.one_turn_restore and session.get("pending_model_switch"):
        with _session_profile_runtime_scope(session):
            _apply_pending_model_switch(sid, session)
        st.one_turn_restore = session.pop("one_turn_model_restore", None)
    return _newcc_upstream_prepare_turn_input(sid, session, st, text, images)


def _stash_pending_model_switch(rid, key, value, session, confirmed, parsed):
    """No live swap while a turn streams (agent.switch_model() mutates fields the worker thread
    reads every iteration): stash the pick for the NEXT turn start. Selection guards run HERE (the
    only moment a confirm round-trip is possible; an unconfirmed stashed pick is dropped at turn
    start) — on a warning nothing is stashed."""
    try:
        pending_model = parsed.model_input
    except Exception:
        pending_model = str(value)
    pending_provider = (getattr(parsed, "explicit_provider", "") or "").strip()
    is_reset = getattr(parsed, "is_reset", False)
    if is_reset:  # `/model reset` queued: show the default it adopts, not the word "reset"
        pending_model, pending_provider = _config_model_target()
        pending_model = pending_model or str(value)
    if not confirmed and not is_reset:
        # A bare pick resolves against the live provider at turn start; guard on that same provider
        # here, or a provider-keyed price check passes now and drops the queued pick later.
        agent = session.get("agent")
        guard_provider = pending_provider or (getattr(agent, "provider", "") or "").strip()
        pending_warning = _pending_switch_selection_warning(pending_model, guard_provider, agent)
        if pending_warning is not None:
            return _cfgset_model_ok(rid, key, pending_model, pending_warning, pending_warning, deferred=False)
    _queue_model_switch(session, raw=value, confirm_expensive_model=confirmed,
                        display_model=pending_model, display_provider=pending_provider)
    scope = "global" if getattr(parsed, "is_global", False) else "once" if getattr(parsed, "is_once", False) else "session"
    return _cfgset_model_ok(rid, key, pending_model, scope=scope, deferred=True)


_newcc_resume_workspace = contextvars.ContextVar("newcc_resume_workspace", default=False)


def _hydrate_newcc_workspace_record(record):
    if not record or not record.get("session_key"):
        return
    with _session_db(record) as db:
        row = db.get_session(record["session_key"]) if db is not None else None
    if not row or row.get("workspace_kind") is None:
        return
    from oria_core_session_workspace import normalize_workspace_identity
    identity = normalize_workspace_identity(
        source=str(row.get("source") or ""), cwd=row.get("cwd"),
        workspace_kind=row.get("workspace_kind"), project_id=row.get("project_id"),
        projectless_output_directory=row.get("projectless_output_directory"))
    record.update(workspace_kind=identity.workspace_kind, project_id=identity.project_id,
                  projectless_output_directory=identity.projectless_output_directory)
    if identity.cwd is not None:
        record["cwd"] = identity.cwd
        record["explicit_cwd"] = identity.workspace_kind == "project"


def _install_newcc_resume_metadata():
    upstream = _methods["session.resume"]
    def resume(rid, params):
        target = str(params.get("session_id") or "")
        existing = next((record for sid, record in list(_sessions.items())
                         if target in {sid, str(record.get("session_key") or "")}
                         and record.get("workspace_kind") is not None), None)
        active = bool(existing or _managed_worktree_secret or params.get("source") == "desktop" or "workspace_kind" in params)
        token = _newcc_resume_workspace.set(active)
        try:
            response = upstream(rid, params)
            if active and isinstance(response.get("result"), dict):
                payload = response["result"]
                record = _sessions.get(payload.get("session_id"))
                if record is not None:
                    _hydrate_newcc_workspace_record(record)
                    workspace_info = _fallback_session_info(record)
                    payload["info"] = {**(payload.get("info") or {}), **{key: workspace_info.get(key) for key in ("cwd", "branch", "project")}}
                    if not isinstance(payload["info"].get("cwd"), str):
                        payload["info"]["cwd"] = _session_cwd(record)
                    if record.get("projectless_output_directory") is not None:
                        payload["info"]["projectless_output_directory"] = record["projectless_output_directory"]
                    payload.update(workspace_kind=record.get("workspace_kind"), project_id=record.get("project_id"), cwd=(None if record.get("workspace_kind") == "projectless" else _display_session_cwd(record)), projectless_output_directory=record.get("projectless_output_directory"))
            return response
        finally:
            _newcc_resume_workspace.reset(token)
    register_method("session.resume", resume)


def _post_turn_housekeeping(sid, session, st):
    try:
        return _newcc_upstream_post_turn_housekeeping(sid, session, st)
    finally:
        # Preparation may return before the normal followup controller runs.
        if (st.result is None and isinstance(session.get("_queue_dispatch"), dict)
                and not session.get("_newcc_defer_terminal_control")):
            dispatch = session["_queue_dispatch"]
            try:
                _advance_durable_turn_queue(dispatch.get("turn_id"), sid, session, "error")
                session["_newcc_queue_refusal_settled"] = True
            except Exception:
                logger.exception("failed to settle refused durable queue turn")


def _submit_prompt_to_compute_host(rid, sid, session, text, **kwargs):
    if session.get("_explicit_workspace_identity"):
        try:
            if _ensure_session_db_row(session) is False:
                raise RuntimeError("session storage is unavailable")
            _persist_branch_seed(session)
        except Exception as exc:
            with session["history_lock"]:
                session["running"] = False
                _clear_inflight_turn(session)
            return _err(rid, 5071, f"session storage could not be written: {exc}")
    return _newcc_upstream_submit_prompt_to_compute_host(rid, sid, session, text, **kwargs)

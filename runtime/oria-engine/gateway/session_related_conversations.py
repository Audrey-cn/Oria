"""Create a separate Workbench conversation through the existing native owner."""

from __future__ import annotations

import asyncio
import hashlib
from pathlib import Path

from gateway.session_contract import SessionRef, Submission
from oria_core_state_runtime import RuntimeStoreError


def _workspace(authority, source_session_id, requested):
    from oria_core_cli import projects_db
    from oria_core_state_local import local_receipt
    from tui_gateway.newcc_authority import _profile_projects_db_path

    saved = local_receipt(authority.db, source_session_id).get("desktop_workspace") or {}
    project_id = saved.get("project_id")
    if not requested and not project_id:
        return {"workspace_kind": "projectless"}
    with projects_db.connect_closing(_profile_projects_db_path(Path(authority.profile_id))) as conn:
        projects = projects_db.list_projects(conn)
        matches = [p for p in projects if p.id == (requested or project_id)]
        if requested and not matches:
            matches = [p for p in projects if requested.casefold() in {p.slug.casefold(), p.name.casefold()}]
        if len(matches) != 1 or not matches[0].primary_path:
            raise RuntimeStoreError("invalid_params", detail="Choose an unambiguous project with a primary folder.")
        return {"workspace_kind": "project", "project_id": matches[0].id, "cwd": matches[0].primary_path}


async def create_related_conversation(authority, session_id, generation, args, call_id):
    from gateway.host_attach import profile_name_for_home
    from gateway.session_local_title import title_new_session, validate_title
    from gateway.session_runtime_workers import tracked_write
    from functools import partial
    from tools.session_search_tool import is_bot_history

    source = SessionRef(authority.profile_id, session_id)
    row = authority.db.get_session(session_id)
    viewers = getattr(authority, "_native_workbench_connections", {})
    viewer = next((viewer for viewer in tuple(viewers.values()) if session_id in viewer.subscriptions), None)
    desktop = row and (row.get("created_source") == "desktop" or row.get("source") in {"desktop", "gui"})
    if (viewer is None or not desktop or row.get("runtime_generation") != generation
            or is_bot_history(authority.db, session_id)):
        raise RuntimeStoreError("permission_denied")
    authority.authorize(viewer.actor, source, "session:submit")
    title = validate_title(args.get("title"))
    project = args.get("project", "")
    prompt = args.get("prompt", "")
    if (not isinstance(project, str) or len(project) > 160 or not isinstance(prompt, str)
            or len(prompt) > 16000 or not call_id):
        raise RuntimeStoreError("invalid_params")
    if title.casefold() == "bot chat":
        raise RuntimeStoreError("invalid_params")
    workspace = await asyncio.to_thread(_workspace, authority, session_id, project.strip())
    request = "workbench-new:" + hashlib.sha256(f"{session_id}:{generation}:{call_id}".encode()).hexdigest()
    ref = await viewer._create({
        **workspace, "request_id": request, "source": "desktop", "follow_profile_config": True,
    }, None, attach=False)
    if (authority.db.get_session(ref.session_id) or {}).get("title") != title:
        try:
            await tracked_write(authority, partial(title_new_session, authority, ref, title))
        except RuntimeStoreError as exc:
            if exc.reason != "admission_conflict":
                raise
            # The storage requires a unique title. Keep this new conversation distinct on retries.
            title = f"{title[:105]} · {ref.session_id[-8:]}"
            await tracked_write(authority, partial(title_new_session, authority, ref, title))
    profile = profile_name_for_home(authority.profile_id)
    result = {"success": True, "title": title, "status": "created",
              "link": f"@session:{profile}/{ref.session_id}"}
    if prompt.strip():
        receipt = await authority.submit(viewer.actor, Submission(request, ref, {"text": prompt.strip()}, "queue"))
        result.update(status=receipt.status, admission_id=receipt.admission_id)
    return result

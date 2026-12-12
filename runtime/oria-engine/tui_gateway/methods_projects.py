"""Profile-scoped Projects JSON-RPC handlers.

All project persistence lives in the active profile's ``projects.db``.  The
registry applies ``_profile_scoped`` before a handler body opens that database,
so one app-global gateway cannot leak project state between profiles.
"""

from .method_ctx import HandlerRegistry

_registry = HandlerRegistry()
method = _registry.method
_profile_scoped = _registry.profile_scoped

_E_PROJECTS = 5061
_E_NO_PROJECT = 5062
_E_PROJECT_ARG = 5063


class _NoProject(Exception):
    pass


def _profile(params: dict) -> str | None:
    return str(params.get("profile") or "").strip() or None


def _project_dict(project, params: dict) -> dict | None:
    if project is None:
        return None
    payload = project.to_dict()
    payload["profile"] = _profile(params)
    return payload


def _projects_payload(pdb, conn, params: dict) -> dict:
    return {
        "projects": [
            _project_dict(project, params)
            for project in pdb.list_projects(conn, include_archived=True)
        ],
        "active_id": pdb.get_active_id(conn),
    }


def _projects_method(name: str):
    def decorator(fn):
        @method(name)
        @_profile_scoped
        def handler(rid, params: dict) -> dict:
            try:
                from oria_core_cli import projects_db as pdb

                with pdb.connect_closing() as conn:
                    return fn(rid, params, pdb, conn)
            except _NoProject:
                return _err(rid, _E_NO_PROJECT, "no such project")
            except ValueError as exc:
                return _err(rid, _E_PROJECT_ARG, str(exc))
            except Exception as exc:
                return _err(rid, _E_PROJECTS, str(exc))

        return handler

    return decorator


def _require_project(pdb, conn, params: dict):
    project = pdb.get_project(conn, str(params.get("id") or ""))
    if project is None:
        raise _NoProject
    return project


def _require_exact_keys(
    params: dict, *, required: set[str], optional: set[str] | None = None
) -> None:
    keys = set(params)
    allowed = required | (optional or set()) | {"profile"}
    missing = required - keys
    extra = keys - allowed
    if missing:
        raise ValueError(f"missing field(s): {', '.join(sorted(missing))}")
    if extra:
        raise ValueError(f"unknown field(s): {', '.join(sorted(extra))}")


def _required_text(params: dict, key: str) -> str:
    raw = params.get(key)
    if not isinstance(raw, str):
        raise ValueError(f"{key} must be a string")
    value = raw.strip()
    if not value:
        raise ValueError(f"{key} must not be empty")
    return value


def _require_identity_fields(
    params: dict, *, include_name: bool = False
) -> tuple[str, str, bool]:
    required = {"id", "path", "is_auto"}
    if include_name:
        required.add("name")
    _require_exact_keys(params, required=required)
    project_id = _required_text(params, "id")
    path = _required_text(params, "path")
    if type(params.get("is_auto")) is not bool:
        raise ValueError("is_auto must be a boolean")
    if include_name:
        _required_text(params, "name")
    return project_id, path, params["is_auto"]


def _paths_match(left: str, right: str) -> bool:
    from tui_gateway.project_tree import _path_key

    return bool(_path_key(left)) and _path_key(left) == _path_key(right)


def _explicit_identity(pdb, conn, project_id: str, path: str):
    if not project_id.startswith("p_"):
        raise ValueError("explicit project id must start with p_")
    project = pdb.get_project(conn, project_id)
    if project is None:
        raise _NoProject
    if not project.primary_path or not _paths_match(project.primary_path, path):
        raise ValueError("project id/path mismatch")
    return project


@_projects_method("projects.list")
def _(rid, params, pdb, conn) -> dict:
    return _ok(rid, _projects_payload(pdb, conn, params))


@_projects_method("projects.get")
def _(rid, params, pdb, conn) -> dict:
    return _ok(rid, {"project": _project_dict(_require_project(pdb, conn, params), params)})


@_projects_method("projects.create")
def _(rid, params, pdb, conn) -> dict:
    pid = pdb.create_project(
        conn,
        name=str(params.get("name") or ""),
        slug=params.get("slug"),
        folders=params.get("folders") or [],
        primary_path=params.get("primary_path"),
        description=params.get("description"),
        icon=params.get("icon"),
        color=params.get("color"),
        board_slug=params.get("board_slug"),
    )
    if params.get("use"):
        pdb.set_active(conn, pid)
    return _ok(rid, {"project": _project_dict(pdb.get_project(conn, pid), params)})


@_projects_method("projects.update")
def _(rid, params, pdb, conn) -> dict:
    project = _require_project(pdb, conn, params)
    pdb.update_project(
        conn,
        project.id,
        name=params.get("name"),
        description=params.get("description"),
        icon=params.get("icon"),
        color=params.get("color"),
        board_slug=params.get("board_slug"),
    )
    return _ok(rid, {"project": _project_dict(pdb.get_project(conn, project.id), params)})


@_projects_method("projects.add_folder")
def _(rid, params, pdb, conn) -> dict:
    project = _require_project(pdb, conn, params)
    pdb.add_folder(
        conn,
        project.id,
        str(params.get("path") or ""),
        label=params.get("label"),
        is_primary=bool(params.get("is_primary")),
    )
    return _ok(rid, {"project": _project_dict(pdb.get_project(conn, project.id), params)})


@_projects_method("projects.remove_folder")
def _(rid, params, pdb, conn) -> dict:
    project = _require_project(pdb, conn, params)
    pdb.remove_folder(conn, project.id, str(params.get("path") or ""))
    return _ok(rid, {"project": _project_dict(pdb.get_project(conn, project.id), params)})


@_projects_method("projects.set_primary")
def _(rid, params, pdb, conn) -> dict:
    project = _require_project(pdb, conn, params)
    pdb.set_primary(conn, project.id, str(params.get("path") or ""))
    return _ok(rid, {"project": _project_dict(pdb.get_project(conn, project.id), params)})


@_projects_method("projects.archive")
def _(rid, params, pdb, conn) -> dict:
    project = _require_project(pdb, conn, params)
    (pdb.restore_project if params.get("restore") else pdb.archive_project)(conn, project.id)
    return _ok(rid, _projects_payload(pdb, conn, params))


@_projects_method("projects.delete")
def _(rid, params, pdb, conn) -> dict:
    project = _require_project(pdb, conn, params)
    pdb.delete_project(conn, project.id)
    return _ok(rid, _projects_payload(pdb, conn, params))


@_projects_method("projects.set_active")
def _(rid, params, pdb, conn) -> dict:
    pdb.set_active(conn, _require_project(pdb, conn, params).id if params.get("id") else None)
    return _ok(rid, {"active_id": pdb.get_active_id(conn)})


@_projects_method("projects.for_cwd")
def _(rid, params, pdb, conn) -> dict:
    cwd = _completion_cwd({"cwd": str(params.get("cwd") or "").strip()} if params.get("cwd") else {})
    project = pdb.project_for_path(conn, cwd)
    return _ok(
        rid,
        {
            "project": _project_dict(project, params),
            "cwd": cwd,
            "branch": _git_branch_for_cwd(cwd),
        },
    )


@method("projects.discover_repos")
@_profile_scoped
def _(rid, params: dict) -> dict:
    try:
        with _profile_db(params) as db:
            if db is None:
                return _ok(rid, {"repos": []})
            from oria_core_cli import projects_db as pdb

            policy = _repo_discovery_policy()
            policy_key = _repo_discovery_policy_key(policy)
            with pdb.connect_closing() as conn:
                pdb.reconcile_discovered_repos_policy(
                    conn,
                    policy_key,
                    preserve_unversioned=_repo_discovery_policy_is_default(policy),
                )
                repos = _discover_repos_payload(db, conn=conn, include_cached=policy["enabled"])
            return _ok(rid, {"repos": repos, "discovery_policy": policy})
    except Exception as exc:
        return _err(rid, _E_PROJECTS, str(exc))


@method("projects.record_repos")
@_profile_scoped
def _(rid, params: dict) -> dict:
    try:
        from oria_core_cli import projects_db as pdb

        policy = _repo_discovery_policy()
        policy_key = _repo_discovery_policy_key(policy)
        incoming_raw = params.get("discovery_policy")
        incoming_policy = (
            _repo_discovery_policy(incoming_raw)
            if isinstance(incoming_raw, dict)
            else None
        )
        incoming_matches = (
            incoming_policy is not None
            and _repo_discovery_policy_key(incoming_policy) == policy_key
        )
        accept_legacy_default = (
            incoming_policy is None and _repo_discovery_policy_is_default(policy)
        )
        pairs: list[tuple[str, str | None]] = []
        for item in params.get("repos") or []:
            if isinstance(item, str):
                pairs.append((item, None))
            elif isinstance(item, dict) and item.get("root"):
                pairs.append((str(item["root"]), item.get("label")))

        with pdb.connect_closing() as conn:
            pdb.reconcile_discovered_repos_policy(
                conn,
                policy_key,
                preserve_unversioned=_repo_discovery_policy_is_default(policy),
            )
            accepted = bool(
                policy["enabled"] and (incoming_matches or accept_legacy_default)
            )
            if accepted:
                pdb.record_discovered_repos(conn, pairs, replace=True, policy_key=policy_key)
            elif not policy["enabled"]:
                pdb.clear_discovered_repos(conn, policy_key=policy_key)

        with _profile_db(params) as db:
            repos = (
                _discover_repos_payload(db, include_cached=policy["enabled"])
                if db is not None
                else []
            )
        return _ok(
            rid,
            {"repos": repos, "accepted": accepted, "discovery_policy": policy},
        )
    except Exception as exc:
        return _err(rid, _E_PROJECTS, str(exc))


def _tree_result(rid, params: dict, *, hydrate: bool, include_discovered: bool) -> dict:
    with _profile_db(params) as db:
        if db is None:
            return _ok(rid, {"projects": [], "active_id": None, "scoped_session_ids": []})
        tree, active_id = _build_project_tree(
            db,
            preview_limit=int(params.get("preview_limit") or (0 if hydrate else 3)),
            hydrate=hydrate,
            session_limit=int(params.get("session_limit") or (5000 if hydrate else 2000)),
            include_discovered=include_discovered,
            profile=_profile(params),
        )
    from tui_gateway.project_tree import stamp_profile
    stamp_profile(tree["projects"], _response_profile_name(params.get("profile")))
    if hydrate:
        project_id = _required_text(params, "project_id")
        project = next((node for node in tree["projects"] if node["id"] == project_id), None)
        return _ok(rid, {"project": project})
    return _ok(
        rid,
        {
            "projects": tree["projects"],
            "active_id": active_id,
            "scoped_session_ids": tree["scoped_session_ids"],
        },
    )


@method("projects.tree")
@_profile_scoped
def _(rid, params: dict) -> dict:
    try:
        return _tree_result(rid, params, hydrate=False, include_discovered=True)
    except Exception as exc:
        return _err(rid, _E_PROJECTS, str(exc))


@method("projects.project_sessions")
@_profile_scoped
def _(rid, params: dict) -> dict:
    try:
        if not str(params.get("project_id") or "").strip():
            return _err(rid, _E_PROJECT_ARG, "project_id required")
        return _tree_result(rid, params, hydrate=True, include_discovered=False)
    except Exception as exc:
        return _err(rid, _E_PROJECTS, str(exc))


@_projects_method("projects.path.upsert")
def _(rid, params, pdb, conn) -> dict:
    _require_exact_keys(params, required={"path"}, optional={"name"})
    path = _required_text(params, "path")
    name = _required_text(params, "name") if "name" in params else None
    project = pdb.upsert_project_path(
        conn,
        path=path,
        name=name,
    )
    return _ok(rid, {"project": _project_dict(project, params)})


@_projects_method("projects.rename")
def _(rid, params, pdb, conn) -> dict:
    project_id, path, is_auto = _require_identity_fields(params, include_name=True)
    name = _required_text(params, "name")
    if is_auto:
        if not _paths_match(project_id, path):
            raise ValueError("automatic project id/path mismatch")
        if pdb.project_for_path(conn, path) is not None:
            raise _NoProject
        project = pdb.promote_auto_project(conn, path=path, name=name)
    else:
        project = _explicit_identity(pdb, conn, project_id, path)
        pdb.update_project(conn, project.id, name=name)
        project = pdb.get_project(conn, project.id)
    return _ok(rid, {"project": _project_dict(project, params)})


@_projects_method("projects.remove")
def _(rid, params, pdb, conn) -> dict:
    project_id, path, is_auto = _require_identity_fields(params)
    if is_auto:
        if not _paths_match(project_id, path):
            raise ValueError("automatic project id/path mismatch")
        pdb.remove_project_from_list(conn, path=path)
    else:
        project = _explicit_identity(pdb, conn, project_id, path)
        pdb.remove_project_from_list(conn, project_id=project.id, path=path)
    return _ok(rid, {"removed": True})


@method("projects.resolve")
@_profile_scoped
def _(rid, params: dict) -> dict:
    try:
        project_id, path, is_auto = _require_identity_fields(params)
        if is_auto:
            if not _paths_match(project_id, path):
                raise ValueError("automatic project id/path mismatch")
        else:
            from oria_core_cli import projects_db as pdb

            with pdb.connect_closing() as conn:
                _explicit_identity(pdb, conn, project_id, path)
        with _profile_db(params) as db:
            if db is None:
                raise _NoProject
            tree, _active_id = _build_project_tree(
                db,
                preview_limit=0,
                hydrate=False,
                session_limit=2000,
                include_discovered=True,
                profile=_profile(params),
            )
        node = next(
            (
                item
                for item in tree["projects"]
                if (
                    _paths_match(str(item.get("path") or ""), path)
                    if is_auto
                    else item["id"] == project_id
                )
            ),
            None,
        )
        if node is None:
            raise _NoProject
        if bool(node["isAuto"]) != is_auto or not _paths_match(
            str(node.get("path") or ""), path
        ):
            raise ValueError("project id/path mismatch")
        return _ok(
            rid,
            {
                "project_id": node["id"],
                "profile": _profile(params),
                "root": node["path"],
                "is_auto": bool(node["isAuto"]),
            },
        )
    except _NoProject:
        return _err(rid, _E_NO_PROJECT, "no such project")
    except ValueError as exc:
        return _err(rid, _E_PROJECT_ARG, str(exc))
    except Exception as exc:
        return _err(rid, _E_PROJECTS, str(exc))


def register(server) -> None:
    # HandlerRegistry rebinds handler globals to server.py. Publish this
    # module's private dependency graph there, and point the original helper
    # functions at the server primitives they call through their own globals.
    for name in (
        "_ok",
        "_err",
        "_profile_db",
        "_repo_discovery_policy",
        "_repo_discovery_policy_key",
        "_repo_discovery_policy_is_default",
        "_discover_repos_payload",
        "_build_project_tree",
        "_completion_cwd",
        "_git_branch_for_cwd",
        "_response_profile_name",
    ):
        globals()[name] = getattr(server, name)
    for name in (
        "_E_PROJECTS",
        "_E_NO_PROJECT",
        "_E_PROJECT_ARG",
        "_NoProject",
        "_profile",
        "_project_dict",
        "_projects_payload",
        "_require_project",
        "_require_exact_keys",
        "_required_text",
        "_require_identity_fields",
        "_paths_match",
        "_explicit_identity",
        "_tree_result",
    ):
        setattr(server, name, globals()[name])
    _registry.install(server)

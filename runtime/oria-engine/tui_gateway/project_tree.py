"""Authoritative project -> repo -> lane -> session tree builder (pure; git via ``resolve``).

Emitted ids/lane keys must stay byte-compatible with the renderer's persisted state
(pins, ordering, dismissal), which keys off: explicit project id ``p_<hex>``; auto
project id / repo node id = repo root path; home bucket ``__no_project__``; main lane
``<repoRoot>::branch::<branch>``; kanban lane ``<repoRoot>::kanban``; linked worktree
lane = the worktree path. Linked worktrees fold under their MAIN repo (common-dir probe).
"""

from __future__ import annotations

import re
import unicodedata
from typing import Any, Callable, Iterable, Optional

# cwd -> ``{"repo_root", "worktree_root"}`` (COMMON main root / this cwd's checkout root);
# ``None`` when not in git or unprobeable (remote backend).
Resolve = Callable[[str], Optional[dict]]
# "does this directory still exist?"; always-True default keeps remote-host projects visible.
Exists = Callable[[str], bool]

# Only KANBAN-TASK worktrees (`<repo>/.worktrees/t_<hex>`, the id kanban_db mints)
# collapse into one lane; user-named dirs under `.worktrees/` stay their own lanes.
_KANBAN_DIR_RE = re.compile(r"^(.*[/\\]\.worktrees)[/\\]t_[0-9a-f]+[/\\]?$")
_TRUNK_BRANCHES = {"main", "master", "trunk", "develop"}
DEFAULT_BRANCH_LABEL = "main"

# Synthetic bucket for every session no project claimed (no cwd, bare home, deleted workspace).
NO_PROJECT_ID = "__no_project__"
NO_PROJECT_LABEL = "Home"

# Sibling probes when recovering a deleted worktree's parent repo (each miss is a git call).
_MAX_SIBLING_PROBES = 4


def stamp_profile(projects: list[dict], profile: str) -> None:
    """Stamp every session row with the request-scope profile (authoritative even for legacy
    rows whose ``profile_name`` is NULL) for cross-profile routing."""
    for project in projects:
        lanes = [g for repo in project.get("repos") or [] for g in repo.get("groups") or []]
        for session in (project.get("previewSessions") or []) + [
                s for g in lanes for s in g.get("sessions") or []]:
            session["profile"] = profile


def _branch_lane_id(repo_root: str, branch: str = "") -> str:
    """The one definition of a main-checkout lane id (must match the desktop)."""
    return f"{repo_root}::branch::{(branch or '').strip()}"


def _kanban_lane_id(repo_root: str) -> str:
    return f"{repo_root}::kanban"


def _segments(path: str) -> list[str]:
    return [s for s in re.split(r"[/\\]", (path or "").rstrip("/\\")) if s]


def _is_windows_path(path: str) -> bool:
    # Drive-letter, UNC (`\\srv`, `//srv`) or backslash-rooted; a single leading `/` stays POSIX.
    value = (path or "").strip()
    return bool(re.match(r"^[A-Za-z]:[/\\]", value)) or value.startswith(("\\", "//"))


def _comparison_segments(path: str) -> list[str]:
    """Path segments suitable for identity comparisons on any host.

    Windows paths remain case-insensitive even when tests or remote backends run
    on POSIX. Display paths and emitted IDs keep their original spelling.

    Segments are NFC-normalized before comparing: the same on-disk folder can
    reach us as NFC (typed paths, os.getcwd()) or NFD (macOS file pickers,
    HFS+/APFS round-trips), and ``casefold()`` does not unify the two forms —
    an accented project folder would otherwise render empty (#65014). Mirrors
    ``comparisonSegments`` in the desktop's ``workspace-groups.ts``.
    """
    segs = [unicodedata.normalize("NFC", segment) for segment in _segments(path)]
    return [segment.casefold() for segment in segs] if _is_windows_path(path) else segs


def _path_key(path: str) -> str:
    """Canonical comparison key (separator/trailing-slash agnostic)."""
    return "/".join(_comparison_segments(path))


def _lane_key(path_or_lane: str) -> str:
    """Canonicalize only the path portion of a lane id (branch labels stay byte-preserved)."""
    marker = next((m for m in ("::branch::", "::kanban") if m in path_or_lane), None)
    if marker is None:
        return _path_key(path_or_lane)
    root, suffix = path_or_lane.split(marker, 1)
    return f"{_path_key(root)}{marker}{suffix}"


def base_name(path: str) -> str:
    segs = _segments(path)
    return segs[-1] if segs else ""


def kanban_worktree_dir(path: str) -> Optional[str]:
    """The ``<repo>/.worktrees`` dir for a ``.../.worktrees/<task>`` path, else None."""
    m = _KANBAN_DIR_RE.match(path or "")
    return m.group(1) if m else None


def _with_base_name(path: str, name: str = "") -> str:
    """Swap the last segment for ``name`` (``""`` -> the parent dir, ``""`` past the root)."""
    return re.sub(r"[^/\\]+$", name, (path or "").rstrip("/\\")).rstrip("" if name else "/\\")


def _field(row: dict, key: str) -> str:
    return (row.get(key) or "").strip()


def _session_time(session: dict) -> float:
    return float(session.get("last_active") or session.get("started_at") or 0)


def _last_active(sessions: list[dict]) -> float:
    return max((_session_time(s) for s in sessions), default=0.0)


def _placement(
    repo_root: str, lane_key: str, lane_label: str, lane_path: str, is_main: bool, is_kanban: bool,
    is_git: bool = True,
) -> dict:
    return {
        "repo_key": repo_root, "repo_label": base_name(repo_root) or repo_root,
        "lane_key": lane_key, "lane_label": lane_label, "lane_path": lane_path,
        "is_main": is_main, "is_kanban": is_kanban, "is_git": is_git}


def _trunk_placement(repo_root: str, branch: str) -> dict:
    # An unrecorded branch folds into the trunk lane so a repo never shows two "main" lanes.
    b = (branch or "").strip() or DEFAULT_BRANCH_LABEL
    return _placement(repo_root, _branch_lane_id(repo_root, b), b, repo_root, True, False)


def _kanban_placement(repo_root: str, kanban_dir: str) -> dict:
    return _placement(repo_root, _kanban_lane_id(repo_root), "kanban", kanban_dir, False, True)


def _probe_sibling_worktree(cwd: str, resolve: Resolve) -> str:
    """The parent repo root of a deleted ``<repo>-<suffix>`` worktree, else ``""``: trim one
    ``-<segment>`` at a time off each ancestor's name (the cwd is often a SUBDIR of the dead
    worktree), deepest first, returning the first sibling that resolves; probes are bounded."""
    probes = 0
    path = (cwd or "").rstrip("/\\")
    while path and probes < _MAX_SIBLING_PROBES:
        parts = base_name(path).split("-")
        for i in range(len(parts) - 1, 0, -1):
            if probes >= _MAX_SIBLING_PROBES:
                break
            probes += 1
            info = resolve(_with_base_name(path, "-".join(parts[:i])))
            if info and info.get("repo_root"):
                return (info["repo_root"] or "").strip()
        path = _with_base_name(path)
    return ""


def _place_by_heuristic(path: str) -> Optional[dict]:
    """Path-only fallback when there is no git probe and no persisted root."""
    base = base_name(path)
    if not base:
        return None
    kanban_dir = kanban_worktree_dir(path)
    if kanban_dir:
        return _kanban_placement(_with_base_name(kanban_dir), kanban_dir)
    m = re.match(r"^(.+)-wt-(.+)$", base)
    if m:
        return _placement(_with_base_name(path, m.group(1)), path, m.group(2), path, False, False)
    # No git knowledge at all: the lane is the folder itself, not a branch —
    # is_git=False tells the renderer never to `git switch` it (#61362).
    return _placement(path, _branch_lane_id(path, DEFAULT_BRANCH_LABEL), base, path, True, False, is_git=False)


def _place(
        cwd: str, branch: str, resolve: Optional[Resolve], persisted_root: str) -> Optional[dict]:
    info = resolve(cwd) if resolve else None
    if info and info.get("repo_root") and info.get("worktree_root"):
        repo_root, worktree_root = info["repo_root"], info["worktree_root"]
        if _path_key(worktree_root) == _path_key(repo_root) or info.get("is_main"):
            return _trunk_placement(repo_root, branch)
        kanban_dir = kanban_worktree_dir(worktree_root)
        if kanban_dir:
            return _kanban_placement(repo_root, kanban_dir)
        label = base_name(worktree_root) or worktree_root
        return _placement(repo_root, worktree_root, label, worktree_root, False, False)

    # No live probe: trust the persisted root; kanban tasks still collapse by path shape.
    if persisted_root:
        kanban_dir = kanban_worktree_dir(cwd)
        if kanban_dir:
            return _kanban_placement(persisted_root, kanban_dir)
        return _trunk_placement(persisted_root, branch)

    # Unresolvable cwd: a deleted ``<repo>-<suffix>`` worktree still belongs to its parent.
    sibling_root = _probe_sibling_worktree(cwd, resolve) if resolve else ""
    if sibling_root:
        return _trunk_placement(sibling_root, branch)
    return _place_by_heuristic(cwd)


def _place_session(session: dict, resolve: Optional[Resolve]) -> Optional[dict]:
    """``_place`` for a session row, anchored on its cwd or else its persisted repo root;
    ``None`` only when it has neither (the renderer's ``isDetachedSession``)."""
    root = _field(session, "git_repo_root")
    anchor = _field(session, "cwd") or root
    if not anchor:
        return None
    return _place(anchor, _field(session, "git_branch"), resolve, root)


def _session_repo_root(session: dict, resolve: Optional[Resolve]) -> str:
    """The COMMON repo root a session belongs to (folds linked worktrees)."""
    cwd = _field(session, "cwd")
    if cwd and resolve:
        info = resolve(cwd)
        if info and info.get("repo_root"):
            return info["repo_root"]
    return _field(session, "git_repo_root")


def _lane_sort_key(group: dict) -> tuple:
    # Trunk pins to the top, the kanban aggregate to the bottom; the rest by recency, then label.
    is_trunk = bool(group.get("isMain")) and group["label"].lower() in _TRUNK_BRANCHES
    return (0 if is_trunk else 1, 1 if group.get("isKanban") else 0,
            -_last_active(group.get("sessions") or []), group["label"].lower())


def _disambiguate_labels(items: list[dict]) -> None:
    """Grow colliding basenames into path-prefixed labels (in place)."""
    by_label: dict[str, list[dict]] = {}
    for item in items:
        by_label.setdefault(item["label"], []).append(item)
    for bucket in by_label.values():
        pathed = [g for g in bucket if g.get("path")]
        if len(pathed) < 2:
            continue
        parents = {id(g): _segments(g["path"])[:-1] for g in pathed}
        for depth in range(1, max(len(p) for p in parents.values()) + 1):
            for g in pathed:
                prefix = "/".join(parents[id(g)][-depth:])
                base = base_name(g["path"]) or g["path"]
                g["label"] = f"{prefix}/{base}" if prefix else base
            if len({g["label"] for g in pathed}) == len(pathed):
                break


# Lane group wire fields <- placement keys (same order).
_LANE_FIELDS = ("id", "label", "path", "isMain", "isKanban", "isGit")
_PLACEMENT_LANE_KEYS = ("lane_key", "lane_label", "lane_path", "is_main", "is_kanban", "is_git")


def _repo_node(root: str, label: str) -> dict:
    return {"id": root, "label": label, "path": root, "groups": [], "sessionCount": 0}


def _build_repos(sessions: list[dict], resolve: Optional[Resolve], hydrate: bool) -> list[dict]:
    """Build the ``repo -> lane -> sessions`` subtree for a set of sessions."""
    lanes: dict[str, tuple[dict, dict]] = {}  # lane identity -> (group, placement)
    for session in sessions:
        placement = _place_session(session, resolve)
        if not placement:
            continue
        lane_identity = _lane_key(placement["lane_key"])
        if lane_identity not in lanes:
            group = dict(zip(_LANE_FIELDS, (placement[k] for k in _PLACEMENT_LANE_KEYS)))
            group["sessions"] = []
            lanes[lane_identity] = (group, placement)
        lanes[lane_identity][0]["sessions"].append(session)
    repos: dict[str, dict] = {}
    for group, placement in lanes.values():
        group["sessions"].sort(key=_session_time, reverse=True)
        repo_key = placement["repo_key"]
        repo = repos.setdefault(_path_key(repo_key), _repo_node(repo_key, placement["repo_label"]))
        repo["groups"].append(group)
        repo["sessionCount"] += len(group["sessions"])
    repo_list = list(repos.values())
    for repo in repo_list:
        repo["groups"] = sorted(repo["groups"], key=_lane_sort_key)
        _disambiguate_labels(repo["groups"])
        # Drop per-lane rows only AFTER sorting (_lane_sort_key reads them); counts stay.
        if not hydrate:
            for group in repo["groups"]:
                group["sessions"] = []
    _disambiguate_labels(repo_list)
    return repo_list


def _seed_folder_repos(
        repos: list[dict], folders: list[dict], resolve: Optional[Resolve]) -> list[dict]:
    """Ensure every declared project folder shows as a repo, even with 0 sessions (else the
    entered-project view renders blank); folders covered by a session-derived repo are untouched."""
    seen = {_path_key(v) for repo in repos for v in (repo.get("id"), repo.get("path")) if v}
    seeded = list(repos)
    for folder in folders or []:
        raw = _field(folder, "path")
        if not raw:
            continue
        info = resolve(raw) if resolve else None
        root = (info or {}).get("repo_root") or raw.rstrip("/\\")
        root_key = _path_key(root)
        if not root_key or root_key in seen:
            continue
        seeded.append(_repo_node(root, base_name(root) or root))
        seen.add(root_key)
    if len(seeded) != len(repos):
        _disambiguate_labels(seeded)
    return seeded


class _FolderIndex:
    """Normalized folder path -> (owning project, depth); matched by walking cwd ancestors."""

    def __init__(self, projects: list[dict]) -> None:
        self._by_path: dict[str, tuple[dict, int]] = {}
        for project in projects:
            for folder in project.get("folders") or []:
                segs = _comparison_segments(folder.get("path") or "")
                # Deepest folder wins; ties keep the first project (scan order).
                if segs and len(segs) > self._by_path.get("/".join(segs), (None, -1))[1]:
                    self._by_path["/".join(segs)] = (project, len(segs))

    def match(self, target: str) -> tuple[Optional[dict], int]:
        """Owning project for ``target`` by longest ancestor folder, + its depth."""
        segs = _comparison_segments(target or "")
        for end in range(len(segs), 0, -1):
            hit = self._by_path.get("/".join(segs[:end]))
            if hit:
                return hit
        return None, -1


def _project_for_session(
        session: dict, index: _FolderIndex, resolve: Optional[Resolve]) -> Optional[dict]:
    cwd = _field(session, "cwd")
    repo_root = _session_repo_root(session, resolve)
    # A root-only row (empty cwd) still belongs to the project owning its root.
    candidates = [t for t in dict.fromkeys((cwd, repo_root)) if t]
    if not candidates:
        return None
    # Longest folder match wins; ties keep the cwd match (max() keeps the first maximum).
    return max((index.match(t) for t in candidates), key=lambda hit: hit[1])[0]


def _project_node(
    *,
    pid: str,
    label: str,
    path: Optional[str],
    repos: list[dict],
    session_count: int,
    last_active: float,
    preview_sessions: list[dict],
    sessions: Optional[list[dict]] = None,
    color: Any = None,
    icon: Any = None,
    profile: str | None = None,
    is_auto: bool = False,
    is_no_project: bool = False,
) -> dict:
    return {
        "id": pid,
        "label": label,
        "path": path,
        "color": color,
        "icon": icon,
        "profile": profile,
        "isAuto": is_auto,
        "isNoProject": is_no_project,
        "sessionCount": session_count,
        "lastActive": last_active,
        # Totals over the same sessions `sessionCount` counts, so a project's
        # header can add up what its rows show. The window the caller loaded is
        # the whole truth either way — count and totals can't disagree.
        "totalTokens": sum((s.get("input_tokens") or 0) + (s.get("output_tokens") or 0) for s in sessions or []),
        "totalCostUsd": sum(_session_cost(s) for s in sessions or []),
        "repos": repos,
        "previewSessions": preview_sessions,
        "sessionIds": [s["id"] for s in sessions or [] if s.get("id")],
    }



def _auto_buckets(
    unowned: list[dict], resolve: Optional[Resolve], junk: Callable, junk_cwd: Callable,
    exists: Callable) -> tuple[dict[str, dict], list[dict]]:
    """Group leftover sessions by auto-project root (common git root, else the session cwd
    for non-git workspaces); the rest go to the Home bucket."""
    by_auto_root: dict[str, dict] = {}
    homeless: list[dict] = []
    for session in unowned:
        root = _session_repo_root(session, resolve)
        if root:
            # Stricter repo policy for real git roots; a root gone from disk is stale and
            # must not resurrect as a project (never reinterpret it as a cwd-only project).
            if junk(root) or not exists(root):
                root = ""
        elif (cwd := _field(session, "cwd")) and not junk_cwd(cwd):
            # A path-only heuristic placement whose dir is gone from disk would mint a phantom
            # project that can only be dismissed by hand -> Home.
            placement = _place_session(session, resolve)
            if placement and exists(placement["repo_key"]):
                root = placement["repo_key"]
        key = _path_key(root) if root else ""
        if key:
            by_auto_root.setdefault(key, {"root": root, "sessions": []})["sessions"].append(session)
        else:
            homeless.append(session)
    return by_auto_root, homeless


def _home_project(homeless: list[dict], hydrate: bool, previews: list[dict]) -> dict:
    """The synthetic Home bucket: no folder => no repo/lane structure, one lane carries the rows."""
    lane = {
        "id": NO_PROJECT_ID, "label": NO_PROJECT_LABEL, "path": None, "isMain": False,
        "isKanban": False, "sessions": homeless if hydrate else []}
    home_repo = {
        "id": NO_PROJECT_ID, "label": NO_PROJECT_LABEL, "path": None, "groups": [lane],
        "sessionCount": len(homeless)}
    return _project_node(
        NO_PROJECT_ID, NO_PROJECT_LABEL, None, [home_repo], len(homeless), _last_active(homeless),
        previews, homeless, isNoProject=True)


def build_tree(
    projects: list[dict],
    sessions: list[dict],
    discovered_repos: list[dict],
    resolve: Optional[Resolve] = None,
    *,
    preview_limit: int = 3,
    hydrate: bool = False,
    is_junk_root: Optional[Callable[[str], bool]] = None,
    is_junk_cwd: Optional[Callable[[str], bool]] = None,
    exists: Optional[Exists] = None,
    hidden_paths: Iterable[str] = (),
    profile: str | None = None,
) -> dict:
    """Build the authoritative project tree.

    ``projects`` are ``projects_db.Project.to_dict()`` shapes (non-archived).
    ``sessions`` are projected session-row dicts (must carry ``id``, ``cwd``,
    ``git_branch``, ``git_repo_root``, ``started_at``, ``last_active``).
    ``discovered_repos`` are ``{"root", "label", "sessions", "last_active"}``.
    ``is_junk_root`` flags git roots that must never become an AUTO project (the
    bare home dir, the ORIA_CORE_HOME subtree). ``is_junk_cwd`` is the narrower
    policy for non-git session folders: selected descendants may be intentional
    workspaces even when their parent tree contains Hermes state. User-created
    projects are honored regardless. ``exists`` reports whether a directory is
    still on disk, so a session whose workspace was DELETED (a removed worktree,
    a scratch dir under /tmp) doesn't get promoted to a phantom AUTO project;
    omit it (remote backends) to keep every candidate.

    Returns ``{"projects": [...], "scoped_session_ids": [...]}``. When
    ``hydrate`` is False (overview), lane ``sessions`` arrays are emptied but
    every count is preserved and each project carries up to ``preview_limit``
    ``previewSessions``. When True (drill-in), lanes carry full session rows.
    """
    from oria_core_session_workspace import normalize_workspace_identity

    active_projects = [p for p in projects if not p.get("archived")]
    hidden_keys = {_path_key(path) for path in hidden_paths if _path_key(path)}
    _junk = is_junk_root or (lambda _root: False)
    _junk_cwd = is_junk_cwd or (lambda _cwd: False)
    _exists = exists or (lambda _path: True)
    folder_index = _FolderIndex(active_projects)

    by_project: dict[str, list[dict]] = {}
    unowned: list[dict] = []
    homeless: list[dict] = []
    projects_by_id = {project.get("id"): project for project in active_projects}
    for session in sessions:
        identity = normalize_workspace_identity(
            source=str(session.get("source") or ""),
            cwd=(session.get("cwd") or session.get("git_repo_root")) if not any(session.get(field) is not None for field in ("workspace_kind", "project_id", "projectless_output_directory")) else session.get("cwd"),
            workspace_kind=session.get("workspace_kind"),
            project_id=session.get("project_id"),
            projectless_output_directory=session.get("projectless_output_directory"),
        )
        # Preserve the row shape consumers render, but replace its scope with
        # the validated storage authority before any partitioning decision.
        session = dict(session)
        session.update(
            workspace_kind=identity.workspace_kind,
            project_id=identity.project_id,
            cwd=identity.cwd,
            projectless_output_directory=identity.projectless_output_directory,
        )
        # Semantic membership is durable. A projectless session can retain a
        # real managed cwd for tools without that path becoming a sidebar
        # project. A present explicit project id wins over path matching; an id
        # for a removed project deliberately falls through to the historical
        # recovered/not-added flow below instead of being discarded into Recent.
        if session.get("workspace_kind") == "projectless":
            homeless.append(session)
            continue
        project_id = session.get("project_id")
        if project_id:
            owner = projects_by_id.get(project_id)
            if owner is not None:
                by_project.setdefault(owner["id"], []).append(session)
                continue
            unowned.append(session)
            continue
        owner = _project_for_session(session, folder_index, resolve)
        if owner:
            by_project.setdefault(owner["id"], []).append(session)
        else:
            unowned.append(session)

    scoped_ids: list[str] = []

    def _previews(project_sessions: list[dict]) -> list[dict]:
        if preview_limit <= 0:
            return []
        ordered = sorted(project_sessions, key=_session_time, reverse=True)
        return ordered[:preview_limit]

    def _last_active(project_sessions: list[dict]) -> float:
        return max((_session_time(s) for s in project_sessions), default=0.0)

    result: list[dict] = []

    # Tier 1: explicit, user-created projects (always shown, even with 0 sessions).
    for project in active_projects:
        psessions = by_project.get(project["id"], [])
        scoped_ids.extend(s["id"] for s in psessions if s.get("id"))
        repos = _seed_folder_repos(
            _build_repos(psessions, resolve, hydrate), project.get("folders") or [], resolve
        )
        result.append(
            _project_node(
                pid=project["id"],
                label=project.get("name") or project["id"],
                path=project.get("primary_path"),
                color=project.get("color"),
                icon=project.get("icon"),
                profile=profile,
                repos=repos,
                session_count=len(psessions),
                last_active=_last_active(psessions),
                preview_sessions=_previews(psessions),
                sessions=psessions,
            )
        )

    # Tier 2: auto projects from leftover sessions. Prefer the common git repo
    # root, then fall back to the session cwd for historical/non-git workspaces.
    # The pre-Projects desktop grouped every non-empty cwd; keeping that fallback
    # prevents upgrades from flattening those sessions into Recents.
    by_auto_root: dict[str, dict] = {}
    # Every session no tier could place. These are the Home bucket's rows.
    def _add_auto(root: str, session: dict) -> None:
        key = _path_key(root)
        if not key:
            homeless.append(session)
            return
        bucket = by_auto_root.setdefault(key, {"root": root, "sessions": []})
        bucket["sessions"].append(session)

    for session in unowned:
        root = _session_repo_root(session, resolve)
        if root:
            # A real git root uses the stricter repo policy. Do not reinterpret a
            # filtered internal repo as a cwd-only project. A root that no longer
            # exists is a stale persisted value (the repo was deleted after the
            # session ran) and must not resurrect as a project.
            if _path_key(root) in hidden_keys:
                homeless.append(session)
            elif not _junk(root) and _exists(root):
                _add_auto(root, session)
            else:
                homeless.append(session)
            continue

        cwd = (session.get("cwd") or "").strip()
        if not cwd or _junk_cwd(cwd):
            homeless.append(session)
            continue
        placement = _place(
            cwd,
            (session.get("git_branch") or "").strip(),
            resolve,
            (session.get("git_repo_root") or "").strip(),
        )
        # A placement that only echoes back the unresolvable cwd is the
        # path-only heuristic guessing — it never found a repo. When that dir is
        # also gone from disk (a deleted worktree whose name shares no prefix
        # with its parent, a removed /tmp scratch dir), promoting it mints a
        # phantom project that can never be opened and can only be dismissed by
        # hand. The session goes to Home instead.
        if placement and _path_key(placement["repo_key"]) in hidden_keys:
            homeless.append(session)
        elif placement and _exists(placement["repo_key"]):
            _add_auto(placement["repo_key"], session)
        else:
            homeless.append(session)

    seen: set[str] = set()
    for bucket in by_auto_root.values():
        auto_root = bucket["root"]
        auto_sessions = bucket["sessions"]
        auto_key = _path_key(auto_root)
        repos = _build_repos(auto_sessions, resolve, hydrate)
        repo_node = next(
            (
                repo
                for repo in repos
                if _path_key(repo.get("id") or repo.get("path") or "") == auto_key
            ),
            None,
        )
        if repo_node is None:
            homeless.extend(auto_sessions)
            continue
        seen.add(auto_key)
        scoped_ids.extend(s["id"] for s in auto_sessions if s.get("id"))
        result.append(
            _project_node(
                pid=auto_root,
                label=base_name(auto_root) or auto_root,
                path=auto_root,
                repos=repos,
                session_count=repo_node["sessionCount"],
                last_active=_last_active(auto_sessions),
                preview_sessions=_previews(auto_sessions),
                sessions=auto_sessions,
                profile=profile,
                is_auto=True,
            )
        )

    # Tier 3: repos discovered from full history / disk scan with no loaded
    # sessions, folded to their common root and not owned by an explicit project.
    for repo in discovered_repos or []:
        raw_root = (repo.get("root") or "").strip()
        if not raw_root:
            continue
        info = resolve(raw_root) if resolve else None
        root = (info or {}).get("repo_root") or raw_root
        root_key = _path_key(root)
        if (
            root_key in seen
            or root_key in hidden_keys
            or _junk(root)
            or _project_for_path(folder_index, root)
        ):
            continue
        seen.add(root_key)
        label = repo.get("label") or base_name(root) or root
        result.append(
            _project_node(
                pid=root,
                label=label,
                path=root,
                repos=[{"id": root, "label": label, "path": root, "groups": [], "sessionCount": 0}],
                session_count=int(repo.get("sessions") or 0),
                last_active=float(repo.get("last_active") or 0),
                preview_sessions=[],
                profile=profile,
                is_auto=True,
            )
        )

    # Auto projects are labelled by repo basename, which can collide (two "app"
    # repos in different parents). Grow path prefixes so each is distinct.
    # Explicit projects keep their user-chosen names untouched.
    _disambiguate_labels([p for p in result if p.get("isAuto")])

    # Tier 0: everything the tiers above could not place, so the grouped view
    # loses no session. It has no folder, hence no repo/lane structure — the one
    # synthetic lane exists purely to carry the rows in the tree's shape. Leads
    # the list; omitted entirely when empty, so a project-less install is blank.
    if homeless:
        homeless.sort(key=_session_time, reverse=True)
        scoped_ids.extend(s["id"] for s in homeless if s.get("id"))
        lane = {
            "id": NO_PROJECT_ID,
            "label": NO_PROJECT_LABEL,
            "path": None,
            "isMain": False,
            "isKanban": False,
            "isGit": False,
            "sessions": homeless if hydrate else [],
        }
        result.insert(
            0,
            _project_node(
                pid=NO_PROJECT_ID,
                label=NO_PROJECT_LABEL,
                path=None,
                repos=[
                    {
                        "id": NO_PROJECT_ID,
                        "label": NO_PROJECT_LABEL,
                        "path": None,
                        "groups": [lane],
                        "sessionCount": len(homeless),
                    }
                ],
                session_count=len(homeless),
                last_active=_last_active(homeless),
                preview_sessions=_previews(homeless),
                sessions=homeless,
                profile=profile,
                is_no_project=True,
            ),
        )

    return {"projects": result, "scoped_session_ids": scoped_ids}



def _is_path_under(folder: str, target: str) -> bool:
    """True when ``target`` equals ``folder`` or is nested under it (segment-wise)."""
    f = _comparison_segments(folder)
    t = _comparison_segments(target)
    if not f or len(f) > len(t):
        return False
    return all(f[i] == t[i] for i in range(len(f)))


def _parent_dir(path: str) -> str:
    """The containing directory of ``path`` (``""`` once the root is passed)."""
    stripped = re.sub(r"[/\\]+$", "", path or "")
    return re.sub(r"[/\\]+$", "", re.sub(r"[^/\\]+$", "", stripped))


def _sort_lanes(groups: list[dict]) -> list[dict]:
    return sorted(groups, key=_lane_sort_key)


def _project_for_path(index: _FolderIndex, target: str) -> Optional[dict]:
    return index.match(target)[0]


def _session_cost(session: dict) -> float:
    """A session's spend, billed if the provider reported it, else estimated."""
    for key in ("actual_cost_usd", "estimated_cost_usd"):
        value = session.get(key)
        if value:
            return float(value)
    return 0.0

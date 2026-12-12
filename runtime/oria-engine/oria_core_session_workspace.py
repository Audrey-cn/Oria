"""Durable workspace identity rules shared by Hermes session storage.

This module deliberately stays below ``tui_gateway`` so SQLite migrations and
non-Gateway callers can normalize the same session contract without a reverse
package dependency.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
import os
from pathlib import Path
import re
import stat
from typing import Optional


PROJECT = "project"
PROJECTLESS = "projectless"
_WORKSPACE_KINDS = frozenset({PROJECT, PROJECTLESS})


@dataclass(frozen=True)
class WorkspaceIdentity:
    """The semantic workspace fields persisted on a session row."""

    workspace_kind: str
    project_id: Optional[str]
    cwd: Optional[str]
    projectless_output_directory: Optional[str]


@dataclass(frozen=True)
class ManagedWorkspace:
    """Private filesystem boundary for one projectless desktop conversation."""

    root: Path
    work: Path
    outputs: Path


_SESSION_KEY_COMPONENT = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]*\Z")


def _private_directory(path: Path, *, private_base: Path | None = None) -> Path:
    """Create *path* without following symbolic-link path components."""
    expanded = path.expanduser()
    if not expanded.is_absolute():
        expanded = Path(os.path.abspath(str(expanded)))
    managed_base = private_base.expanduser() if private_base is not None else None
    if managed_base is not None and not managed_base.is_absolute():
        managed_base = Path(os.path.abspath(str(managed_base)))

    current = Path(expanded.anchor)
    for component in expanded.parts[1:]:
        current /= component
        created = False
        try:
            mode = os.lstat(current).st_mode
        except FileNotFoundError:
            try:
                os.mkdir(current, mode=0o700)
            except FileExistsError:
                # A concurrent draft may have created this shared root/date
                # between our lstat and mkdir. Treat its result as untrusted
                # until a fresh lstat proves it is a real directory.
                pass
            mode = os.lstat(current).st_mode
            created = True
        if stat.S_ISLNK(mode):
            raise ValueError(f"managed workspace cannot contain symbolic link: {current}")
        if not stat.S_ISDIR(mode):
            raise ValueError(f"managed workspace component is not a directory: {current}")
        # Never chmod ancestors such as /private or ~/Documents. The managed
        # root and every descendant are ours, including pre-existing date/chat
        # directories from an earlier run.
        in_managed_root = managed_base is not None and (
            current == managed_base or managed_base in current.parents
        )
        if created or current == expanded or in_managed_root:
            os.chmod(current, 0o700)
    return expanded


def create_managed_projectless_workspace(
    session_key: str, *, now: datetime | None = None
) -> ManagedWorkspace:
    """Allocate a private, renderer-independent work/output directory.

    ``NEW_CC_PROJECTLESS_ROOT`` is intentionally a test-only process setting;
    no renderer request field participates in choosing this root.
    """
    if not isinstance(session_key, str) or not _SESSION_KEY_COMPONENT.fullmatch(session_key):
        raise ValueError("session key is not safe for a managed workspace path")
    base = os.environ.get("NEW_CC_PROJECTLESS_ROOT")
    root_base = Path(base) if base else Path.home() / "Documents" / "Oria"
    day = (now or datetime.now()).date().isoformat()
    root = _private_directory(
        root_base / day / f"chat-{session_key}", private_base=root_base
    )
    work = _private_directory(root / "work", private_base=root_base)
    outputs = _private_directory(root / "outputs", private_base=root_base)
    return ManagedWorkspace(root=root, work=work, outputs=outputs)


def _optional_text(value: Optional[str], field: str) -> Optional[str]:
    if value is None:
        return None
    if not isinstance(value, str):
        raise ValueError(f"{field} must be a string")
    return value if value.strip() else None


def normalize_workspace_identity(
    *,
    source: str,
    cwd: Optional[str],
    workspace_kind: Optional[str],
    project_id: Optional[str],
    projectless_output_directory: Optional[str],
) -> WorkspaceIdentity:
    """Validate one persisted workspace identity at the storage boundary.

    Callers predating explicit workspace fields keep their historical meaning:
    a non-empty cwd is a project and no cwd is projectless.  New callers should
    pass ``workspace_kind`` explicitly so a managed projectless workspace can
    retain its physical cwd without becoming a project.
    """
    del source  # Reserved for the durable interface and legacy migration.
    normalized_cwd = _optional_text(cwd, "cwd")
    if workspace_kind is None:
        normalized_kind = None
    elif not isinstance(workspace_kind, str):
        raise ValueError("workspace_kind must be a string")
    else:
        # Unlike optional path metadata, kind is a closed semantic enum. An
        # explicit blank must not silently become the legacy "omitted" case.
        normalized_kind = workspace_kind
    normalized_project_id = _optional_text(project_id, "project_id")
    normalized_output_directory = _optional_text(
        projectless_output_directory, "projectless_output_directory"
    )

    if normalized_kind is None:
        normalized_kind = PROJECT if normalized_cwd is not None else PROJECTLESS
    if normalized_kind not in _WORKSPACE_KINDS:
        raise ValueError(f"workspace_kind must be one of {sorted(_WORKSPACE_KINDS)}")

    if normalized_kind == PROJECTLESS:
        if normalized_project_id is not None:
            raise ValueError("projectless workspace_kind cannot have project_id")
        return WorkspaceIdentity(
            workspace_kind=PROJECTLESS,
            project_id=None,
            cwd=normalized_cwd,
            projectless_output_directory=normalized_output_directory,
        )

    if normalized_cwd is None:
        raise ValueError("project workspace_kind requires cwd")
    if normalized_output_directory is not None:
        raise ValueError(
            "project workspace_kind cannot have projectless_output_directory"
        )
    return WorkspaceIdentity(
        workspace_kind=PROJECT,
        project_id=normalized_project_id,
        cwd=normalized_cwd,
        projectless_output_directory=None,
    )


def _normalized_path(value: str) -> Optional[Path]:
    try:
        return Path(value).expanduser().resolve()
    except (OSError, RuntimeError, ValueError):
        return None


def migrate_legacy_workspace_identity(
    *, source: str, cwd: Optional[str]
) -> WorkspaceIdentity:
    """Classify a pre-v29 row without changing its physical paths."""
    preserved_cwd = _optional_text(cwd, "cwd")
    kind = PROJECT
    if preserved_cwd is None:
        kind = PROJECTLESS
    else:
        cwd_path = _normalized_path(preserved_cwd)
        home_path = Path.home().resolve()
        if cwd_path is not None and cwd_path == home_path:
            kind = PROJECTLESS

    return normalize_workspace_identity(
        source=source,
        cwd=preserved_cwd,
        workspace_kind=kind,
        project_id=None,
        projectless_output_directory=None,
    )

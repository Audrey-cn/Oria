"""Public workspace identity for native session history rows.

Stored explicit identity is authoritative; malformed rows fail closed instead
of being reclassified from their working directory. Projectless scratch paths
stay private while an explicitly configured output directory remains visible.
"""
from __future__ import annotations

from typing import Any


def public_workspace_fields(row: dict[str, Any]) -> dict[str, Any]:
    from oria_core_session_workspace import (
        migrate_legacy_workspace_identity,
        normalize_workspace_identity,
    )

    source = str(row.get("source") or "")
    if row.get("workspace_kind") is None:
        identity = migrate_legacy_workspace_identity(source=source, cwd=row.get("cwd"))
    else:
        identity = normalize_workspace_identity(
            source=source,
            cwd=row.get("cwd"),
            workspace_kind=row.get("workspace_kind"),
            project_id=row.get("project_id"),
            projectless_output_directory=row.get("projectless_output_directory"),
        )
    fields = {
        "workspace_kind": identity.workspace_kind,
        "project_id": (identity.project_id or str(row.get("git_repo_root") or identity.cwd or "").strip() or None)
                      if identity.workspace_kind == "project" else None,
        "cwd": identity.cwd if identity.workspace_kind == "project" else None,
    }
    if identity.projectless_output_directory is not None:
        fields["projectless_output_directory"] = identity.projectless_output_directory
    return fields

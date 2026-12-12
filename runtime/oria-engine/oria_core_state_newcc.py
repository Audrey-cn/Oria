"""NewCC workspace, handoff and provider fences layered over the upstream state mixins."""
from __future__ import annotations
import contextlib
import hashlib
import json
import logging
import sqlite3
import threading
import time
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, TypeVar
from oria_core_session_workspace import normalize_workspace_identity
from oria_core_state_sessions import _MODEL_CONFIG_ROW_MISSING
from oria_core_state_errors import SessionActiveWriteGuardError
from oria_core_state_common import emit_session_deleted
T = TypeVar("T")
logger = logging.getLogger("oria_core_state")

class SessionNewccMixin:
    def _execute_provider_reference_write(
        self,
        fn: Callable[[sqlite3.Connection], T],
        model_config: Any,
        *,
        patience_s: Optional[float] = None,
    ) -> T:
        """Validate one SessionDB provider reference under the Profile fence."""

        from oria_core_provider_reference import (
            provider_reference_fence,
            validate_session_provider_reference,
        )

        profile_home = self.db_path.parent
        with provider_reference_fence(profile_home):
            validate_session_provider_reference(profile_home, model_config)
            if patience_s is None:
                return self._execute_write(fn)
            return self._execute_write(fn, patience_s=patience_s)


    def repair_profile_handoff_metadata(
        self,
        session_id: str,
        *,
        expected: Dict[str, Any],
        authoritative: Dict[str, Any],
        epoch: int | None = None,
    ) -> Dict[str, Any]:
        """Compare-and-swap Profile handoff metadata from a verified receipt.

        This is intentionally separate from ``create_session``: ordinary
        session creation may only enrich NULL columns, while ledger migration
        sometimes must replace a legacy non-NULL ordinal. The caller must
        validate the global receipt and exact Profile identity before invoking
        this narrow repair surface; the expected snapshot prevents a stale or
        unrelated row from being rewritten between validation and commit. A
        Gateway owner also supplies its epoch to fence a replaced owner.
        """
        fields = (
            "handoff_workflow_id",
            "handoff_id",
            "handoff_from_profile",
            "handoff_from_session_id",
            "handoff_ordinal",
            "handoff_context_json",
        )
        if set(expected) != set(fields) or set(authoritative) != set(fields):
            raise ValueError("complete profile handoff metadata is required")

        def _normalized(values: Dict[str, Any]) -> Dict[str, Any]:
            result = dict(values)
            context = result["handoff_context_json"]
            if context is not None and not isinstance(context, str):
                context = json.dumps(
                    context, sort_keys=True, separators=(",", ":"), ensure_ascii=False
                )
            result["handoff_context_json"] = context
            return result

        expected_values = _normalized(expected)
        authoritative_values = _normalized(authoritative)

        def _do(conn):
            if epoch is not None:
                from oria_core_state_runtime import _epoch
                _epoch(conn, epoch)
            row = conn.execute(
                "SELECT * FROM sessions WHERE id = ?", (session_id,)
            ).fetchone()
            if row is None:
                raise RuntimeError("profile handoff session identity is unavailable")
            if any(row[field] != expected_values[field] for field in fields):
                raise RuntimeError("profile handoff metadata changed during repair")
            conn.execute(
                """UPDATE sessions
                   SET handoff_workflow_id = ?, handoff_id = ?,
                       handoff_from_profile = ?, handoff_from_session_id = ?,
                       handoff_ordinal = ?, handoff_context_json = ?
                   WHERE id = ?""",
                (*(authoritative_values[field] for field in fields), session_id),
            )
            repaired = conn.execute(
                "SELECT * FROM sessions WHERE id = ?", (session_id,)
            ).fetchone()
            return self._session_row_dict(repaired)

        return self._execute_write(_do)


    def complete_profile_handoff_seed(self, session_id, *, handoff_id, messages, epoch, title=None):
        """Complete a verified synthetic transcript prefix under its profile owner."""
        from oria_core_state_runtime import _epoch

        def write(conn):
            _epoch(conn, epoch)
            row = conn.execute(
                "SELECT handoff_id, runtime_revision, runtime_generation, title FROM sessions WHERE id = ?",
                (session_id,),
            ).fetchone()
            if row is None or row["handoff_id"] != handoff_id:
                raise RuntimeError("handoff seed identity changed")
            prefix = conn.execute(
                "SELECT role, content FROM messages WHERE session_id = ? ORDER BY id LIMIT ?",
                (session_id, len(messages)),
            ).fetchall()
            for old, expected in zip(prefix, messages):
                if old["role"] != expected["role"] or self._decode_content(old["content"]) != expected["content"]:
                    raise RuntimeError("handoff seed prefix changed")
            if len(prefix) < len(messages) and (row["runtime_revision"] or row["runtime_generation"] or conn.execute(
                "SELECT 1 FROM session_admissions WHERE target_session_id = ? "
                "UNION ALL SELECT 1 FROM worker_executions WHERE session_id = ? LIMIT 1",
                (session_id, session_id),
            ).fetchone()):
                raise RuntimeError("handoff seed already has admitted work")
            if title and not row["title"]:
                from oria_core_state_titles import lineage_title_on_conn
                if conn.execute("SELECT 1 FROM sessions WHERE title = ?", (title,)).fetchone():
                    title_value = lineage_title_on_conn(conn, title)
                else:
                    title_value = title
                self._set_session_title_in_transaction(conn, session_id, title_value, source=self.TITLE_SOURCE_USER)
            if len(prefix) < len(messages):
                self._append_messages_in_transaction(conn, session_id, [dict(m) for m in messages[len(prefix):]])

        self._execute_write(write)

    def discard_profile_handoff_seed(
        self, session_id: str, *, handoff_id: str, seed_message_limit: int, epoch: int | None = None
    ) -> bool:
        """Compensate an unpublished handoff without deleting a session that acquired work."""

        def _do(conn):
            if epoch is not None:
                from oria_core_state_runtime import _epoch
                _epoch(conn, epoch)
            row = conn.execute(
                "SELECT handoff_id, runtime_revision, runtime_generation FROM sessions WHERE id = ?",
                (session_id,),
            ).fetchone()
            if (
                row is None
                or row["handoff_id"] != handoff_id
                or row["runtime_revision"]
                or row["runtime_generation"]
                or self._guarded_ids(conn, [session_id])
            ):
                return False
            if conn.execute(
                "SELECT 1 FROM session_admissions WHERE target_session_id = ? "
                "UNION ALL SELECT 1 FROM worker_executions WHERE session_id = ? "
                "UNION ALL SELECT 1 FROM sessions WHERE parent_session_id = ? LIMIT 1",
                (session_id, session_id, session_id),
            ).fetchone():
                return False
            if conn.execute(
                "SELECT 1 FROM messages WHERE session_id = ? LIMIT 1 OFFSET ?",
                (session_id, seed_message_limit),
            ).fetchone():
                return False
            conn.execute("DELETE FROM messages WHERE session_id = ?", (session_id,))
            conn.execute("DELETE FROM session_model_usage WHERE session_id = ?", (session_id,))
            conn.execute("DELETE FROM sessions WHERE id = ?", (session_id,))
            return True

        return self._execute_write(_do)

    def move_session_workspace(
        self,
        session_id: str,
        *,
        cwd: str,
        workspace_kind: str,
        project_id: Optional[str] = None,
        projectless_output_directory: Optional[str] = None,
        git_branch: Optional[str] = None,
        git_repo_root: Optional[str] = None,
    ) -> None:
        """Atomically replace one session's complete workspace identity."""
        if not session_id:
            raise ValueError("session_id is required")
        identity = normalize_workspace_identity(
            source="desktop",
            cwd=cwd,
            workspace_kind=workspace_kind,
            project_id=project_id,
            projectless_output_directory=projectless_output_directory,
        )
        branch = (git_branch or "").strip() or None
        repo_root = (git_repo_root or "").strip() or None

        def _do(conn):
            cursor = conn.execute(
                """UPDATE sessions
                   SET cwd = ?, workspace_kind = ?, project_id = ?,
                       projectless_output_directory = ?, git_branch = ?,
                       git_repo_root = ?
                   WHERE id = ?""",
                (
                    identity.cwd,
                    identity.workspace_kind,
                    identity.project_id,
                    identity.projectless_output_directory,
                    branch,
                    repo_root,
                    session_id,
                ),
            )
            if cursor.rowcount != 1:
                raise ValueError("session not found")

        self._execute_write(_do)


    def set_session_title_and_pinned(
        self, session_id: str, title: str, pinned: bool
    ) -> bool:
        """Atomically apply a user title and compression-lineage pin state."""
        title = self.sanitize_title(title)

        def _do(conn):
            current = conn.execute(
                "SELECT title, title_source FROM sessions WHERE id = ?",
                (session_id,),
            ).fetchone()
            if current is None:
                return 0

            if title:
                conflict = conn.execute(
                    "SELECT id FROM sessions WHERE title = ? AND id != ?",
                    (title, session_id),
                ).fetchone()
                if conflict:
                    conflict_id = conflict["id"]
                    if self._is_compression_ancestor(
                        conn, ancestor_id=conflict_id, descendant_id=session_id
                    ):
                        conn.execute(
                            "UPDATE sessions SET title = NULL WHERE id = ?",
                            (conflict_id,),
                        )
                    else:
                        raise ValueError(
                            f"Title '{title}' is already in use by session {conflict_id}"
                        )

            title_cursor = conn.execute(
                "UPDATE sessions SET title = ?, title_source = ? "
                "WHERE id = ? AND title IS ? AND title_source IS ?",
                (
                    title,
                    self.TITLE_SOURCE_USER if title else None,
                    session_id,
                    current["title"],
                    current["title_source"],
                ),
            )
            if title_cursor.rowcount != 1:
                return 0

            pin_cursor = conn.execute(
                """
                WITH RECURSIVE
                  ancestors(id) AS (
                    SELECT ?
                    UNION
                    SELECT parent.id
                    FROM ancestors a
                    JOIN sessions child ON child.id = a.id
                    JOIN sessions parent ON parent.id = child.parent_session_id
                    WHERE parent.end_reason = 'compression'
                  ),
                  descendants(id) AS (
                    SELECT ?
                    UNION
                    SELECT child.id
                    FROM descendants d
                    JOIN sessions parent ON parent.id = d.id
                    JOIN sessions child ON child.parent_session_id = parent.id
                    WHERE parent.end_reason = 'compression'
                  ),
                  lineage(id) AS (
                    SELECT id FROM ancestors
                    UNION
                    SELECT id FROM descendants
                  )
                UPDATE sessions
                SET pinned = ?
                WHERE id IN (SELECT id FROM lineage)
                """,
                (session_id, session_id, 1 if pinned else 0),
            )
            rowcount = pin_cursor.rowcount
            if rowcount is None or rowcount < 0:
                rowcount = conn.execute("SELECT changes()").fetchone()[0]
            return rowcount

        return bool(self._execute_write(_do))


    def get_profile_handoff_snapshot(self, session_id: str) -> Optional[Dict[str, Any]]:
        """Return the stable source view used to build a profile handoff package.

        The revision intentionally fingerprints every active message row, while
        the package projection exposes only user and assistant rows.  Tool and
        system changes therefore invalidate a prepared handoff without leaking
        their bodies into the profile-global lineage catalog.  Presentation
        fields are excluded from the hash.
        """
        with self._read_ctx() as conn:
            session = conn.execute(
                "SELECT title, cwd FROM sessions WHERE id = ?", (session_id,)
            ).fetchone()
            if session is None:
                return None
            rows = conn.execute(
                """SELECT id, role, content, timestamp, display_kind FROM messages
                   WHERE session_id = ? AND active = 1 ORDER BY id ASC""",
                (session_id,),
            ).fetchall()

        canonical_rows = []
        messages = []
        for row in rows:
            content = self._decode_content(row["content"])
            canonical_rows.append((row["id"], row["role"], content, row["timestamp"]))
            if row["role"] in {"user", "assistant"} and row["display_kind"] != "hidden":
                messages.append(
                    {
                        "row_id": row["id"],
                        "role": row["role"],
                        "content": content,
                        "timestamp": row["timestamp"],
                    }
                )
        revision = hashlib.sha256(
            json.dumps(
                canonical_rows, sort_keys=True, separators=(",", ":"), ensure_ascii=False
            ).encode("utf-8")
        ).hexdigest()
        return {
            "title": session["title"],
            "workspace": session["cwd"],
            "messages": messages,
            "revision": revision,
        }


    def get_session_delete_targets(self, session_id: str) -> List[str]:
        """Return every session row that :meth:`delete_session` would remove.

        Compression lineage and delegated descendants form one Hermes logical
        conversation and are deleted together. Independent branch children are
        excluded and later orphaned so they remain accessible.
        """
        with self._read_ctx() as conn:
            try:
                resolved = self._resolve_logical_conversation(conn, session_id)
            except ValueError:
                return []
        return list(resolved["source_session_ids"])


    def delete_session(
        self,
        session_id: str,
        sessions_dir: Optional[Path] = None,
        expected_delete_ids: Optional[List[str]] = None,
        expected_display_messages: Optional[Dict[str, List[Dict[str, Any]]]] = None,
        exclude_active_write_guards: bool = False,
        include_compression_chain: bool = False,
    ) -> bool:
        """Delete one complete logical conversation and all its messages.

        Compression lineage plus delegate/subagent children are removed as one
        unit so deleting a projected continuation cannot orphan its logical
        root or semantic artifact. Independent branches are orphaned and kept.
        When *sessions_dir* is provided, also removes on-disk transcript
        files (``.json`` / ``.jsonl`` / ``request_dump_*``) for every deleted
        session. When *expected_delete_ids* is provided, deletion proceeds only
        if the logical conversation still matches that exact set. This
        lets export-before-delete callers fail closed if a new delegate appears
        after they materialize their archive. The logical tree is re-walked
        inside the write transaction on purpose (TOCTOU guard); the cost is
        accepted for correctness. Returns True if the session was found and
        deleted.
        """
        # Native callers may delete one compression segment (onboarding keeps
        # its other run copies). NewCC logical deletion supplies its exact
        # target snapshot, or requests the full chain explicitly.
        if expected_delete_ids is None and not include_compression_chain:
            return super().delete_session(
                session_id, sessions_dir=sessions_dir,
                expected_display_messages=expected_display_messages,
                exclude_active_write_guards=exclude_active_write_guards,
                include_compression_chain=False)
        removed_ids: List[str] = []
        expected_ids = (
            set(expected_delete_ids) if expected_delete_ids is not None else None
        )

        def _do(conn):
            try:
                resolved = self._resolve_logical_conversation(conn, session_id)
            except ValueError:
                return False
            actual_ids = set(resolved["source_session_ids"])
            if expected_ids is not None and actual_ids != expected_ids:
                return False
            ordered_ids = list(resolved["source_session_ids"])
            if exclude_active_write_guards and self._guarded_ids(conn, ordered_ids):
                raise SessionActiveWriteGuardError(f"session '{session_id}' (or a delegate child) has an active turn lease or compression lock")
            if expected_display_messages is not None and any(
                self._display_messages_from_conn(conn, covered_id) != expected
                for covered_id, expected in expected_display_messages.items()
            ):
                return False
            from oria_core_state_mutation_retirement import retire_sessions
            retire_sessions(conn, ordered_ids)
            placeholders = ",".join("?" for _ in ordered_ids)

            archive_rows = conn.execute(
                "SELECT archive_id FROM session_semantic_archives "
                f"WHERE logical_session_id IN ({placeholders})",
                ordered_ids,
            ).fetchall()
            if getattr(self, "_semantic_archive_fts_enabled", False):
                for archive_row in archive_rows:
                    conn.execute(
                        "DELETE FROM session_semantic_archives_fts WHERE archive_id = ?",
                        (archive_row["archive_id"],),
                    )
            conn.execute(
                "DELETE FROM session_semantic_archive_previews "
                f"WHERE logical_session_id IN ({placeholders})",
                ordered_ids,
            )
            conn.execute(
                "DELETE FROM session_semantic_archives "
                f"WHERE logical_session_id IN ({placeholders})",
                ordered_ids,
            )

            # Orphan only children outside the logical delete set (branches).
            conn.execute(
                "UPDATE sessions SET parent_session_id = NULL "
                f"WHERE parent_session_id IN ({placeholders}) "
                f"AND id NOT IN ({placeholders})",
                [*ordered_ids, *ordered_ids],
            )
            conn.execute(
                f"DELETE FROM messages WHERE session_id IN ({placeholders})",
                ordered_ids,
            )
            conn.execute(
                f"DELETE FROM session_model_usage WHERE session_id IN ({placeholders})", ordered_ids
            )
            conn.execute(
                f"DELETE FROM sessions WHERE id IN ({placeholders})",
                ordered_ids,
            )
            self._delete_unreferenced_system_prompts(conn)
            removed_ids.extend(ordered_ids)
            return True

        deleted = self._execute_write(_do)
        if deleted:
            emit_session_deleted(self, removed_ids, reason="delete", primary=session_id, sessions_dir=sessions_dir)
            for removed_id in removed_ids:
                self._remove_session_files(sessions_dir, removed_id)
        from oria_core_state_media import collect_retired_media
        collect_retired_media(self)
        return bool(deleted)


    def _insert_session_row(self, session_id, source, *, workspace_kind=None,
                            project_id=None, projectless_output_directory=None,
                            handoff_metadata=None, handoff_epoch=None, **kwargs):
        """Retain upstream worker-aware upsert and enrich identity in its transaction."""
        from oria_core_state_worker_lifecycle import insert_session_row_in_transaction
        identity = normalize_workspace_identity(
            source=source, cwd=kwargs.get("cwd"), workspace_kind=workspace_kind,
            project_id=project_id, projectless_output_directory=projectless_output_directory)
        explicit = any(value is not None for value in
                       (workspace_kind, project_id, projectless_output_directory))
        handoff = handoff_metadata or {}
        handoff_fields = {"handoff_workflow_id", "handoff_id", "handoff_from_profile",
                          "handoff_from_session_id", "handoff_ordinal", "handoff_context_json"}
        if not isinstance(handoff, dict) or set(handoff) - handoff_fields:
            raise ValueError("unknown handoff metadata")
        handoff = dict(handoff)
        if handoff.get("handoff_context_json") is not None and not isinstance(handoff["handoff_context_json"], str):
            handoff["handoff_context_json"] = json.dumps(handoff["handoff_context_json"], sort_keys=True, separators=(",", ":"))

        def write(conn):
            if handoff_epoch is not None:
                from oria_core_state_runtime import _epoch
                _epoch(conn, handoff_epoch)
            previous = conn.execute("SELECT * FROM sessions WHERE id = ?", (session_id,)).fetchone()
            values = {field: getattr(identity, field) for field in
                      ("cwd", "workspace_kind", "project_id", "projectless_output_directory")}
            if previous is not None and previous["workspace_kind"] is not None:
                if explicit or identity.cwd is not None:
                    incoming = dict(values)
                    if workspace_kind is None:
                        incoming["workspace_kind"] = None
                    for field, value in incoming.items():
                        if previous[field] is not None and value is not None and previous[field] != value:
                            raise ValueError("conflicting workspace identity for existing session")
                    values = {field: previous[field] if previous[field] is not None else incoming[field]
                              for field in values}
                    merged = normalize_workspace_identity(source=source, **values)
                    values = {field: getattr(merged, field) for field in values}
                else:
                    values = {field: previous[field] for field in values}
            parent_id = kwargs.get("parent_session_id")
            if parent_id and not explicit and previous is None:
                parent = conn.execute("SELECT * FROM sessions WHERE id = ?", (parent_id,)).fetchone()
                if parent is not None and parent["workspace_kind"] is not None:
                    values = {field: parent[field] for field in values}
            insert_session_row_in_transaction(self, conn, session_id=session_id, source=source,
                                              **{**kwargs, "cwd": values["cwd"]})
            conn.execute("UPDATE sessions SET cwd=?, workspace_kind=?, project_id=?, projectless_output_directory=? WHERE id=?",
                         (*values.values(), session_id))
            for field, value in handoff.items():
                conn.execute(f"UPDATE sessions SET {field}=COALESCE({field}, ?) WHERE id=?", (value, session_id))
        self._execute_provider_reference_write(write, kwargs.get("model_config"), patience_s=self._TRANSCRIPT_WRITE_PATIENCE_S)

    def update_session_meta(self, session_id, model_config_json, model=None):
        from oria_core_provider_reference import provider_reference_fence, validate_session_provider_reference
        with provider_reference_fence(self.db_path.parent):
            validate_session_provider_reference(self.db_path.parent, model_config_json)
            return super().update_session_meta(session_id, model_config_json, model)

    def patch_session_model_config(self, session_id, patch):
        from oria_core_provider_reference import provider_reference_fence, validate_session_provider_reference
        with provider_reference_fence(self.db_path.parent):
            validate_session_provider_reference(self.db_path.parent, patch)
            return super().patch_session_model_config(session_id, patch)

    def update_session_runtime_lock(self, session_id, **kwargs):
        from oria_core_provider_reference import provider_reference_fence, validate_session_provider_reference
        with provider_reference_fence(self.db_path.parent):
            validate_session_provider_reference(self.db_path.parent, {"browser_model_lock": kwargs})
            return super().update_session_runtime_lock(session_id, **kwargs)

    def publish_compression_child(self, **kwargs):
        from oria_core_provider_reference import provider_reference_fence, validate_session_provider_reference
        with provider_reference_fence(self.db_path.parent):
            validate_session_provider_reference(self.db_path.parent, kwargs.get("model_config"))
            return super().publish_compression_child(**kwargs)

    def _publish_compression_child_on_conn(self, conn, **kwargs):
        result = super()._publish_compression_child_on_conn(conn, **kwargs)
        conn.execute("""UPDATE sessions SET
            workspace_kind=(SELECT workspace_kind FROM sessions WHERE id=?),
            project_id=(SELECT project_id FROM sessions WHERE id=?),
            projectless_output_directory=(SELECT projectless_output_directory FROM sessions WHERE id=?)
            WHERE id=?""", (kwargs["parent_session_id"],) * 3 + (kwargs["child_session_id"],))
        return result

    def archive_and_compact(self, session_id, compacted_messages, **kwargs):
        from oria_core_provider_reference import provider_reference_fence, validate_session_provider_reference
        with provider_reference_fence(self.db_path.parent):
            validate_session_provider_reference(self.db_path.parent, kwargs.get("model_config_patch"))
            return super().archive_and_compact(session_id, compacted_messages, **kwargs)

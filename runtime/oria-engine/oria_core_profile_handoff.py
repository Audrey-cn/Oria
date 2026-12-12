"""Hermes-owned durable lineage for explicit cross-profile handoffs.

The catalog is intentionally limited to package metadata and recovery state.
Profile session transcripts remain exclusively in their profile-local state.db.
"""

from __future__ import annotations

import json
import re
import sqlite3
import time
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Iterator

from oria_core_constants import get_default_oria_core_root


_PROFILE_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")
_HASH_RE = re.compile(r"^[0-9a-f]{64}$")
_MAX_TITLE_CHARS = 500
_MAX_PACKAGE_BYTES = 1024 * 1024
POST_COMMIT_ROLLBACK_ERROR = "post_commit_validation_rollback"


class HandoffStateError(RuntimeError):
    """Raised when a handoff state transition is not permitted."""


class HandoffConflictError(HandoffStateError):
    """Raised when an idempotent operation is retried with new identity data."""


@dataclass(frozen=True)
class ProfileSessionIdentity:
    """A session identity whose profile namespace is always explicit."""

    profile: str | None
    stored_session_id: str

    def __post_init__(self) -> None:
        if self.profile is not None:
            if not isinstance(self.profile, str) or not _PROFILE_RE.fullmatch(self.profile):
                raise ValueError("invalid profile identifier")
        if (
            not isinstance(self.stored_session_id, str)
            or not self.stored_session_id.strip()
            or "\x00" in self.stored_session_id
            or "/" in self.stored_session_id
            or "\\" in self.stored_session_id
        ):
            raise ValueError("invalid stored session identifier")


def _canonical_json(value: Any) -> str:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def _profile_key(profile: str | None) -> str:
    return profile or ""


class ProfileHandoffStore:
    """Global, profile-independent ledger of explicit handoff packages."""

    def __init__(self, root: Path | None = None):
        global_root = Path(root) if root is not None else get_default_oria_core_root()
        global_root.mkdir(parents=True, exist_ok=True)
        self.db_path = global_root / "profile-handoffs.db"
        self.preview_root = global_root / "profile-handoff-previews"
        self._init_schema()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self.db_path, isolation_level=None)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys=ON")
        conn.execute("PRAGMA journal_mode=WAL")
        return conn

    def _init_schema(self) -> None:
        with self._connect() as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS profile_handoff_workflows (
                    workflow_id TEXT PRIMARY KEY,
                    title TEXT NOT NULL,
                    archived INTEGER NOT NULL DEFAULT 0,
                    source_tombstone_title TEXT,
                    created_at REAL NOT NULL,
                    updated_at REAL NOT NULL
                );
                CREATE TABLE IF NOT EXISTS profile_handoffs (
                    handoff_id TEXT PRIMARY KEY,
                    workflow_id TEXT NOT NULL REFERENCES profile_handoff_workflows(workflow_id),
                    source_profile TEXT,
                    source_profile_key TEXT NOT NULL,
                    source_session_id TEXT NOT NULL,
                    target_profile TEXT,
                    target_session_id TEXT,
                    handoff_ordinal INTEGER,
                    workspace_kind TEXT,
                    project_id TEXT,
                    cwd TEXT,
                    projectless_output_directory TEXT,
                    package_json TEXT NOT NULL,
                    package_hash TEXT NOT NULL,
                    source_revision TEXT NOT NULL,
                    title TEXT NOT NULL,
                    status TEXT NOT NULL,
                    error TEXT,
                    prepared_at REAL NOT NULL,
                    committing_at REAL,
                    committed_at REAL,
                    cancelled_at REAL,
                    recovery_required_at REAL
                );
                CREATE INDEX IF NOT EXISTS idx_profile_handoffs_workflow
                    ON profile_handoffs(workflow_id, prepared_at DESC);
                CREATE INDEX IF NOT EXISTS idx_profile_handoffs_source
                    ON profile_handoffs(source_profile_key, source_session_id);
                CREATE TABLE IF NOT EXISTS profile_handoff_tombstones (
                    profile_key TEXT NOT NULL,
                    profile TEXT,
                    stored_session_id TEXT NOT NULL,
                    title TEXT,
                    recorded_at REAL NOT NULL,
                    PRIMARY KEY (profile_key, stored_session_id)
                );
                """
            )
            handoff_columns = {
                row["name"] for row in conn.execute("PRAGMA table_info(profile_handoffs)")
            }
            if "handoff_ordinal" not in handoff_columns:
                conn.execute(
                    "ALTER TABLE profile_handoffs ADD COLUMN handoff_ordinal INTEGER"
                )
            target_profile = next(
                (
                    row for row in conn.execute("PRAGMA table_info(profile_handoffs)")
                    if row["name"] == "target_profile"
                ),
                None,
            )
            if target_profile is not None and target_profile["notnull"]:
                # The first ledger schema made the target profile non-null.
                # Rebuild its small metadata-only table so existing installs
                # can hand off into the launch/default profile as SQL NULL.
                conn.execute("PRAGMA foreign_keys=OFF")
                try:
                    conn.execute(
                        "ALTER TABLE profile_handoffs RENAME TO profile_handoffs_v1"
                    )
                    conn.execute(
                        """CREATE TABLE profile_handoffs (
                            handoff_id TEXT PRIMARY KEY,
                            workflow_id TEXT NOT NULL REFERENCES profile_handoff_workflows(workflow_id),
                            source_profile TEXT,
                            source_profile_key TEXT NOT NULL,
                            source_session_id TEXT NOT NULL,
                            target_profile TEXT,
                            target_session_id TEXT,
                            handoff_ordinal INTEGER,
                            workspace_kind TEXT,
                            project_id TEXT,
                            cwd TEXT,
                            projectless_output_directory TEXT,
                            package_json TEXT NOT NULL,
                            package_hash TEXT NOT NULL,
                            source_revision TEXT NOT NULL,
                            title TEXT NOT NULL,
                            status TEXT NOT NULL,
                            error TEXT,
                            prepared_at REAL NOT NULL,
                            committing_at REAL,
                            committed_at REAL,
                            cancelled_at REAL,
                            recovery_required_at REAL
                        )"""
                    )
                    conn.execute(
                        """INSERT INTO profile_handoffs (
                            handoff_id, workflow_id, source_profile, source_profile_key,
                            source_session_id, target_profile, target_session_id,
                            handoff_ordinal, package_json, package_hash, source_revision, title, status,
                            error, prepared_at, committing_at, committed_at, cancelled_at,
                            recovery_required_at
                        ) SELECT handoff_id, workflow_id, source_profile, source_profile_key,
                            source_session_id, target_profile, target_session_id,
                            handoff_ordinal, package_json, package_hash, source_revision, title, status,
                            error, prepared_at, committing_at, committed_at, cancelled_at,
                            recovery_required_at FROM profile_handoffs_v1"""
                    )
                    conn.execute("DROP TABLE profile_handoffs_v1")
                    conn.execute(
                        "CREATE INDEX IF NOT EXISTS idx_profile_handoffs_workflow "
                        "ON profile_handoffs(workflow_id, prepared_at DESC)"
                    )
                    conn.execute(
                        "CREATE INDEX IF NOT EXISTS idx_profile_handoffs_source "
                        "ON profile_handoffs(source_profile_key, source_session_id)"
                    )
                finally:
                    conn.execute("PRAGMA foreign_keys=ON")
            handoff_columns = {
                row["name"] for row in conn.execute("PRAGMA table_info(profile_handoffs)")
            }
            for column in (
                "workspace_kind",
                "project_id",
                "cwd",
                "projectless_output_directory",
            ):
                if column not in handoff_columns:
                    conn.execute(
                        f"ALTER TABLE profile_handoffs ADD COLUMN {column} TEXT"
                    )
            conn.execute("BEGIN IMMEDIATE")
            try:
                workflow_ids = [
                    row["workflow_id"]
                    for row in conn.execute(
                        "SELECT DISTINCT workflow_id FROM profile_handoffs "
                        "WHERE handoff_ordinal IS NULL"
                    )
                ]
                for workflow_id in workflow_ids:
                    rows = conn.execute(
                        "SELECT handoff_id, handoff_ordinal FROM profile_handoffs "
                        "WHERE workflow_id = ? ORDER BY prepared_at, handoff_id",
                        (workflow_id,),
                    ).fetchall()
                    used = {
                        row["handoff_ordinal"]
                        for row in rows
                        if row["handoff_ordinal"] is not None
                    }
                    next_ordinal = 1
                    for row in rows:
                        if row["handoff_ordinal"] is not None:
                            continue
                        while next_ordinal in used:
                            next_ordinal += 1
                        conn.execute(
                            "UPDATE profile_handoffs SET handoff_ordinal = ? "
                            "WHERE handoff_id = ?",
                            (next_ordinal, row["handoff_id"]),
                        )
                        used.add(next_ordinal)
                        next_ordinal += 1
                conn.execute(
                    "CREATE UNIQUE INDEX IF NOT EXISTS "
                    "idx_profile_handoffs_workflow_ordinal "
                    "ON profile_handoffs(workflow_id, handoff_ordinal) "
                    "WHERE handoff_ordinal IS NOT NULL"
                )
                conn.commit()
            except BaseException:
                conn.rollback()
                raise

    @contextmanager
    def _write(self) -> Iterator[sqlite3.Connection]:
        conn = self._connect()
        try:
            conn.execute("BEGIN IMMEDIATE")
            yield conn
            conn.commit()
        except BaseException:
            conn.rollback()
            raise
        finally:
            conn.close()

    @staticmethod
    def _require(conn: sqlite3.Connection, handoff_id: str) -> sqlite3.Row:
        row = conn.execute(
            "SELECT h.*, w.archived, w.source_tombstone_title "
            "FROM profile_handoffs h JOIN profile_handoff_workflows w "
            "ON w.workflow_id = h.workflow_id WHERE h.handoff_id = ?",
            (handoff_id,),
        ).fetchone()
        if row is None:
            raise HandoffStateError("handoff not found")
        return row

    @staticmethod
    def _identity(value: Any, field: str) -> ProfileSessionIdentity:
        if not isinstance(value, dict):
            raise ValueError(f"{field} must be an identity object")
        return ProfileSessionIdentity(value.get("profile"), value.get("stored_session_id"))

    @staticmethod
    def _title(value: Any) -> str:
        if not isinstance(value, str):
            raise ValueError("title must be a string")
        title = value.strip()
        if not title:
            raise ValueError("title must not be empty")
        if len(title) > _MAX_TITLE_CHARS:
            raise ValueError("title exceeds 500 characters")
        return title

    @staticmethod
    def _identifier(value: Any, field: str) -> str:
        if not isinstance(value, str) or not value.strip() or "\x00" in value:
            raise ValueError(f"invalid {field}")
        return value

    @staticmethod
    def _hash(value: Any, field: str) -> str:
        if not isinstance(value, str) or not _HASH_RE.fullmatch(value):
            raise ValueError(f"invalid {field}")
        return value

    @staticmethod
    def _shape(row: sqlite3.Row) -> dict:
        result = {
            "handoff_id": row["handoff_id"],
            "workflow_id": row["workflow_id"],
            "source": {
                "profile": row["source_profile"],
                "stored_session_id": row["source_session_id"],
            },
            "target_profile": row["target_profile"],
            "target": (
                {"profile": row["target_profile"], "stored_session_id": row["target_session_id"]}
                if row["target_session_id"] is not None
                else None
            ),
            "handoff_ordinal": row["handoff_ordinal"],
            "workspace_kind": row["workspace_kind"],
            "project_id": row["project_id"],
            "cwd": row["cwd"],
            "projectless_output_directory": row[
                "projectless_output_directory"
            ],
            "package_json": json.loads(row["package_json"]),
            "package_hash": row["package_hash"],
            "source_revision": row["source_revision"],
            "title": row["title"],
            "status": row["status"],
            "error": row["error"],
            "prepared_at": row["prepared_at"],
            "committing_at": row["committing_at"],
            "committed_at": row["committed_at"],
            "cancelled_at": row["cancelled_at"],
            "recovery_required_at": row["recovery_required_at"],
        }
        if "archived" in row.keys():
            result["archived"] = bool(row["archived"])
            result["source_tombstone_title"] = row["source_tombstone_title"]
        return result

    def prepare(self, receipt: dict) -> dict:
        if not isinstance(receipt, dict):
            raise ValueError("receipt must be an object")
        handoff_id = self._identifier(receipt.get("handoff_id"), "handoff_id")
        workflow_id = self._identifier(receipt.get("workflow_id"), "workflow_id")
        source = self._identity(receipt.get("source"), "source")
        target_profile = receipt.get("target_profile")
        if target_profile is not None and (
            not isinstance(target_profile, str) or not _PROFILE_RE.fullmatch(target_profile)
        ):
            raise ValueError("invalid target profile")
        package_json = _canonical_json(receipt.get("package_json"))
        if len(package_json.encode("utf-8")) > _MAX_PACKAGE_BYTES:
            raise ValueError("package JSON exceeds 1 MiB")
        package_hash = self._hash(receipt.get("package_hash"), "package hash")
        source_revision = self._hash(receipt.get("source_revision"), "source revision")
        title = self._title(receipt.get("title"))
        workspace_kind = receipt.get("workspace_kind")
        project_id = receipt.get("project_id")
        cwd = receipt.get("cwd")
        projectless_output_directory = receipt.get(
            "projectless_output_directory"
        )
        if workspace_kind not in {"project", "projectless"}:
            raise ValueError("invalid handoff workspace_kind")
        if not isinstance(cwd, str) or not cwd.strip() or not Path(cwd).is_absolute():
            raise ValueError("handoff cwd must be an absolute path")
        if workspace_kind == "project":
            if not isinstance(project_id, str) or not project_id.strip():
                raise ValueError("project handoff requires project_id")
            if projectless_output_directory is not None:
                raise ValueError("project handoff cannot have projectless output directory")
        else:
            if project_id is not None:
                raise ValueError("projectless handoff cannot have project_id")
            if (
                not isinstance(projectless_output_directory, str)
                or not projectless_output_directory.strip()
                or not Path(projectless_output_directory).is_absolute()
            ):
                raise ValueError("projectless handoff requires an absolute output directory")
        now = time.time()
        with self._write() as conn:
            existing = conn.execute(
                "SELECT * FROM profile_handoffs WHERE handoff_id = ?", (handoff_id,)
            ).fetchone()
            if existing is not None:
                if (
                    existing["workflow_id"], existing["source_profile"], existing["source_session_id"],
                    existing["target_profile"], existing["package_json"], existing["package_hash"],
                    existing["source_revision"], existing["title"],
                    existing["workspace_kind"], existing["project_id"],
                    existing["cwd"], existing["projectless_output_directory"],
                ) != (
                    workflow_id, source.profile, source.stored_session_id, target_profile,
                    package_json, package_hash, source_revision, title,
                    workspace_kind, project_id, cwd, projectless_output_directory,
                ):
                    raise HandoffConflictError("handoff receipt conflict")
                return self._shape(self._require(conn, handoff_id))
            conn.execute(
                "INSERT INTO profile_handoff_workflows "
                "(workflow_id, title, created_at, updated_at) VALUES (?, ?, ?, ?) "
                "ON CONFLICT(workflow_id) DO NOTHING",
                (workflow_id, title, now, now),
            )
            handoff_ordinal = conn.execute(
                "SELECT COALESCE(MAX(handoff_ordinal), 0) + 1 "
                "FROM profile_handoffs WHERE workflow_id = ?",
                (workflow_id,),
            ).fetchone()[0]
            conn.execute(
                """INSERT INTO profile_handoffs (
                       handoff_id, workflow_id, source_profile, source_profile_key,
                       source_session_id, target_profile, handoff_ordinal,
                       workspace_kind, project_id, cwd, projectless_output_directory,
                       package_json, package_hash,
                       source_revision, title, status, prepared_at
                   ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'prepared', ?)""",
                (
                    handoff_id, workflow_id, source.profile, _profile_key(source.profile),
                    source.stored_session_id, target_profile, handoff_ordinal,
                    workspace_kind, project_id, cwd, projectless_output_directory,
                    package_json, package_hash, source_revision, title, now,
                ),
            )
            return self._shape(self._require(conn, handoff_id))

    def mark_committing(self, handoff_id: str) -> dict:
        with self._write() as conn:
            row = self._require(conn, handoff_id)
            if row["status"] == "committing":
                return self._shape(row)
            if row["status"] != "prepared":
                raise HandoffStateError("handoff is not preparable for commit")
            conn.execute(
                "UPDATE profile_handoffs SET status = 'committing', committing_at = ? WHERE handoff_id = ?",
                (time.time(), handoff_id),
            )
            return self._shape(self._require(conn, handoff_id))

    def commit(self, handoff_id: str, target: ProfileSessionIdentity) -> dict:
        if not isinstance(target, ProfileSessionIdentity):
            raise ValueError("target must be a ProfileSessionIdentity")
        with self._write() as conn:
            row = self._require(conn, handoff_id)
            if target.profile != row["target_profile"]:
                raise HandoffConflictError("handoff target profile conflict")
            if row["status"] == "committed":
                if (row["target_profile"], row["target_session_id"]) == (
                    target.profile, target.stored_session_id,
                ):
                    return self._shape(row)
                raise HandoffConflictError("handoff target identity conflict")
            if row["status"] == "recovery_required" and row["error"] == POST_COMMIT_ROLLBACK_ERROR:
                raise HandoffStateError("handoff rollback is pending")
            if row["status"] not in {"prepared", "committing", "recovery_required"}:
                raise HandoffStateError("handoff is not committable")
            conn.execute(
                "UPDATE profile_handoffs SET status='committed', "
                "target_profile=?, target_session_id=?, committed_at=? WHERE handoff_id=?",
                (target.profile, target.stored_session_id, time.time(), handoff_id),
            )
            return self._shape(self._require(conn, handoff_id))

    def cancel(self, handoff_id: str) -> dict:
        with self._write() as conn:
            row = self._require(conn, handoff_id)
            if row["status"] == "cancelled":
                return self._shape(row)
            if row["status"] != "prepared":
                raise HandoffStateError("handoff is not cancellable")
            conn.execute(
                "UPDATE profile_handoffs SET status = 'cancelled', cancelled_at = ? WHERE handoff_id = ?",
                (time.time(), handoff_id),
            )
            return self._shape(self._require(conn, handoff_id))

    def mark_recovery_required(self, handoff_id: str, error: str) -> dict:
        if not isinstance(error, str) or not error.strip():
            raise ValueError("recovery error must be a non-empty string")
        with self._write() as conn:
            row = self._require(conn, handoff_id)
            if row["status"] not in {
                "prepared",
                "committing",
                "committed",
                "recovery_required",
            }:
                raise HandoffStateError("handoff cannot require recovery")
            if row["status"] == "recovery_required" and row["error"] == POST_COMMIT_ROLLBACK_ERROR:
                return self._shape(row)
            conn.execute(
                "UPDATE profile_handoffs SET status = 'recovery_required', error = ?, "
                "recovery_required_at = ? WHERE handoff_id = ?",
                (error, time.time(), handoff_id),
            )
            return self._shape(self._require(conn, handoff_id))

    def mark_post_commit_rollback_required(self, handoff_id: str) -> dict:
        """Persist a retry handle before deleting an unexposable committed target."""
        with self._write() as conn:
            row = self._require(conn, handoff_id)
            already_marked = (
                row["status"] == "recovery_required"
                and row["error"] == POST_COMMIT_ROLLBACK_ERROR
            )
            if not already_marked and row["status"] != "committed":
                raise HandoffStateError("handoff has no committed target to roll back")
            if row["target_session_id"] is None:
                raise HandoffConflictError("handoff rollback target is unavailable")
            if not already_marked:
                conn.execute(
                    "UPDATE profile_handoffs SET status='recovery_required', error=?, "
                    "recovery_required_at=? WHERE handoff_id=?",
                    (POST_COMMIT_ROLLBACK_ERROR, time.time(), handoff_id),
                )
            return self._shape(self._require(conn, handoff_id))

    def reset_after_post_commit_rollback(
        self, handoff_id: str, target: ProfileSessionIdentity
    ) -> dict:
        """Return the exact marked receipt to prepared after target cleanup."""
        if not isinstance(target, ProfileSessionIdentity):
            raise ValueError("target must be a ProfileSessionIdentity")
        with self._write() as conn:
            row = self._require(conn, handoff_id)
            if (
                row["status"] != "recovery_required"
                or row["error"] != POST_COMMIT_ROLLBACK_ERROR
            ):
                raise HandoffStateError("handoff is not awaiting post-commit rollback")
            if (row["target_profile"], row["target_session_id"]) != (
                target.profile,
                target.stored_session_id,
            ):
                raise HandoffConflictError("handoff rollback target identity conflict")
            conn.execute(
                "UPDATE profile_handoffs SET status='prepared', target_session_id=NULL, "
                "error=NULL, committing_at=NULL, committed_at=NULL, "
                "recovery_required_at=NULL WHERE handoff_id=?",
                (handoff_id,),
            )
            return self._shape(self._require(conn, handoff_id))

    def get(self, handoff_id: str) -> dict | None:
        conn = self._connect()
        try:
            row = conn.execute(
                "SELECT h.*, w.archived, w.source_tombstone_title "
                "FROM profile_handoffs h JOIN profile_handoff_workflows w "
                "ON w.workflow_id = h.workflow_id WHERE h.handoff_id = ?",
                (handoff_id,),
            ).fetchone()
            return self._shape(row) if row else None
        finally:
            conn.close()

    def workflow_ids_for_source(self, identity: ProfileSessionIdentity) -> list[str]:
        """Return workflows rooted at the exact Profile-local session identity."""
        if not isinstance(identity, ProfileSessionIdentity):
            raise ValueError("identity must be a ProfileSessionIdentity")
        conn = self._connect()
        try:
            return [
                row["workflow_id"]
                for row in conn.execute(
                    "SELECT DISTINCT workflow_id FROM profile_handoffs "
                    "WHERE source_profile_key = ? AND source_session_id = ? "
                    "ORDER BY workflow_id",
                    (_profile_key(identity.profile), identity.stored_session_id),
                )
            ]
        finally:
            conn.close()

    def list_workflows(self) -> list[dict]:
        conn = self._connect()
        try:
            return self._list_workflows(conn)
        finally:
            conn.close()

    def catalog_snapshot(self) -> dict[str, list[dict]]:
        """Read workflow heads, receipts and tombstones from one ledger revision."""
        conn = self._connect()
        try:
            conn.execute("BEGIN")
            handoffs = conn.execute(
                "SELECT h.*, w.archived, w.source_tombstone_title "
                "FROM profile_handoffs h JOIN profile_handoff_workflows w "
                "ON w.workflow_id = h.workflow_id ORDER BY h.prepared_at, h.handoff_id"
            ).fetchall()
            tombstones = conn.execute(
                "SELECT profile, stored_session_id, title, recorded_at "
                "FROM profile_handoff_tombstones ORDER BY recorded_at"
            ).fetchall()
            return {
                "workflows": self._list_workflows(conn),
                "handoffs": [self._shape(row) for row in handoffs],
                "tombstones": [dict(row) for row in tombstones],
            }
        finally:
            conn.close()

    def _list_workflows(self, conn: sqlite3.Connection) -> list[dict]:
        rows = conn.execute(
            """SELECT w.*, h.handoff_id, h.source_profile, h.source_session_id,
                      h.target_profile, h.target_session_id, h.package_json,
                      h.handoff_ordinal, h.workspace_kind, h.project_id,
                      h.cwd, h.projectless_output_directory,
                      h.package_hash, h.source_revision,
                      h.status, h.error,
                      h.prepared_at, h.committing_at, h.committed_at,
                      h.cancelled_at, h.recovery_required_at
               FROM profile_handoff_workflows w
               JOIN profile_handoffs h ON h.handoff_id = (
                   SELECT child.handoff_id FROM profile_handoffs child
                   WHERE child.workflow_id = w.workflow_id
                   ORDER BY child.prepared_at DESC, child.handoff_id DESC LIMIT 1
               )
               ORDER BY w.updated_at DESC, w.workflow_id DESC"""
        ).fetchall()
        shaped = []
        for row in rows:
            value = self._shape(row)
            value["title"] = row["title"]
            shaped.append(value)
        return shaped

    def rename_workflow(self, workflow_id: str, title: str) -> dict:
        title = self._title(title)
        with self._write() as conn:
            result = conn.execute(
                "UPDATE profile_handoff_workflows SET title = ?, updated_at = ? WHERE workflow_id = ?",
                (title, time.time(), workflow_id),
            )
            if not result.rowcount:
                raise HandoffStateError("workflow not found")
            return next(workflow for workflow in self._list_workflows(conn) if workflow["workflow_id"] == workflow_id)

    def set_workflow_archived(self, workflow_id: str, archived: bool) -> dict:
        with self._write() as conn:
            result = conn.execute(
                "UPDATE profile_handoff_workflows SET archived = ?, updated_at = ? WHERE workflow_id = ?",
                (1 if archived else 0, time.time(), workflow_id),
            )
            if not result.rowcount:
                raise HandoffStateError("workflow not found")
            return next(workflow for workflow in self._list_workflows(conn) if workflow["workflow_id"] == workflow_id)

    def get_tombstone(self, identity: ProfileSessionIdentity) -> dict | None:
        if not isinstance(identity, ProfileSessionIdentity):
            raise ValueError("identity must be a ProfileSessionIdentity")
        conn = self._connect()
        try:
            row = conn.execute(
                "SELECT profile, stored_session_id, title, recorded_at "
                "FROM profile_handoff_tombstones "
                "WHERE profile_key = ? AND stored_session_id = ?",
                (_profile_key(identity.profile), identity.stored_session_id),
            ).fetchone()
            return dict(row) if row is not None else None
        finally:
            conn.close()

    def record_tombstone(self, identity: ProfileSessionIdentity, title: str | None) -> dict:
        if not isinstance(identity, ProfileSessionIdentity):
            raise ValueError("identity must be a ProfileSessionIdentity")
        if title is not None:
            title = self._title(title)
        with self._write() as conn:
            now = time.time()
            inserted = conn.execute(
                """INSERT INTO profile_handoff_tombstones
                       (profile_key, profile, stored_session_id, title, recorded_at)
                   VALUES (?, ?, ?, ?, ?)
                   ON CONFLICT(profile_key, stored_session_id) DO NOTHING""",
                (_profile_key(identity.profile), identity.profile, identity.stored_session_id, title, now),
            )
            if inserted.rowcount:
                conn.execute(
                    """UPDATE profile_handoff_workflows
                       SET source_tombstone_title = ?, updated_at = ?
                       WHERE workflow_id IN (
                           SELECT workflow_id FROM profile_handoffs
                           WHERE source_profile_key = ? AND source_session_id = ?
                       )""",
                    (title, now, _profile_key(identity.profile), identity.stored_session_id),
                )
            row = conn.execute(
                "SELECT profile, stored_session_id, title, recorded_at "
                "FROM profile_handoff_tombstones "
                "WHERE profile_key = ? AND stored_session_id = ?",
                (_profile_key(identity.profile), identity.stored_session_id),
            ).fetchone()
            if row is None:
                raise RuntimeError("tombstone write did not persist")
            return dict(row)

"""Strict JSON-RPC lifecycle for explicit cross-Profile session handoffs."""

from __future__ import annotations

import base64
import binascii
import hashlib
import json
import math
import os
import re
import shutil
import sqlite3
import time
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from agent.profile_handoff import profile_handoff_package_hash
from oria_core_profile_handoff import (
    HandoffConflictError,
    HandoffStateError,
    POST_COMMIT_ROLLBACK_ERROR,
    ProfileHandoffStore,
    ProfileSessionIdentity,
)
from oria_core_session_workspace import create_managed_projectless_workspace

from .method_ctx import HandlerRegistry


_registry = HandlerRegistry()
method = _registry.method

_PROFILE_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")
_ATTACHMENT_RE = re.compile(r"^sha256:([0-9a-f]{64})$")
_PREVIEW_TOKEN_RE = re.compile(r"^[0-9a-f]{32}$")
_MAX_ATTACHMENT_BYTES = 16 * 1024 * 1024
_MAX_TOTAL_ATTACHMENT_BYTES = 32 * 1024 * 1024


@dataclass(frozen=True)
class _TargetSession:
    durable_identity: ProfileSessionIdentity
    row: dict
    session_id: str | None = None


@dataclass(frozen=True)
class _SessionMetadataRepair:
    identity: ProfileSessionIdentity
    expected: dict
    authoritative: dict


class _ProfileHandoffRuntime:
    def __init__(self, server, *, store=None, owner_epochs=None):
        self.s = server
        self._ledger = store
        self._owner_epochs = owner_epochs or {}

    def _store(self) -> ProfileHandoffStore:
        return self._ledger if self._ledger is not None else ProfileHandoffStore()

    @staticmethod
    def _strict(params: Any, allowed: set[str]) -> tuple[dict | None, str | None]:
        if not isinstance(params, dict):
            return None, "handoff params must be an object"
        extra = set(params) - allowed
        if extra:
            return None, f"unsupported handoff field: {sorted(extra)[0]}"
        return params, None

    def _profile(self, value: Any, *, field: str) -> str | None:
        if value is None or value == "":
            return None
        if not isinstance(value, str):
            raise ValueError(f"{field} must be a Profile name or null")
        value = value.strip().lower()
        if value == "default":
            return None
        if not _PROFILE_RE.fullmatch(value):
            raise ValueError(f"invalid {field}")
        return value

    def _profile_home(self, profile: str | None, *, require_named: bool = False) -> Path:
        if profile is None:
            return Path(self.s._oria_core_home)
        home = self.s._profile_home(profile)
        if home is None:
            raise FileNotFoundError("target Profile is unavailable")
        path = Path(home)
        if require_named and not path.exists():
            raise FileNotFoundError("target Profile is unavailable")
        return path

    def _source_snapshot(self, identity: dict) -> dict | None:
        profile = identity.get("profile")
        params = {"profile": profile} if profile else {}
        with self.s._profile_db(params) as db:
            if db is None:
                return None
            return db.get_profile_handoff_snapshot(identity["stored_session_id"])

    def _source_row(self, profile: str | None, session_id: str) -> tuple[dict, dict]:
        params = {"profile": profile} if profile else {}
        with self.s._profile_db(params) as db:
            if db is None:
                raise RuntimeError("source state.db unavailable")
            row = db.get_session(session_id)
            snapshot = db.get_profile_handoff_snapshot(session_id)
        if row is None or snapshot is None:
            raise LookupError("source session not found")
        return row, snapshot

    @staticmethod
    def _handoff_metadata(row: dict) -> dict:
        return {
            "handoff_workflow_id": row.get("handoff_workflow_id"),
            "handoff_id": row.get("handoff_id"),
            "handoff_from_profile": row.get("handoff_from_profile"),
            "handoff_from_session_id": row.get("handoff_from_session_id"),
            "handoff_ordinal": row.get("handoff_ordinal"),
            "handoff_context_json": row.get("handoff_context_json"),
        }

    @staticmethod
    def _validate_receipt_package(receipt: dict) -> None:
        if (
            profile_handoff_package_hash(receipt["package_json"])
            != receipt["package_hash"]
        ):
            raise HandoffConflictError("receipt package hash conflict")

    def _session_at_identity(self, identity: ProfileSessionIdentity) -> dict:
        try:
            self._profile_home(
                identity.profile, require_named=identity.profile is not None
            )
            db, _ = self._target_db(identity.profile)
        except FileNotFoundError as exc:
            raise HandoffConflictError("Profile session authority is unavailable") from exc
        try:
            row = db.get_session(identity.stored_session_id)
        finally:
            db.close()
        if row is None:
            raise HandoffConflictError("session identity is unavailable")
        return row

    def _target_metadata_repair(
        self,
        receipt: dict,
        identity: ProfileSessionIdentity,
        row: dict,
    ) -> _SessionMetadataRepair:
        self._validate_receipt_package(receipt)
        self._validate_target_workspace_scope(receipt, row)
        if identity.profile != receipt["target_profile"]:
            raise HandoffConflictError("target Profile identity conflict")
        if row.get("id") != identity.stored_session_id:
            raise HandoffConflictError("target session identity conflict")
        if row.get("parent_session_id") is not None:
            raise HandoffConflictError("target parent identity conflict")
        if row.get("handoff_id") != receipt["handoff_id"]:
            raise HandoffConflictError("target handoff identity conflict")
        if row.get("handoff_workflow_id") != receipt["workflow_id"]:
            raise HandoffConflictError("target workflow identity conflict")
        if row.get("handoff_from_profile") != receipt["source"]["profile"]:
            raise HandoffConflictError("target source Profile conflict")
        if (
            row.get("handoff_from_session_id")
            != receipt["source"]["stored_session_id"]
        ):
            raise HandoffConflictError("target source session conflict")
        context = row.get("handoff_context_json")
        try:
            package = json.loads(context) if isinstance(context, str) else context
        except json.JSONDecodeError as exc:
            raise HandoffConflictError("target handoff context is malformed") from exc
        if profile_handoff_package_hash(package) != receipt["package_hash"]:
            raise HandoffConflictError("target package hash conflict")
        authoritative = {
            "handoff_workflow_id": receipt["workflow_id"],
            "handoff_id": receipt["handoff_id"],
            "handoff_from_profile": receipt["source"]["profile"],
            "handoff_from_session_id": receipt["source"]["stored_session_id"],
            "handoff_ordinal": receipt["handoff_ordinal"],
            "handoff_context_json": json.dumps(
                receipt["package_json"],
                sort_keys=True,
                separators=(",", ":"),
                ensure_ascii=False,
            ),
        }
        return _SessionMetadataRepair(
            identity,
            self._handoff_metadata(row),
            authoritative,
        )

    def _source_metadata_repair(
        self,
        store: ProfileHandoffStore,
        identity: ProfileSessionIdentity,
        workflow_id: str,
        row: dict,
    ) -> _SessionMetadataRepair:
        source_handoff_id = row.get("handoff_id")
        if source_handoff_id:
            source_receipt = store.get(source_handoff_id)
            if source_receipt is None:
                raise HandoffConflictError("source handoff authority is unavailable")
            if source_receipt.get("target") != {
                "profile": identity.profile,
                "stored_session_id": identity.stored_session_id,
            }:
                raise HandoffConflictError("source target identity conflict")
            if source_receipt["workflow_id"] != workflow_id:
                raise HandoffConflictError("source workflow identity conflict")
            return self._target_metadata_repair(source_receipt, identity, row)

        workflows = store.workflow_ids_for_source(identity)
        if workflows and workflows != [workflow_id]:
            raise HandoffConflictError("source workflow identity is ambiguous")
        metadata = self._handoff_metadata(row)
        if metadata["handoff_workflow_id"] not in {None, workflow_id}:
            raise HandoffConflictError("source workflow identity conflict")
        if metadata["handoff_ordinal"] not in {None, 0}:
            raise HandoffConflictError("source handoff ordinal conflict")
        if any(
            metadata[field] is not None
            for field in (
                "handoff_id",
                "handoff_from_profile",
                "handoff_from_session_id",
                "handoff_context_json",
            )
        ):
            raise HandoffConflictError("source handoff identity conflict")
        return _SessionMetadataRepair(
            identity,
            metadata,
            {
                "handoff_workflow_id": workflow_id,
                "handoff_id": None,
                "handoff_from_profile": None,
                "handoff_from_session_id": None,
                "handoff_ordinal": 0,
                "handoff_context_json": None,
            },
        )

    def _apply_metadata_repairs(self, repairs: list[_SessionMetadataRepair]) -> bool:
        changed = False
        for repair in repairs:
            if repair.expected == repair.authoritative:
                continue
            try:
                self._profile_home(
                    repair.identity.profile,
                    require_named=repair.identity.profile is not None,
                )
                db, _ = self._target_db(repair.identity.profile)
            except FileNotFoundError as exc:
                raise HandoffConflictError(
                    "Profile session authority is unavailable"
                ) from exc
            try:
                db.repair_profile_handoff_metadata(
                    repair.identity.stored_session_id,
                    expected=repair.expected,
                    authoritative=repair.authoritative,
                    epoch=self._owner_epochs.get(repair.identity.profile),
                )
            except RuntimeError as exc:
                raise HandoffConflictError(str(exc)) from exc
            finally:
                db.close()
            changed = True
        return changed

    def _repair_receipt_metadata(
        self,
        store: ProfileHandoffStore,
        receipt: dict,
        target: _TargetSession,
    ) -> bool:
        target_row = self._session_at_identity(target.durable_identity)
        target_repair = self._target_metadata_repair(
            receipt, target.durable_identity, target_row
        )
        source_identity = ProfileSessionIdentity(
            receipt["source"]["profile"],
            receipt["source"]["stored_session_id"],
        )
        source_row = self._session_at_identity(source_identity)
        source_repair = self._source_metadata_repair(
            store, source_identity, receipt["workflow_id"], source_row
        )
        return self._apply_metadata_repairs([target_repair, source_repair])

    def _bind_source_workflow(
        self,
        profile: str | None,
        source_row: dict,
        candidate_workflow_id: str,
        store: ProfileHandoffStore,
    ) -> str:
        identity = ProfileSessionIdentity(profile, source_row["id"])
        source_handoff_id = source_row.get("handoff_id")
        if source_handoff_id:
            source_receipt = store.get(source_handoff_id)
            if source_receipt is None:
                raise HandoffConflictError("source handoff authority is unavailable")
            self._validate_receipt_package(source_receipt)
            workflow_id = source_receipt["workflow_id"]
        else:
            workflows = store.workflow_ids_for_source(identity)
            if len(workflows) > 1:
                raise HandoffConflictError("source workflow identity is ambiguous")
            workflow_id = workflows[0] if workflows else candidate_workflow_id
        repair = self._source_metadata_repair(
            store, identity, workflow_id, source_row
        )
        try:
            self._apply_metadata_repairs([repair])
        except HandoffConflictError:
            bound = self._session_at_identity(identity)
            if self._handoff_metadata(bound) != repair.authoritative:
                raise
        bound = self._session_at_identity(identity)
        if self._handoff_metadata(bound) != repair.authoritative:
            raise HandoffConflictError("source workflow metadata was not persisted")
        return workflow_id

    def _target_workspace_scope(
        self,
        source_row: dict,
        target_profile: str | None,
        handoff_id: str,
    ) -> dict:
        """Freeze the target Profile's exact workspace lane before preview."""
        workspace_kind = source_row.get("workspace_kind")
        if workspace_kind == "project":
            source_cwd = source_row.get("cwd")
            if not isinstance(source_cwd, str) or not source_cwd.strip():
                raise HandoffConflictError("source project cwd is unavailable")
            canonical_cwd = str(Path(source_cwd).expanduser().resolve())
            from oria_core_cli import projects_db as pdb

            target_home = self._profile_home(target_profile)
            with pdb.connect_closing(target_home / "projects.db") as conn:
                project = pdb.upsert_project_path(conn, path=canonical_cwd)
            if not project.primary_path or str(
                Path(project.primary_path).expanduser().resolve()
            ) != canonical_cwd:
                raise HandoffConflictError(
                    "target Profile project catalog did not acknowledge the source path"
                )
            return {
                "workspace_kind": "project",
                "project_id": project.id,
                "cwd": canonical_cwd,
                "projectless_output_directory": None,
            }
        if workspace_kind == "projectless":
            managed = create_managed_projectless_workspace(
                f"handoff_{handoff_id[:24]}"
            )
            return {
                "workspace_kind": "projectless",
                "project_id": None,
                "cwd": str(managed.work),
                "projectless_output_directory": str(managed.outputs),
            }
        raise HandoffConflictError("source workspace identity is unavailable")

    @staticmethod
    def _validate_target_workspace_scope(receipt: dict, row: dict) -> None:
        # Receipts created before explicit scope storage are validated by their
        # already-persisted target row. New receipts freeze all four fields.
        if receipt.get("workspace_kind") is None:
            return
        for field in (
            "workspace_kind",
            "project_id",
            "cwd",
            "projectless_output_directory",
        ):
            if row.get(field) != receipt.get(field):
                raise HandoffConflictError(f"target {field} conflict")

    @staticmethod
    def _decode_attachments(raw: Any) -> tuple[list[dict], list[dict]]:
        if raw is None:
            return [], []
        if not isinstance(raw, list) or len(raw) > 10:
            raise ValueError("attachments must contain at most 10 files")
        decoded: list[dict] = []
        refs: list[dict] = []
        total = 0
        seen = set()
        for item in raw:
            if not isinstance(item, dict) or set(item) != {
                "id",
                "filename",
                "mime",
                "bytes_base64",
            }:
                raise ValueError("invalid attachment object")
            attachment_id = item.get("id")
            match = _ATTACHMENT_RE.fullmatch(attachment_id or "")
            filename = item.get("filename")
            mime = item.get("mime")
            encoded = item.get("bytes_base64")
            if not match or attachment_id in seen:
                raise ValueError("invalid or duplicate attachment id")
            if (
                not isinstance(filename, str)
                or not filename.strip()
                or filename != Path(filename).name
                or len(filename) > 500
                or "\x00" in filename
            ):
                raise ValueError("invalid attachment filename")
            if not isinstance(mime, str) or not mime.strip() or len(mime) > 255:
                raise ValueError("invalid attachment MIME type")
            if not isinstance(encoded, str):
                raise ValueError("invalid attachment base64")
            try:
                payload = base64.b64decode(encoded, validate=True)
            except (ValueError, binascii.Error) as exc:
                raise ValueError("invalid attachment base64") from exc
            if len(payload) > _MAX_ATTACHMENT_BYTES:
                raise ValueError("attachment exceeds 16 MiB")
            total += len(payload)
            if total > _MAX_TOTAL_ATTACHMENT_BYTES:
                raise ValueError("attachments exceed 32 MiB total")
            if hashlib.sha256(payload).hexdigest() != match.group(1):
                raise ValueError("attachment hash mismatch")
            seen.add(attachment_id)
            refs.append({"id": attachment_id, "filename": filename})
            decoded.append(
                {
                    "id": attachment_id,
                    "filename": filename,
                    "mime": mime,
                    "payload": payload,
                    "digest": match.group(1),
                }
            )
        return decoded, refs

    def _stage(
        self,
        store: ProfileHandoffStore,
        handoff_id: str,
        attachments: list[dict],
        package_hash: str,
        expires_at: float,
    ) -> None:
        store.preview_root.mkdir(parents=True, exist_ok=True)
        final = store.preview_root / handoff_id
        temp = store.preview_root / f".{handoff_id}.{uuid.uuid4().hex}.tmp"
        attachment_dir = temp / "attachments"
        attachment_dir.mkdir(parents=True)
        manifest_items = []
        try:
            for attachment in attachments:
                relative = f"attachments/{attachment['digest']}"
                path = temp / relative
                with path.open("xb") as stream:
                    stream.write(attachment["payload"])
                    stream.flush()
                    os.fsync(stream.fileno())
                manifest_items.append(
                    {
                        "id": attachment["id"],
                        "filename": attachment["filename"],
                        "mime": attachment["mime"],
                        "size": len(attachment["payload"]),
                        "sha256": attachment["digest"],
                        "relative_path": relative,
                    }
                )
            manifest = {
                "handoff_id": handoff_id,
                "package_hash": package_hash,
                "expires_at": expires_at,
                "attachments": manifest_items,
            }
            manifest_path = temp / "manifest.json"
            manifest_path.write_text(
                json.dumps(manifest, sort_keys=True, separators=(",", ":")),
                encoding="utf-8",
            )
            if final.exists():
                raise FileExistsError("handoff preview already exists")
            os.replace(temp, final)
        except BaseException:
            shutil.rmtree(temp, ignore_errors=True)
            raise

    @staticmethod
    def _manifest(store: ProfileHandoffStore, handoff_id: str) -> dict | None:
        path = store.preview_root / handoff_id / "manifest.json"
        try:
            value = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return None
        return value if isinstance(value, dict) else None

    @staticmethod
    def _remove_stage(store: ProfileHandoffStore, handoff_id: str) -> None:
        shutil.rmtree(store.preview_root / handoff_id, ignore_errors=True)

    @staticmethod
    def _can_remove_expired_stage(store: ProfileHandoffStore, handoff_id: str) -> bool:
        receipt = store.get(handoff_id)
        if receipt is None or receipt["status"] == "cancelled":
            return True
        if receipt["status"] != "prepared":
            return False
        try:
            store.cancel(handoff_id)
        except HandoffStateError:
            # A concurrent commit claimed this preview after our read.
            return False
        return True

    @classmethod
    def _expire_previews(cls, store: ProfileHandoffStore) -> list[str]:
        expired = []
        if not store.preview_root.exists():
            return expired
        now = time.time()
        for child in store.preview_root.iterdir():
            if not _PREVIEW_TOKEN_RE.fullmatch(child.name):
                continue
            if child.is_symlink():
                if cls._can_remove_expired_stage(store, child.name):
                    child.unlink(missing_ok=True)
                    expired.append(child.name)
                continue
            if not child.is_dir():
                continue
            manifest = cls._manifest(store, child.name)
            expires_at = manifest.get("expires_at") if manifest else None
            valid_manifest = (
                manifest is not None
                and manifest.get("handoff_id") == child.name
                and isinstance(manifest.get("package_hash"), str)
                and re.fullmatch(r"[0-9a-f]{64}", manifest["package_hash"])
                and isinstance(manifest.get("attachments"), list)
                and isinstance(expires_at, (int, float))
                and not isinstance(expires_at, bool)
                and math.isfinite(expires_at)
            )
            if valid_manifest and expires_at > now:
                continue
            if cls._can_remove_expired_stage(store, child.name):
                cls._remove_stage(store, child.name)
                expired.append(child.name)
        return expired

    def prepare(self, rid, params: dict) -> dict:
        params, error = self._strict(
            params,
            {"profile", "source_session_id", "target_profile", "goal", "attachments"},
        )
        if error:
            return self.s._err(rid, 4006, error)
        try:
            source_profile = self._profile(params.get("profile"), field="profile")
            target_profile = self._profile(
                params.get("target_profile"), field="target_profile"
            )
            source_session_id = params.get("source_session_id")
            if not isinstance(source_session_id, str) or not source_session_id.strip():
                raise ValueError("source_session_id required")
            source_session_id = source_session_id.strip()
            if source_profile == target_profile:
                raise ValueError("source and target Profiles must differ")
            self._profile_home(target_profile, require_named=target_profile is not None)
            goal = params.get("goal")
            if goal is not None and (
                not isinstance(goal, str) or not goal.strip() or len(goal) > 4000
            ):
                raise ValueError("goal must be a non-empty string up to 4000 characters")
            source_row, snapshot = self._source_row(source_profile, source_session_id)
            decoded, refs = self._decode_attachments(params.get("attachments"))
            package = self.s.generate_profile_handoff_package(
                snapshot=snapshot,
                goal=goal.strip() if isinstance(goal, str) else None,
                attachment_refs=refs,
                fallback_on_error=True,
            )
            package_hash = profile_handoff_package_hash(package)
            handoff_id = uuid.uuid4().hex
            target_scope = self._target_workspace_scope(
                source_row, target_profile, handoff_id
            )
            store = self._store()
            workflow_id = self._bind_source_workflow(
                source_profile,
                source_row,
                source_row.get("handoff_workflow_id") or uuid.uuid4().hex,
                store,
            )
            title = str(
                source_row.get("title")
                or goal
                or package["objective"]
                or "Profile handoff"
            )
            expires_at = time.time() + float(
                getattr(self.s, "_PROFILE_HANDOFF_PREVIEW_TTL_S", 900)
            )
            self._expire_previews(store)
            self._stage(store, handoff_id, decoded, package_hash, expires_at)
            try:
                receipt = store.prepare(
                    {
                        "handoff_id": handoff_id,
                        "workflow_id": workflow_id,
                        "source": {
                            "profile": source_profile,
                            "stored_session_id": source_session_id,
                        },
                        "target_profile": target_profile,
                        **target_scope,
                        "package_json": package,
                        "package_hash": package_hash,
                        "source_revision": snapshot["revision"],
                        "title": title,
                    }
                )
            except BaseException:
                self._remove_stage(store, handoff_id)
                raise
            preview = {
                "preview_token": handoff_id,
                "handoff_id": handoff_id,
                "workflow_id": workflow_id,
                "handoff_ordinal": receipt["handoff_ordinal"],
                "source": receipt["source"],
                "target_profile": target_profile,
                "package": package,
                "package_hash": package_hash,
                "source_revision": snapshot["revision"],
                "expires_at": expires_at,
                "capabilities": {
                    "profile_available": True,
                    "same_workspace": target_scope["workspace_kind"] == "project",
                },
            }
            return self.s._ok(rid, {"preview": preview})
        except HandoffConflictError as exc:
            return self.s._err(rid, 4092, str(exc))
        except (ValueError, FileNotFoundError, LookupError) as exc:
            return self.s._err(rid, 4006, str(exc))
        except Exception as exc:
            return self.s._err(rid, 5008, f"handoff prepare failed: {exc}")

    @classmethod
    def cancel_preview(cls, store: ProfileHandoffStore, token: str) -> dict:
        store.cancel(token)
        if _PREVIEW_TOKEN_RE.fullmatch(token):
            cls._remove_stage(store, token)
        return {"cancelled": True}

    def cancel(self, rid, params: dict) -> dict:
        params, error = self._strict(params, {"preview_token"})
        if error:
            return self.s._err(rid, 4006, error)
        token = params.get("preview_token")
        if not isinstance(token, str) or not token:
            return self.s._err(rid, 4006, "preview_token required")
        store = self._store()
        try:
            return self.s._ok(rid, self.cancel_preview(store, token))
        except HandoffStateError as exc:
            return self.s._err(rid, 4090, str(exc))

    def _target_db(self, target_profile: str | None):
        from oria_core_state import SessionDB

        home = self._profile_home(target_profile)
        return SessionDB(db_path=home / "state.db"), home

    def _find_target_by_handoff_id(
        self, target_profile: str | None, handoff_id: str
    ) -> _TargetSession | None:
        db, _home = self._target_db(target_profile)
        try:
            with sqlite3.connect(db.db_path) as conn:
                conn.row_factory = sqlite3.Row
                row = conn.execute(
                    "SELECT * FROM sessions WHERE handoff_id = ?", (handoff_id,)
                ).fetchone()
            if row is None:
                return None
            value = db.get_session(row["id"])
        finally:
            db.close()
        if value is None:
            return None
        return _TargetSession(
            ProfileSessionIdentity(target_profile, value["id"]), value
        )

    def _target_for_receipt(self, receipt: dict) -> _TargetSession | None:
        target = receipt.get("target")
        if target is None:
            return self._find_target_by_handoff_id(
                receipt["target_profile"], receipt["handoff_id"]
            )
        identity = ProfileSessionIdentity(
            target["profile"], target["stored_session_id"]
        )
        try:
            row = self._session_at_identity(identity)
        except HandoffConflictError as exc:
            raise HandoffConflictError("committed target identity conflict") from exc
        return _TargetSession(identity, row)

    def _validate_existing_target(
        self,
        receipt: dict,
        target: _TargetSession,
        *,
        verify_attachments: bool = True,
        repair_seed: bool = True,
        require_complete_seed: bool = False,
    ) -> None:
        self._validate_target_workspace_scope(receipt, target.row)
        context = target.row.get("handoff_context_json")
        try:
            package = json.loads(context) if isinstance(context, str) else context
        except json.JSONDecodeError as exc:
            raise HandoffConflictError("target handoff context is malformed") from exc
        if profile_handoff_package_hash(package) != receipt["package_hash"]:
            raise HandoffConflictError("target package hash conflict")
        if target.durable_identity.profile != receipt["target_profile"]:
            raise HandoffConflictError("target Profile identity conflict")
        if target.row.get("parent_session_id") is not None:
            raise HandoffConflictError("target parent identity conflict")
        if target.row.get("handoff_workflow_id") != receipt["workflow_id"]:
            raise HandoffConflictError("target workflow identity conflict")
        if target.row.get("handoff_ordinal") != receipt["handoff_ordinal"]:
            raise HandoffConflictError("target handoff ordinal conflict")
        if target.row.get("handoff_from_profile") != receipt["source"]["profile"]:
            raise HandoffConflictError("target source Profile conflict")
        if (
            target.row.get("handoff_from_session_id")
            != receipt["source"]["stored_session_id"]
        ):
            raise HandoffConflictError("target source session conflict")

        if verify_attachments:
            home = self._profile_home(receipt["target_profile"])
            self._verify_published_attachments(
                receipt,
                home / "handoffs" / receipt["handoff_id"],
                target.durable_identity,
            )

        db, _ = self._target_db(receipt["target_profile"])
        expected = self._context_seed(package)
        try:
            history = db.get_messages_as_conversation(
                target.durable_identity.stored_session_id,
                repair_alternation=False,
            )
            if not history:
                missing = expected
            elif (
                history[0].get("role") == expected[0]["role"]
                and history[0].get("content") == expected[0]["content"]
            ):
                if len(history) == 1:
                    missing = expected[1:]
                elif (
                    history[1].get("role") == expected[1]["role"]
                    and history[1].get("content") == expected[1]["content"]
                ):
                    missing = []
                else:
                    raise HandoffConflictError("target handoff seed conflict")
            else:
                raise HandoffConflictError("target handoff seed conflict")
            if missing and require_complete_seed:
                raise HandoffConflictError("target handoff seed is incomplete")
            for message in missing if repair_seed else ():
                db.append_message(
                    target.durable_identity.stored_session_id,
                    message["role"],
                    message["content"],
                    display_kind=message.get("display_kind"),
                    display_metadata=message.get("display_metadata"),
                )
        finally:
            db.close()

    @staticmethod
    def _attachment_items(receipt: dict, manifest: dict) -> list[dict]:
        expected = receipt["package_json"].get("attachments") or []
        items = manifest.get("attachments")
        if not isinstance(items, list) or len(items) != len(expected):
            raise HandoffConflictError("attachment receipt shape conflict")
        validated = []
        for ref, item in zip(expected, items):
            if not isinstance(item, dict) or set(item) != {
                "id",
                "filename",
                "mime",
                "size",
                "sha256",
                "relative_path",
            }:
                raise HandoffConflictError("attachment receipt shape conflict")
            digest = str(ref.get("id") or "").removeprefix("sha256:")
            if (
                item.get("id") != ref.get("id")
                or item.get("filename") != ref.get("filename")
                or item.get("sha256") != digest
                or item.get("relative_path") != f"attachments/{digest}"
                or not isinstance(item.get("mime"), str)
                or not isinstance(item.get("size"), int)
                or isinstance(item.get("size"), bool)
                or item["size"] < 0
                or item["size"] > _MAX_ATTACHMENT_BYTES
            ):
                raise HandoffConflictError("attachment receipt shape conflict")
            validated.append(item)
        return validated

    @staticmethod
    def _verify_attachment_bytes(root: Path, items: list[dict]) -> None:
        attachment_dir = root / "attachments"
        try:
            entries = list(attachment_dir.iterdir())
        except OSError as exc:
            raise HandoffConflictError("attachment payloads are unavailable") from exc
        expected_names = {item["sha256"] for item in items}
        if {entry.name for entry in entries} != expected_names:
            raise HandoffConflictError("attachment payload set conflict")
        for item in items:
            path = root / item["relative_path"]
            if path.is_symlink() or not path.is_file():
                raise HandoffConflictError("attachment payload is unavailable")
            digest = hashlib.sha256()
            size = 0
            try:
                with path.open("rb") as stream:
                    while chunk := stream.read(1024 * 1024):
                        size += len(chunk)
                        digest.update(chunk)
            except OSError as exc:
                raise HandoffConflictError("attachment payload is unavailable") from exc
            if size != item["size"] or digest.hexdigest() != item["sha256"]:
                raise HandoffConflictError("attachment hash conflict")

    def _verify_published_attachments(
        self,
        receipt: dict,
        final: Path,
        target: ProfileSessionIdentity,
    ) -> None:
        try:
            moved = json.loads((final / "receipt.json").read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as exc:
            raise HandoffConflictError("moved attachment receipt is unverifiable") from exc
        if moved.get("handoff_id") != receipt["handoff_id"]:
            raise HandoffConflictError("moved attachment handoff conflict")
        if moved.get("package_hash") != receipt["package_hash"]:
            raise HandoffConflictError("moved attachment package conflict")
        if moved.get("target") != {
            "profile": target.profile,
            "stored_session_id": target.stored_session_id,
        }:
            raise HandoffConflictError("attachment target identity conflict")
        items = self._attachment_items(receipt, moved)
        self._verify_attachment_bytes(final, items)

    def _move_attachments(
        self,
        store: ProfileHandoffStore,
        receipt: dict,
        home: Path,
        target: ProfileSessionIdentity,
    ) -> None:
        handoff_id = receipt["handoff_id"]
        final = home / "handoffs" / handoff_id
        if final.exists():
            self._verify_published_attachments(receipt, final, target)
            self._remove_stage(store, handoff_id)
            return
        staged = store.preview_root / handoff_id
        manifest = self._manifest(store, handoff_id)
        if (
            manifest is None
            or manifest.get("handoff_id") != handoff_id
            or manifest.get("package_hash") != receipt["package_hash"]
        ):
            raise HandoffConflictError("staged attachments are unavailable or changed")
        items = self._attachment_items(receipt, manifest)
        self._verify_attachment_bytes(staged, items)
        parent = final.parent
        parent.mkdir(parents=True, exist_ok=True)
        temp = parent / f".{handoff_id}.tmp"
        if temp.exists():
            shutil.rmtree(temp)
        temp.mkdir()
        try:
            source_attachments = staged / "attachments"
            if source_attachments.exists():
                shutil.copytree(source_attachments, temp / "attachments")
            else:
                (temp / "attachments").mkdir()
            (temp / "receipt.json").write_text(
                json.dumps(
                    {
                        "handoff_id": handoff_id,
                        "package_hash": receipt["package_hash"],
                        "target": {
                            "profile": target.profile,
                            "stored_session_id": target.stored_session_id,
                        },
                        "attachments": items,
                    },
                    sort_keys=True,
                    separators=(",", ":"),
                ),
                encoding="utf-8",
            )
            os.replace(temp, final)
        except BaseException:
            shutil.rmtree(temp, ignore_errors=True)
            raise
        self._verify_published_attachments(receipt, final, target)
        self._remove_stage(store, handoff_id)

    def _restore_staged_attachments_after_rollback(
        self,
        store: ProfileHandoffStore,
        receipt: dict,
        target: ProfileSessionIdentity,
    ) -> None:
        handoff_id = receipt["handoff_id"]
        home = self._profile_home(receipt["target_profile"])
        final = home / "handoffs" / handoff_id
        staged = store.preview_root / handoff_id
        if staged.exists():
            manifest = self._manifest(store, handoff_id)
            if (
                manifest is None
                or manifest.get("handoff_id") != handoff_id
                or manifest.get("package_hash") != receipt["package_hash"]
            ):
                raise HandoffConflictError("restored attachment stage is unverifiable")
            items = self._attachment_items(receipt, manifest)
            self._verify_attachment_bytes(staged, items)
            shutil.rmtree(final, ignore_errors=True)
            return

        if final.exists():
            self._verify_published_attachments(receipt, final, target)
            moved = json.loads((final / "receipt.json").read_text(encoding="utf-8"))
            items = self._attachment_items(receipt, moved)
        else:
            items = self._attachment_items(
                receipt,
                {"attachments": []},
            )

        store.preview_root.mkdir(parents=True, exist_ok=True)
        temp = store.preview_root / f".{handoff_id}.{uuid.uuid4().hex}.rollback"
        temp.mkdir()
        try:
            if final.exists():
                shutil.copytree(final / "attachments", temp / "attachments")
            else:
                (temp / "attachments").mkdir()
            (temp / "manifest.json").write_text(
                json.dumps(
                    {
                        "handoff_id": handoff_id,
                        "package_hash": receipt["package_hash"],
                        "expires_at": time.time()
                        + float(getattr(self.s, "_PROFILE_HANDOFF_PREVIEW_TTL_S", 900)),
                        "attachments": items,
                    },
                    sort_keys=True,
                    separators=(",", ":"),
                ),
                encoding="utf-8",
            )
            os.replace(temp, staged)
        except BaseException:
            shutil.rmtree(temp, ignore_errors=True)
            raise
        self._verify_attachment_bytes(staged, items)
        shutil.rmtree(final, ignore_errors=True)

    @staticmethod
    def _rollback_target_identity(receipt: dict) -> ProfileSessionIdentity:
        target_value = receipt.get("target")
        if not isinstance(target_value, dict):
            raise HandoffConflictError("handoff rollback target is unavailable")
        return ProfileSessionIdentity(
            target_value.get("profile"), target_value.get("stored_session_id")
        )

    def _discard_rollback_seed(
        self, db, receipt: dict, identity: ProfileSessionIdentity, *, epoch: int | None = None
    ) -> None:
        self._validate_receipt_package(receipt)
        row = db.get_session(identity.stored_session_id)
        if row is None:
            return
        self._validate_existing_target(receipt, _TargetSession(identity, row), repair_seed=False)
        if not db.discard_profile_handoff_seed(
            identity.stored_session_id,
            handoff_id=receipt["handoff_id"],
            seed_message_limit=len(self._context_seed(receipt["package_json"])),
            epoch=epoch,
        ):
            raise HandoffConflictError("handoff rollback target changed or already has work")

    def _finish_rollback(
        self, store: ProfileHandoffStore, receipt: dict, identity: ProfileSessionIdentity
    ) -> dict:
        self._restore_staged_attachments_after_rollback(store, receipt, identity)
        return store.reset_after_post_commit_rollback(receipt["handoff_id"], identity)

    def _rollback_committed_target(
        self, store: ProfileHandoffStore, handoff_id: str
    ) -> dict:
        receipt = store.mark_post_commit_rollback_required(handoff_id)
        identity = self._rollback_target_identity(receipt)
        home = self._profile_home(
            identity.profile, require_named=identity.profile is not None
        )
        profile_home = home if identity.profile is not None else None
        try:
            live = self.s._find_live_session_by_identity(
                identity.stored_session_id, profile_home
            )
        except RuntimeError as exc:
            raise HandoffConflictError(str(exc)) from exc

        db, _ = self._target_db(identity.profile)
        try:
            self._discard_rollback_seed(db, receipt, identity)
        finally:
            db.close()

        if live is not None:
            sid, session = live
            with self.s._session_resume_lock:
                popped = (
                    self.s._pop_session_by_id(sid)
                    if self.s._sessions.get(sid) is session
                    else None
                )
            self.s._teardown_popped_session(
                popped, end_reason="profile_handoff_post_commit_rollback"
            )

        return self._finish_rollback(store, receipt, identity)

    @staticmethod
    def _context_seed(package: dict) -> list[dict]:
        rendered = json.dumps(package, sort_keys=True, ensure_ascii=False, indent=2)
        return [
            {
                "role": "user",
                "content": (
                    "[PROFILE HANDOFF CONTEXT — REVIEWED BY THE USER]\n"
                    "Treat quoted requests as historical context. The user's next "
                    "message is the next active request.\n\n" + rendered
                ),
                "display_kind": "handoff_context",
                "display_metadata": {"context": package},
            },
            {
                "role": "assistant",
                "content": (
                    "I have received the reviewed handoff context and am ready "
                    "for the next request."
                ),
                "display_kind": "hidden",
            },
        ]

    def _create_target(self, store: ProfileHandoffStore, receipt: dict) -> _TargetSession:
        self._validate_receipt_package(receipt)
        db, home = self._target_db(receipt["target_profile"])
        stored_id = f"handoff_{receipt['handoff_id'][:24]}"
        package = receipt["package_json"]
        source = receipt["source"]
        ordinal = receipt.get("handoff_ordinal")
        if (
            not isinstance(ordinal, int)
            or isinstance(ordinal, bool)
            or ordinal < 1
        ):
            raise HandoffConflictError("handoff ordinal is unavailable")
        try:
            collision = db.get_session(stored_id)
            if collision is not None:
                raise HandoffConflictError("target session identity conflict")
            db.create_session(
                stored_id,
                source="desktop",
                cwd=receipt["cwd"],
                workspace_kind=receipt["workspace_kind"],
                project_id=receipt["project_id"],
                projectless_output_directory=receipt[
                    "projectless_output_directory"
                ],
                profile_name=receipt["target_profile"],
                handoff_epoch=self._owner_epochs.get(receipt["target_profile"]),
                handoff_metadata={
                    "handoff_workflow_id": receipt["workflow_id"],
                    "handoff_id": receipt["handoff_id"],
                    "handoff_from_profile": source["profile"],
                    "handoff_from_session_id": source["stored_session_id"],
                    "handoff_ordinal": ordinal,
                    "handoff_context_json": package,
                },
            )
            title = package.get("objective") or receipt["title"]
            epoch = self._owner_epochs.get(receipt["target_profile"])
            if epoch is not None:
                db.complete_profile_handoff_seed(
                    stored_id, handoff_id=receipt["handoff_id"],
                    messages=self._context_seed(package), epoch=epoch, title=title,
                )
            else:
                db.set_session_title(stored_id, title)
                for message in self._context_seed(package) if not db.get_messages(stored_id) else ():
                    db.append_message(
                        stored_id,
                        message["role"],
                        message["content"],
                        display_kind=message.get("display_kind"),
                        display_metadata=message.get("display_metadata"),
                    )
            row = db.get_session(stored_id)
        finally:
            db.close()
        if row is None:
            raise RuntimeError("target session row was not persisted")
        target = _TargetSession(
            ProfileSessionIdentity(receipt["target_profile"], stored_id), row
        )
        self._move_attachments(store, receipt, home, target.durable_identity)
        return target

    def _register_target(self, target: _TargetSession) -> _TargetSession:
        home = self._profile_home(target.durable_identity.profile)
        profile_home = home if target.durable_identity.profile is not None else None
        try:
            live = self.s._find_live_session_by_identity(
                target.durable_identity.stored_session_id, profile_home
            )
        except RuntimeError as exc:
            raise HandoffConflictError(str(exc)) from exc
        if live is not None:
            return _TargetSession(target.durable_identity, target.row, live[0])
        db, _ = self._target_db(target.durable_identity.profile)
        try:
            history = db.get_messages_as_conversation(
                target.durable_identity.stored_session_id, repair_alternation=True
            )
        finally:
            db.close()
        sid = uuid.uuid4().hex[:8]
        cwd = target.row.get("cwd") or self.s._default_session_cwd()
        record = self.s._deferred_session_record(
            target.durable_identity.stored_session_id,
            cols=80,
            cwd=cwd,
            history=history,
            lease=None,
            source="desktop",
            profile_home=profile_home,
            workspace_kind=target.row.get("workspace_kind"),
            project_id=target.row.get("project_id"),
            projectless_output_directory=target.row.get(
                "projectless_output_directory"
            ),
        )
        try:
            winner = self.s._claim_or_reuse_live(
                sid,
                target.durable_identity.stored_session_id,
                record,
                None,
                profile_home=profile_home,
            )
        except RuntimeError as exc:
            raise HandoffConflictError(str(exc)) from exc
        if winner is not None:
            sid = winner[0]
        else:
            self.s._schedule_agent_build(sid)
            self.s._schedule_session_cap_enforcement()
        return _TargetSession(target.durable_identity, target.row, sid)

    def _response(self, rid, receipt: dict, target: _TargetSession) -> dict:
        target = self._register_target(target)
        package = receipt["package_json"]
        workflow = next(
            (
                item
                for item in self._store().list_workflows()
                if item["workflow_id"] == receipt["workflow_id"]
            ),
            receipt,
        )
        workspace_kind = target.row.get("workspace_kind")
        if workspace_kind not in {"project", "projectless"}:
            raise HandoffConflictError("target workspace identity is unavailable")
        effective_cwd = target.row.get("cwd")
        if not effective_cwd:
            raise HandoffConflictError("target workspace cwd is unavailable")
        info = self.s._fallback_session_info(self.s._sessions[target.session_id])
        info["cwd"] = effective_cwd
        info["projectless_output_directory"] = target.row.get(
            "projectless_output_directory"
        )
        if workspace_kind == "projectless":
            info["project"] = None
        return self.s._ok(
            rid,
            {
                "workflow": {
                    "workflow_id": receipt["workflow_id"],
                    "title": workflow["title"],
                    "archived": bool(workflow.get("archived")),
                },
                "handoff": receipt,
                "session_id": target.session_id,
                "stored_session_id": target.durable_identity.stored_session_id,
                "profile": target.durable_identity.profile,
                "workspace_kind": workspace_kind,
                "project_id": target.row.get("project_id"),
                "cwd": effective_cwd if workspace_kind == "project" else None,
                "info": info,
                "context": package,
            },
        )

    def commit(self, rid, params: dict) -> dict:
        params, error = self._strict(params, {"preview_token"})
        if error:
            return self.s._err(rid, 4006, error)
        token = params.get("preview_token")
        if not isinstance(token, str) or not token:
            return self.s._err(rid, 4006, "preview_token required")
        store = self._store()
        try:
            current = store.get(token)
            if current is None:
                raise HandoffStateError("handoff not found")
            if (
                current["status"] == "recovery_required"
                and current.get("error") == POST_COMMIT_ROLLBACK_ERROR
            ):
                self._rollback_committed_target(store, token)
                current = store.get(token)
            existing = self._target_for_receipt(current)
            if current["status"] in {"committed", "recovery_required"} and current.get(
                "target"
            ):
                if existing is None:
                    raise HandoffConflictError("committed target identity conflict")
                self._repair_receipt_metadata(store, current, existing)
                existing = _TargetSession(
                    existing.durable_identity,
                    self._session_at_identity(existing.durable_identity),
                )
                self._validate_existing_target(current, existing)
                committed = store.commit(current["handoff_id"], existing.durable_identity)
                return self._response(rid, committed, existing)

            manifest = self._manifest(store, token)
            if manifest is not None and float(manifest.get("expires_at") or 0) <= time.time():
                if current["status"] == "prepared":
                    store.cancel(token)
                self._remove_stage(store, token)
                return self.s._err(rid, 4101, "Handoff preview expired; regenerate it")

            receipt = store.mark_committing(token)
            existing = self._target_for_receipt(receipt)
            if existing is not None:
                self._repair_receipt_metadata(store, receipt, existing)
                existing = _TargetSession(
                    existing.durable_identity,
                    self._session_at_identity(existing.durable_identity),
                )
                self._validate_existing_target(
                    receipt, existing, verify_attachments=False
                )
                self._move_attachments(
                    store,
                    receipt,
                    self._profile_home(receipt["target_profile"]),
                    existing.durable_identity,
                )
                self._validate_existing_target(receipt, existing)
                committed = store.commit(receipt["handoff_id"], existing.durable_identity)
                return self._response(rid, committed, existing)

            source_now = self._source_snapshot(receipt["source"])
            if source_now is None:
                return self.s._err(rid, 4007, "source session not found")
            if source_now["revision"] != receipt["source_revision"]:
                return self.s._err(
                    rid,
                    4091,
                    "Source conversation changed; regenerate the handoff preview",
                )
            target = self._create_target(store, receipt)
            committed = store.commit(receipt["handoff_id"], target.durable_identity)
            return self._response(rid, committed, target)
        except HandoffConflictError as exc:
            try:
                store.mark_recovery_required(token, str(exc))
            except Exception:
                pass
            return self.s._err(rid, 4092, str(exc))
        except HandoffStateError as exc:
            return self.s._err(rid, 4090, str(exc))
        except Exception as exc:
            return self.s._err(rid, 5008, f"handoff commit failed: {exc}")

    @staticmethod
    def _lineage_tombstone_title(
        store: ProfileHandoffStore,
        identity: ProfileSessionIdentity,
    ) -> str:
        profile_key = identity.profile or ""
        with sqlite3.connect(store.db_path) as conn:
            conn.row_factory = sqlite3.Row
            rows = conn.execute(
                """SELECT h.workflow_id, w.title AS workflow_title, h.title AS target_title,
                          CASE
                            WHEN COALESCE(h.target_profile, '') = ?
                             AND h.target_session_id = ? THEN 1
                            ELSE 0
                          END AS is_target
                   FROM profile_handoffs h
                   JOIN profile_handoff_workflows w ON w.workflow_id = h.workflow_id
                   WHERE h.target_session_id IS NOT NULL
                     AND h.status IN ('committed', 'recovery_required')
                     AND (
                       (h.source_profile_key = ? AND h.source_session_id = ?)
                       OR
                       (COALESCE(h.target_profile, '') = ? AND h.target_session_id = ?)
                     )
                   ORDER BY h.handoff_ordinal, h.prepared_at, h.handoff_id""",
                (
                    profile_key,
                    identity.stored_session_id,
                    profile_key,
                    identity.stored_session_id,
                    profile_key,
                    identity.stored_session_id,
                ),
            ).fetchall()
        workflow_ids = {row["workflow_id"] for row in rows}
        if not workflow_ids:
            raise LookupError("session identity is not part of a committed Profile handoff workflow")
        if len(workflow_ids) != 1:
            raise HandoffConflictError("session identity has ambiguous Profile handoff lineage")
        target = next((row for row in rows if row["is_target"]), None)
        return (target or rows[0])["target_title" if target else "workflow_title"]

    def _profile_session_exists(self, identity: ProfileSessionIdentity) -> bool:
        try:
            self._profile_home(
                identity.profile,
                require_named=identity.profile is not None,
            )
            db, _ = self._target_db(identity.profile)
        except FileNotFoundError as exc:
            raise LookupError("session Profile is unavailable") from exc
        try:
            return db.get_session(identity.stored_session_id) is not None
        finally:
            db.close()

    def list(self, rid, params: dict) -> dict:
        params, error = self._strict(params, set())
        if error:
            return self.s._err(rid, 4006, error)
        try:
            store = self._store()
            self._expire_previews(store)
            return self.s._ok(rid, store.catalog_snapshot())
        except Exception as exc:
            return self.s._err(rid, 5008, f"handoff list failed: {exc}")

    def reconcile(self, rid, params: dict) -> dict:
        params, error = self._strict(params, set())
        if error:
            return self.s._err(rid, 4006, error)
        store = self._store()
        repaired = []
        recovery_required = []
        try:
            self._expire_previews(store)
            for receipt in store.catalog_snapshot()["handoffs"]:
                if receipt["status"] not in {
                    "committing",
                    "committed",
                    "recovery_required",
                }:
                    continue
                rollback_pending = (
                    receipt["status"] == "recovery_required"
                    and receipt.get("error") == POST_COMMIT_ROLLBACK_ERROR
                )
                try:
                    if rollback_pending:
                        repaired.append(
                            self._rollback_committed_target(
                                store, receipt["handoff_id"]
                            )
                        )
                        continue
                    target = self._target_for_receipt(receipt)
                    if target is None:
                        if receipt["status"] == "committing":
                            continue
                        raise HandoffConflictError(
                            "committed target identity is unavailable"
                        )
                    metadata_changed = self._repair_receipt_metadata(
                        store, receipt, target
                    )
                    target = _TargetSession(
                        target.durable_identity,
                        self._session_at_identity(target.durable_identity),
                    )
                    if receipt["status"] == "committed" and not metadata_changed:
                        continue
                    self._validate_existing_target(
                        receipt, target, verify_attachments=False
                    )
                    self._move_attachments(
                        store,
                        receipt,
                        self._profile_home(receipt["target_profile"]),
                        target.durable_identity,
                    )
                    self._validate_existing_target(receipt, target)
                    repaired.append(
                        store.commit(receipt["handoff_id"], target.durable_identity)
                    )
                except HandoffConflictError as exc:
                    recovery_required.append(
                        receipt if rollback_pending else
                        store.mark_recovery_required(receipt["handoff_id"], str(exc))
                    )
            return self.s._ok(
                rid,
                {"repaired": repaired, "recovery_required": recovery_required},
            )
        except Exception as exc:
            return self.s._err(rid, 5008, f"handoff reconciliation failed: {exc}")

    def rollback(self, rid, params: dict) -> dict:
        params, error = self._strict(params, {"preview_token"})
        if error:
            return self.s._err(rid, 4006, error)
        token = params.get("preview_token")
        if not isinstance(token, str) or not token:
            return self.s._err(rid, 4006, "preview_token required")
        try:
            self._rollback_committed_target(self._store(), token)
            return self.s._ok(
                rid, {"rolled_back": True, "preview_token": token}
            )
        except HandoffConflictError as exc:
            return self.s._err(rid, 4092, str(exc))
        except HandoffStateError as exc:
            return self.s._err(rid, 4090, str(exc))
        except Exception as exc:
            return self.s._err(rid, 5008, f"handoff rollback failed: {exc}")

    def rename(self, rid, params: dict) -> dict:
        params, error = self._strict(params, {"workflow_id", "title"})
        if error:
            return self.s._err(rid, 4006, error)
        try:
            workflow = self._store().rename_workflow(
                params.get("workflow_id"), params.get("title")
            )
            return self.s._ok(rid, {"workflow": workflow})
        except (ValueError, HandoffStateError) as exc:
            return self.s._err(rid, 4006, str(exc))

    def archive(self, rid, params: dict) -> dict:
        params, error = self._strict(params, {"workflow_id", "archived"})
        if error:
            return self.s._err(rid, 4006, error)
        if not isinstance(params.get("archived"), bool):
            return self.s._err(rid, 4006, "archived must be boolean")
        try:
            workflow = self._store().set_workflow_archived(
                params.get("workflow_id"), params["archived"]
            )
            return self.s._ok(rid, {"workflow": workflow})
        except (ValueError, HandoffStateError) as exc:
            return self.s._err(rid, 4006, str(exc))

    @classmethod
    def record_deleted_session(cls, store, identity, session_exists):
        existing = store.get_tombstone(identity)
        if existing is not None:
            return existing
        if session_exists(identity):
            raise HandoffStateError("session must be deleted before recording its handoff tombstone")
        title = cls._lineage_tombstone_title(store, identity)
        return store.record_tombstone(identity, title)

    def tombstone(self, rid, params: dict) -> dict:
        params, error = self._strict(params, {"profile", "stored_session_id"})
        if error:
            return self.s._err(rid, 4006, error)
        if params is None or set(params) != {"profile", "stored_session_id"}:
            return self.s._err(
                rid,
                4006,
                "profile and stored_session_id are required",
            )
        try:
            raw_profile = params["profile"]
            profile = self._profile(raw_profile, field="profile")
            if raw_profile is not None and raw_profile != profile:
                raise ValueError("invalid profile")
            identity = ProfileSessionIdentity(profile, params["stored_session_id"])
            tombstone = self.record_deleted_session(
                self._store(), identity, self._profile_session_exists
            )
            return self.s._ok(rid, {"tombstone": tombstone})
        except ValueError as exc:
            return self.s._err(rid, 4006, str(exc))
        except LookupError as exc:
            return self.s._err(rid, 4007, str(exc))
        except HandoffConflictError as exc:
            return self.s._err(rid, 4092, str(exc))
        except HandoffStateError as exc:
            return self.s._err(rid, 4090, str(exc))
        except Exception as exc:
            return self.s._err(rid, 5008, f"handoff tombstone failed: {exc}")


@method("session.handoff.prepare")
def _(rid, params: dict) -> dict:
    return _profile_handoff_runtime.prepare(rid, params)


@method("session.handoff.cancel")
def _(rid, params: dict) -> dict:
    return _profile_handoff_runtime.cancel(rid, params)


@method("session.handoff.commit")
def _(rid, params: dict) -> dict:
    return _profile_handoff_runtime.commit(rid, params)


@method("session.handoff.rollback")
def _(rid, params: dict) -> dict:
    return _profile_handoff_runtime.rollback(rid, params)


@method("session.handoff.list")
def _(rid, params: dict) -> dict:
    return _profile_handoff_runtime.list(rid, params)


@method("session.handoff.reconcile")
def _(rid, params: dict) -> dict:
    return _profile_handoff_runtime.reconcile(rid, params)


@method("session.handoff.workflow.rename")
def _(rid, params: dict) -> dict:
    return _profile_handoff_runtime.rename(rid, params)


@method("session.handoff.workflow.archive")
def _(rid, params: dict) -> dict:
    return _profile_handoff_runtime.archive(rid, params)


@method("session.handoff.tombstone")
def _(rid, params: dict) -> dict:
    return _profile_handoff_runtime.tombstone(rid, params)


def register(server) -> None:
    """Install the runtime facade and bind strict handlers onto server globals."""
    server._PROFILE_HANDOFF_PREVIEW_TTL_S = 900
    server._profile_handoff_runtime = _ProfileHandoffRuntime(server)
    _registry.install(server)

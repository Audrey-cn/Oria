"""NewCC authority extensions, bound onto the upstream server namespace."""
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


_MANAGED_WORKTREE_AUTH_ENV = "ORIA_CORE_DESKTOP_WORKTREE_SECRET"


_cfg_mtime: float | None = None


def _cancel_gateway_auth_attempts() -> None:
    try:
        from oria_core_cli.provider_auth_lifecycle import cancel_owner_auth_attempts

        cancel_owner_auth_attempts(owner_id="gateway")
    except Exception:
        pass


def _db_for_profile(
    profile: str | None = None, *, authority: "_ProfileAuthority | None" = None
):
    """Return SessionDB for ``params.profile`` when it differs from launch.

    App-global remote mode passes ``profile`` on session.* RPCs so history/list/
    create operate on that profile's ``state.db``. Launch/own profile → shared
    ``_get_db()`` handle (left open). Non-launch profile → a dedicated handle
    the caller should ``close()`` (see :func:`_profile_db` contextmanager).

    Returns (db, owns_handle). ``db`` is None when unavailable.
    """
    authority = authority or _resolve_profile_authority(profile)
    profile_home = authority.home
    if profile_home is None:
        return _get_db(), False
    try:
        from oria_core_state import SessionDB

        return SessionDB(db_path=Path(profile_home) / "state.db"), True
    except Exception as exc:
        logger.warning(
            "TUI profile session store unavailable for %s: %s",
            authority.name,
            exc,
        )
        return None, False


@contextlib.contextmanager
def _profile_db(params: dict | None = None, *, writer: bool = False):
    """Validate NewCC authority and retain upstream read-only/registry handle policy."""
    with _newcc_upstream_profile_db(params, writer=writer) as db:
        with _profile_authority_scope(params):
            yield db


class _ProfileAuthority:
    def __init__(self, name, home, explicit):
        self.name = name
        self.home = home
        self.explicit = explicit


_profile_authorities = contextvars.ContextVar("profile_authorities", default={})


_PROFILE_NOT_FOUND_RESOURCE_METHODS = frozenset(
    {
        "cron.manage",
        "mcp.catalog",
        "mcp.servers.add",
        "mcp.servers.list",
        "mcp.servers.oauth.poll",
        "mcp.servers.oauth.start",
        "mcp.servers.remove",
        "mcp.servers.set_api_key",
        "mcp.servers.test",
        "plugins.manage",
        "skills.manage",
    }
)


def _resolve_profile_authority(profile: Any) -> _ProfileAuthority:
    """Resolve an omitted, launch, or named Profile without silent fallback."""
    raw = str(profile or "").strip()
    if not raw:
        return _ProfileAuthority(None, None, False)

    from oria_core_cli import profiles as profiles_mod

    canonical = profiles_mod.normalize_profile_name(raw)
    profiles_mod.validate_profile_name(canonical)

    # Keep the established hook as the first path: it is the process-aware
    # resolver used by app-global mode and an intentional test seam. A concrete
    # home proves this is a known non-launch Profile.
    try:
        hinted_home = _profile_home(canonical)
    except ProfileUnavailableError:
        hinted_home = None
    if hinted_home is not None:
        return _ProfileAuthority(canonical, Path(hinted_home), True)

    try:
        launch_name = profiles_mod.normalize_profile_name(_current_profile_name())
    except Exception:
        launch_name = "default"
    if canonical == launch_name:
        return _ProfileAuthority(canonical, None, True)

    if not profiles_mod.profile_exists(canonical):
        raise ValueError(f"Profile '{canonical}' does not exist")
    home = Path(profiles_mod.get_profile_dir(canonical))
    try:
        is_launch = home.resolve() == Path(_oria_core_home).resolve()
    except Exception:
        is_launch = os.path.abspath(str(home)) == os.path.abspath(str(_oria_core_home))
    return _ProfileAuthority(canonical, None if is_launch else home, True)


@contextlib.contextmanager
def _profile_authority_scope(params: dict | None):
    """Resolve one request's Profile authority and retain its tri-state result."""
    if not isinstance(params, dict):
        yield _resolve_profile_authority(None)
        return
    key = id(params)
    authorities = _profile_authorities.get()
    if authority := authorities.get(key):
        yield authority
        return
    authority = _resolve_profile_authority(params.get("profile"))
    token = _profile_authorities.set({**authorities, key: authority})
    try:
        yield authority
    finally:
        _profile_authorities.reset(token)


def _profile_projects_db_path(profile_home: Path | str | None) -> Path:
    """Return an explicit projects.db path; never consult ambient ORIA_CORE_HOME."""
    return (
        Path(profile_home) / "projects.db"
        if profile_home
        else Path(_oria_core_home) / "projects.db"
    )


_managed_worktree_authorization_lock = threading.Lock()


_consumed_managed_worktree_nonces: dict[str, int] = {}


def _request_requires_explicit_workspace_identity(params: dict) -> bool:
    """Use authenticated transport context, never the caller's source label."""
    transport = current_transport()
    if transport is not None and transport is not _stdio_transport:
        return True
    return any(
        key in params
        for key in (
            "workspace_kind",
            "project_id",
            "managed_worktree_authorization",
            "trusted_managed_worktree",
        )
    )


def _consume_managed_worktree_authorization(
    raw: Any,
    *,
    profile: str | None,
    project_id: str,
    cwd: Path,
    git_common_dir: Path,
) -> None:
    """Verify and consume one main-process HMAC authorization."""
    expected_keys = {
        "version",
        "nonce",
        "expiresAt",
        "profile",
        "projectId",
        "cwd",
        "gitCommonDir",
        "signature",
    }
    if not isinstance(raw, dict) or set(raw) != expected_keys:
        raise ValueError("managed worktree authorization is required")
    if raw.get("version") != 1 or isinstance(raw.get("version"), bool):
        raise ValueError("managed worktree authorization is invalid")
    nonce = raw.get("nonce")
    expires_at = raw.get("expiresAt")
    signature = raw.get("signature")
    if (
        not isinstance(nonce, str)
        or not 8 <= len(nonce) <= 128
        or not isinstance(expires_at, int)
        or isinstance(expires_at, bool)
        or not isinstance(signature, str)
    ):
        raise ValueError("managed worktree authorization is invalid")
    if raw.get("profile") is not None and (
        not isinstance(raw.get("profile"), str) or not raw["profile"]
    ):
        raise ValueError("managed worktree authorization is invalid")
    for key in ("projectId", "cwd", "gitCommonDir"):
        if not isinstance(raw.get(key), str) or not raw[key]:
            raise ValueError("managed worktree authorization is invalid")

    now_ms = int(time.time() * 1000)
    if expires_at < now_ms or expires_at > now_ms + 60_000:
        raise ValueError("managed worktree authorization expired")
    secret = _managed_worktree_secret or ""
    if not secret:
        raise ValueError("managed worktree authorization is unavailable")
    payload = {
        "version": 1,
        "nonce": nonce,
        "expiresAt": expires_at,
        "profile": raw["profile"],
        "projectId": raw["projectId"],
        "cwd": raw["cwd"],
        "gitCommonDir": raw["gitCommonDir"],
    }
    canonical = json.dumps(
        payload, ensure_ascii=False, separators=(",", ":")
    ).encode("utf-8")
    expected_signature = base64.urlsafe_b64encode(
        hmac.new(secret.encode("utf-8"), canonical, hashlib.sha256).digest()
    ).rstrip(b"=").decode("ascii")
    if not hmac.compare_digest(signature, expected_signature):
        raise ValueError("managed worktree authorization is invalid")
    if (
        raw["profile"] != profile
        or raw["projectId"] != project_id
        or raw["cwd"] != str(cwd)
        or raw["gitCommonDir"] != str(git_common_dir)
    ):
        raise ValueError("managed worktree authorization scope mismatch")

    with _managed_worktree_authorization_lock:
        for consumed_nonce, expiry in list(_consumed_managed_worktree_nonces.items()):
            if expiry < now_ms:
                _consumed_managed_worktree_nonces.pop(consumed_nonce, None)
        if nonce in _consumed_managed_worktree_nonces:
            raise ValueError("managed worktree authorization was already used")
        _consumed_managed_worktree_nonces[nonce] = expires_at


def _desktop_workspace_identity(
    params: dict,
    *,
    session_key: str,
    profile_home: Path | None,
    profile_name: str | None,
) -> dict:
    """Resolve the Desktop-only workspace contract without trusting its root."""
    from oria_core_session_workspace import (
        PROJECT,
        PROJECTLESS,
        create_managed_projectless_workspace,
    )

    kind = params.get("workspace_kind")
    if kind not in {PROJECT, PROJECTLESS}:
        raise ValueError("desktop workspace_kind must be project or projectless")

    raw_cwd = params.get("cwd")
    raw_project_id = params.get("project_id")
    if kind == PROJECTLESS:
        if raw_cwd not in (None, "") or raw_project_id not in (None, ""):
            raise ValueError("desktop projectless workspace cannot provide cwd or project_id")
        managed = create_managed_projectless_workspace(session_key)
        return {
            "workspace_kind": PROJECTLESS,
            "project_id": None,
            "cwd": str(managed.work),
            "projectless_output_directory": str(managed.outputs),
        }

    if not isinstance(raw_cwd, str) or not raw_cwd.strip():
        raise ValueError("desktop project workspace requires cwd")
    if not isinstance(raw_project_id, str) or not raw_project_id.strip():
        raise ValueError("desktop project workspace requires project_id")
    cwd = os.path.abspath(os.path.expanduser(raw_cwd))
    if not os.path.isdir(cwd):
        raise ValueError("desktop project cwd must be an existing directory")

    from oria_core_cli import projects_db as pdb

    db_path = _profile_projects_db_path(profile_home)
    with pdb.connect_closing(db_path) as conn:
        project = pdb.get_project(conn, raw_project_id.strip())
        owner = pdb.project_for_path(conn, cwd)
    if project is None:
        raise ValueError("desktop project_id is not registered in this profile")
    if owner is None or owner.id != project.id:
        try:
            canonical_cwd = Path(cwd).resolve(strict=True)
            worktree_common = Path(subprocess.check_output(
                ["git", "-C", cwd, "rev-parse", "--path-format=absolute", "--git-common-dir"],
                text=True,
                stderr=subprocess.DEVNULL,
            ).strip()).resolve(strict=True)
            project_common = Path(subprocess.check_output(
                ["git", "-C", project.primary_path, "rev-parse", "--path-format=absolute", "--git-common-dir"],
                text=True,
                stderr=subprocess.DEVNULL,
            ).strip()).resolve(strict=True)
        except Exception as exc:
            raise ValueError("managed worktree is not bound to its project") from exc
        if worktree_common != project_common:
            raise ValueError("managed worktree is not bound to its project")
        _consume_managed_worktree_authorization(
            params.get("managed_worktree_authorization"),
            profile=profile_name,
            project_id=project.id,
            cwd=canonical_cwd,
            git_common_dir=worktree_common,
        )
    return {
        "workspace_kind": PROJECT,
        "project_id": project.id,
        "cwd": cwd,
        "projectless_output_directory": None,
    }


def _profile_secret_scope_is_authoritative(home: Path | str) -> bool:
    """Return whether ``home`` is a non-launch Profile in this process."""
    candidate = Path(home).expanduser().resolve(strict=False)
    launch = Path(_oria_core_home).expanduser().resolve(strict=False)
    return candidate != launch


def _emit_approval_resolved(sid: str, data: dict | None) -> None:
    """Emit one allow-listed terminal approval record to the TUI client."""
    payload = dict(data or {})
    if "command" in payload:
        from gateway.run import _redact_approval_command

        payload["command"] = _redact_approval_command(payload.get("command"))
    _emit("approval.resolved", sid, payload)


def _register_approval_notifiers(sid: str, session_key: str) -> None:
    """Register paired pending and terminal approval event callbacks."""
    from tools.approval import (
        register_gateway_notify,
        register_gateway_resolution_notify,
    )

    register_gateway_notify(
        session_key,
        lambda data: _emit_approval_request(sid, data),
    )
    register_gateway_resolution_notify(
        session_key,
        lambda data: _emit_approval_resolved(sid, data),
    )


def _unregister_approval_notifiers(session_key: str) -> None:
    """Unregister paired approval callbacks and release pending waiters."""
    from tools.approval import (
        unregister_gateway_notify,
        unregister_gateway_resolution_notify,
    )

    unregister_gateway_notify(session_key)
    unregister_gateway_resolution_notify(session_key)


_git_common_repo_root_for_cwd = git_probe.common_repo_root
_git_repo_root_for_cwd = git_probe.repo_root

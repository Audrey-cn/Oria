"""Profile-local stdio credentials. Neither config expansion nor the process env sees their values."""

from __future__ import annotations

import logging
import re
import secrets
from contextlib import ExitStack
from pathlib import Path

from agent.vault_store import VaultStore
from oria_core_constants import get_oria_core_home

_LOG = logging.getLogger(__name__)
_PREFIX = "oria-mcp-env:"
_REFERENCE = re.compile(r"oria-mcp-env:([0-9a-f]{32}):[A-Za-z_][A-Za-z0-9_]*")
_UNAVAILABLE = "Local MCP credentials are unavailable. Check the profile and reconnect this server."


def _references(handle: str, env: dict) -> dict[str, str]:
    return {key: f"{_PREFIX}{handle}:{key}" for key in env}


def new_stdio_references(env: dict[str, str]) -> dict[str, str]:
    """Validate before storage and allocate one indivisible set of child-only env values."""
    from oria_core_cli.config import validate_env_var_name_for_write

    for key, value in env.items():
        validate_env_var_name_for_write(key)
        if "\n" in key or "\0" in value:
            raise ValueError("Invalid stdio environment entry")
    return _references(secrets.token_hex(16), env)


def _handle(config: dict) -> str | None:
    env = config.get("env") or {}
    for value in env.values():
        if isinstance(value, str) and value.startswith(_PREFIX):
            match = _REFERENCE.fullmatch(value)
            if not match or _references(match[1], env) != env:
                raise ValueError(_UNAVAILABLE)
            return match[1]
    return None


def _target(name: str, config: dict) -> dict:
    return {"name": name, "command": config["command"], "args": config.get("args") or [], "cwd": config.get("cwd")}


class _StdioVault(VaultStore):
    """Reuse the encrypted vault format and locking in a namespace inaccessible to browser autofill."""

    def __init__(self):
        from agent.secret_scope import current_secret_scope_home

        home = get_oria_core_home()
        owner = current_secret_scope_home()
        if owner and Path(owner).resolve() != home.resolve():
            raise ValueError(_UNAVAILABLE)
        super().__init__(home / "vault" / "mcp-stdio")
        # A linked store could expose another profile's key or overwrite its ciphertext.
        dirs = (home, self._base.parent, self._base)
        if home.parent.name == "profiles":
            dirs += (home.parent,)
        files = (self._vault_path, self._key_path, self._keyref_path, self._base / ".vault.lock")
        if (not home.is_dir() or any(p.is_symlink() for p in dirs)
                or any(p.is_symlink() or (p.exists() and p.stat().st_nlink != 1) for p in files)
                or (self._vault_path.exists() and not self._vault_path.stat().st_size)):
            raise ValueError(_UNAVAILABLE)

    def add(self, handle: str, target: dict, env: dict) -> None:
        with self._locked():
            items = self._read_all()
            if any(item["id"] == handle for item in items):
                raise ValueError(_UNAVAILABLE)
            items.append({"id": handle, "secret": {"target": target, "env": env}})
            self._write_all(items)


def _rollback(store: _StdioVault, handle: str, name: str) -> None:
    # A late save failure (for example, after atomic replacement) can mean the config committed.
    # Never drop a referenced credential or guess when the file cannot be read.
    from oria_core_cli.config import read_user_config_raw

    try:
        current = (read_user_config_raw().get("mcp_servers") or {}).get(name, {})
        if _handle(current) != handle:
            store.remove_item(handle)
    except Exception:
        _LOG.warning("Could not verify rollback of local MCP credentials.")


def stage_stdio_credentials(rollback: ExitStack, name: str, config: dict, env: dict[str, str]) -> None:
    """Persist before publishing config. The caller disarms the rollback after a successful save."""
    if not env:
        return
    from oria_core_cli.config import is_managed

    handle = _handle(config)
    if not handle or config["env"] != _references(handle, env) or is_managed():
        raise ValueError(_UNAVAILABLE)
    store = _StdioVault()
    store.add(handle, _target(name, config), env)
    rollback.callback(_rollback, store, handle, name)


def retire_stdio_credentials(name: str, config: dict) -> None:
    """Called only after a successful removal. Never follow an unrelated server's reference."""
    from oria_core_cli.config import read_user_config_raw

    try:
        handle = _handle(config)
        # Managed settings can refuse the config write without raising. Retain any live handle.
        if handle and name not in (read_user_config_raw().get("mcp_servers") or {}):
            store = _StdioVault()
            if store.resolve_secret(handle)["target"]["name"] == name:
                store.remove_item(handle)
    except Exception:
        _LOG.warning("Could not retire local MCP credentials after removal.")


def stdio_launch_config(name: str, config: dict) -> dict:
    """Resolve only at the common probe/spawn/connection-identity boundary, after interpolation."""
    handle = _handle(config)
    if not handle:
        return config
    from agent.redact import register_vault_redaction_value
    from tools.mcp_tool_config import _interpolate_env_vars

    try:
        record = _StdioVault().resolve_secret(handle)
        # Config expands the launch fields, never the name (a YAML map key).
        target = record["target"]
        expected = {k: v if k == "name" else _interpolate_env_vars(v) for k, v in target.items()}
        if expected != _target(name, config) or _references(handle, record["env"]) != config["env"]:
            raise ValueError(_UNAVAILABLE)
    except Exception:
        raise ValueError(_UNAVAILABLE) from None
    for value in record["env"].values():
        # Custom stdio flags such as DEBUG=1 must not redact every "1" in the profile.
        if len(value) >= 6:
            register_vault_redaction_value(value)
    # Treat even ${...} in a submitted password as literal data. Never pass it back to interpolation.
    return {**config, "env": record["env"]}

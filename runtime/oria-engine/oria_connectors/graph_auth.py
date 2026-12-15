"""Profile-bound Graph grants for the two bundled read-only adapters.

Only a random, target-bound connection reference goes through the stdio
launcher. Tokens live alongside it in the encrypted record, never in its
forwarded env map. Removal therefore retires the grant with the connection.
"""
from __future__ import annotations

import asyncio
import hashlib
import os
import re
import secrets
import time
from urllib.parse import unquote

SCOPES = {"microsoft-365": ("Mail.ReadBasic", "Calendars.ReadBasic"), "onedrive": ("Files.Read",)}
SESSION = "ORIA_GRAPH_CONNECTION"
AUTHORITY = "https://login.microsoftonline.com/common/oauth2/v2.0"
COMMAND = "${oria.bundledPython}"
UNAVAILABLE = "Microsoft authorization unavailable. Check the profile and sign in again."


def args(name):
    return ["-I", "-B", "${oria.connectorRoot}/server.py", name]


def manages(name, cfg):
    """Only the exact bundled, unexpanded config is eligible for browser authentication."""
    if name not in SCOPES or not isinstance(cfg, dict) or cfg.get("browser_sign_in") != "microsoft":
        return False
    from oria_core_cli.mcp_stdio_credentials import _handle

    try:
        return (cfg.keys() <= {"command", "args", "env", "browser_sign_in", "browser_client_id", "enabled", "tools"}
                and cfg.get("command") == COMMAND and cfg.get("args") == args(name)
                and isinstance(cfg.get("env"), dict) and set(cfg["env"]) == {SESSION}
                and bool(_handle(cfg)))
    except ValueError:
        return False


def _home_digest():
    from oria_core_constants import oria_core_home_key

    return hashlib.sha256(os.fsencode(oria_core_home_key())).hexdigest()


def new_session(handle, client):
    return ".".join((handle, client, _home_digest(), secrets.token_hex(32)))


def _active_handle(name, session):
    from oria_core_cli.config import read_user_config_raw
    from oria_core_cli.mcp_stdio_credentials import _handle
    from tools.mcp_tool_common import mcp_server_enabled

    cfg = (read_user_config_raw().get("mcp_servers") or {}).get(name)
    handle, _, owner, _ = session.split(".")
    if (owner != _home_digest() or not manages(name, cfg) or _handle(cfg) != handle
            or not mcp_server_enabled(cfg)):
        raise ValueError(UNAVAILABLE)
    return handle


def _validate_record(name, session, record):
    target = {"name": name, "command": COMMAND, "args": args(name), "cwd": None}
    if record.get("target") != target or record.get("env") != {SESSION: session}:
        raise ValueError(UNAVAILABLE)
    return record.get("graph_grant")


def read_grant(name, session):
    from oria_core_cli.mcp_stdio_credentials import _StdioVault

    handle = _active_handle(name, session)
    return _validate_record(name, session, _StdioVault().resolve_secret(handle))


def commit_grant(name, session, previous, updated):
    """Compare-and-swap across processes. A late refresh cannot undo a re-login or removal."""
    from oria_core_cli.mcp_stdio_credentials import _StdioVault

    handle = _active_handle(name, session)
    store = _StdioVault()
    with store._locked():
        items = store._read_all()
        for item in items:
            if item["id"] == handle:
                record = item["secret"]
                current = _validate_record(name, session, record)
                if current != previous:
                    if not current or not previous or current.get("login") != previous.get("login"):
                        raise ValueError(UNAVAILABLE)
                    return current
                record["graph_grant"] = updated
                store._write_all(items)
                return updated
    raise ValueError(UNAVAILABLE)


def requested_scope(name):
    return " ".join(["offline_access", *("https://graph.microsoft.com/" + s for s in SCOPES[name])])


def _parse_grant(name, data, previous=None):
    # The same Entra application may have prior consent for both connectors.
    # Never accept broader privileges (e.g. Mail.Read, Files.ReadWrite), or
    # treat a permission for a different resource as a Graph permission.
    granted = {s.lower().removeprefix("https://graph.microsoft.com/")
               for s in unquote(data["scope"]).split()}
    allowed = {s.lower() for values in SCOPES.values() for s in values}
    if not ({s.lower() for s in SCOPES[name]} <= granted <= allowed | {"offline_access", "openid", "profile", "email"}):
        raise ValueError(UNAVAILABLE)
    access = data["access_token"]
    refresh = data.get("refresh_token", previous)
    ttl = data["expires_in"]
    if (data["token_type"].lower() != "bearer" or type(ttl) is not int or not 0 < ttl <= 86400
            or not all(isinstance(t, str) and re.fullmatch(r"[!-~]{1,65536}", t) for t in (access, refresh))):
        raise ValueError(UNAVAILABLE)
    return {"access": access, "refresh": refresh, "expires": time.time() + ttl,
            "login": secrets.token_hex(16)}


async def exchange(name, client, **form):
    from .transport import json_request

    data = await json_request(
        AUTHORITY + "/token", method="POST",
        body={"client_id": client, "scope": requested_scope(name), **form},
    )
    return _parse_grant(name, data, form.get("refresh_token"))


async def access_token(name, session, *, rejected=None):
    """Read on every call so long-running MCPs see rotation and removal immediately."""
    from mcp.server.mcpserver.exceptions import ToolError

    try:
        grant = await asyncio.to_thread(read_grant, name, session)
        if not grant:
            raise ValueError(UNAVAILABLE)
        if grant["expires"] <= time.time() + 90 or grant["access"] == rejected:
            client = session.split(".")[1]
            fresh = await exchange(name, client, grant_type="refresh_token", refresh_token=grant["refresh"])
            fresh["login"] = grant["login"]
            grant = await asyncio.to_thread(commit_grant, name, session, grant, fresh)
        return grant["access"]
    except Exception:
        raise ToolError(UNAVAILABLE) from None

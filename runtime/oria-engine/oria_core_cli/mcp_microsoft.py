"""Native Microsoft Graph sign-in for Oria's fixed, bundled stdio services."""
from __future__ import annotations

import asyncio
import base64
import hashlib
import os
import re
import secrets
from contextlib import ExitStack
from pathlib import Path
from urllib.parse import urlencode

from oria_connectors import graph_auth as graph

_CLIENT = "ORIA_MICROSOFT_DESKTOP_CLIENT_ID"
_PORT = 27892
REDIRECT = f"http://127.0.0.1:{_PORT}/callback"
_KEYS = {"microsoft-365": "M365_GRAPH_ACCESS_TOKEN", "onedrive": "ONEDRIVE_GRAPH_ACCESS_TOKEN"}


def client_id():
    """A public deployment setting. Never accept a value supplied via the profile or POST."""
    # DESKTOP_OAUTH_CLIENT_KEYS excludes this key from profile and dotenv writes.
    raw = os.environ.get(_CLIENT, "")
    if not re.fullmatch(r"[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}", raw, re.IGNORECASE | re.ASCII):
        return None
    if not int(raw.replace("-", ""), 16):
        return None
    return raw.lower()


def sign_in_unavailable(cfg):
    """Only a UI hint. Never open the vault when listing connections.

    Pre-metadata installs can still try the original deployment. The vault
    session remains authoritative for every launch and sign-in.
    """
    deployed = client_id()
    return not deployed or cfg.get("browser_client_id", deployed) != deployed


def available(entry):
    key = _KEYS.get(entry.name)
    if not key or not client_id():
        return False
    manifest = Path(__file__).resolve().parents[1] / "optional-mcps" / entry.name / "manifest.yaml"
    t = entry.transport
    return (entry.manifest_path.resolve() == manifest and entry.install is None
            and t.type == "stdio" and t.command == graph.COMMAND and t.args == graph.args(entry.name)
            and t.url is None and t.env == {key: "${" + key + "}"}
            and entry.auth.type == "api_key" and [s.name for s in entry.auth.env] == [key])


def install(entry, profile):
    """Reserve an empty vault record without disturbing any saved manual credentials."""
    from fastapi import HTTPException
    from oria_core_cli import mcp_config
    from oria_core_cli.mcp_stdio_credentials import _handle, new_stdio_references, stage_stdio_credentials
    from oria_core_cli.web_routers._common import config_write_scope
    from oria_core_constants import get_oria_core_home
    from oria_core_provider_reference import provider_reference_fence
    from tui_gateway.mcp_rpc_helpers import server_configs_with_sources

    name = entry.name
    with config_write_scope(profile), provider_reference_fence(get_oria_core_home()), ExitStack() as rollback:
        servers, _ = server_configs_with_sources(mcp_config._get_mcp_servers())
        if name in servers:
            raise HTTPException(409, "Server already installed. Remove it before changing sign-in methods.")
        client = client_id()
        if not client or not available(entry):
            raise HTTPException(400, "Microsoft browser sign-in is unavailable.")
        cfg = {"command": graph.COMMAND, "args": graph.args(name), "enabled": True, "browser_client_id": client,
               "browser_sign_in": "microsoft", "env": new_stdio_references({graph.SESSION: ""})}
        session = graph.new_session(_handle(cfg), client)
        stage_stdio_credentials(rollback, name, cfg, {graph.SESSION: session})
        if not mcp_config._save_mcp_server(name, cfg) or mcp_config._get_mcp_servers().get(name) != cfg:
            raise ValueError(graph.UNAVAILABLE)
        rollback.pop_all()


def connection(name, cfg):
    from oria_core_cli.mcp_stdio_credentials import stdio_launch_config
    from tools.mcp_tool_config import _interpolate_env_vars

    if not graph.manages(name, cfg):
        raise ValueError(graph.UNAVAILABLE)
    session = stdio_launch_config(name, _interpolate_env_vars(cfg))["env"][graph.SESSION]
    if session.split(".")[1] != client_id():
        raise ValueError(graph.UNAVAILABLE)
    return session


async def _authorize(flow, client):
    from aiohttp import web

    async def receive(request):
        headers = {"Cache-Control": "no-store", "Referrer-Policy": "no-referrer"}
        q = request.query
        try:
            if (request.host != f"127.0.0.1:{_PORT}" or bool(q.get("code")) == bool(q.get("error"))
                    or any(len(q.getall(k, [])) > 1 for k in ("state", "code", "error"))):
                raise ValueError
            flow.deliver_callback(code=q.get("code"), state=q.get("state"),
                                  error="Microsoft sign-in declined" if q.get("error") else None)
        except (TypeError, ValueError):
            return web.Response(status=400, text="Invalid or expired callback.", headers=headers)
        return web.Response(text="Return to Oria to check Microsoft sign-in.", headers=headers)

    app = web.Application()
    app.router.add_get("/callback", receive, allow_head=False)
    runner = web.AppRunner(app, access_log=None, shutdown_timeout=1)
    verifier = secrets.token_urlsafe(64)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    state = secrets.token_urlsafe(32)
    params = {"response_type": "code", "response_mode": "query", "prompt": "select_account",
              "client_id": client, "redirect_uri": REDIRECT, "scope": graph.requested_scope(flow.server_name),
              "code_challenge_method": "S256", "code_challenge": challenge, "state": state}
    await runner.setup()
    try:
        await web.TCPSite(runner, "127.0.0.1", _PORT).start()
        await flow.publish_authorization_url(graph.AUTHORITY + "/authorize?" + urlencode(params))
        code, _, _ = await flow.wait_for_callback()
    finally:
        await runner.cleanup()
    if flow.cancelled:
        raise ValueError(graph.UNAVAILABLE)
    return await graph.exchange(flow.server_name, client, grant_type="authorization_code",
                                code=code, code_verifier=verifier, redirect_uri=REDIRECT)


def authorize(flow, cfg):
    """The dashboard worker has already pinned the originating home and secret scope."""
    from oria_core_cli.mcp_config import _get_mcp_servers, _probe_single_server
    from oria_core_constants import get_oria_core_home
    from oria_core_provider_reference import provider_reference_fence
    from tools.mcp_tool_common import mcp_server_enabled

    try:
        name = flow.server_name
        session = connection(name, cfg)
        previous = graph.read_grant(name, session)
        grant = asyncio.run(_authorize(flow, session.split(".")[1]))
        if flow.cancelled:
            return
        tools = _probe_single_server(name, cfg)
        if not tools:
            raise ValueError(graph.UNAVAILABLE)
        # Publish only after the bundled process initializes. Cancellation and
        # installation removal must not race the transition to approved.
        with provider_reference_fence(get_oria_core_home()), flow._lock:
            if flow.status != "authorization_required" or flow.cancelled:
                return
            if _get_mcp_servers().get(name) != cfg or not mcp_server_enabled(cfg):
                raise ValueError(graph.UNAVAILABLE)
            if graph.commit_grant(name, session, previous, grant) is not grant:
                raise ValueError(graph.UNAVAILABLE)
            flow.tools = [{"name": t, "description": d} for t, d in tools]
            flow.status = "approved"
    except OSError:
        flow.mark_error("Microsoft sign-in unavailable. Check the local callback port and profile storage.")
    except Exception:
        # Neither provider response bodies, codes nor vault exceptions belong in the dashboard.
        flow.mark_error(graph.UNAVAILABLE)

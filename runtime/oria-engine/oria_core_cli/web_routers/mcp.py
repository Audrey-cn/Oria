"""MCP dashboard routes.

The OAuth flow registry (``_mcp_oauth_flows``) and the worker/helpers stay in
web_server — reached via the late-binding seam so tests that mutate
``web_server._mcp_oauth_flows`` or monkeypatch its helpers keep working.
"""

import asyncio
import hashlib
from contextlib import ExitStack, contextmanager
import re
import secrets
import threading
import time
from typing import Any, Dict, Optional

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import HTMLResponse

from oria_connectors import graph_auth
from oria_core_cli import mcp_microsoft
from oria_core_cli.web_deps import late
from oria_core_cli.web_server_mcp import _mcp_oauth_flows, _mcp_server_summary, _normalize_mcp_server_create
from oria_core_cli.web_models import MCPCatalogInstall, MCPEnabledToggle, MCPServerCreate, MCPServersReplace
from oria_core_cli.web_routers._common import (
    _profile_cli_args, _profile_scope, _spawn_oria_core_action, config_write_scope, http_failure,
    log as _log, scoped_to_thread,
)

router = APIRouter()

_config_profile_scope = late("_config_profile_scope", "oria_core_cli.web_server_profiles")
_require_token = late("_require_token")
_run_dashboard_mcp_oauth = late("_run_dashboard_mcp_oauth", "oria_core_cli.web_server_mcp")
load_config = late("load_config", "oria_core_cli.config")
save_config = late("save_config", "oria_core_cli.config")
save_env_value = late("save_env_value", "oria_core_cli.config")

_mcp_oauth_flows_lock = threading.Lock()
_MCP_DASHBOARD_OAUTH_TTL = 15 * 60
_MAX_PENDING_MCP_OAUTH_FLOWS = 8


@contextmanager
def _profile_secret_scope(profile: Optional[str]):
    """Home + secret scope for a probe-class request (#109901). ``_config_profile_scope`` now binds
    the secret scope itself; this stays the probe/OAuth callers' name. Home-only, NOT
    ``_profile_scope``: the body can block for seconds and the latter holds the process-global
    skills lock."""
    with _config_profile_scope(profile):
        yield


def _secret_scoped(profile: Optional[str], fn):
    def _run():
        with _profile_secret_scope(profile):
            return fn()
    return _run


def _gc_mcp_oauth_flows() -> None:
    cutoff = time.time() - _MCP_DASHBOARD_OAUTH_TTL
    with _mcp_oauth_flows_lock:
        stale = [fid for fid, flow in _mcp_oauth_flows.items() if getattr(flow, "created_at", 0) < cutoff]
        for flow_id in stale:
            _mcp_oauth_flows.pop(flow_id, None)


def _mcp_oauth_callback_url(request: Request, server_name: str) -> str:
    """Externally reachable callback URL for a dashboard flow."""
    from urllib.parse import quote, urlparse, urlunparse

    from oria_core_cli.dashboard_auth.prefix import prefix_from_request, resolve_public_url

    suffix = f"/api/mcp/oauth/callback/{quote(server_name, safe='')}"
    public_url = resolve_public_url(request.app.state)
    if public_url:
        return f"{public_url}{suffix}"
    base = urlparse(str(request.base_url))
    prefix = prefix_from_request(request)
    return urlunparse(base._replace(path=f"{prefix}{suffix}", params="", query="", fragment=""))


def _mcp_install_action_name(name: str) -> str:
    """Unique per-entry mcp-install action name (+ registered log file), so a
    re-click or a second catalog install doesn't overwrite the first's tracked
    process/log while its git clone is still running."""
    from oria_core_cli.web_server_gateway import _ACTION_LOG_FILES
    slug = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")[:48] or "server"
    digest = hashlib.sha1(name.encode()).hexdigest()[:8]
    action = f"mcp-install-{slug}-{digest}"
    _ACTION_LOG_FILES.setdefault(action, f"action-{action}.log")
    return action


@router.get("/api/mcp/servers")
async def list_mcp_servers(profile: Optional[str] = None):
    from oria_core_cli.mcp_config import _get_mcp_servers

    def _read():
        config_servers = _get_mcp_servers()
        from tui_gateway.mcp_rpc_helpers import server_configs_with_sources

        return server_configs_with_sources(config_servers)

    servers, plugins = await asyncio.to_thread(_secret_scoped(profile, _read))
    return {"servers": [
        _mcp_server_summary(name, cfg, plugins[name]) for name, cfg in sorted(servers.items())
    ]}


@router.post("/api/mcp/servers")
async def add_mcp_server(body: MCPServerCreate, profile: Optional[str] = None):
    from oria_core_cli.mcp_catalog import record_mcp_install
    from oria_core_cli.mcp_config import _get_mcp_servers, _save_bearer_auth_token, _save_mcp_server
    from oria_core_cli.mcp_stdio_credentials import stage_stdio_credentials
    from oria_core_constants import get_oria_core_home
    from oria_core_provider_reference import provider_reference_fence

    if (body.env or body.bearer_token is not None) and profile and body.profile and body.profile != profile:
        raise HTTPException(status_code=400, detail="Conflicting MCP credential profiles")
    try:
        name, server_config, bearer_token = _normalize_mcp_server_create(body)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    def _save() -> bool:
        # _save_mcp_server does its own load→mutate→save; the duplicate-name
        # check sits under the same lock span so a concurrent add can't slip
        # between check and save.
        with config_write_scope(body.profile or profile), provider_reference_fence(get_oria_core_home()):
            config_servers = _get_mcp_servers()
            from tui_gateway.mcp_rpc_helpers import server_configs_with_sources

            servers, plugins = server_configs_with_sources(config_servers)
            if plugin := plugins.get(name):
                raise HTTPException(
                    status_code=409, detail=f"Server '{name}' is provided by plugin '{plugin}' and cannot be modified",
                )
            if name in servers:
                raise HTTPException(status_code=409, detail=f"Server '{name}' already exists")
            with ExitStack() as rollback:
                if bearer_token is not None:
                    server_config["headers"] = _save_bearer_auth_token(name, bearer_token, rollback=rollback)
                stage_stdio_credentials(rollback, name, server_config, body.env)
                saved = _save_mcp_server(name, server_config)
                if saved:
                    rollback.pop_all()
                return saved

    def _run():
        saved = _save()
        # Outside the config mutation lock: a cold first metric call costs imports + catalog loads.
        with _profile_scope(body.profile or profile):
            record_mcp_install("url" if server_config.get("url") else "local", None,
                               "success" if saved else "failed", failure_class=None if saved else "config_rejected")
        if not saved:
            raise HTTPException(
                status_code=400, detail=f"Server '{name}' rejected: suspicious command/args configuration",
            )

    try:
        await asyncio.to_thread(_run)
    except HTTPException:
        raise
    except Exception as exc:
        if bearer_token is not None:
            _log.error("POST /api/mcp/servers failed to save bearer credentials (%s)", type(exc).__name__)
            raise HTTPException(status_code=400, detail="Could not save MCP credentials or configuration.") from None
        if body.env:
            _log.error("POST /api/mcp/servers failed to save a local MCP server (%s)", type(exc).__name__)
            raise HTTPException(status_code=400, detail="Could not save local MCP credentials or configuration.") from None
        _log.exception("POST /api/mcp/servers failed")
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return _mcp_server_summary(name, server_config)


@router.put("/api/mcp/servers")
async def replace_mcp_servers(body: MCPServersReplace, profile: Optional[str] = None):
    """Replace the entire ``mcp_servers`` map (the mcp.json editor's save) —
    the deep-merging ``/api/config`` can never delete a key or drop an
    ``enabled: false``, so removals wouldn't persist through it."""
    from oria_core_cli.mcp_config import _replace_mcp_servers

    def _run():
        with config_write_scope(body.profile or profile):
            from tui_gateway.mcp_rpc_helpers import server_configs_with_sources

            _servers, plugins = server_configs_with_sources({})
            for name in body.servers:
                if plugin := plugins.get(name):
                    return False, [f"Server '{name}' is provided by plugin '{plugin}' and cannot be modified"]
            return _replace_mcp_servers(body.servers)

    ok, issues = await asyncio.to_thread(_run)
    if not ok:
        raise HTTPException(status_code=400, detail="; ".join(issues))
    return {"ok": True}


@router.delete("/api/mcp/servers/{name}")
async def remove_mcp_server(name: str, profile: Optional[str] = None):
    from oria_core_cli.mcp_config import _get_mcp_servers, _remove_mcp_server

    def _run():
        with config_write_scope(profile):
            config_servers = _get_mcp_servers()
            from tui_gateway.mcp_rpc_helpers import server_configs_with_sources

            _servers, plugins = server_configs_with_sources(config_servers)
            if plugin := plugins.get(name):
                raise HTTPException(
                    status_code=409, detail=f"Server '{name}' is provided by plugin '{plugin}' and cannot be modified",
                )
            return _remove_mcp_server(name)

    if not await asyncio.to_thread(_run):
        raise HTTPException(status_code=404, detail=f"Server '{name}' not found")
    return {"ok": True}


@router.post("/api/mcp/servers/{name}/test")
async def test_mcp_server(name: str, profile: Optional[str] = None):
    """Connect to the server, list its tools, disconnect."""
    from oria_core_cli.mcp_config import _get_mcp_servers, _oauth_tokens_present, _probe_single_server

    def _read():
        config_servers = _get_mcp_servers()
        from tui_gateway.mcp_rpc_helpers import server_configs_with_sources

        return server_configs_with_sources(config_servers)[0]

    servers = await asyncio.to_thread(_secret_scoped(profile, _read))
    if name not in servers:
        raise HTTPException(status_code=404, detail=f"Server '{name}' not found")

    details: dict[str, Any] = {}
    # An `auth: oauth` server that serves tools/list anonymously would probe OK
    # with no token — a false green. Require a token on disk, matching /auth.
    needs_oauth_token = servers[name].get("auth") == "oauth"

    def _probe():
        if graph_auth.manages(name, servers[name]):
            session = mcp_microsoft.connection(name, servers[name])
            asyncio.run(graph_auth.access_token(name, session))
        tools = _probe_single_server(name, servers[name], details=details)
        return tools, (_oauth_tokens_present(name) if needs_oauth_token else True)

    try:  # probe blocks on a dedicated MCP event loop — keep it off the FastAPI loop
        tools, token_present = await asyncio.to_thread(_secret_scoped(profile, _probe))
    except Exception as exc:
        from oria_core_cli.mcp_config import redact_mcp_probe_text

        return {"ok": False, "error": redact_mcp_probe_text(exc), "tools": []}
    if not token_present:
        return {"ok": False, "error": "OAuth authentication required — no token found.", "tools": []}
    # Optional per-tool schema size (chars) for the desktop's cost overlay;
    # failed probes simply omit it.
    schema_chars = details.get("schema_chars") or {}
    return {
        "ok": True,
        "tools": [
            {
                "name": t,
                "description": d,
                **({"schema_chars": schema_chars[t]} if isinstance(schema_chars.get(t), int) else {}),
            }
            for t, d in tools
        ],
        "prompts": details.get("prompts", 0),
        "resources": details.get("resources", 0),
    }


@router.post("/api/mcp/servers/{name}/auth")
async def auth_mcp_server(name: str, request: Request, profile: Optional[str] = None):
    """Start MCP OAuth and hand the authorization URL to the dashboard browser."""
    from oria_core_cli.mcp_config import _get_mcp_servers
    from oria_core_constants import get_oria_core_home
    from tools.mcp_dashboard_oauth import DashboardOAuthFlow, exception_message

    _require_token(request)
    _gc_mcp_oauth_flows()

    def _home() -> str:
        return str(get_oria_core_home().expanduser().resolve(strict=False))

    process_home = _home()

    def _read():
        with _profile_secret_scope(profile):
            config_servers = _get_mcp_servers()
            from tui_gateway.mcp_rpc_helpers import server_configs_with_sources

            servers, plugins = server_configs_with_sources(config_servers)
            return servers, plugins, _home()

    servers, plugins, flow_home = await asyncio.to_thread(_read)
    if name not in servers:
        raise HTTPException(status_code=404, detail=f"Server '{name}' not found")
    if plugin := plugins.get(name):
        raise HTTPException(status_code=409, detail=f"Server '{name}' is provided by plugin '{plugin}' and cannot be modified")
    cfg = dict(servers[name])
    from oria_core_cli.mcp_catalog import social_login_unavailable
    if social_login_unavailable(name, cfg):
        raise HTTPException(status_code=400, detail="The original desktop sign-in app is unavailable")
    graph = graph_auth.manages(name, cfg)
    if cfg.get("browser_sign_in") == "microsoft" and (not graph or not mcp_microsoft.client_id()):
        raise HTTPException(status_code=400, detail=graph_auth.UNAVAILABLE)
    if not graph and not cfg.get("url"):
        raise HTTPException(status_code=400, detail="stdio servers authenticate via env keys, not OAuth")
    if cfg.get("headers") and cfg.get("auth") != "oauth":
        raise HTTPException(status_code=400, detail="This server uses header/API-key auth, not OAuth")
    if not graph:
        cfg["auth"] = "oauth"

    flow_id = secrets.token_urlsafe(24)
    flow = DashboardOAuthFlow(
        flow_id=flow_id,
        server_name=name,
        profile=profile,
        oria_core_home=flow_home,
        redirect_uri=(mcp_microsoft.REDIRECT if graph else
                      (cfg.get("oauth") or {}).get("redirect_uri") or _mcp_oauth_callback_url(request, name)),
        reconnect_live=flow_home == process_home,
    )
    with _mcp_oauth_flows_lock:
        live = [f for f in _mcp_oauth_flows.values() if not f.worker_done]
        if len(live) >= _MAX_PENDING_MCP_OAUTH_FLOWS:
            raise HTTPException(status_code=429, detail="Too many MCP OAuth flows are already in progress")
        if any(f.server_name == name and f.oria_core_home == flow_home for f in live):
            raise HTTPException(status_code=409, detail=f"MCP OAuth for '{name}' is already in progress")
        _mcp_oauth_flows[flow_id] = flow
    threading.Thread(target=_run_dashboard_mcp_oauth, args=(flow, cfg), daemon=True, name=f"mcp-oauth-{name}").start()
    try:
        await flow.wait_for_authorization_url(timeout=30)
    except TimeoutError as exc:
        # The caller will retire this flow. A delayed discovery response must
        # not reopen it and monopolize the callback while the user retries.
        flow.mark_error(exception_message(exc), cancelled=True)
    except Exception as exc:
        flow.mark_error(exception_message(exc))
    return flow.snapshot()


async def _profile_flow(flow_id: str, profile: Optional[str]):
    from oria_core_constants import get_oria_core_home

    flow = _mcp_oauth_flows.get(flow_id)
    if flow is not None:
        home = await asyncio.to_thread(_secret_scoped(profile, lambda: str(get_oria_core_home().resolve())))
        if home != flow.oria_core_home:
            raise HTTPException(status_code=404, detail="OAuth flow not found or expired")
    return flow


@router.get("/api/mcp/oauth/flows/{flow_id}")
async def mcp_oauth_flow_status(flow_id: str, request: Request, profile: Optional[str] = None):
    _require_token(request)
    _gc_mcp_oauth_flows()
    flow = await _profile_flow(flow_id, profile)
    if flow is None:
        raise HTTPException(status_code=404, detail="OAuth flow not found or expired")
    snapshot = flow.snapshot()
    snapshot["tools"] = flow.tools
    return snapshot


@router.delete("/api/mcp/oauth/flows/{flow_id}")
async def cancel_mcp_oauth_flow(flow_id: str, request: Request, profile: Optional[str] = None):
    """Cancel an in-flight flow. mark_error unblocks the worker so it frees the
    per-server "already in progress" slot — otherwise a renderer that stops
    polling leaves the flow squatting until the 300s callback timeout and every
    retry 409s. Idempotent: a settled flow is left as-is."""
    _require_token(request)
    flow = await _profile_flow(flow_id, profile)
    if flow is None:  # expired/GC'd is the goal state of a cancel — not an error
        return {"ok": True, "status": "expired"}
    flow.mark_error("Cancelled by user", cancelled=True)
    return {"ok": True, "status": flow.snapshot()["status"]}


@router.get("/api/mcp/oauth/callback/{server_name:path}")
async def mcp_oauth_callback(
    server_name: str,
    code: Optional[str] = None,
    state: Optional[str] = None,
    error: Optional[str] = None,
    iss: Optional[str] = None,
):
    _gc_mcp_oauth_flows()
    with _mcp_oauth_flows_lock:
        candidates = [
            flow for flow in _mcp_oauth_flows.values()
            if flow.server_name == server_name and flow.status == "authorization_required"
            and flow.redirect_uri != mcp_microsoft.REDIRECT
        ]
    flow = next(
        (c for c in candidates
         if c.expected_state is not None and state is not None and secrets.compare_digest(c.expected_state, state)),
        None,
    )
    if flow is None:
        return HTMLResponse("<h1>OAuth flow expired</h1><p>Return to Hermes and try again.</p>", status_code=404)
    try:
        flow.deliver_callback(code=code, state=state, error=error, iss=iss)
    except ValueError as exc:
        return HTMLResponse(
            "<h1>OAuth callback rejected</h1><p>The callback was invalid or already used.</p>",
            status_code=409 if "already received" in str(exc) else 400,
        )
    if error:
        return HTMLResponse("<h1>Authorization failed</h1><p>Return to Hermes for details.</p>", status_code=400)
    return HTMLResponse("<h1>Authorization received</h1><p>You can close this tab and return to Hermes.</p>")


@router.put("/api/mcp/servers/{name}/enabled")
async def set_mcp_server_enabled(name: str, body: MCPEnabledToggle, profile: Optional[str] = None):
    """Toggle ``enabled`` (takes effect on next session/gateway); disabled
    servers stay in config so they can be re-enabled without re-entry."""
    from oria_core_cli.mcp_config import _retire_http_oauth
    from oria_core_constants import get_oria_core_home
    from oria_core_provider_reference import provider_reference_fence

    def _run():
        with config_write_scope(body.profile or profile), provider_reference_fence(get_oria_core_home()):
            cfg = load_config()
            from tui_gateway.mcp_rpc_helpers import server_configs_with_sources

            _servers, plugins = server_configs_with_sources(cfg.get("mcp_servers") or {})
            if plugin := plugins.get(name):
                raise HTTPException(
                    status_code=409, detail=f"Server '{name}' is provided by plugin '{plugin}' and cannot be modified",
                )
            servers = cfg.get("mcp_servers")
            if not isinstance(servers, dict) or name not in servers:
                raise HTTPException(status_code=404, detail=f"Server '{name}' not found")
            if not isinstance(servers[name], dict):
                raise HTTPException(status_code=400, detail="Malformed server config")
            previous = servers[name]
            servers[name] = {**previous, "enabled": bool(body.enabled)}
            save_config(cfg)
            _retire_http_oauth(name, previous, servers[name])
        return {"ok": True, "name": name, "enabled": bool(body.enabled)}

    return await asyncio.to_thread(_run)


def _catalog_entry_json(entry: Any, installed: bool, enabled: bool) -> dict[str, Any]:
    from oria_core_cli.mcp_catalog import desktop_http_login

    login = desktop_http_login(entry) if not installed else None
    auth = entry.auth
    transport = entry.transport
    install = entry.install
    return {
        "name": entry.name,
        "description": entry.description,
        "connector_slug": entry.connector_slug,
        "source": entry.source,
        "transport": transport.type,
        "auth_type": getattr(auth, "type", "none"),
        **({"browser_sign_in": login.get("browser_sign_in", "google")} if login else {}),
        **({"browser_sign_in": "microsoft"} if not installed and mcp_microsoft.available(entry) else {}),
        # Env vars the user must supply (names + prompts only, never values).
        "required_env": [
            {"name": e.name, "prompt": e.prompt, "required": e.required}
            for e in getattr(auth, "env", []) or []
        ],
        # Transport details surfaced on purpose: the trust model asks users to
        # inspect command/args/url + bootstrap before installing.
        "command": transport.command,
        "args": list(transport.args or []),
        "url": transport.url,
        # Git bootstrap (present only for entries that clone + build).
        "install_url": install.url if install else None,
        "install_ref": install.ref if install else None,
        "bootstrap": list(install.bootstrap) if install else [],
        "default_enabled": list(entry.tools.default_enabled) if entry.tools.default_enabled is not None else None,
        "post_install": entry.post_install or "",
        # Composer-suggestion triggers (desktop brand pills), only when the
        # manifest declares a `suggest` block.
        "suggest": {
            "keywords": list(entry.suggest.keywords), "hosts": list(entry.suggest.hosts),
            "applications": list(getattr(entry.suggest, "applications", [])),
            "examples": list(getattr(entry.suggest, "examples", [])),
            "requires_app": getattr(entry.suggest, "requires_app", False),
        } if entry.suggest else None,
        "needs_install": install is not None,
        "installed": installed,
        "enabled": enabled,
    }


@router.get("/api/mcp/catalog")
async def list_mcp_catalog(profile: Optional[str] = None):
    """Browse the Nous-approved MCP catalog (optional-mcps/ manifests), each
    entry annotated with installed/enabled state for ``profile``."""
    with http_failure("mcp_catalog import failed", 500, "Catalog unavailable"):
        from oria_core_cli import mcp_catalog

    entries = []
    try:
        def _read():
            with _profile_scope(profile):
                catalog = list(mcp_catalog.list_catalog())
                state = {e.name: (mcp_catalog.is_installed(e.name), mcp_catalog.is_enabled(e.name)) for e in catalog}
            return catalog, state

        catalog_entries, installed_state = await asyncio.to_thread(_read)
        for entry in catalog_entries:
            installed, enabled = installed_state.get(entry.name, (False, False))
            entries.append(_catalog_entry_json(entry, installed, enabled))
    except HTTPException:  # unknown/invalid profile → 404, not a silently-empty catalog
        raise
    except Exception:
        _log.exception("list_mcp_catalog failed")
        # A successful empty catalog can incorrectly select a same-named local
        # template instead of the intended OAuth service.
        raise HTTPException(status_code=503, detail="Catalog unavailable") from None

    diagnostics = []
    try:
        diagnostics = [{"name": n, "kind": k, "message": m} for (n, k, m) in mcp_catalog.catalog_diagnostics()]
    except Exception:
        pass
    return {"entries": entries, "diagnostics": diagnostics}


@router.post("/api/mcp/catalog/install")
async def install_mcp_catalog_entry(body: MCPCatalogInstall, profile: Optional[str] = None):
    """Install a catalog MCP into config.yaml (declared env vars go to .env
    first; git-bootstrap entries run via the background CLI action path)."""
    from oria_core_cli import mcp_catalog
    from oria_core_cli.config import validate_env_var_name_for_write

    name = (body.name or "").strip()
    entry = mcp_catalog.get_entry(name)
    if entry is None:
        raise HTTPException(status_code=404, detail=f"No catalog entry '{name}'")

    # Feishu personal access and the older tenant app share a catalog name.
    # As with the publisher clients, install under the profile lock, and leave
    # all probing and browser interaction to the explicit authorize action.
    personal_feishu = entry.name == "feishu" and not body.browser_sign_in
    personal_super = entry.name == "google-super"
    if personal_super or personal_feishu or (body.browser_sign_in and entry.name not in graph_auth.SCOPES):
        from oria_core_cli.mcp_config import _get_mcp_servers, _save_mcp_server
        from tui_gateway.mcp_rpc_helpers import server_configs_with_sources

        from oria_core_constants import get_oria_core_home
        from oria_core_provider_reference import provider_reference_fence

        if personal_super:
            # Save the filter in the first write, without a probe, a shared key or implicit login.
            from oria_connectors.google_super import ENDPOINT, META_TOOLS

            if (body.browser_sign_in or entry.transport.type != "http" or entry.transport.url != ENDPOINT
                    or entry.auth.type != "oauth" or entry.auth.env or entry.auth.oauth or entry.install
                    or tuple(entry.tools.default_enabled or ()) != META_TOOLS):
                raise HTTPException(status_code=400, detail="Invalid Google Super service")
            cfg = {"url": ENDPOINT, "auth": "oauth", "tools": {"include": list(META_TOOLS)}}
        elif personal_feishu:
            if (entry.transport.url != "https://mcp.feishu.cn/mcp" or entry.transport.type != "http"
                    or entry.auth.type != "oauth" or entry.install or entry.auth.env):
                raise HTTPException(status_code=400, detail="Invalid personal Feishu service")
            cfg = mcp_catalog._build_server_config(entry, None)
        else:
            cfg = mcp_catalog.desktop_http_login(entry)
        if (cfg is None or body.env or (body.browser_sign_in and not body.enable) or name != entry.name
                or (body.profile and profile and body.profile != profile)):
            raise HTTPException(status_code=400, detail="Invalid desktop sign-in request")

        def _install_desktop():
            with config_write_scope(body.profile or profile), provider_reference_fence(get_oria_core_home()):
                servers, _ = server_configs_with_sources(_get_mcp_servers())
                if entry.name in servers:
                    raise HTTPException(status_code=409, detail="An existing connection cannot be replaced")
                if not _save_mcp_server(entry.name, {**cfg, "enabled": body.enable}):
                    raise HTTPException(status_code=400, detail="Unable to save desktop connection")

        await asyncio.to_thread(_install_desktop)
        return {"ok": True, "name": entry.name, "background": False}

    # Catalog credentials are a closed schema: configuring one MCP must not
    # become a generic write primitive for unrelated process environment.
    declared_env = {spec.name for spec in (entry.auth.env or [])}
    undeclared_env = sorted(set(body.env) - declared_env)
    if undeclared_env:
        raise HTTPException(
            status_code=400,
            detail=f"Catalog entry '{name}' does not declare environment variable(s): {', '.join(undeclared_env)}",
        )
    # Validate the complete map before the first write so a mixed
    # valid+invalid request cannot partially persist credentials.
    try:
        for key in body.env:
            validate_env_var_name_for_write(key)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    if (body.env or body.browser_sign_in) and profile and body.profile and body.profile != profile:
        raise HTTPException(status_code=400, detail="Conflicting MCP credential profiles")
    effective_profile = body.profile or profile
    if body.browser_sign_in:
        if body.env or not body.enable or name != entry.name or not mcp_microsoft.available(entry):
            raise HTTPException(status_code=400, detail="Browser sign-in is unavailable for this installation.")
        try:
            await asyncio.to_thread(mcp_microsoft.install, entry, effective_profile)
        except HTTPException:
            raise
        except Exception:
            raise HTTPException(status_code=400, detail=graph_auth.UNAVAILABLE) from None
        return {"ok": True, "name": name, "background": False}

    def _check_method():
        try:
            mcp_catalog.check_install_method(entry)
        except mcp_catalog.CatalogError as exc:
            raise HTTPException(409, str(exc)) from None

    def _write_bootstrap_env():
        from oria_core_constants import get_oria_core_home
        from oria_core_provider_reference import provider_reference_fence

        with provider_reference_fence(get_oria_core_home()):
            _check_method()
            for spec in entry.auth.env or []:
                value = body.env.get(spec.name)
                if spec.secret and value:
                    save_env_value(spec.name, value)

    # Git-bootstrap entries can take a while to clone — background action so
    # the request returns immediately (per-entry action name, see helper).
    if entry.install is not None:
        if body.env:
            await scoped_to_thread(effective_profile, _write_bootstrap_env)
        action = _mcp_install_action_name(name)
        try:
            _spawn_oria_core_action(_profile_cli_args(effective_profile) + ["mcp", "install", name], action)
        except HTTPException:
            raise
        except Exception as exc:
            raise HTTPException(status_code=500, detail=f"Install failed: {exc}")
        return {"ok": True, "name": name, "background": True, "action": action}

    # No git step — install synchronously; install_entry goes through the
    # call-time config/env resolvers so the profile scope covers it.
    def _install():
        _check_method()
        mcp_catalog.install_entry(entry, enable=body.enable, preloaded_env=body.env or None)

    try:
        await scoped_to_thread(effective_profile, _install)
    except HTTPException:
        raise
    except Exception as exc:
        _log.exception("install_mcp_catalog_entry failed")
        raise HTTPException(status_code=400, detail=str(exc))
    return {"ok": True, "name": name, "background": False}

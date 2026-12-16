"""MCP dashboard helpers: create-payload normalisation, env redaction/summary, dashboard-driven MCP OAuth worker.

Wraps the same config layer the CLI uses (oria_core_cli.mcp_config); stdio ``env``
secrets are redacted on read.
"""

import threading
from pathlib import Path
from typing import TYPE_CHECKING, Any, Dict, Optional

if TYPE_CHECKING:  # pragma: no cover - annotation only
    from tools.mcp_dashboard_oauth import DashboardOAuthFlow
from oria_core_cli.config import redact_key
from oria_core_cli.web_models import MCPServerCreate


def _normalize_mcp_server_create(body: MCPServerCreate) -> tuple[str, dict[str, Any], Optional[str]]:
    """Validate a Dashboard MCP create request and build its safe config.

    The returned config never contains the Bearer token or stdio env values.
    Callers persist those once inside the intended profile scope. Shared by
    the MCP page and the Profile Builder so both enforce one transport/auth contract.
    """
    from oria_core_cli.mcp_config import _bearer_auth_headers, _strip_bearer_prefix
    from oria_core_cli.mcp_security import validate_mcp_server_entry

    name = (body.name or "").strip()
    if not name:
        raise ValueError("Server name is required")

    url = (body.url or "").strip()
    command = (body.command or "").strip()
    auth = (body.auth or "none").strip().lower()
    bearer_token = body.bearer_token.get_secret_value() if body.bearer_token is not None else None

    if bool(url) == bool(command):
        raise ValueError("Provide exactly one of URL (HTTP/SSE) or command (stdio)")
    if auth not in {"none", "header", "oauth"}:
        raise ValueError(f"Unsupported auth mode: {auth}")

    server_config: dict[str, Any] = {}
    if url:
        if body.args:
            raise ValueError("Arguments are only supported for stdio MCP servers")
        if body.env:
            raise ValueError("Environment variables are only supported for stdio MCP servers")
        if auth == "header":
            normalized = _strip_bearer_prefix(bearer_token) if bearer_token else ""
            if not normalized or normalized.lower() == "bearer":
                raise ValueError("Bearer token is required")
            server_config["headers"] = _bearer_auth_headers(name)
        elif body.bearer_token is not None:
            raise ValueError("Bearer token requires header authentication")

        server_config["url"] = url
        if auth == "oauth":
            server_config["auth"] = "oauth"
    else:
        if auth != "none" or body.bearer_token is not None:
            raise ValueError("HTTP authentication is not supported for stdio MCP servers")
        server_config["command"] = command
        if body.args:
            server_config["args"] = list(body.args)
        if body.env:
            server_config["env"] = dict(body.env)

    issues = validate_mcp_server_entry(name, server_config)
    if issues:
        raise ValueError(f"Server '{name}' rejected: {'; '.join(issues)}")
    if body.env:
        from oria_core_cli.mcp_stdio_credentials import new_stdio_references
        server_config["env"] = new_stdio_references(body.env)
    return name, server_config, bearer_token


def _redact_mcp_env(env: dict[str, Any]) -> dict[str, str]:
    """Mask secret-shaped MCP env values for read responses."""
    out: dict[str, str] = {}
    for k, v in (env or {}).items():
        try:
            out[str(k)] = redact_key(str(v)) if v else ""
        except Exception:
            out[str(k)] = "***"
    return out


def _mcp_server_summary(name: str, cfg: dict[str, Any], plugin: str | None = None) -> dict[str, Any]:
    from oria_connectors.graph_auth import manages
    from oria_core_cli.mcp_microsoft import sign_in_unavailable
    from oria_core_cli.mcp_catalog import social_login_unavailable
    from tools.mcp_tool_common import mcp_server_enabled

    transport = "http" if cfg.get("url") else ("stdio" if cfg.get("command") else "unknown")
    managed_graph = plugin is None and manages(name, cfg)
    auth = "oauth" if managed_graph else cfg.get("auth")
    headers = cfg.get("headers") or {}
    if not auth and isinstance(headers, dict) and any(str(key).lower() == "authorization" for key in headers):
        auth = "header"
    return {
        "name": name,
        "transport": transport,
        "url": cfg.get("url"),
        "command": cfg.get("command"),
        "args": list(cfg.get("args") or []),
        "env": _redact_mcp_env(cfg.get("env") or {}),
        "auth": auth,
        **({"browser_sign_in_unavailable": True} if (managed_graph and sign_in_unavailable(cfg))
           or social_login_unavailable(name, cfg) else {}),
        "enabled": mcp_server_enabled(cfg),
        # Tool selection: list of enabled tool names, or None = all.
        "tools": cfg.get("tools"),
        "source": "plugin" if plugin is not None else "config",
        "plugin": plugin,
    }


_mcp_oauth_flows: "dict[str, DashboardOAuthFlow]" = {}
_mcp_oauth_transactions: dict[tuple[str, str], threading.Lock] = {}
_mcp_oauth_transactions_lock = threading.Lock()


def _mcp_oauth_transaction(flow) -> threading.Lock:
    key = (flow.oria_core_home, flow.server_name)
    with _mcp_oauth_transactions_lock:
        return _mcp_oauth_transactions.setdefault(key, threading.Lock())


def _run_dashboard_mcp_oauth(flow, cfg: dict) -> None:
    """Run the normal MCP probe with dashboard redirect/callback handlers."""
    from oria_core_cli.mcp_config import _get_mcp_servers, _probe_single_server, _save_mcp_server
    try:
        from agent.secret_scope import build_profile_secret_scope, reset_secret_scope, set_secret_scope
        from oria_core_constants import reset_oria_core_home_override, set_oria_core_home_override
        from tools.mcp_dashboard_oauth import dashboard_oauth_flow
        from tools.mcp_oauth import OriaCoreTokenStorage, force_interactive_oauth, login_connect_timeout
        from oria_core_provider_reference import provider_reference_fence
        from tools.mcp_tool_common import mcp_server_enabled

        home_token = secret_token = None
        try:
            home_token = set_oria_core_home_override(flow.oria_core_home)
            secret_token = set_secret_scope(
                build_profile_secret_scope(Path(flow.oria_core_home)), profile_home=flow.oria_core_home)
            transaction = _mcp_oauth_transaction(flow)
            with transaction, force_interactive_oauth():
                if cfg.get("browser_sign_in") == "microsoft":
                    from oria_core_cli.mcp_microsoft import authorize

                    with dashboard_oauth_flow(flow):
                        return authorize(flow, cfg)
                name = flow.server_name
                home = Path(flow.oria_core_home)
                storage = OriaCoreTokenStorage(name, oria_core_home=home)
                with storage.dashboard_attempt(flow) as publish:
                    original = _get_mcp_servers().get(name)
                    if (not original or not mcp_server_enabled(original) or not original.get("url")
                            or original.get("auth") not in (None, "none", "oauth")
                            or (original.get("headers") and original.get("auth") != "oauth")
                            or {**original, "auth": "oauth"} != cfg):
                        raise RuntimeError("OAuth connection changed or disabled. Start sign-in again.")
                    from oria_core_cli.mcp_catalog import social_login_unavailable

                    if social_login_unavailable(name, cfg):
                        raise RuntimeError("The original desktop sign-in app is unavailable")
                    with dashboard_oauth_flow(flow):
                        if cfg.get("browser_sign_in") == "github":
                            import asyncio
                            from tools.mcp_oauth_device import login_github_desktop

                            asyncio.run(login_github_desktop(name, cfg["url"], cfg["oauth"], flow))
                            if flow.cancelled or flow.status == "error":
                                return
                        tools = _probe_single_server(name, cfg, connect_timeout=login_connect_timeout(cfg))
                    # A cancel after callback delivery must still win until the
                    # grant and approval are committed together. No network I/O
                    # while holding the profile or flow locks.
                    with provider_reference_fence(home), storage.mutation(), flow._lock:
                        if flow.cancelled or flow.status == "error":
                            return
                        if _get_mcp_servers().get(name) != original:
                            raise RuntimeError("OAuth connection changed during sign-in. Try again.")
                        with publish():
                            # Legacy URL connections can opt into OAuth on first
                            # login. Ordinary re-auth never rewrites YAML.
                            if original != cfg and not _save_mcp_server(name, cfg):
                                raise RuntimeError("Could not enable OAuth for this connection.")
                        flow.tools = [{"name": t, "description": d} for t, d in tools]
                        flow._github_code = None
                        flow.status = "approved"
                        flow.error = None
                if flow.reconnect_live:
                    from tools.mcp_tool_loop import reconnect_mcp_server

                    reconnect_mcp_server(name)
        finally:
            if secret_token is not None:
                reset_secret_scope(secret_token)
            if home_token is not None:
                reset_oria_core_home_override(home_token)
    except Exception as exc:
        from tools.mcp_dashboard_oauth import exception_message

        msg = exception_message(exc)
        # Providers gating RFC 7591 registration to pre-approved clients 403 the
        # register call before any auth URL exists; say so, not "403 Forbidden".
        try:
            from tools.mcp_oauth import humanize_oauth_registration_error

            humanized = humanize_oauth_registration_error(
                flow.server_name, exc, server_url=cfg.get("url") if isinstance(cfg, dict) else None
            )
            if humanized:
                msg = humanized
        except Exception:
            pass
        if cfg.get("browser_sign_in") == "github":
            # Provider bodies, tokens and device codes do not belong in dashboard errors.
            reason = next((code for code in ("access_denied", "expired_token", "device_flow_disabled",
                                              "invalid_scope") if code in msg), "authorization_failed")
            msg = f"GitHub sign-in: {reason}"
        flow.mark_error(msg)
    finally:
        flow.mark_worker_done()

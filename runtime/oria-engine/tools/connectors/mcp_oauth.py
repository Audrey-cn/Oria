"""MCP OAuth worker and callback receivers used by connection cards and gateway RPC flows."""

from __future__ import annotations

import http.server
import logging
import os
import secrets
import threading
import time
from contextlib import ExitStack, nullcontext, suppress
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable, Dict, Optional
from urllib.parse import urlparse

from oria_core_provider_reference import provider_reference_fence

logger = logging.getLogger(__name__)

URL_TIMEOUT_SECONDS = 30.0


def probe_with_rollback(
        server_name: str, cfg: dict, oria_core_home: str, flow, reconnect_live: bool, *,
        original: Optional[dict], env: Optional[dict[str, str]] = None,
        on_commit: Optional[Callable[[], None]] = None) -> None:
    """Stage credentials away from the live profile. Failed or superseded attempts discard
    only their own files. Initialization is the cutoff for a recoverable discovery error."""
    from oria_core_cli.mcp_config import _check_mcp_unchanged, _oauth_tokens_present, _probe_single_server
    from tools.mcp_dashboard_oauth import dashboard_oauth_flow, exception_message
    from tools.mcp_oauth import OriaCoreTokenStorage, login_connect_timeout

    home = Path(oria_core_home)
    storage = OriaCoreTokenStorage(server_name, oria_core_home=home)
    details: dict[str, Any] = {}
    discovery_error = ""
    with ExitStack() as attempt:
        # A late worker must not replace a newer attempt's pending marker.
        with provider_reference_fence(home), _COMMIT_GUARD:
            if flow.cancelled or _ACTIVE.get((oria_core_home, server_name), flow) is not flow:
                raise AttemptCanceled("canceled")
            _check_mcp_unchanged(server_name, original)
            publish = attempt.enter_context(storage.dashboard_attempt(flow))
        with dashboard_oauth_flow(flow), ExitStack() as probe_scope:
            if env:
                # Resolve the draft only for the probe. The before/after comparison must
                # expand the saved config against the original profile's credentials.
                from agent.secret_scope import current_secret_scope, reset_secret_scope, set_secret_scope
                token = set_secret_scope({**(current_secret_scope() or {}), **env}, profile_home=oria_core_home)
                probe_scope.callback(reset_secret_scope, token)
            try:
                tools = _probe_single_server(
                    server_name, cfg, connect_timeout=login_connect_timeout(cfg), details=details)
            except Exception as exc:
                if not details.get("initialized"):
                    raise
                tools, discovery_error = [], exception_message(exc)
            if not _oauth_tokens_present(server_name):
                no_token = RuntimeError(
                    "The server responded, but no OAuth token was obtained — "
                    "this provider may require a manually-registered OAuth client.")
                no_token.failure_class = "auth_required"  # type: ignore[attr-defined]
                raise no_token
        flow.discovery_error = discovery_error
        _commit(server_name, cfg, original, on_commit, flow, tools, storage=storage, publish=publish)
    if reconnect_live and not discovery_error:
        from tools.mcp_tool_loop import reconnect_mcp_server
        reconnect_mcp_server(server_name)


class AttemptCanceled(RuntimeError):
    """The user canceled this attempt before it committed; nothing of it is kept."""


# One lock orders a cancel against the commit, so an attempt is either canceled with nothing kept or
# committed with everything kept. A worker parked inside the token request cannot be interrupted;
# it is stopped here, at the one point where its result would be adopted.
_COMMIT_GUARD = threading.Lock()
# (hermes home, server) -> the newest card attempt. A retry or a new operation replaces an attempt
# whose worker is still waiting on the browser; the older one is canceled so it cannot commit later.
_ACTIVE: dict[tuple, Any] = {}


def cancel_attempt(flow) -> bool:
    """Cancel a card attempt. True when it had already committed: the authorization stays."""
    with _COMMIT_GUARD:
        if getattr(flow, "committed", False):
            return True
        flow.cancelled = True
    # Wakes a worker that is still waiting for the browser; a cancelled flow is never re-minted.
    flow.mark_error("canceled", cancelled=True)
    return False


def _commit(server_name: str, cfg: dict, original: Optional[dict], on_commit: Optional[Callable[[], None]],
            flow, tools: list, *, storage=None, publish=None) -> None:
    from oria_core_cli.mcp_config import _check_interactive_login, _check_mcp_unchanged, _save_mcp_server

    with (provider_reference_fence(Path(flow.oria_core_home)),
          storage.mutation() if storage else nullcontext(), _COMMIT_GUARD, flow._lock):
        if (flow.cancelled or flow.status == "error"
                or _ACTIVE.get((flow.oria_core_home, server_name), flow) is not flow):
            raise AttemptCanceled("canceled")
        _check_mcp_unchanged(server_name, original)
        _check_interactive_login(server_name, cfg)
        with publish() if publish else nullcontext():
            if original != cfg and not _save_mcp_server(server_name, cfg, publishing_oauth=bool(publish)):
                raise RuntimeError(f"'{server_name}' was rejected: suspicious command/args configuration")
            if on_commit is not None:
                on_commit()
        flow.tools = [{"name": t, "description": d} for t, d in tools]
        flow.committed = True
        flow.status = "approved"
        flow.error = None


def _reuse_saved_authorization(
        server_name: str, cfg: dict, flow, on_commit: Optional[Callable[[], None]]) -> bool:
    """Connect with the tokens already on disk, with no browser step and no consent.

    Retrying discovery for a server that is authorized must not ask the user to sign in again, and
    must not delete the working grant first. Any failure here falls through to the interactive
    flow, which replaces the grant."""
    from oria_core_cli.mcp_config import _oauth_tokens_present, _probe_single_server
    from tools.mcp_oauth import suppress_interactive_oauth

    if not _oauth_tokens_present(server_name):
        return False
    try:
        with suppress_interactive_oauth():
            tools = _probe_single_server(server_name, cfg, connect_timeout=30)
    except Exception as exc:
        logger.debug("saved authorization for %s was not usable: %s", server_name, exc)
        return False
    _commit(server_name, cfg, cfg, on_commit, flow, tools)
    return True


def run_worker(
        oria_core_home: str, server_name: str, cfg: dict, reconnect_live: bool, *,
        flow, on_done: Optional[Callable[[], None]] = None,
        env: Optional[dict[str, str]] = None, on_commit: Optional[Callable[[], None]] = None,
        reuse_saved: bool = False, original: Optional[dict] = None) -> None:
    """Drive the interactive MCP OAuth probe under the shared callback bridge.

    ``env`` holds a card install's setup values. They join the secret scope for this attempt only,
    so the configuration can reference them before anything is saved. ``reuse_saved`` is the
    card's rule: a server whose saved tokens still work connects with no consent step. The RPC
    session surface keeps it off, because its caller waits for an authorization URL."""
    from oria_core_constants import reset_oria_core_home_override, set_oria_core_home_override
    try:
        from agent.secret_scope import (
            build_profile_secret_scope, reset_secret_scope, set_secret_scope)
        from oria_core_cli.mcp_config import _check_interactive_login, _check_mcp_unchanged, _get_mcp_servers
        from tools.mcp_oauth import force_interactive_oauth
        home_token = secret_token = None
        try:
            home_token = set_oria_core_home_override(oria_core_home)
            secret_token = set_secret_scope(
                build_profile_secret_scope(Path(oria_core_home)), profile_home=oria_core_home)
            if not reuse_saved:  # Gateway RPC authorizes only a configured server.
                original = _get_mcp_servers().get(server_name)
                if not original or {**original, "auth": "oauth"} != cfg:
                    raise RuntimeError("OAuth connection changed. Try again.")
            _check_interactive_login(server_name, cfg)
            _check_mcp_unchanged(server_name, original)
            if not (reuse_saved and original == cfg and not env
                    and _reuse_saved_authorization(server_name, cfg, flow, on_commit)):
                with force_interactive_oauth():
                    probe_with_rollback(server_name, cfg, oria_core_home, flow, reconnect_live,
                                        original=original, env=env, on_commit=on_commit)
        finally:
            if secret_token is not None:
                reset_secret_scope(secret_token)
            if home_token is not None:
                reset_oria_core_home_override(home_token)
    except Exception as exc:
        from oria_core_cli.mcp_config import probe_failure_class
        from tools.mcp_dashboard_oauth import exception_message
        msg = exception_message(exc)
        with suppress(Exception):
            from tools.mcp_oauth import humanize_oauth_registration_error
            msg = humanize_oauth_registration_error(
                server_name, exc, server_url=cfg.get("url") if isinstance(cfg, dict) else None
            ) or msg
        failure_class = probe_failure_class(exc)
        if failure_class == "connect_failed" and server_name not in msg:  # e.g. a bare "Not Found"
            msg = f"Could not connect to '{server_name}' ({msg}). Check its URL and that this machine can reach it."
        if flow is not None:
            # Read by ``start``: its error is rebuilt from text, so the class rides on the flow.
            flow.failure_class = failure_class
            flow.mark_error(msg)
    finally:
        if flow is not None:
            flow.mark_worker_done()
            with _COMMIT_GUARD:
                if _ACTIVE.get((oria_core_home, server_name)) is flow:
                    _ACTIVE.pop((oria_core_home, server_name), None)
        if on_done is not None:
            on_done()


def _validate_client_redirect_uri(uri: str) -> str:
    """Accept only plain-http loopback URLs (RFC 8252)."""
    parsed = urlparse(str(uri or "").strip())
    host = (parsed.hostname or "").lower()
    if (parsed.scheme != "http" or host not in ("127.0.0.1", "localhost", "::1") or not parsed.port
            or parsed.username is not None or parsed.password is not None):
        raise ValueError(
            "client_redirect_uri must be a loopback http URL like http://127.0.0.1:<port>/callback")
    return f"http://{'[' + host + ']' if ':' in host else host}:{parsed.port}{parsed.path or '/callback'}"


def _start_loopback_receiver(flow) -> http.server.HTTPServer:
    """Bind the single backend-hosted one-shot receiver and feed its callback into ``flow``."""
    from tools.mcp_oauth import _parse_redirect_query

    class _Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            parsed = urlparse(self.path)
            if parsed.path.rstrip("/") not in ("/callback", ""):
                self.send_response(404)
                self.end_headers()
                return
            body = b"<h1>Authorization received</h1><p>You can close this tab and return to Hermes.</p>"
            status = 200
            try:
                flow.deliver_callback(**_parse_redirect_query(parsed.query))
            except Exception:
                body = b"<h1>OAuth callback rejected</h1><p>The callback was invalid or already used.</p>"
                status = 400
            self.send_response(status)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.end_headers()
            with suppress(Exception):
                self.wfile.write(body)

        def log_message(self, format, *args):
            return

    httpd = http.server.HTTPServer(("127.0.0.1", 0), _Handler)
    threading.Thread(
        target=httpd.serve_forever, kwargs={"poll_interval": 0.5}, daemon=True,
        name=f"mcp-oauth-cb-{flow.server_name}").start()
    return httpd


def _pinned_loopback(cfg: dict) -> bool:
    oauth = cfg.get("oauth") or {}
    return bool(oauth.get("client_id") and oauth.get("redirect_port"))


def _pinned_redirect_uri(cfg: dict) -> str:
    oauth = cfg.get("oauth") or {}
    host = oauth.get("redirect_host") or "127.0.0.1"
    return f"http://{host}:{oauth['redirect_port']}/callback"


def choose_callback_receiver(flow, cfg: dict, client_redirect_uri: Optional[str] = None):
    """Set the redirect consumed by the SDK and return the optional backend HTTP receiver."""
    if _pinned_loopback(cfg):
        flow.redirect_uri = _pinned_redirect_uri(cfg)
        return None
    if client_redirect_uri is not None:
        flow.redirect_uri = _validate_client_redirect_uri(client_redirect_uri)
        return None
    httpd = _start_loopback_receiver(flow)
    flow.redirect_uri = f"http://127.0.0.1:{httpd.server_address[1]}/callback"
    return httpd


def _ssh_detail(redirect_uri: str) -> str:
    if not (os.environ.get("SSH_CLIENT") or os.environ.get("SSH_TTY")) or not redirect_uri:
        return ""
    from tools.mcp_oauth import _SSH_HINT_LOOPBACK
    parsed = urlparse(redirect_uri)
    return _SSH_HINT_LOOPBACK.format(host=parsed.hostname or "127.0.0.1", port=parsed.port or 0).strip()


@dataclass
class OAuthAttempt:
    """One flow in flight: its URL, callback bridge, and outcome."""

    auth_url: str
    flow: Any
    detail: str = ""

    def poll(self) -> dict[str, Any]:
        snapshot = self.flow.snapshot()
        raw = snapshot.get("status")
        status = raw if raw in ("approved", "error") else "pending"
        tools = [str(t.get("name") or "") for t in (getattr(self.flow, "tools", None) or [])]
        return {"status": status, "error": snapshot.get("error") or "",
                "tools": [t for t in tools if t] if status == "approved" else [],
                "discovery_error": (getattr(self.flow, "discovery_error", "") or "")
                if status == "approved" else ""}


def start(
    server_name: str, *, url_timeout: float = URL_TIMEOUT_SECONDS,
    client_redirect_uri: Optional[str] = None, cfg: Optional[dict] = None,
    original: Optional[dict] = None, env: Optional[dict[str, str]] = None,
    on_commit: Optional[Callable[[], None]] = None,
) -> OAuthAttempt:
    """Start a card OAuth flow and wait until its authorization URL is published.

    ``cfg`` is an install's in-memory configuration; without it the saved one is authorized."""
    from oria_core_cli.mcp_config import _check_interactive_login, _get_mcp_servers
    from oria_core_constants import get_oria_core_home
    from tools.mcp_dashboard_oauth import DashboardOAuthFlow
    from tui_gateway import mcp_oauth_sessions

    current = _get_mcp_servers().get(server_name)
    if cfg is None:
        original = current
    cfg = dict(cfg if cfg is not None else current or {})
    if not cfg:
        raise RuntimeError(f"'{server_name}' is not a configured MCP server")
    if not cfg.get("url"):
        raise RuntimeError(f"'{server_name}' is a stdio server: it takes env keys, not OAuth")
    # A chat install can supply a same-named OAuth catalog entry even when
    # the saved connection uses a token. Neither route should start a flow.
    if any(server.get("headers") and server.get("auth") != "oauth" for server in (current or {}, cfg)):
        raise RuntimeError(f"'{server_name}' uses header/API-key authentication")
    if current != original:
        raise RuntimeError(f"Connection '{server_name}' changed during setup. Try again.")
    _check_interactive_login(server_name, cfg)
    cfg["auth"] = "oauth"
    oria_core_home = str(get_oria_core_home().expanduser().resolve(strict=False))
    flow = DashboardOAuthFlow(
        flow_id=secrets.token_urlsafe(24), server_name=server_name, profile=None,
        oria_core_home=oria_core_home, redirect_uri="", reconnect_live=False)
    with _COMMIT_GUARD:
        older = _ACTIVE.get((oria_core_home, server_name))
        _ACTIVE[(oria_core_home, server_name)] = flow
    if older is not None and not older.worker_done:
        cancel_attempt(older)
    httpd = choose_callback_receiver(flow, cfg, client_redirect_uri)
    mcp_oauth_sessions.register_flow(flow, httpd=httpd)
    threading.Thread(
        target=run_worker, args=(oria_core_home, server_name, cfg, False),
        kwargs={"flow": flow, "on_done": lambda: mcp_oauth_sessions.finish_flow(flow.flow_id),
                "reuse_saved": True, "original": original,
                **({"env": env, "on_commit": on_commit} if env or on_commit else {})},
        daemon=True, name=f"mcp-oauth-{server_name}").start()
    deadline = time.time() + url_timeout
    while time.time() < deadline:
        snapshot = flow.snapshot()
        if snapshot.get("status") == "approved":
            return OAuthAttempt(auth_url="", flow=flow)  # the saved authorization still works
        if snapshot.get("authorization_url"):
            return OAuthAttempt(
                auth_url=snapshot["authorization_url"], flow=flow,
                detail=_ssh_detail(flow.redirect_uri) if client_redirect_uri is None else "")
        if snapshot.get("status") == "error":
            failed = RuntimeError(snapshot.get("error") or "the OAuth flow failed before authorization")
            failed.failure_class = getattr(flow, "failure_class", None)  # type: ignore[attr-defined]
            raise failed
        time.sleep(0.05)
    flow.mark_error("Timed out waiting for MCP authorization URL", cancelled=True)
    raise TimeoutError(f"timed out waiting for the authorization URL for '{server_name}'")

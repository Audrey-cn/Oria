"""OAuth policy for Oria's vendor-hosted read-only connectors.

Only exact service URLs with explicit scopes get these adaptations. Other
MCPs retain the SDK's discovery and scope negotiation.
"""
from __future__ import annotations

from urllib.parse import urlsplit


_GOOGLE = frozenset(
    f"https://{product}mcp.googleapis.com/mcp/v1"
    for product in ("gmail", "calendar", "drive", "docs", "sheets")
)
_GITHUB = "https://api.githubcopilot.com/mcp/readonly"
_X = "https://api.x.com/mcp?read_only=true"
_DIRECT = _GOOGLE | {_GITHUB, _X}


def validate_credentials(server_url: str, cfg: dict) -> None:
    """An unresolved profile reference must never become a client registration."""
    if server_url not in _DIRECT or not cfg.get("scope"):
        return
    for field in ("client_id",) if server_url == _X else ("client_id", "client_secret"):
        value = cfg.get(field)
        if not isinstance(value, str) or not value.strip() or "${" in value:
            error = ValueError(f"Configure the OAuth {field} in the active profile before authorizing.")
            error.failure_class = "missing_credentials"
            raise error


def is_workspace(context) -> bool:
    return context.server_url in _GOOGLE and bool(context.client_metadata.scope)


def bind_workspace_issuer(context) -> None:
    """Workspace permits anonymous initialize and tools/list. No 401 is
    guaranteed before tools/call, so start with Google's published web
    client endpoints, also on a cold refresh without cached metadata.
    """
    from mcp.shared.auth import OAuthMetadata

    context.auth_server_url = "https://accounts.google.com"
    context.oauth_metadata = OAuthMetadata(
        issuer=context.auth_server_url,
        authorization_endpoint="https://accounts.google.com/o/oauth2/v2/auth",
        token_endpoint="https://oauth2.googleapis.com/token",
        code_challenge_methods_supported=["S256"],
    )


def prepare_authorization(context, requested_scope: str | None) -> None:
    """The SDK replaces scopes on a 401 with every advertised permission.
    Keep the user's configured grant even on an insufficient_scope retry.
    """
    if context.server_url not in _DIRECT or not requested_scope:
        return
    context.client_metadata.scope = requested_scope
    if is_workspace(context):
        bind_workspace_issuer(context)
    else:
        # GitHub and X require discovery. Never guess endpoints after
        # discovery failed or direct the user to an unrelated issuer.
        host = "github.com" if context.server_url == _GITHUB else "x.com"
        endpoint = getattr(context.oauth_metadata, "authorization_endpoint", "")
        _require_origin(endpoint, host)


def prepare_token_request(context, request) -> None:
    if context.server_url not in _DIRECT or not context.client_metadata.scope:
        return
    if is_workspace(context):
        _require_origin(request.url, "oauth2.googleapis.com")
    elif context.server_url == _GITHUB:
        _require_origin(request.url, "github.com")
        # GitHub defaults to application/x-www-form-urlencoded.
        request.headers["Accept"] = "application/json"
    else:
        _require_origin(request.url, "api.x.com")


def _require_origin(url, host: str) -> None:
    parsed = urlsplit(str(url))
    if parsed.scheme != "https" or parsed.netloc != host:
        raise ValueError(f"Expected OAuth endpoint on https://{host}. Check the server metadata.")

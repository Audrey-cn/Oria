"""OAuth policy for Oria's vendor-hosted read-only connectors.

Only exact service URLs with explicit scopes get these adaptations. Other
MCPs retain the SDK's discovery and scope negotiation.
"""
from __future__ import annotations

import re
from urllib.parse import urlsplit


_GOOGLE = frozenset(
    f"https://{product}mcp.googleapis.com/mcp/v1"
    for product in ("gmail", "calendar", "drive", "docs", "sheets")
)
_GITHUB = "https://api.githubcopilot.com/mcp/readonly"
_X = "https://api.x.com/mcp?read_only=true"
_DIRECT = _GOOGLE | {_GITHUB, _X}
GOOGLE_DESKTOP_ID = re.compile(r"[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com")
# Google issues installed-app clients a secret that its docs call non-confidential,
# yet the token endpoint can still demand it alongside PKCE. Optional build input.
GOOGLE_DESKTOP_SECRET = re.compile(r"GOCSPX-[A-Za-z0-9_-]{28}")
# OAuth Apps have case-sensitive client IDs. Exclude GitHub App IDs (Iv1./Iv23...).
GITHUB_DESKTOP_ID = re.compile(r"(?:Ov23li[A-Za-z0-9]{14}|[A-Fa-f0-9]{20})")
GITHUB_DEVICE_SCOPE = "read:user"
GITHUB_DEVICE_ENDPOINT = "https://github.com/login/device/code"
GITHUB_ISSUER = "https://github.com/login/oauth"
GITHUB_TOKEN_ENDPOINT = GITHUB_ISSUER + "/access_token"


def check_granted_scope(server_url: str, requested: str | None, granted: str | None) -> None:
    """An explicit X or Feishu grant must not exceed the original consent request."""
    from tools.oria_feishu_oauth import RESOURCE as FEISHU

    if server_url in (_X, FEISHU) and requested and granted:
        if not set(granted.split()).issubset(requested.split()):
            from mcp.client.auth.oauth2 import OAuthTokenError
            raise OAuthTokenError("Additional permissions returned. Reconnect with only the requested permissions.")


def is_github_device(server_url: str, cfg: dict) -> bool:
    client_id = cfg.get("client_id")
    return (
        server_url == _GITHUB
        and isinstance(client_id, str)
        and GITHUB_DESKTOP_ID.fullmatch(client_id) is not None
        and cfg == {"client_id": client_id, "token_endpoint_auth_method": "none",
                    "flow": "device", "scope": GITHUB_DEVICE_SCOPE}
    )


def valid_github_grant(tokens) -> bool:
    # Reject malformed header values before httpx could echo them in an
    # exception. GitHub bearer tokens use the RFC 6750 b64token alphabet.
    return bool(
        tokens and tokens.scope == GITHUB_DEVICE_SCOPE
        and re.fullmatch(r"[A-Za-z0-9._~+/-]+=*", tokens.access_token)
        and (tokens.refresh_token is None or re.fullmatch(r"[A-Za-z0-9._~+/-]+=*", tokens.refresh_token))
    )


def validate_credentials(server_url: str, cfg: dict) -> None:
    """An unresolved profile reference must never become a client registration."""
    if server_url == _GITHUB and cfg.get("flow") == "device":
        if not is_github_device(server_url, cfg):
            raise ValueError("Invalid GitHub device configuration. Reconnect the GitHub OAuth App in Oria.")
        return
    if server_url not in _DIRECT or not cfg.get("scope"):
        return
    # Only an explicitly public desktop client can omit the secret. A
    # missing/unresolved Web client secret must still stop before consent.
    public_google = (
        server_url in _GOOGLE
        and cfg.get("token_endpoint_auth_method") == "none"
        and "client_secret" not in cfg
        and GOOGLE_DESKTOP_ID.fullmatch(str(cfg.get("client_id") or ""))
    )
    for field in ("client_id",) if server_url == _X or public_google else ("client_id", "client_secret"):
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


def google_desktop_secret(client_id: str | None) -> str | None:
    """The launch-only installed-app secret, only for the publisher's own desktop client."""
    import os

    secret = os.environ.get("ORIA_GOOGLE_DESKTOP_CLIENT_SECRET", "")
    desktop = os.environ.get("ORIA_GOOGLE_DESKTOP_CLIENT_ID", "")
    if (
        client_id
        and client_id == desktop
        and GOOGLE_DESKTOP_ID.fullmatch(desktop)
        and GOOGLE_DESKTOP_SECRET.fullmatch(secret)
    ):
        return secret
    return None


def apply_google_desktop_secret(context) -> None:
    """In-memory only: let the SDK send client_secret_post next to PKCE. Never persisted."""
    info = getattr(context, "client_info", None)
    if (
        info is None
        or context.server_url not in _GOOGLE
        or info.client_secret
        or info.token_endpoint_auth_method not in (None, "none", "")
    ):
        return
    secret = google_desktop_secret(info.client_id)
    if secret:
        context.client_info = info.model_copy(
            update={"client_secret": secret, "token_endpoint_auth_method": "client_secret_post"}
        )


def strip_public_google_secret(data: dict) -> bool:
    """Remove an installed-app secret from a client record about to be (or already) on disk."""
    secret = data.get("client_secret")
    if (
        isinstance(secret, str)
        and GOOGLE_DESKTOP_ID.fullmatch(str(data.get("client_id") or ""))
        and GOOGLE_DESKTOP_SECRET.fullmatch(secret)
    ):
        del data["client_secret"]
        data["token_endpoint_auth_method"] = "none"
        return True
    return False

"""Constrain mainland Feishu MCP's split-origin OAuth flow to its requested grant."""

from __future__ import annotations

RESOURCE = "https://mcp.feishu.cn/mcp"
_DISCOVERY = {
    "https://mcp.feishu.cn/.well-known/oauth-protected-resource/mcp",
    "https://accounts.feishu.cn/.well-known/oauth-authorization-server/mcp",
}
_ISSUER = "https://accounts.feishu.cn/mcp"
_AUTHORIZE = "https://accounts.feishu.cn/oauth/v2/mcp/authorize"
_DCR = "https://open.feishu.cn/open-apis/app/v1/dcr"
_TOKEN = "https://accounts.feishu.cn/oauth/v3/token"


def prepare_authorization(context, requested_scope: str | None) -> None:
    """Restore the configured scopes even on a 403 step-up or a cached registration."""
    if not requested_scope or context.server_url != RESOURCE:
        return
    meta = context.oauth_metadata
    if (not meta or str(meta.issuer) != _ISSUER
            or str(meta.authorization_endpoint) != _AUTHORIZE
            or str(meta.registration_endpoint) != _DCR
            or str(meta.token_endpoint) != _TOKEN):
        raise ValueError("Unexpected Feishu OAuth metadata. Check the server and reconnect.")
    context.client_metadata.scope = requested_scope


def prepare_request(context, requested_scope: str | None, request):
    """The SDK replaces scope with every advertised tool *before* building DCR."""
    if not requested_scope or context.server_url != RESOURCE:
        return request
    url = str(request.url)
    if request.method == "GET" and url in _DISCOVERY:
        return request
    prepare_authorization(context, requested_scope)
    if request.method == "POST":
        if url == _TOKEN:
            return request
        if url == _DCR:
            from mcp.client.auth.utils import create_client_registration_request

            return create_client_registration_request(context.oauth_metadata, context.client_metadata, RESOURCE)
    raise ValueError("Unexpected Feishu OAuth endpoint. Check the server and reconnect.")

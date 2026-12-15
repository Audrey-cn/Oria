"""Exercise Feishu's split-origin discovery, registration, PKCE and renewal offline."""

import asyncio
import base64
import hashlib
import json
from urllib.parse import parse_qs, urlsplit

import pytest

from oria_core_cli import mcp_catalog
from tools import mcp_oauth, mcp_oauth_manager
from tools.mcp_dashboard_oauth import DashboardOAuthFlow, dashboard_oauth_flow
from tools.mcp_tool import sdk_httpx

SERVER = "https://mcp.feishu.cn/mcp"
PRM = "https://mcp.feishu.cn/.well-known/oauth-protected-resource/mcp"
ASM = "https://accounts.feishu.cn/.well-known/oauth-authorization-server/mcp"
SCOPE = "mcp-tool:docs:search-doc mcp-tool:docs:fetch-doc mcp-tool:docs:list-docs-v2 offline_access"
METADATA = {
    "issuer": "https://accounts.feishu.cn/mcp",
    "authorization_endpoint": "https://accounts.feishu.cn/oauth/v2/mcp/authorize",
    "token_endpoint": "https://accounts.feishu.cn/oauth/v3/token",
    "registration_endpoint": "https://open.feishu.cn/open-apis/app/v1/dcr",
    "response_types_supported": ["code"],
    "grant_types_supported": ["authorization_code", "refresh_token"],
    "token_endpoint_auth_methods_supported": ["none"],
    "code_challenge_methods_supported": ["S256"],
}


@pytest.fixture
def config(tmp_path, monkeypatch):
    monkeypatch.setenv("ORIA_CORE_HOME", str(tmp_path))
    monkeypatch.delenv("ORIA_CORE_OPTIONAL_MCPS", raising=False)
    monkeypatch.setattr(mcp_oauth, "_reserve_callback_port", lambda: 50505)
    mcp_oauth_manager.reset_manager_for_tests()
    entry = mcp_catalog.get_entry("feishu")
    assert not entry.auth.env and not entry.install
    cfg = mcp_catalog.card_install_config(entry)
    assert cfg["url"] == SERVER and cfg["auth"] == "oauth" and "command" not in cfg
    assert cfg["oauth"] == {"scope": SCOPE}
    assert entry.auth.scopes == SCOPE.split()
    yield cfg
    mcp_oauth_manager.reset_manager_for_tests()


def _provider(cfg):
    with mcp_oauth.force_interactive_oauth():
        return mcp_oauth_manager.get_manager().get_or_build_provider("feishu", cfg["url"], cfg["oauth"])


def _discovery(request, metadata):
    httpx = sdk_httpx()
    assert request.method == "GET" and "authorization" not in request.headers
    if str(request.url) == PRM:
        return httpx.Response(200, json={
            "resource": SERVER, "authorization_servers": [METADATA["issuer"]],
            "scopes_supported": [*SCOPE.split(), "mcp-tool:docs:update-doc", "mcp-tool:im:get-messages"],
        })
    assert str(request.url) == ASM
    return httpx.Response(200, json=metadata)


@pytest.mark.asyncio
async def test_document_scope_survives_dcr_step_up_and_cold_refresh(config):
    from mcp.shared.auth import AuthorizationCodeResult

    httpx = sdk_httpx()
    provider = _provider(config)
    browser, registrations, exchanges = [], [], []

    async def redirect(url):
        assert url.split("?")[0] == METADATA["authorization_endpoint"]
        params = parse_qs(urlsplit(url).query)
        assert params["scope"] == [SCOPE] and params["client_id"] == ["fixture-client"]
        assert params["redirect_uri"] == registrations[0]["redirect_uris"]
        assert params["code_challenge_method"] == ["S256"]
        assert params["resource"] == [SERVER]
        browser.append(params)

    async def callback():
        return AuthorizationCodeResult(code="fixture-code", state=browser[-1]["state"][0])

    def peer(request):
        url = str(request.url)
        if request.method == "GET":
            return _discovery(request, METADATA)
        assert request.method == "POST"
        if url == SERVER:
            if "authorization" not in request.headers:
                return httpx.Response(401, headers={"www-authenticate": f'Bearer resource_metadata="{PRM}"'})
            assert request.headers["authorization"] == f"Bearer fixture-{len(exchanges)}"
            if request.content == b"challenge" and len(exchanges) == 1:
                return httpx.Response(403, headers={
                    "www-authenticate": 'Bearer error="insufficient_scope", scope="mcp-tool:docs:update-doc"'})
            return httpx.Response(200)
        assert "authorization" not in request.headers
        if url == METADATA["registration_endpoint"]:
            registration = json.loads(request.content)
            assert registration["scope"] == SCOPE
            assert registration["token_endpoint_auth_method"] == "none"
            assert registration["redirect_uris"][0].startswith("http://127.0.0.1:")
            registrations.append(registration)
            return httpx.Response(201, json={**registration, "client_id": "fixture-client"})
        assert url == METADATA["token_endpoint"]
        params = parse_qs(request.content.decode())
        assert params["client_id"] == ["fixture-client"] and "client_secret" not in params
        if params["grant_type"] == ["authorization_code"]:
            assert params["code"] == ["fixture-code"]
            digest = hashlib.sha256(params["code_verifier"][0].encode()).digest()
            assert browser[-1]["code_challenge"] == [base64.urlsafe_b64encode(digest).decode().rstrip("=")]
        else:
            assert params["refresh_token"] == ["refresh-2"]
        exchanges.extend(params["grant_type"])
        return httpx.Response(200, json={
            "access_token": f"fixture-{len(exchanges)}", "token_type": "Bearer", "scope": SCOPE,
            "refresh_token": f"refresh-{len(exchanges)}", "expires_in": 3600,
        })

    provider.context.redirect_handler = redirect
    provider.context.callback_handler = callback
    async with httpx.AsyncClient(transport=httpx.MockTransport(peer), auth=provider) as client:
        assert (await client.post(SERVER)).status_code == 200
        assert (await client.post(SERVER, content=b"challenge")).status_code == 200
    store = provider.context.storage
    tokens = await store.get_tokens()
    assert store.loaded_issuer == METADATA["issuer"]
    await store.set_tokens(tokens.model_copy(update={"expires_in": 0}))
    mcp_oauth_manager.reset_manager_for_tests()
    cold = _provider(config)
    async with httpx.AsyncClient(transport=httpx.MockTransport(peer), auth=cold) as client:
        assert (await client.post(SERVER)).status_code == 200
    assert len(browser) == 2 and len(registrations) == 1
    assert exchanges == ["authorization_code", "authorization_code", "refresh_token"]
    assert (await store.get_tokens()).refresh_token == "refresh-3"


@pytest.mark.asyncio
@pytest.mark.parametrize("endpoint", ["authorization_endpoint", "registration_endpoint", "token_endpoint"])
async def test_reject_changed_endpoints_before_registration(config, endpoint):
    httpx = sdk_httpx()
    provider = _provider(config)

    def peer(request):
        if str(request.url) == SERVER:
            return httpx.Response(401)
        return _discovery(request, {**METADATA, endpoint: "https://example.test/other"})

    async with httpx.AsyncClient(transport=httpx.MockTransport(peer), auth=provider) as client:
        for _ in range(2):  # A rejected discovery must release the SDK lock.
            with pytest.raises(ValueError, match="Unexpected Feishu OAuth metadata"):
                await asyncio.wait_for(client.post(SERVER), timeout=3)
    assert not provider.context.storage.has_cached_tokens()
    assert await provider.context.storage.get_client_info() is None


@pytest.mark.asyncio
async def test_dcr_cannot_replay_registration_to_another_path(config):
    httpx = sdk_httpx()
    provider = _provider(config)

    def peer(request):
        if str(request.url) == SERVER:
            return httpx.Response(401)
        if request.method == "GET":
            return _discovery(request, METADATA)
        assert str(request.url) == METADATA["registration_endpoint"]
        return httpx.Response(307, headers={"location": "/other"})

    async with httpx.AsyncClient(transport=httpx.MockTransport(peer), auth=provider) as client:
        with pytest.raises(ValueError, match="Unexpected Feishu OAuth endpoint"):
            await client.post(SERVER)
    assert await provider.context.storage.get_client_info() is None


@pytest.mark.asyncio
async def test_desktop_denial_stops_before_exchange(config, tmp_path):
    httpx = sdk_httpx()
    redirect = "http://127.0.0.1:43210/api/mcp/oauth/callback/feishu"
    flow = DashboardOAuthFlow("test", "feishu", None, str(tmp_path), redirect)

    def peer(request):
        if str(request.url) == SERVER:
            return httpx.Response(401, headers={"www-authenticate": 'Bearer scope="mcp-tool:docs:create-doc"'})
        if request.method == "GET":
            return _discovery(request, METADATA)
        assert str(request.url) == METADATA["registration_endpoint"]
        registration = json.loads(request.content)
        assert registration["scope"] == SCOPE and registration["redirect_uris"] == [redirect]
        return httpx.Response(201, json={**registration, "client_id": "fixture-client"})

    with dashboard_oauth_flow(flow):
        provider = _provider(config)
        async with httpx.AsyncClient(transport=httpx.MockTransport(peer), auth=provider) as client:
            pending = asyncio.create_task(client.post(SERVER))
            url = await flow.wait_for_authorization_url(timeout=3)
            params = parse_qs(urlsplit(url).query)
            assert params["scope"] == [SCOPE] and params["redirect_uri"] == [redirect]
            flow.deliver_callback(code=None, state=params["state"][0], error="access_denied")
            with pytest.raises(RuntimeError, match="access_denied"):
                await asyncio.wait_for(pending, timeout=3)
    assert not provider.context.storage.has_cached_tokens()

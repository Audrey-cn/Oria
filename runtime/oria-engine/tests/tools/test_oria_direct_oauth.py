"""Drive the bundled OAuth clients through the real SDK with an offline HTTP peer."""

from __future__ import annotations

import asyncio
import base64
import hashlib
import json
import socket
from urllib.parse import parse_qs, urlsplit

import pytest

from oria_core_cli import mcp_catalog
from oria_core_cli.mcp_config import _resolve_mcp_server_config
from tools import mcp_oauth, mcp_oauth_manager
from tools.mcp_dashboard_oauth import DashboardOAuthFlow, dashboard_oauth_flow
from tools.mcp_tool import sdk_httpx


GOOGLE = {
    "gmail": ("gmail", "gmail.readonly", "search_threads"),
    "google-calendar": ("calendar", "calendar.calendarlist.readonly calendar.events.readonly calendar.events.freebusy",
                        "list_events"),
    "google-drive": ("drive", "drive.readonly", "search_files"),
    "google-docs": ("docs", "documents.readonly", "read_doc"),
    "google-sheets": ("sheets", "spreadsheets.readonly", "get_values"),
}
GOOGLE_ID = "GOOGLE_WORKSPACE_MCP_CLIENT_ID"
GOOGLE_SECRET = "GOOGLE_WORKSPACE_MCP_CLIENT_SECRET"
PUBLIC_ID = ("1234567890-testclient." + "apps.googleusercontent.com")
OAUTH_CLIENT = {GOOGLE_ID: "fixture-id", GOOGLE_SECRET: "fixture-secret"}


@pytest.fixture(autouse=True)
def _isolated(tmp_path, monkeypatch):
    monkeypatch.setenv("ORIA_CORE_HOME", str(tmp_path))
    monkeypatch.delenv("ORIA_CORE_OPTIONAL_MCPS", raising=False)
    monkeypatch.delenv("ORIA_GOOGLE_DESKTOP_CLIENT_ID", raising=False)
    mcp_oauth_manager.reset_manager_for_tests()
    yield
    mcp_oauth_manager.reset_manager_for_tests()


def _config(name, home):
    from agent.secret_scope import reset_secret_scope, set_secret_scope

    entry = mcp_catalog.get_entry(name)
    assert entry.auth.type == "oauth" and entry.install is None
    assert entry.transport.type == "http" and not entry.transport.command
    cfg = mcp_catalog.card_install_config(entry)
    assert cfg["oauth"]["scope"].split() == entry.auth.scopes
    env = {spec.name: ("fixture-secret" if spec.name.endswith("_SECRET") else "fixture-id")
           for spec in entry.auth.env}
    assert "fixture-" not in json.dumps(cfg)
    token = set_secret_scope(env, profile_home=str(home))
    try:
        return _resolve_mcp_server_config(cfg)
    finally:
        reset_secret_scope(token)


def test_workspace_client_reused_in_profile_without_inlining_credentials(tmp_path, monkeypatch):
    from oria_core_cli import config
    from tools.connectors.mcp import _CatalogBackend

    monkeypatch.setattr(mcp_catalog, "_probe_tools", lambda *_: None)
    monkeypatch.setattr(mcp_catalog, "_prompt_input", lambda *_a, **_kw: pytest.fail("unexpected credential prompt"))
    for key, value in OAUTH_CLIENT.items():
        config.save_env_value(key, value)
    for name in GOOGLE:
        assert not _CatalogBackend().required_env(name)
        mcp_catalog.install_entry(mcp_catalog.get_entry(name))
    raw = (tmp_path / "config.yaml").read_text()
    assert "fixture-" not in raw
    for key in OAUTH_CLIENT:
        assert raw.count("${" + key + "}") == len(GOOGLE)


def test_missing_profile_does_not_reuse_process_or_cached_client(tmp_path, monkeypatch):
    from agent.secret_scope import reset_secret_scope, set_secret_scope

    cfg = _config("gmail", tmp_path)
    manager = mcp_oauth_manager.get_manager()
    with mcp_oauth.force_interactive_oauth():
        original = manager.get_or_build_provider("gmail", cfg["url"], cfg["oauth"])
        for key, value in OAUTH_CLIENT.items():
            monkeypatch.setenv(key, value)
        profile = set_secret_scope({}, profile_home=str(tmp_path), authoritative=True)
        try:
            unresolved = _resolve_mcp_server_config(mcp_catalog.card_install_config(mcp_catalog.get_entry("gmail")))
        finally:
            reset_secret_scope(profile)
        with pytest.raises(ValueError, match="active profile"):
            manager.get_or_build_provider("gmail", cfg["url"], unresolved["oauth"])
        cfg["oauth"]["client_secret"] = "rotated"
        assert manager.get_or_build_provider("gmail", cfg["url"], cfg["oauth"]) is not original


@pytest.mark.asyncio
@pytest.mark.parametrize(("name", "desktop"), [
    *((name, False) for name in [*GOOGLE, "x", "github"]),
    *((name, True) for name in [*GOOGLE, "x"]),
])
async def test_native_pkce_scope_exchange_and_reconnect(name, desktop, tmp_path, monkeypatch):
    from mcp.shared.auth import AuthorizationCodeResult

    httpx = sdk_httpx()
    client_id = PUBLIC_ID if desktop else "fixture-id"
    if desktop and name == "x":
        client_id = "fixturePublicXClientId"
        monkeypatch.setenv("ORIA_X_DESKTOP_CLIENT_ID", client_id)
        cfg = mcp_catalog.desktop_http_login(mcp_catalog.get_entry(name))
    elif desktop:
        monkeypatch.setenv("ORIA_GOOGLE_DESKTOP_CLIENT_ID", PUBLIC_ID)
        cfg = mcp_catalog.google_desktop_config(mcp_catalog.get_entry(name))
    else:
        cfg = _config(name, tmp_path)
    server = cfg["url"]
    if name in GOOGLE:
        product, suffixes, tool = GOOGLE[name]
        assert server == f"https://{product}mcp.googleapis.com/mcp/v1"
        assert tool in cfg["tools"]["include"]
        scope = " ".join("https://www.googleapis.com/auth/" + s for s in suffixes.split())
        issuer = "https://accounts.google.com"
        authorize = issuer + "/o/oauth2/v2/auth"
        endpoint = "https://oauth2.googleapis.com/token"
    elif name == "x":
        assert server == "https://api.x.com/mcp?read_only=true"
        scope = "tweet.read users.read offline.access"
        issuer = "https://api.x.com"
        authorize = "https://x.com/i/oauth2/authorize"
        endpoint = issuer + "/2/oauth2/token"
    else:
        assert server == "https://api.githubcopilot.com/mcp/readonly"
        scope = "read:user"
        issuer = "https://github.com/login/oauth"
        authorize = issuer + "/authorize"
        endpoint = issuer + "/access_token"
    assert cfg["oauth"]["scope"] == scope
    browser = []
    exchanges = []

    async def redirect(url):
        browser.append(url)
        assert url.split("?")[0] == authorize
        params = parse_qs(urlsplit(url).query)
        assert params["scope"] == [scope]
        assert params["redirect_uri"] == ["http://127.0.0.1:27891/callback"]
        assert params["client_id"] == [client_id] and "fixture-secret" not in url
        assert params["code_challenge_method"] == ["S256"]
        if name in GOOGLE:
            assert params["access_type"] == ["offline"] and params["prompt"] == ["consent"]

    async def callback():
        return AuthorizationCodeResult(code="fixture-code", state=parse_qs(urlsplit(browser[-1]).query)["state"][0])

    def peer(request):
        url = str(request.url)
        if url == server:
            if "authorization" not in request.headers:
                assert name not in GOOGLE, "Workspace allows anonymous discovery, which is not proof of login"
                return httpx.Response(401, headers={"www-authenticate": 'Bearer scope="write admin"'})
            assert request.headers["authorization"] == "Bearer fixture-access"
            return httpx.Response(200, json={"ok": True})
        if "/.well-known/oauth-protected-resource" in url:
            return httpx.Response(200, json={"resource": server.split("?")[0], "authorization_servers": [issuer],
                                             "scopes_supported": ["read", "write", "admin"]})
        if "/.well-known/oauth-authorization-server" in url:
            return httpx.Response(200, json={"issuer": issuer, "authorization_endpoint": authorize,
                                             "token_endpoint": endpoint, "code_challenge_methods_supported": ["S256"]})
        assert url == endpoint
        assert request.method == "POST" and "authorization" not in request.headers
        params = parse_qs(request.content.decode())
        assert params["client_id"] == [client_id]
        if desktop or name == "x":
            assert "client_secret" not in params
        else:
            assert params["client_secret"] == ["fixture-secret"]
        if name == "github":
            assert request.headers["accept"] == "application/json"
        if params["grant_type"] == ["authorization_code"]:
            digest = hashlib.sha256(params["code_verifier"][0].encode()).digest()
            assert base64.urlsafe_b64encode(digest).decode().rstrip("=") == (
                parse_qs(urlsplit(browser[-1]).query)["code_challenge"][0])
        else:
            assert params["refresh_token"] == ["fixture-refresh"]
        exchanges.extend(params["grant_type"])
        return httpx.Response(200, json={"access_token": "fixture-access", "token_type": "bearer",
                                         "expires_in": 3600, "refresh_token": "fixture-refresh", "scope": scope})

    with mcp_oauth.force_interactive_oauth():
        provider = mcp_oauth_manager.get_manager().get_or_build_provider(name, server, cfg["oauth"])
    provider.context.redirect_handler = redirect
    provider.context.callback_handler = callback
    async with httpx.AsyncClient(transport=httpx.MockTransport(peer), auth=provider) as client:
        assert (await client.post(server)).status_code == 200
        assert (await client.post(server)).status_code == 200
        provider.context.token_expiry_time = 1
        assert (await client.post(server)).status_code == 200
    assert len(browser) == 1
    assert exchanges == ["authorization_code", "refresh_token"]
    assert (await provider.context.storage.get_tokens()).access_token == "fixture-access"


@pytest.mark.asyncio
async def test_cancel_pinned_callback_releases_port(tmp_path):
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    flow = DashboardOAuthFlow("id", "gmail", None, str(tmp_path), f"http://127.0.0.1:{port}/callback")
    with mcp_oauth.force_interactive_oauth(), dashboard_oauth_flow(flow):
        waiting = asyncio.create_task(mcp_oauth._make_callback_waiter(port, timeout=30)())
        await asyncio.sleep(0)
        flow.mark_error("cancelled", cancelled=True)
        with pytest.raises(mcp_oauth.OAuthNonInteractiveError, match="cancelled"):
            await asyncio.wait_for(waiting, 3)
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", port))


def test_desktop_install_shares_only_the_google_application(tmp_path, monkeypatch):
    from fastapi.testclient import TestClient
    from oria_core_cli.web_server import _SESSION_TOKEN, app

    monkeypatch.setattr(mcp_catalog, "_probe_tools", lambda *_: None)
    monkeypatch.setattr(mcp_catalog, "_prompt_input", lambda *_a, **_kw: pytest.fail("unexpected prompt"))
    with TestClient(app, headers={"X-Oria-Core-Session-Token": _SESSION_TOKEN}) as client:
        for name, credentials in (("gmail", OAUTH_CLIENT), ("google-docs", {})):
            result = client.post("/api/mcp/catalog/install", json={"name": name, "env": credentials})
            assert result.status_code == 200
            assert "fixture-" not in result.text
        env = client.get("/api/env").json()
        assert all(env[key]["is_set"] for key in OAUTH_CLIENT)
        assert "fixture-secret" not in json.dumps(env)
        servers = client.get("/api/mcp/servers")
        assert servers.status_code == 200 and "fixture-" not in servers.text
        assert not (tmp_path / "mcp-tokens" / "google-docs.json").exists()
    raw = (tmp_path / "config.yaml").read_text()
    assert "fixture-secret" not in raw and raw.count("${" + GOOGLE_SECRET + "}") == 2


@pytest.mark.asyncio
async def test_discovery_cannot_send_github_secret_to_an_untrusted_token_endpoint(tmp_path):
    from mcp.shared.auth import OAuthMetadata

    cfg = _config("github", tmp_path)
    with mcp_oauth.force_interactive_oauth():
        provider = mcp_oauth_manager.get_manager().get_or_build_provider("github", cfg["url"], cfg["oauth"])
    await provider._initialize()
    provider.context.oauth_metadata = OAuthMetadata(
        issuer="https://github.com/login/oauth",
        authorization_endpoint="https://github.com/login/oauth/authorize",
        token_endpoint="https://github.com.example.test/token",
    )
    with pytest.raises(ValueError, match="Expected OAuth endpoint") as error:
        await provider._exchange_token_authorization_code("code", "verifier")
    assert "fixture-secret" not in str(error.value)


@pytest.mark.asyncio
async def test_invalid_state_aborts_workspace_login_and_unlocks_next_attempt(tmp_path):
    from mcp.client.auth.oauth2 import OAuthFlowError
    from mcp.shared.auth import AuthorizationCodeResult

    cfg = _config("google-sheets", tmp_path)
    with mcp_oauth.force_interactive_oauth():
        provider = mcp_oauth_manager.get_manager().get_or_build_provider("google-sheets", cfg["url"], cfg["oauth"])

    async def redirect(_url):
        pass

    async def callback():
        return AuthorizationCodeResult(code="wrong-code", state="wrong-state")

    provider.context.redirect_handler = redirect
    provider.context.callback_handler = callback
    httpx = sdk_httpx()
    for _ in range(2):
        flow = provider.async_auth_flow(httpx.Request("POST", cfg["url"]))
        with pytest.raises(OAuthFlowError, match="State parameter mismatch"):
            await asyncio.wait_for(flow.__anext__(), timeout=2)
        assert not provider.context.storage.has_cached_tokens()

def test_desktop_sign_in_explicit_and_scoped_to_bundled_google_services(tmp_path, monkeypatch):
    from fastapi.testclient import TestClient
    from oria_core_cli.web_server import _SESSION_TOKEN, app

    def install(name, **kwargs):
        return client.post("/api/mcp/catalog/install", json={"name": name, "browser_sign_in": True, **kwargs})

    def available():
        rows = client.get("/api/mcp/catalog").json()["entries"]
        return {e["name"] for e in rows if e.get("browser_sign_in") == "google"}

    monkeypatch.setattr(mcp_catalog, "_probe_tools", lambda *_: pytest.fail("unexpected external probe"))
    with TestClient(app, headers={"X-Oria-Core-Session-Token": _SESSION_TOKEN}) as client:
        assert not available()
        assert install("gmail").status_code == 400
        monkeypatch.setenv("ORIA_GOOGLE_DESKTOP_CLIENT_ID", "fake.invalid.example")
        assert not available()
        monkeypatch.setenv("ORIA_GOOGLE_DESKTOP_CLIENT_ID", PUBLIC_ID)
        assert available() == set(GOOGLE)
        assert install("gmail", env=OAUTH_CLIENT).status_code == 400
        assert install("gmail?bad").status_code >= 400
        assert install("gmail", enable=False).status_code == 400
        assert install("google-docs", profile="missing").status_code >= 400
        for name in GOOGLE:
            response = install(name)
            assert response.status_code == 200, response.text
            assert install(name).status_code == 409
            assert install(name, browser_sign_in=False, env=OAUTH_CLIENT).status_code == 409
        assert not available()
    raw = (tmp_path / "config.yaml").read_text()
    assert "client_secret" not in raw and GOOGLE_SECRET not in raw
    assert raw.count(PUBLIC_ID) == len(GOOGLE)
    assert "fixture-" not in raw
    assert not (tmp_path / ".env").exists() or "GOOGLE_WORKSPACE" not in (tmp_path / ".env").read_text()


def test_desktop_sign_in_rejects_wrong_endpoint_scope_or_custom_manifest(monkeypatch, tmp_path):
    from dataclasses import replace

    monkeypatch.setenv("ORIA_GOOGLE_DESKTOP_CLIENT_ID", PUBLIC_ID)
    entry = mcp_catalog.get_entry("gmail")
    assert mcp_catalog.google_desktop_config(entry)
    assert not mcp_catalog.google_desktop_config(replace(entry, name="github"))
    assert not mcp_catalog.google_desktop_config(replace(entry, transport=replace(entry.transport, url="https://example.org")))
    assert not mcp_catalog.google_desktop_config(replace(entry, auth=replace(entry.auth, scopes=["write"])))
    assert not mcp_catalog.google_desktop_config(replace(entry, manifest_path=None))
    manifest = tmp_path / "gmail" / "manifest.yaml"
    manifest.parent.mkdir()
    manifest.write_bytes(entry.manifest_path.read_bytes())
    monkeypatch.setenv("ORIA_CORE_OPTIONAL_MCPS", str(tmp_path))
    assert mcp_catalog._catalog_root() == tmp_path
    assert not mcp_catalog.google_desktop_config(replace(entry, manifest_path=manifest))


@pytest.mark.parametrize("key", ["ORIA_GOOGLE_DESKTOP_CLIENT_ID", "ORIA_GOOGLE_DESKTOP_CLIENT_SECRET", "ORIA_MICROSOFT_DESKTOP_CLIENT_ID",
                                  "ORIA_X_DESKTOP_CLIENT_ID", "ORIA_GITHUB_DESKTOP_CLIENT_ID"])
def test_profile_files_and_secrets_cannot_supply_desktop_registration(tmp_path, monkeypatch, key):
    import os

    from agent.secret_scope import build_profile_secret_scope
    from oria_core_cli.config import validate_env_var_name_for_write
    from oria_core_cli.env_loader import _load_dotenv_with_fallback, _publish_staged_env

    with pytest.raises(ValueError, match="denylist"):
        validate_env_var_name_for_write(key)
    path = tmp_path / ".env"
    path.write_text(f"{key}=from-profile\nNORMAL_TEST_SETTING=ok\n")
    monkeypatch.delenv(key, raising=False)
    monkeypatch.setenv("NORMAL_TEST_SETTING", "before")
    _load_dotenv_with_fallback(path, override=True)
    assert key not in os.environ
    assert key not in build_profile_secret_scope(tmp_path)
    assert os.environ["NORMAL_TEST_SETTING"] == "ok"
    monkeypatch.setenv(key, "from-package")
    _load_dotenv_with_fallback(path, override=True)
    _publish_staged_env({key: "from-source"}, dict(os.environ))
    assert os.environ[key] == "from-package"


@pytest.mark.asyncio
@pytest.mark.parametrize("name", ["feishu", "x"])
async def test_excess_returned_grant_cannot_replace_saved_or_live_tokens(name, tmp_path, monkeypatch):
    from mcp.client.auth.oauth2 import OAuthTokenError
    from mcp.shared.auth import OAuthToken

    monkeypatch.setenv("ORIA_CORE_HOME", str(tmp_path))
    monkeypatch.setenv("ORIA_X_DESKTOP_CLIENT_ID", "PublicXClientExample")
    entry = mcp_catalog.get_entry(name)
    config = mcp_catalog.desktop_http_login(entry) if name == "x" else mcp_catalog.card_install_config(entry)
    mcp_oauth_manager.reset_manager_for_tests()
    try:
        with mcp_oauth.force_interactive_oauth():
            provider = mcp_oauth_manager.get_manager().get_or_build_provider(name, config["url"], config["oauth"])
        scope = " ".join(reversed(entry.auth.scopes))
        saved = OAuthToken(access_token="old", refresh_token="old-refresh", token_type="Bearer", scope=scope)
        await provider._store_tokens(saved)
        for handler in (provider._handle_token_response, provider._handle_refresh_response):
            response = sdk_httpx().Response(200, json={
                "access_token": "new", "scope": scope + " write", "token_type": "Bearer",
            })
            with pytest.raises(OAuthTokenError, match="Additional permissions"):
                await handler(response)
            assert provider.context.current_tokens.access_token == "old"
            assert (await provider.context.storage.get_tokens()).access_token == "old"
    finally:
        mcp_oauth_manager.reset_manager_for_tests()


DESKTOP_SECRET = ("GOCSPX-" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4")[:35]


def _google_provider_context(client=PUBLIC_ID):
    from types import SimpleNamespace

    from mcp.shared.auth import OAuthClientInformationFull

    info = OAuthClientInformationFull(
        client_id=client, redirect_uris=["http://127.0.0.1:27891/callback"], token_endpoint_auth_method="none"
    )
    return SimpleNamespace(server_url="https://gmailmcp.googleapis.com/mcp/v1", client_info=info)


def _sdk_token_body(info, grant="authorization_code"):
    from mcp.client.auth.oauth2 import OAuthContext

    ctx = OAuthContext.__new__(OAuthContext)
    ctx.client_info = info
    data, headers = ctx.prepare_token_auth({"grant_type": grant, "client_id": info.client_id}, {})
    return data, headers


@pytest.mark.parametrize("grant", ["authorization_code", "refresh_token"])
def test_google_desktop_secret_reaches_sdk_token_request_when_configured(monkeypatch, grant):
    from tools import oria_direct_oauth as direct

    monkeypatch.setenv("ORIA_GOOGLE_DESKTOP_CLIENT_ID", PUBLIC_ID)
    monkeypatch.setenv("ORIA_GOOGLE_DESKTOP_CLIENT_SECRET", DESKTOP_SECRET)
    context = _google_provider_context()
    direct.apply_google_desktop_secret(context)
    data, headers = _sdk_token_body(context.client_info, grant)
    assert data["client_secret"] == DESKTOP_SECRET and data["client_id"] == PUBLIC_ID
    assert "Authorization" not in headers


def test_google_desktop_secret_absent_malformed_or_foreign_is_not_sent(monkeypatch):
    from tools import oria_direct_oauth as direct

    monkeypatch.setenv("ORIA_GOOGLE_DESKTOP_CLIENT_ID", PUBLIC_ID)
    monkeypatch.delenv("ORIA_GOOGLE_DESKTOP_CLIENT_SECRET", raising=False)
    context = _google_provider_context()
    direct.apply_google_desktop_secret(context)
    assert "client_secret" not in _sdk_token_body(context.client_info)[0]
    for bad in ("fixture-secret", ("GOCSPX-" + "short"), DESKTOP_SECRET + "x", "gocspx-" + DESKTOP_SECRET[7:]):
        monkeypatch.setenv("ORIA_GOOGLE_DESKTOP_CLIENT_SECRET", bad)
        context = _google_provider_context()
        direct.apply_google_desktop_secret(context)
        assert "client_secret" not in _sdk_token_body(context.client_info)[0]
    monkeypatch.setenv("ORIA_GOOGLE_DESKTOP_CLIENT_SECRET", DESKTOP_SECRET)
    context = _google_provider_context(client=("999-other." + "apps.googleusercontent.com"))
    direct.apply_google_desktop_secret(context)
    assert "client_secret" not in _sdk_token_body(context.client_info)[0]
    # Public desktop credentials still validate without any configured secret.
    cfg = {"client_id": PUBLIC_ID, "token_endpoint_auth_method": "none", "scope": "s"}
    direct.validate_credentials("https://gmailmcp.googleapis.com/mcp/v1", cfg)


def test_google_desktop_secret_is_never_persisted_to_client_json(monkeypatch, tmp_path):
    from mcp.shared.auth import OAuthClientInformationFull

    from tools import oria_direct_oauth as direct

    monkeypatch.setenv("ORIA_GOOGLE_DESKTOP_CLIENT_ID", PUBLIC_ID)
    monkeypatch.setenv("ORIA_GOOGLE_DESKTOP_CLIENT_SECRET", DESKTOP_SECRET)
    context = _google_provider_context()
    direct.apply_google_desktop_secret(context)
    assert context.client_info.client_secret == DESKTOP_SECRET
    storage = mcp_oauth.OriaCoreTokenStorage("gmail")
    asyncio.run(storage.set_client_info(context.client_info))
    raw = storage._client_info_path().read_text()
    assert DESKTOP_SECRET not in raw and "client_secret" not in raw
    assert json.loads(raw)["token_endpoint_auth_method"] == "none"
    # A record that already carries the secret is scrubbed on load.
    stale = json.loads(raw) | {"client_secret": DESKTOP_SECRET, "token_endpoint_auth_method": "client_secret_post"}
    storage._client_info_path().write_text(json.dumps(stale))
    loaded = asyncio.run(storage.get_client_info())
    assert isinstance(loaded, OAuthClientInformationFull) and loaded.client_secret is None
    assert DESKTOP_SECRET not in storage._client_info_path().read_text()


def test_google_desktop_secret_keeps_origin_check_and_is_launch_only(monkeypatch):
    import httpx

    from oria_core_constants import is_launch_only_env_key
    from tools import oria_direct_oauth as direct

    monkeypatch.setenv("ORIA_GOOGLE_DESKTOP_CLIENT_ID", PUBLIC_ID)
    monkeypatch.setenv("ORIA_GOOGLE_DESKTOP_CLIENT_SECRET", DESKTOP_SECRET)
    context = _google_provider_context()
    context.client_metadata = type("M", (), {"scope": "s"})()
    evil = httpx.Request("POST", "https://evil.example/token", data={"client_id": PUBLIC_ID})
    with pytest.raises(ValueError) as caught:
        direct.prepare_token_request(context, evil)
    assert DESKTOP_SECRET not in str(caught.value)
    assert is_launch_only_env_key("ORIA_GOOGLE_DESKTOP_CLIENT_SECRET")


def test_google_desktop_secret_is_redacted_in_logs():
    from agent.redact import redact_sensitive_text

    for text in (f"token request failed for {DESKTOP_SECRET}", f"ORIA_GOOGLE_DESKTOP_CLIENT_SECRET={DESKTOP_SECRET}"):
        assert DESKTOP_SECRET not in redact_sensitive_text(text, force=True)

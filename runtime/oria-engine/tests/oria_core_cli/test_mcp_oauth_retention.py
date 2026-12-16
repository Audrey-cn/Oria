"""Offline dashboard reauthorization with the SDK's real client preregistration."""
import asyncio

import pytest
from mcp.shared.auth import OAuthToken

from oria_core_cli import mcp_catalog, mcp_config, web_server_mcp
from tools import mcp_oauth, mcp_oauth_manager
from tools.mcp_dashboard_oauth import DashboardOAuthFlow


def _grant(storage, label):
    asyncio.run(storage.set_tokens(OAuthToken(
        access_token=label, refresh_token="refresh-" + label, token_type="Bearer", expires_in=3600)))


def _provider(name, cfg):
    with mcp_oauth.force_interactive_oauth():
        return mcp_oauth_manager.get_manager().get_or_build_provider(name, cfg["url"], cfg.get("oauth"))


@pytest.fixture
def gmail(tmp_path, monkeypatch):
    monkeypatch.setenv("ORIA_CORE_HOME", str(tmp_path))
    monkeypatch.setenv("ORIA_GOOGLE_DESKTOP_CLIENT_ID", ("1234567890-testclient." + "apps.googleusercontent.com"))
    monkeypatch.delenv("ORIA_CORE_OPTIONAL_MCPS", raising=False)
    mcp_oauth_manager.reset_manager_for_tests()
    cfg = mcp_catalog.google_desktop_config(mcp_catalog.get_entry("gmail"))
    assert mcp_config._save_mcp_server("gmail", cfg)
    flow = DashboardOAuthFlow("test", "gmail", None, str(tmp_path), "http://127.0.0.1:27891/callback")
    yield flow, cfg, mcp_oauth.OriaCoreTokenStorage("gmail", oria_core_home=tmp_path)
    mcp_oauth_manager.reset_manager_for_tests()


@pytest.mark.parametrize("failure", ["declined", "cancelled", "no-token", "probe-error"])
def test_unsuccessful_reauth_keeps_live_grant_after_restart(gmail, monkeypatch, failure):
    flow, cfg, live = gmail
    old = _provider("gmail", cfg)
    _grant(old.context.storage, "previous")
    before = live.snapshot()

    def probe(name, config, **kwargs):
        storage = _provider(name, config).context.storage
        assert not storage.has_cached_tokens()
        asyncio.run(flow.publish_authorization_url("https://example.invalid/authorize?state=one"))
        if failure == "declined":
            raise RuntimeError("declined")
        if failure != "no-token":
            _grant(storage, "late")
        if failure == "cancelled":
            flow.mark_error("Cancelled by user", cancelled=True)
        if failure == "probe-error":
            raise RuntimeError("unavailable")
        return [("search_threads", "")]

    monkeypatch.setattr(mcp_config, "_probe_single_server", probe)
    web_server_mcp._run_dashboard_mcp_oauth(flow, cfg)
    assert flow.worker_done and flow.status == "error"
    assert live.snapshot() == before
    assert _provider("gmail", cfg) is old
    mcp_oauth_manager.reset_manager_for_tests()
    cold = _provider("gmail", cfg).context.storage
    assert asyncio.run(cold.get_tokens()).refresh_token == "refresh-previous"


@pytest.mark.parametrize("change", ["remove", "reinstall", "replace", "disable", "newer", "success"])
def test_publish_only_to_original_active_installation(gmail, tmp_path, monkeypatch, change):
    flow, cfg, live = gmail
    other = mcp_oauth.OriaCoreTokenStorage("gmail", oria_core_home=tmp_path / "other")
    _grant(other, "other")
    config_file = tmp_path / "config.yaml"
    before = config_file.stat().st_mtime_ns
    replacement = {**cfg, "url": "https://example.invalid/changed"}

    def probe(name, config, **kwargs):
        storage = _provider(name, config).context.storage
        asyncio.run(flow.publish_authorization_url("https://example.invalid/authorize?state=test"))
        if change in {"remove", "reinstall"}:
            assert mcp_config._remove_mcp_server(name)
            if change == "reinstall":
                assert mcp_config._save_mcp_server(name, cfg)
        if change == "replace":
            assert mcp_config._replace_mcp_servers({name: replacement}) == (True, [])
        if change == "disable":
            assert mcp_config._save_mcp_server(name, {**cfg, "enabled": False})
        if change == "newer":
            _grant(live, "newer")
        _grant(storage, "late")
        return [("search_threads", "")]

    monkeypatch.setattr(mcp_config, "_probe_single_server", probe)
    web_server_mcp._run_dashboard_mcp_oauth(flow, cfg)
    installed = mcp_config._get_mcp_servers().get("gmail")
    assert installed == {"remove": None, "replace": replacement, "disable": {**cfg, "enabled": False}}.get(change, cfg)
    assert flow.worker_done
    assert flow.status == ("approved" if change == "success" else "error")
    assert asyncio.run(other.get_tokens()).access_token == "other"
    if change in {"success", "newer"}:
        assert config_file.stat().st_mtime_ns == before
        assert asyncio.run(live.get_tokens()).access_token == ("late" if change == "success" else "newer")
    else:
        assert not live.snapshot()


@pytest.mark.parametrize("action", ["delete", "replace", "change-url"])
def test_retire_removed_oauth_installation(gmail, action):
    _, cfg, live = gmail
    old = _provider("gmail", cfg)
    _grant(old.context.storage, "previous")
    assert mcp_config._replace_mcp_servers({"gmail": {**cfg, "enabled": False}}) == (True, [])
    assert live.has_cached_tokens()
    if action == "delete":
        assert mcp_config._remove_mcp_server("gmail")
    else:
        servers = {} if action == "replace" else {"gmail": {**cfg, "url": "https://example.invalid/changed"}}
        assert mcp_config._replace_mcp_servers(servers) == (True, [])
    assert not live.snapshot()
    assert mcp_config._save_mcp_server("gmail", cfg)
    assert _provider("gmail", cfg) is not old
    assert not live.has_cached_tokens()


@pytest.mark.parametrize("action", ["cancel", "toggle", "reinstall", "success"])
def test_dashboard_worker_exchange_on_mcp_loop(gmail, monkeypatch, action):
    """Exercise the HTTP routes, profile scope, real worker and dedicated MCP
    loop. Substitute only the network peer and pause the final token write."""
    import threading
    from types import SimpleNamespace
    from fastapi.testclient import TestClient
    from oria_core_cli.web_server import app, _SESSION_HEADER_NAME, _SESSION_TOKEN
    from tools.mcp_dashboard_oauth import get_dashboard_oauth_flow

    _, cfg, live = gmail
    cfg = {**cfg, "enabled": True}
    assert mcp_config._save_mcp_server("gmail", cfg)
    old = _provider("gmail", cfg)
    _grant(old.context.storage, "previous")
    before = live.snapshot()
    resumed, waiting = threading.Event(), threading.Event()

    async def connect(name, config):
        flow = get_dashboard_oauth_flow()
        provider = _provider(name, config)
        assert provider is not old
        assert not provider.context.storage.has_cached_tokens()
        await flow.publish_authorization_url("https://example.invalid/authorize?state=test")
        waiting.set()
        assert await asyncio.to_thread(resumed.wait, 8)
        await provider.context.storage.set_tokens(OAuthToken(
            access_token="late", token_type="Bearer", refresh_token="fresh", expires_in=3600))
        return SimpleNamespace(_tools=[], shutdown=shutdown)

    async def shutdown():
        pass

    monkeypatch.setattr("tools.mcp_tool_discovery._connect_server", connect)
    monkeypatch.setattr("tools.mcp_tool_loop.reconnect_mcp_server", lambda name: None)
    client = TestClient(app, headers={_SESSION_HEADER_NAME: _SESSION_TOKEN})
    url = "/api/mcp/servers/gmail"
    result = client.post(url + "/auth")
    assert result.status_code == 200, result.text
    flow = web_server_mcp._mcp_oauth_flows[result.json()["flow_id"]]
    try:
        assert result.json()["status"] == "authorization_required", result.text
        assert waiting.wait(5)
        assert live.snapshot() == before
        if action == "cancel":
            assert client.delete("/api/mcp/oauth/flows/" + flow.flow_id).json()["status"] == "error"
        elif action == "toggle":
            for enabled in (False, True):
                assert client.put(url + "/enabled", json={"enabled": enabled}).status_code == 200
        elif action == "reinstall":
            assert client.delete(url).status_code == 200
            assert client.post("/api/mcp/catalog/install", json={
                "name": "gmail", "browser_sign_in": True, "enable": True}).status_code == 200
            assert not live.snapshot()
            _grant(live, "new-install")
        if action != "success":
            assert flow.cancelled and flow.status == "error"
    finally:
        resumed.set()
        assert flow._worker_done.wait(10)
        web_server_mcp._mcp_oauth_flows.pop(flow.flow_id)
    assert flow.status == ("approved" if action == "success" else "error"), flow.snapshot()
    expected = {"success": "late", "reinstall": "new-install"}.get(action, "previous")
    assert asyncio.run(live.get_tokens()).access_token == expected
    assert not list(live._tokens_path().parent.glob(".signin-*"))
    assert not live._pending_path().exists()


@pytest.mark.parametrize("can_save", [False, True])
def test_legacy_url_first_login_commits_config_with_grant(gmail, monkeypatch, can_save):
    flow, _, live = gmail
    original = {"url": "https://example.invalid/legacy"}
    cfg = {**original, "auth": "oauth"}
    assert mcp_config._save_mcp_server("gmail", original)

    def probe(name, config, **kwargs):
        asyncio.run(flow.publish_authorization_url("https://example.invalid/authorize?state=test"))
        _grant(mcp_oauth.OriaCoreTokenStorage(name), "first")
        return []

    monkeypatch.setattr(mcp_config, "_probe_single_server", probe)
    if not can_save:
        monkeypatch.setattr(mcp_config, "_save_mcp_server", lambda *_: False)
    web_server_mcp._run_dashboard_mcp_oauth(flow, cfg)
    assert flow.status == ("approved" if can_save else "error")
    assert mcp_config._get_mcp_servers()["gmail"] == (cfg if can_save else original)
    assert live.has_cached_tokens() is can_save

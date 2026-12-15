"""Card and CLI authentication must respect the active profile's saved connection."""

import asyncio
from types import SimpleNamespace

import pytest
from mcp.shared.auth import OAuthToken

from oria_core_cli import mcp_catalog, mcp_config
from oria_core_constants import get_oria_core_home, reset_oria_core_home_override, set_oria_core_home_override
from tools.connectors import mcp_oauth
from tools.connectors.mcp import _CatalogBackend
from tools.mcp_oauth import OriaCoreTokenStorage
from tools.mcp_oauth_manager import get_manager


@pytest.fixture(autouse=True)
def home(tmp_path, monkeypatch):
    monkeypatch.setenv("ORIA_CORE_HOME", str(tmp_path))
    monkeypatch.delenv("ORIA_CORE_OPTIONAL_MCPS", raising=False)
    monkeypatch.setenv("ORIA_GITHUB_DESKTOP_CLIENT_ID", "Ov23liAbCdEf01234567")
    monkeypatch.setenv("ORIA_X_DESKTOP_CLIENT_ID", "fixturePublicXClientId")
    monkeypatch.setenv("ORIA_GOOGLE_DESKTOP_CLIENT_ID", ("1234567890-fixture." + "apps.googleusercontent.com"))
    return tmp_path


def _no_login(*args, **kwargs):
    pytest.fail("Unexpected login or credential mutation")


def _token(name, value):
    storage = OriaCoreTokenStorage(name)
    asyncio.run(storage.set_tokens(OAuthToken(access_token=value, token_type="Bearer")))
    return storage


@pytest.mark.parametrize("name", ["feishu", "github", "x", "gmail", "microsoft-365"])
def test_card_install_rejects_method_change_before_setup(home, monkeypatch, name):
    old = {
        "feishu": {"command": "node", "env": {"APP_ID": "keep"}},
        "microsoft-365": {"command": "python", "browser_sign_in": "microsoft"},
    }.get(name) or mcp_catalog.desktop_http_login(mcp_catalog.get_entry(name))
    backend = _CatalogBackend()
    monkeypatch.setattr(mcp_oauth, "choose_callback_receiver", _no_login)
    monkeypatch.setattr(mcp_config, "_probe_single_server", _no_login)
    profile = home / "profiles" / "work"
    token = set_oria_core_home_override(profile)
    try:
        assert mcp_config._save_mcp_server(name, old)
        with pytest.raises(mcp_catalog.CatalogError, match="sign-in methods"):
            backend.required_env(name)
        install = backend.start_install_oauth if backend.installs_with_oauth(name) else backend.install
        with pytest.raises(mcp_catalog.CatalogError, match="sign-in methods"):
            install(name, {})
        assert mcp_config._get_mcp_servers()[name] == old
        assert not (profile / ".env").exists()
    finally:
        reset_oria_core_home_override(token)
    assert name not in mcp_config._get_mcp_servers()
    backend.required_env(name)


@pytest.mark.parametrize("name", ["github", "x"])
def test_desktop_only_or_retired_client_does_not_evict_grant(home, monkeypatch, capsys, name):
    cfg = mcp_catalog.desktop_http_login(mcp_catalog.get_entry(name))
    assert mcp_config._save_mcp_server(name, cfg)
    store = _token(name, "existing-grant")
    before = store.snapshot()
    if name == "x":
        monkeypatch.setenv("ORIA_X_DESKTOP_CLIENT_ID", "differentPublicXClientId")
    monkeypatch.setattr(get_manager(), "evict", _no_login)
    monkeypatch.setattr(mcp_config, "_probe_single_server", _no_login)
    monkeypatch.setattr(mcp_oauth, "choose_callback_receiver", _no_login)
    mcp_config.cmd_mcp_login(SimpleNamespace(name=name, flow="browser"))
    assert ("GitHub" if name == "github" else "unavailable") in capsys.readouterr().out
    with pytest.raises(RuntimeError, match="GitHub|unavailable"):
        _CatalogBackend().start_oauth(name)
    assert store.snapshot() == before


def test_stale_cli_reauth_cannot_clear_replacement_device_grant(monkeypatch):
    cfg = mcp_catalog.desktop_http_login(mcp_catalog.get_entry("github"))
    assert mcp_config._save_mcp_server("github", cfg)
    store = _token("github", "replacement-grant")
    before = store.snapshot()
    monkeypatch.setattr(get_manager(), "evict", _no_login)
    monkeypatch.setattr(mcp_config, "_probe_single_server", _no_login)
    assert not mcp_config._reauth_oauth_server("github", {"url": cfg["url"], "auth": "oauth"})
    assert store.snapshot() == before


def test_oauth_draft_is_visible_only_to_probe(home, monkeypatch):
    from agent.secret_scope import get_secret

    key = "X_MCP_CLIENT_ID"
    monkeypatch.delenv(key, raising=False)
    cfg = mcp_catalog.card_install_config(mcp_catalog.get_entry("x"))
    assert mcp_config._save_mcp_server("x", cfg)

    def probe(name, config, **kwargs):
        assert get_secret(key) == "fixtureDraft"
        assert not (home / ".env").exists()
        _token(name, "draft-grant")
        return []

    monkeypatch.setattr(mcp_config, "_probe_single_server", probe)
    attempt = _CatalogBackend().start_install_oauth("x", {key: "fixtureDraft"})
    assert attempt.poll()["status"] == "approved"
    assert f"{key}=fixtureDraft" in (home / ".env").read_text()
    assert "fixtureDraft" not in (home / "config.yaml").read_text()


def test_card_install_rechecks_server_before_writing_secrets(home, monkeypatch):
    replacement = {"command": "python", "browser_sign_in": "microsoft"}

    def probe(name, cfg):
        assert mcp_config._save_mcp_server(name, replacement)
        return []

    monkeypatch.setattr(mcp_config, "_probe_single_server", probe)
    with pytest.raises(RuntimeError, match="changed"):
        _CatalogBackend().install("microsoft-365", {"M365_GRAPH_ACCESS_TOKEN": "draft-only"})
    assert mcp_config._get_mcp_servers()["microsoft-365"] == replacement
    assert not (home / ".env").exists()


@pytest.mark.parametrize("action", ["install", "reauthorize", "replace", "remove", "reuse"])
def test_card_oauth_commit_is_bound_to_original_installation(home, monkeypatch, action):
    name = "feishu"
    cfg = mcp_catalog.card_install_config(mcp_catalog.get_entry(name))
    live = OriaCoreTokenStorage(name, oria_core_home=home)
    replacement = {"command": "node", "env": {"APP_ID": "keep"}}
    if action in ("reauthorize", "remove", "reuse"):
        assert mcp_config._save_mcp_server(name, cfg)
    if action == "reuse":
        _token(name, "existing")

    def probe(name, config, **kwargs):
        assert get_oria_core_home().resolve() == home.resolve()
        if action == "reuse":
            assert live.has_cached_tokens()
            assert mcp_config._save_mcp_server(name, {**cfg, "enabled": False})
        else:
            _token(name, "new")
            if action == "replace":
                assert mcp_config._save_mcp_server(name, replacement)
                asyncio.run(live.set_tokens(OAuthToken(access_token="replacement", token_type="Bearer")))
            elif action == "remove":
                assert mcp_config._remove_mcp_server(name)
        return [("search", "")]

    monkeypatch.setattr(mcp_oauth, "choose_callback_receiver", lambda *args: None)
    monkeypatch.setattr(mcp_config, "_probe_single_server", probe)
    backend = _CatalogBackend()

    def start():
        if action in ("install", "replace"):
            return backend.start_install_oauth(name, {})
        return backend.start_oauth(name)

    if action in ("install", "reauthorize"):
        assert start().poll()["status"] == "approved"
        assert mcp_config._get_mcp_servers()[name] == cfg
        assert asyncio.run(live.get_tokens()).access_token == "new"
    else:
        with pytest.raises(RuntimeError, match="changed|cancel"):
            start()
        if action == "remove":
            assert name not in mcp_config._get_mcp_servers()
            assert not live.has_cached_tokens()
        elif action == "replace":
            assert mcp_config._get_mcp_servers()[name] == replacement
            assert asyncio.run(live.get_tokens()).access_token == "replacement"
        else:
            assert not mcp_config._get_mcp_servers()[name]["enabled"]
            assert asyncio.run(live.get_tokens()).access_token == "existing"

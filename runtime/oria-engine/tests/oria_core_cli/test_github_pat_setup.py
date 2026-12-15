"""Offline REST contracts for a GitHub PAT alongside the same-named OAuth catalog entry."""

import os

import pytest

from oria_core_cli import mcp_catalog, mcp_config, profiles
from oria_core_constants import get_oria_core_home

URL = "https://api.githubcopilot.com/mcp/readonly"
KEY = "MCP_GITHUB_API_KEY"
PAT = "synthetic-pat-for-test"
PAYLOAD = {"name": "github", "url": URL, "auth": "header", "bearer_token": f"Bearer {PAT}"}
SERVERS = "/api/mcp/servers"
WORK = {"profile": "work"}


@pytest.fixture
def setup_pat(monkeypatch, _isolate_oria_core_home):
    from starlette.testclient import TestClient
    from oria_core_cli.web_server import app, _SESSION_HEADER_NAME, _SESSION_TOKEN

    default = get_oria_core_home()
    work = default / "profiles" / "work"
    work.mkdir(parents=True)
    (work / ".env").write_text("UNRELATED_KEY=keep\n")
    monkeypatch.setattr(profiles, "_get_default_oria_core_home", lambda: default)
    monkeypatch.setattr(profiles, "_get_profiles_root", lambda: work.parent)
    monkeypatch.setenv(KEY, "ambient-test-value")
    client = TestClient(app)
    client.headers[_SESSION_HEADER_NAME] = _SESSION_TOKEN
    return client, work


def test_header_in_profile_is_used_for_transport_and_never_for_oauth(setup_pat, monkeypatch):
    from tools.mcp_tool_transport import _connect_inputs
    client, work = setup_pat
    added = client.post(SERVERS, params=WORK, json=PAYLOAD)
    assert added.status_code == 200 and added.json()["auth"] == "header"
    assert PAT not in added.text
    assert f"{KEY}={PAT}" in (work / ".env").read_text()
    assert PAT not in (work / "config.yaml").read_text()
    assert os.environ[KEY] == "ambient-test-value"
    listing = client.get(SERVERS, params=WORK)
    assert PAT not in listing.text
    assert next(s for s in listing.json()["servers"] if s["name"] == "github")["auth"] == "header"
    assert not any(s["name"] == "github" for s in client.get(SERVERS).json()["servers"])
    assert client.post(f"{SERVERS}/github/auth", params=WORK).status_code == 400
    observed = []

    def probe(name, config, **kwargs):
        resolved = mcp_config._resolve_mcp_server_config(config)
        observed.append((resolved.get("auth"), _connect_inputs(name, resolved)[0]))
        return [("get_me", "test")]

    monkeypatch.setattr(mcp_config, "_probe_single_server", probe)
    response = client.post(f"{SERVERS}/github/test", params=WORK)
    assert response.json()["ok"] is True
    assert observed == [(None, [URL, {"Authorization": f"Bearer {PAT}"}])]


def test_general_configuration_never_returns_the_token(setup_pat):
    client, _ = setup_pat
    assert client.post(SERVERS, params=WORK, json=PAYLOAD).status_code == 200
    for include_defaults in (False, True):
        response = client.get("/api/config", params={**WORK, "include_defaults": include_defaults})
        assert response.status_code == 200
        assert PAT not in response.text
        assert KEY in response.json()["mcp_servers"]["github"]["headers"]["Authorization"]


def test_mismatched_profiles_rejected_before_write(setup_pat):
    client, work = setup_pat
    response = client.post(SERVERS, params={"profile": "default"}, json={**WORK, **PAYLOAD})
    assert response.status_code == 400
    assert KEY not in (work / ".env").read_text()
    assert os.environ[KEY] == "ambient-test-value"


@pytest.mark.parametrize("previous", ["", "old-synthetic-value"])
def test_failed_save_restores_previous_profile_secret(setup_pat, monkeypatch, previous, caplog):
    client, work = setup_pat
    if previous:
        (work / ".env").write_text(f"{KEY}={previous}\n")

    def failed_save(*args):
        raise OSError(f"simulated failure involving {PAT}")

    monkeypatch.setattr(mcp_config, "_save_mcp_server", failed_save)
    result = client.post(SERVERS, json={**WORK, **PAYLOAD})
    assert result.status_code == 400
    assert PAT not in (work / ".env").read_text()
    assert previous in (work / ".env").read_text()
    assert PAT not in result.text and PAT not in caplog.text
    assert os.environ[KEY] == "ambient-test-value"


@pytest.mark.parametrize("replace", [True, False])
def test_remove_only_the_generated_token(setup_pat, replace):
    client, work = setup_pat
    assert client.post(SERVERS, params=WORK, json=PAYLOAD).status_code == 200
    if replace:
        result = client.put(SERVERS, params=WORK, json={"servers": {}})
    else:
        result = client.delete(f"{SERVERS}/github", params=WORK)
    assert result.status_code == 200
    assert KEY not in (work / ".env").read_text()
    assert "UNRELATED_KEY=keep" in (work / ".env").read_text()
    assert os.environ[KEY] == "ambient-test-value"


def test_oauth_catalog_must_not_overwrite_existing_header(setup_pat, monkeypatch):
    client, work = setup_pat
    assert client.post(SERVERS, params=WORK, json=PAYLOAD).status_code == 200
    assert client.post(SERVERS, params=WORK, json={**PAYLOAD, "auth": "oauth", "bearer_token": None}).status_code == 409
    monkeypatch.setattr(mcp_catalog, "_apply_tool_selection", lambda *a, **kw: None)
    result = client.post("/api/mcp/catalog/install", params=WORK, json={
        "name": "github", "env": {"GITHUB_MCP_CLIENT_ID": "test-id", "GITHUB_MCP_CLIENT_SECRET": "test-secret"},
    })
    assert result.status_code == 409
    assert "GITHUB_MCP_CLIENT_SECRET" not in (work / ".env").read_text()
    assert KEY in (work / "config.yaml").read_text()


def test_builder_rollback_before_and_after_atomic_config_save(setup_pat, monkeypatch):
    from oria_core_cli import config
    from oria_core_cli.web_models import MCPServerCreate
    from oria_core_cli.web_server_profiles import _write_profile_mcp_servers

    _, work = setup_pat
    save = config.save_config
    committed = False

    def fail(config):
        if committed:
            save(config)
        raise OSError("simulated failure")

    monkeypatch.setattr(config, "save_config", fail)
    for committed in (False, True):
        with pytest.raises(OSError):
            _write_profile_mcp_servers(work, [MCPServerCreate(**PAYLOAD)])
        assert (PAT in (work / ".env").read_text()) is committed
        assert os.environ[KEY] == "ambient-test-value"


@pytest.mark.parametrize("name,url", [("github", URL), ("x", "https://api.x.com/mcp?read_only=true")])
def test_same_name_can_use_different_tokens_in_different_profiles(setup_pat, name, url):
    from oria_core_cli.web_server_profiles import _config_profile_scope
    from tools.mcp_tool_config import _load_mcp_config
    from tools.mcp_tool_transport import _connect_inputs

    client, work = setup_pat
    for profile in ("default", "work"):
        body = dict(PAYLOAD, name=name, url=url, bearer_token=f"{PAT}-{profile}")
        assert client.post(SERVERS, params={"profile": profile}, json=body).status_code == 200
    for profile in ("work", "default"):
        with _config_profile_scope(profile):
            cfg = _load_mcp_config()[name]
            assert cfg.get("auth") != "oauth"
            assert _connect_inputs(name, cfg)[0] == [url, {"Authorization": f"Bearer {PAT}-{profile}"}]
        assert PAT not in client.get("/api/config", params={"profile": profile}).text
    assert client.delete(f"{SERVERS}/{name}", params=WORK).status_code == 200
    assert PAT not in (work / ".env").read_text()
    assert f"{PAT}-default" in (get_oria_core_home() / ".env").read_text()


def test_alias_cannot_rotate_and_removal_preserves_shared_reference(setup_pat):
    client, work = setup_pat
    assert client.post(SERVERS, params=WORK, json=PAYLOAD).status_code == 200
    alias = dict(PAYLOAD, name="GitHub", bearer_token="replacement")
    assert client.post(SERVERS, params=WORK, json=alias).status_code == 400
    servers = client.get("/api/config", params=WORK).json()["mcp_servers"]
    servers["shared"] = {"url": URL, "headers": {"Authorization": "Bearer ${env:MCP_GITHUB_API_KEY}"}}
    assert client.put(SERVERS, params=WORK, json={"servers": servers}).status_code == 200
    assert client.delete(f"{SERVERS}/github", params=WORK).status_code == 200
    assert PAT in (work / ".env").read_text()


@pytest.mark.parametrize("install", [False, True])
def test_chat_authorization_cannot_override_a_header_connection(setup_pat, monkeypatch, install):
    from oria_core_cli.web_server_profiles import _config_profile_scope
    from tools.connectors import mcp_oauth

    client, work = setup_pat
    assert client.post(SERVERS, params=WORK, json=PAYLOAD).status_code == 200
    monkeypatch.setattr(mcp_oauth, "choose_callback_receiver", lambda *a: pytest.fail("Started OAuth"))
    incoming = {"url": URL, "auth": "oauth"} if install else None
    with _config_profile_scope("work"), pytest.raises(RuntimeError, match="header"):
        mcp_oauth.start("github", cfg=incoming)
    assert KEY in (work / "config.yaml").read_text()

"""Offline Microsoft Graph desktop authorization through the authenticated MCP routes."""
from __future__ import annotations

import asyncio
import base64
import hashlib
from urllib.parse import parse_qs, urlsplit

import pytest
from starlette.testclient import TestClient

from oria_core_cli import mcp_catalog, mcp_config, mcp_microsoft, profiles
from oria_core_cli.config import read_user_config_raw
from oria_core_cli.web_server_profiles import _config_profile_scope
from oria_core_constants import get_oria_core_home
from tools.mcp_tool_config import _load_mcp_config
from tools.mcp_tool_transport import _connect_inputs

CLIENT_ID = "43606030-f3ce-40b7-9c61-ff970d5a7c4c"
CLIENT_KEY = "ORIA_MICROSOFT_DESKTOP_CLIENT_ID"
MAIL = "microsoft-365"
DRIVE = "onedrive"
CATALOG = "/api/mcp/catalog"
SERVERS = "/api/mcp/servers"
FLOWS = "/api/mcp/oauth/flows/"
MANUAL = {MAIL: "M365_GRAPH_ACCESS_TOKEN", DRIVE: "ONEDRIVE_GRAPH_ACCESS_TOKEN"}


@pytest.fixture
def homes(monkeypatch, _isolate_oria_core_home):
    root = get_oria_core_home()
    other = root / "profiles" / "other"
    other.mkdir(parents=True)
    monkeypatch.setattr(profiles, "_get_default_oria_core_home", lambda: root)
    monkeypatch.setattr(profiles, "_get_profiles_root", lambda: root / "profiles")
    monkeypatch.setenv(CLIENT_KEY, CLIENT_ID)
    for home in (root, other):
        (home / "config.yaml").write_text("{}\n")
        (home / ".env").write_text("ONEDRIVE_GRAPH_ACCESS_TOKEN=manual-example\n")
    return root, other


@pytest.fixture
def client(homes, monkeypatch, unused_tcp_port):
    from oria_core_cli.web_server import _SESSION_HEADER_NAME, _SESSION_TOKEN, app

    # Concurrent checkouts must never bind the published desktop callback or
    # deliver a synthetic code to another process using it.
    assert mcp_microsoft.REDIRECT == "http://127.0.0.1:27892/callback"
    monkeypatch.setattr(mcp_microsoft, "_PORT", unused_tcp_port)
    monkeypatch.setattr(mcp_microsoft, "REDIRECT", f"http://127.0.0.1:{unused_tcp_port}/callback")
    return TestClient(app, headers={_SESSION_HEADER_NAME: _SESSION_TOKEN})


def install(client, name=DRIVE, **changes):
    body = {"name": name, "enable": True, "env": {}, "browser_sign_in": True, **changes}
    return client.post(f"{CATALOG}/install", json=body)


def test_optional_catalog_modes_and_explicit_selection(client, homes, monkeypatch):
    def entries():
        response = client.get(CATALOG)
        assert response.status_code == 200
        return {row["name"]: row for row in response.json()["entries"]}

    catalog = entries()
    assert {name for name, row in catalog.items() if row.get("browser_sign_in") == "microsoft"} == {MAIL, DRIVE}
    for name in (MAIL, DRIVE):
        assert catalog[name]["auth_type"] == "api_key"
        assert [r["name"] for r in catalog[name]["required_env"]] == [MANUAL[name]]
    assert install(client, "rss").status_code == 400
    assert install(client, env={MANUAL[DRIVE]: "do-not-persist"}).status_code == 400
    assert install(client, browser_sign_in="true").status_code == 422
    for invalid in ("", CLIENT_ID + " ", "00000000-0000-0000-0000-000000000000"):
        monkeypatch.setenv(CLIENT_KEY, invalid)
        assert "browser_sign_in" not in entries()[MAIL]
        assert install(client).status_code == 400
    assert read_user_config_raw().get("mcp_servers", {}) == {}
    assert "do-not-persist" not in (homes[0] / ".env").read_text()


def test_manual_token_reuse_never_switches_modes(client, homes, monkeypatch):
    monkeypatch.setattr(mcp_catalog, "_apply_tool_selection", lambda *a, **kw: None)
    assert install(client, browser_sign_in=False).status_code == 200
    cfg = _load_mcp_config()[DRIVE]
    assert _connect_inputs(DRIVE, cfg)[0][1][MANUAL[DRIVE]] == "manual-example"
    assert install(client).status_code == 409
    assert client.post(f"{SERVERS}/{DRIVE}/auth").status_code == 400
    assert install(client, MAIL).status_code == 200
    assert install(client, MAIL, browser_sign_in=False, env={MANUAL[MAIL]: "must-not-save"}).status_code == 409
    assert "must-not-save" not in (homes[0] / ".env").read_text()
    servers = {r["name"]: r for r in client.get(SERVERS).json()["servers"]}
    assert servers[MAIL]["auth"] == "oauth" and servers[MAIL]["transport"] == "stdio"
    assert servers[DRIVE]["auth"] != "oauth"
    assert all("browser_sign_in_unavailable" not in row for row in servers.values())
    monkeypatch.delenv(CLIENT_KEY)
    servers = {r["name"]: r for r in client.get(SERVERS).json()["servers"]}
    assert servers[MAIL]["browser_sign_in_unavailable"] is True
    assert "browser_sign_in_unavailable" not in servers[DRIVE]


def begin(client, name=DRIVE, profile="default"):
    response = client.post(f"{SERVERS}/{name}/auth", params={"profile": profile})
    assert response.status_code == 200
    snapshot = response.json()
    assert snapshot["status"] == "authorization_required", snapshot.get("error")
    url = urlsplit(snapshot["authorization_url"])
    assert url.scheme == "https" and url.netloc == "login.microsoftonline.com"
    assert url.path == "/common/oauth2/v2.0/authorize"
    params = {k: v[0] for k, v in parse_qs(url.query).items()}
    assert params["client_id"] == CLIENT_ID and "client_secret" not in params
    assert params["code_challenge_method"] == "S256" and "code_verifier" not in params
    assert params["redirect_uri"] == mcp_microsoft.REDIRECT
    return snapshot["flow_id"], params


def callback(params, **changes):
    import http.client
    from urllib.parse import urlencode

    conn = http.client.HTTPConnection("127.0.0.1", mcp_microsoft._PORT, timeout=5)
    try:
        query = urlencode({"state": params["state"], "code": "synthetic-code", **changes})
        conn.request("GET", "/callback?" + query)
        response = conn.getresponse()
        assert b"synthetic-" not in response.read()
        return response.status
    finally:
        conn.close()


def finish(client, flow_id, profile="default"):
    from oria_core_cli.web_server_mcp import _mcp_oauth_flows

    assert _mcp_oauth_flows[flow_id]._worker_done.wait(20)
    snapshot = client.get(FLOWS + flow_id, params={"profile": profile}).json()
    assert "synthetic-" not in str(snapshot)
    return snapshot


def login_response(name=DRIVE, **fields):
    scope = "Files.Read" if name == DRIVE else "Calendars.ReadBasic Mail.ReadBasic"
    return {"access_token": "synthetic-access-" + name, "refresh_token": "synthetic-refresh-" + name,
            "expires_in": 3600, "token_type": "Bearer", "scope": scope, **fields}


def child_session(name):
    from oria_connectors.graph_auth import SESSION

    env = _connect_inputs(name, _load_mcp_config()[name])[0][1]
    assert not set(MANUAL.values()).intersection(env)
    assert "synthetic-" not in str(env)
    return env[SESSION]


@pytest.mark.parametrize("name,profile", [(MAIL, "default"), (DRIVE, "other")])
def test_registration_change_preserves_settings_and_grant_until_restored(client, monkeypatch, name, profile):
    from oria_connectors import graph_auth
    from oria_core_cli.mcp_stdio_credentials import _StdioVault

    assert install(client, name, profile=profile).status_code == 200
    with _config_profile_scope(profile):
        cfg = read_user_config_raw()["mcp_servers"][name]
        session = child_session(name)
        grant = graph_auth._parse_grant(name, login_response(name))
        graph_auth.commit_grant(name, session, None, grant)

    rotated = "208bd83c-4606-44da-8376-f2b4d8139194"
    for deployment in (None, rotated, CLIENT_ID.upper()):
        if deployment is None:
            monkeypatch.delenv(CLIENT_KEY)
        else:
            monkeypatch.setenv(CLIENT_KEY, deployment)
        with monkeypatch.context() as patch:
            patch.setattr(_StdioVault, "resolve_secret", lambda *args: pytest.fail("Listing read a credential"))
            response = client.get(SERVERS, params={"profile": profile})
        assert response.status_code == 200
        assert all(value not in response.text for value in (CLIENT_ID, rotated, session, "synthetic-"))
        row = next(row for row in response.json()["servers"] if row["name"] == name)
        assert row["auth"] == "oauth" and row["enabled"]
        assert row.get("browser_sign_in_unavailable", False) is (deployment != CLIENT_ID.upper())
        with _config_profile_scope(profile):
            assert read_user_config_raw()["mcp_servers"][name] == cfg
            assert graph_auth.read_grant(name, session) == grant
    with _config_profile_scope(profile):
        assert child_session(name) == session


@pytest.mark.parametrize("change", [{"enabled": False}, {"tools": {"include": []}}])
def test_reconfigured_during_consent_rejects_late_grant(client, monkeypatch, change):
    from oria_connectors import graph_auth, transport

    async def exchange(*args, **kwargs):
        return login_response(access_token="synthetic-replacement")

    monkeypatch.setattr(transport, "json_request", exchange)
    monkeypatch.setattr(mcp_config, "_probe_single_server", lambda *args, **kwargs: [("drive_items", "")])
    assert install(client).status_code == 200
    cfg = mcp_config._get_mcp_servers()[DRIVE]
    session = child_session(DRIVE)
    previous = graph_auth._parse_grant(DRIVE, login_response())
    graph_auth.commit_grant(DRIVE, session, None, previous)
    flow_id, params = begin(client)
    assert mcp_config._save_mcp_server(DRIVE, {**cfg, **change})
    assert callback(params) == 200
    assert finish(client, flow_id)["status"] == "error"
    assert mcp_config._get_mcp_servers()[DRIVE] == {**cfg, **change}
    assert mcp_config._save_mcp_server(DRIVE, cfg)
    assert graph_auth.read_grant(DRIVE, session) == previous


def test_old_install_without_public_metadata_still_checks_the_vault_session(client, monkeypatch):
    assert install(client).status_code == 200
    before = child_session(DRIVE)
    cfg = dict(mcp_config._get_mcp_servers()[DRIVE])
    cfg.pop("browser_client_id")
    assert mcp_config._save_mcp_server(DRIVE, cfg)
    assert mcp_microsoft.connection(DRIVE, cfg) == before
    assert "browser_sign_in_unavailable" not in client.get(SERVERS).json()["servers"][0]
    monkeypatch.delenv(CLIENT_KEY)
    assert client.get(SERVERS).json()["servers"][0]["browser_sign_in_unavailable"] is True
    monkeypatch.setenv(CLIENT_KEY, "208bd83c-4606-44da-8376-f2b4d8139194")
    with pytest.raises(ValueError):
        mcp_microsoft.connection(DRIVE, cfg)


def test_browser_exchange_real_stdio_probe_and_rotating_grants(client, homes, monkeypatch, caplog):
    from oria_connectors import desktop, graph_auth, transport

    requests = []

    async def exchange(url, *, method, body):
        assert url == "https://login.microsoftonline.com/common/oauth2/v2.0/token"
        assert method == "POST"
        requests.append(body)
        if body["grant_type"] == "refresh_token":
            return login_response(access_token="synthetic-new", refresh_token="synthetic-rotated")
        return login_response(name, expires_in=60 if name == DRIVE else 3600)

    monkeypatch.setattr(transport, "json_request", exchange)
    sessions = {}
    for name in (MAIL, DRIVE):
        assert install(client, name, profile="other").status_code == 200
        flow_id, params = begin(client, name, profile="other")
        expected = {"Files.Read"} if name == DRIVE else {"Calendars.ReadBasic", "Mail.ReadBasic"}
        assert set(params["scope"].split()) == {"offline_access", *("https://graph.microsoft.com/" + s for s in expected)}
        assert client.delete(FLOWS + flow_id, params={"profile": "default"}).status_code == 404
        assert client.get(FLOWS + flow_id, params={"profile": "default"}).status_code == 404
        assert callback(params, state="wrong") == 400
        assert callback(params) == 200
        snapshot = finish(client, flow_id, "other")
        assert snapshot["status"] == "approved", snapshot
        assert {t["name"] for t in snapshot["tools"]} == (
            {"drive_items"} if name == DRIVE else {"inbox_messages", "calendar_events"})
        posted = requests[-1]
        assert posted["client_id"] == CLIENT_ID and "client_secret" not in posted
        assert posted["code"] == "synthetic-code" and posted["scope"] == params["scope"]
        assert posted["redirect_uri"] == params["redirect_uri"]
        digest = hashlib.sha256(posted["code_verifier"].encode()).digest()
        assert params["code_challenge"] == base64.urlsafe_b64encode(digest).decode().rstrip("=")
        with _config_profile_scope("other"):
            sessions[name] = child_session(name)

    # Even the encrypted connection reference cannot cross services or profiles.
    with pytest.raises(ValueError):
        graph_auth.read_grant(DRIVE, sessions[DRIVE])
    with _config_profile_scope("other"):
        with pytest.raises(ValueError):
            graph_auth.read_grant(DRIVE, sessions[MAIL])
        monkeypatch.setenv(graph_auth.SESSION, sessions[DRIVE])

        async def read_drive(url, headers, params):
            assert url == "https://graph.microsoft.com/v1.0/me/drive/root/children"
            assert headers == {"Authorization": "Bearer synthetic-new"}
            return {"value": [{"name": "fixture", "size": 9}]}

        monkeypatch.setattr(desktop, "json_request", read_drive)
        assert asyncio.run(desktop.drive_items())["items"][0]["name"] == "fixture"
        assert asyncio.run(desktop.drive_items())["items"][0]["size"] == 9
        assert graph_auth.read_grant(MAIL, sessions[MAIL])["access"] == "synthetic-access-microsoft-365"
        assert graph_auth.read_grant(DRIVE, sessions[DRIVE])["refresh"] == "synthetic-rotated"
    assert len(requests) == 3
    assert requests[-1]["refresh_token"] == "synthetic-refresh-onedrive"
    assert requests[-1]["scope"] == params["scope"]
    assert "synthetic-" not in caplog.text + client.get(SERVERS, params={"profile": "other"}).text
    assert all(b"synthetic-" not in path.read_bytes() for path in homes[0].rglob("*") if path.is_file())
    assert client.delete(f"{SERVERS}/{DRIVE}", params={"profile": "other"}).status_code == 200
    with _config_profile_scope("other"), pytest.raises(ValueError):
        graph_auth.read_grant(DRIVE, sessions[DRIVE])


def test_cancel_during_exchange_failed_reauthorization_and_removal_preserve_boundaries(
    client, monkeypatch, caplog
):
    from threading import Event
    from oria_connectors import graph_auth, transport
    from oria_core_cli.mcp_stdio_credentials import _StdioVault

    entered, release = Event(), Event()

    async def paused(*args, **kwargs):
        entered.set()
        assert release.wait(5)
        return login_response()

    monkeypatch.setattr(transport, "json_request", paused)
    assert install(client).status_code == 200
    assert client.post(f"{SERVERS}/{DRIVE}/test").json()["ok"] is False
    session = child_session(DRIVE)
    old = {"access": "synthetic-old", "refresh": "synthetic-original", "expires": 1}
    graph_auth.commit_grant(DRIVE, session, None, old)
    flow_id, params = begin(client)
    assert client.post(f"{SERVERS}/{DRIVE}/auth").status_code == 409
    assert callback(params) == 200
    assert entered.wait(5)
    try:
        assert client.delete(FLOWS + flow_id).json()["status"] == "error"
    finally:
        release.set()
    assert finish(client, flow_id)["error"] == "Cancelled by user"
    assert graph_auth.read_grant(DRIVE, session) == old

    def fail(*args, **kwargs):
        raise RuntimeError("synthetic-private-exception")

    monkeypatch.setattr(mcp_config, "_probe_single_server", fail)
    flow_id, params = begin(client)
    assert callback(params) == 200
    assert finish(client, flow_id)["status"] == "error"
    assert graph_auth.read_grant(DRIVE, session) == old
    assert "synthetic-private-exception" not in caplog.text

    flow_id, params = begin(client)
    assert client.delete(f"{SERVERS}/{DRIVE}").status_code == 200
    assert install(client).status_code == 200
    monkeypatch.setattr(mcp_config, "_probe_single_server", lambda *args, **kwargs: [("drive_items", "")])
    assert callback(params) == 200
    assert finish(client, flow_id)["status"] == "error"
    assert graph_auth.read_grant(DRIVE, child_session(DRIVE)) is None
    with pytest.raises(ValueError):
        graph_auth.read_grant(DRIVE, session)
    assert all("graph_grant" not in item["secret"] for item in _StdioVault()._read_all())


def test_rejected_setup_and_untrusted_targets(client, monkeypatch, homes):
    from oria_core_cli.mcp_stdio_credentials import _StdioVault
    from oria_connectors import graph_auth

    root, _ = homes
    before = (root / "config.yaml").read_bytes()
    with monkeypatch.context() as patch:
        patch.setattr(mcp_config, "_save_mcp_server", lambda *args: False)
        assert install(client).status_code == 400
    assert _StdioVault()._read_all() == []
    assert (root / "config.yaml").read_bytes() == before
    body = {"name": DRIVE, "profile": "default", "browser_sign_in": True}
    assert client.post(f"{CATALOG}/install", json=body, params={"profile": "other"}).status_code == 400
    entry = mcp_catalog.get_entry(DRIVE)
    entry.transport.args[-1] = MAIL
    with monkeypatch.context() as patch:
        patch.setattr(mcp_catalog, "get_entry", lambda name: entry)
        assert install(client).status_code == 400
    assert install(client).status_code == 200
    cfg = read_user_config_raw()["mcp_servers"][DRIVE]
    for change in ({"command": "other"}, {"args": graph_auth.args(MAIL)},
                   {"url": "https://fixture.invalid"}, {"cwd": "elsewhere"},
                   {"oauth": {"redirect_uri": "https://fixture.invalid"}}):
        altered = dict(cfg, **change)
        assert not graph_auth.manages(DRIVE, altered)
        assert mcp_config._save_mcp_server(DRIVE, altered)
        assert client.post(f"{SERVERS}/{DRIVE}/auth").status_code == 400
        with pytest.raises(ValueError):
            mcp_microsoft.connection(DRIVE, altered)
    assert mcp_config._save_mcp_server(DRIVE, cfg)
    monkeypatch.setenv(CLIENT_KEY, "208bd83c-4606-44da-8376-f2b4d8139194")
    with pytest.raises(ValueError):
        mcp_microsoft.connection(DRIVE, cfg)


def test_invalid_grants_and_failed_refresh_cannot_replace_working_secrets(client, monkeypatch, caplog):
    from mcp.server.mcpserver.exceptions import ToolError
    from oria_connectors import desktop, graph_auth, transport

    assert install(client).status_code == 200
    session = child_session(DRIVE)
    monkeypatch.setenv(graph_auth.SESSION, session)
    for bad in ({"scope": "Mail.ReadBasic"}, {"scope": "https://other.invalid/Files.Read"},
                {"scope": "Files.Read Files.ReadWrite"}, {"expires_in": 0},
                {"refresh_token": None}, {"token_type": "other"}, {"access_token": "x\ny"}):
        with pytest.raises(ValueError):
            graph_auth._parse_grant(DRIVE, login_response(**bad))

    async def bad_scope(*args, **kwargs):
        return login_response(scope="Mail.ReadBasic")

    monkeypatch.setattr(transport, "json_request", bad_scope)
    flow_id, params = begin(client)
    assert callback(params) == 200
    assert finish(client, flow_id)["status"] == "error"
    assert graph_auth.read_grant(DRIVE, session) is None
    old = graph_auth._parse_grant(DRIVE, login_response())
    graph_auth.commit_grant(DRIVE, session, None, old)

    async def unavailable(*args, **kwargs):
        raise RuntimeError("synthetic-private-details")

    async def unauthorized(*args, **kwargs):
        raise transport.Unauthorized("expired")

    monkeypatch.setattr(transport, "json_request", unavailable)
    monkeypatch.setattr(desktop, "json_request", unauthorized)
    with pytest.raises(ToolError, match="sign in again"):
        asyncio.run(desktop.drive_items())
    assert graph_auth.read_grant(DRIVE, session) == old
    assert "synthetic-private-details" not in caplog.text

    async def rotate(*args, **kwargs):
        return login_response(access_token="synthetic-rotated")

    async def reflect(url, headers, **kwargs):
        if headers["Authorization"] != "Bearer synthetic-rotated":
            raise transport.Unauthorized("expired")
        return {"value": [{"name": headers["Authorization"]}]}

    monkeypatch.setattr(transport, "json_request", rotate)
    monkeypatch.setattr(desktop, "json_request", reflect)
    with pytest.raises(ToolError, match="withheld"):
        asyncio.run(desktop.drive_items())
    assert graph_auth.read_grant(DRIVE, session)["access"] == "synthetic-rotated"


def test_child_runtime_reads_only_bound_vault_grant(client, homes):
    """Run the package with isolated Python and only the actual stdio environment."""
    import subprocess

    from oria_connectors import graph_auth
    from oria_connectors import server as connector_server

    assert install(client, MAIL, profile="other").status_code == 200
    with _config_profile_scope("other"):
        session = child_session(MAIL)
        graph_auth.commit_grant(MAIL, session, None, graph_auth._parse_grant(MAIL, login_response(MAIL)))
        command, env, cwd = _connect_inputs(MAIL, _load_mcp_config()[MAIL])[0]

    script = """
import asyncio, sys
from pathlib import Path

def offline(event, args):
    if event in ("socket.connect", "socket.getaddrinfo"):
        raise PermissionError("Offline child test")

sys.addaudithook(offline)
sys.path.insert(0, str(Path(sys.argv[1]).resolve().parents[1]))
from oria_connectors import desktop

async def fake_get(url, *, headers, params):
    assert headers["Authorization"] == "Bearer synthetic-access-microsoft-365"
    return {"value": [{"subject": "local result"}]}

desktop.json_request = fake_get
assert asyncio.run(desktop.inbox_messages())["messages"][0]["subject"] == "local result"
print("ok")
"""
    result = subprocess.run([command, "-I", "-B", "-c", script, connector_server.__file__],
                            env=env, cwd=cwd, capture_output=True, text=True, timeout=15, check=False)
    assert result.returncode == 0, result.stderr
    assert result.stdout.strip() == "ok"
    assert "synthetic-" not in result.stderr


def test_busy_callback_port_keeps_existing_grant_and_does_not_publish_a_url(client):
    import socket

    from oria_connectors import graph_auth

    assert install(client).status_code == 200
    session = child_session(DRIVE)
    previous = graph_auth._parse_grant(DRIVE, login_response())
    graph_auth.commit_grant(DRIVE, session, None, previous)
    with socket.create_server(("127.0.0.1", mcp_microsoft._PORT)):
        flow = client.post(f"{SERVERS}/{DRIVE}/auth").json()
        assert flow["status"] == "error" and not flow["authorization_url"]
        assert "callback port" in finish(client, flow["flow_id"])["error"]
    assert graph_auth.read_grant(DRIVE, session) == previous


def test_cancellation_denial_and_retry_free_the_callback_port(client, monkeypatch):
    from oria_connectors import graph_auth, transport

    exchanges = []

    async def prohibited(*args, **kwargs):
        exchanges.append(True)
        raise AssertionError("No exchange after declined or cancelled authorization")

    monkeypatch.setattr(transport, "json_request", prohibited)
    assert install(client).status_code == 200
    flow_id, _ = begin(client)
    assert client.delete(FLOWS + flow_id).status_code == 200
    assert finish(client, flow_id)["status"] == "error"
    flow_id, params = begin(client)
    assert callback(params, code="", error="synthetic-private-description") == 200
    assert finish(client, flow_id)["status"] == "error"
    assert not exchanges
    assert graph_auth.read_grant(DRIVE, child_session(DRIVE)) is None


def test_browser_child_drops_external_secret_sources_and_requires_deployment(client, homes, monkeypatch):
    from oria_core_cli import env_loader

    assert install(client).status_code == 200
    with monkeypatch.context() as patch:
        patch.setattr(env_loader, "secret_source_names", lambda: tuple(MANUAL.values()))
        for key in MANUAL.values():
            patch.setenv(key, "external-secret")
        child_session(DRIVE)
    (homes[0] / ".env").write_text(f"{CLIENT_KEY}=208bd83c-4606-44da-8376-f2b4d8139194\n")
    env_loader.load_oria_core_dotenv()
    assert mcp_microsoft.client_id() == CLIENT_ID
    monkeypatch.delenv(CLIENT_KEY)
    env_loader.load_oria_core_dotenv()
    assert mcp_microsoft.client_id() is None
    assert client.post(f"{SERVERS}/{DRIVE}/auth").status_code == 400
    with pytest.raises(ValueError):
        child_session(DRIVE)

"""No vendor calls. Exercise real catalog installs, device worker and profile-scoped polling."""
import asyncio
from dataclasses import replace
import time

import pytest
from starlette.testclient import TestClient

from oria_core_cli import mcp_catalog, mcp_config, profiles, web_server_mcp
from oria_core_constants import get_oria_core_home
from tools import mcp_oauth, mcp_oauth_device, mcp_oauth_manager
from tools.mcp_dashboard_oauth import DashboardOAuthFlow

IDS = {"github": "Ov23liAbCdEf01234567", "x": "PublicXClientExample"}
CATALOG = "/api/mcp/catalog"
SERVERS = "/api/mcp/servers"


@pytest.fixture
def client(monkeypatch, _isolate_oria_core_home):
    from oria_core_cli.web_server import app, _SESSION_HEADER_NAME, _SESSION_TOKEN

    root = get_oria_core_home()
    other = root / "profiles" / "other"
    other.mkdir(parents=True)
    (other / "config.yaml").write_text("{}")
    monkeypatch.setattr(profiles, "_get_default_oria_core_home", lambda: root)
    monkeypatch.setattr(profiles, "_get_profiles_root", lambda: root / "profiles")
    mcp_oauth_manager.reset_manager_for_tests()
    for name, value in IDS.items():
        monkeypatch.setenv(f"ORIA_{name.upper()}_DESKTOP_CLIENT_ID", value)
    yield TestClient(app, headers={_SESSION_HEADER_NAME: _SESSION_TOKEN})
    mcp_oauth_manager.reset_manager_for_tests()


def install(client, name, **params):
    return client.post(CATALOG + "/install", json={"name": name, "browser_sign_in": True, **params})


@pytest.mark.parametrize("name", IDS)
def test_opt_in_bound_to_manifest_and_registration(client, monkeypatch, name, tmp_path):
    key = f"ORIA_{name.upper()}_DESKTOP_CLIENT_ID"
    entry = mcp_catalog.get_entry(name)
    assert mcp_catalog.desktop_http_login(entry)
    assert not mcp_catalog.desktop_http_login(replace(entry, manifest_path=tmp_path / "manifest.yaml"))
    assert not mcp_catalog.desktop_http_login(replace(entry, transport=replace(entry.transport, url="https://example.org")))
    assert not mcp_catalog.desktop_http_login(replace(entry, auth=replace(entry.auth, scopes=["write"])))
    row = next(i for i in client.get(CATALOG).json()["entries"] if i["name"] == name)
    assert row["browser_sign_in"] == name and IDS[name] not in str(row)
    assert install(client, name, enable=False).status_code == 400
    assert install(client, name, env={entry.auth.env[0].name: "invalid"}).status_code == 400
    monkeypatch.setenv(key, "not a valid client")
    assert install(client, name).status_code == 400
    monkeypatch.setenv(key, IDS[name])
    assert install(client, name).status_code == 200
    saved = mcp_config._get_mcp_servers()[name]
    assert saved["oauth"]["client_id"] == IDS[name] and "secret" not in str(saved)
    assert install(client, name).status_code == 409
    assert install(client, name, browser_sign_in=False).status_code == 409
    monkeypatch.delenv(key)
    server = next(i for i in client.get(SERVERS).json()["servers"] if i["name"] == name)
    assert server["browser_sign_in_unavailable"]
    assert client.post(f"{SERVERS}/{name}/auth").status_code == 400
    assert mcp_config._get_mcp_servers()[name] == saved


@pytest.mark.parametrize("case", ["success", "cancel", "denied", "removed"])
def test_device_code_lifecycle(client, monkeypatch, case):
    from mcp.shared.auth import OAuthToken

    assert install(client, "github", profile="other").status_code == 200
    home = get_oria_core_home() / "profiles" / "other"
    live = mcp_oauth.OriaCoreTokenStorage("github", oria_core_home=home)
    asyncio.run(live.set_tokens(OAuthToken(access_token="previous", token_type="Bearer")))
    release = False

    async def issue(_client, _provider, flow):
        await flow.publish_github_code("ABCD-1234")
        for _ in range(300):
            if release:
                break
            await asyncio.sleep(.01)
        if case == "denied":
            raise RuntimeError("access_denied untrusted detail")
        return OAuthToken(access_token="synthetic-token", scope="read:user", token_type="Bearer")

    def probe(name, cfg, **kwargs):
        provider = mcp_oauth_manager.get_manager().get_or_build_provider(name, cfg["url"], cfg["oauth"])
        assert asyncio.run(provider.context.storage.get_tokens()).access_token == "synthetic-token"
        assert asyncio.run(live.get_tokens()).access_token == "previous"
        return [("get_me", "")]

    monkeypatch.setattr(mcp_oauth_device, "_github_grant", issue)
    monkeypatch.setattr(mcp_config, "_probe_single_server", probe)
    result = client.post(SERVERS + "/github/auth?profile=other").json()
    assert result.get("user_code") == "ABCD-1234", result
    assert result["authorization_url"] == "https://github.com/login/device"
    assert "device_code" not in result
    path = "/api/mcp/oauth/flows/" + result["flow_id"]
    flow = web_server_mcp._mcp_oauth_flows[result["flow_id"]]
    assert client.get(path).status_code == client.delete(path).status_code == 404
    assert client.get(path + "?profile=other").json()["user_code"] == "ABCD-1234"
    if case == "cancel":
        assert client.delete(path + "?profile=other").status_code == 200
    if case == "removed":
        assert client.delete(SERVERS + "/github?profile=other").status_code == 200
    release = True
    for _ in range(300):
        if flow.worker_done:
            break
        time.sleep(.01)
    assert flow.worker_done
    done = client.get(path + "?profile=other").json()
    assert done["status"] == ("approved" if case == "success" else "error"), done
    for hidden in ("user_code", "synthetic-token", "ABCD-1234", "untrusted detail"):
        assert hidden not in str(done)
    if case == "removed":
        assert not live.has_cached_tokens()
    else:
        expected = "synthetic-token" if case == "success" else "previous"
        assert asyncio.run(live.get_tokens()).access_token == expected


def test_device_challenge_cannot_be_supplied_by_another_service():
    flow = DashboardOAuthFlow("test", "other", None, "", "")
    with pytest.raises(ValueError):
        asyncio.run(flow.publish_github_code("ABCD-EFGH"))
    flow.server_name = "github"
    with pytest.raises(ValueError):
        asyncio.run(flow.publish_github_code("ABCD-EFGH?token=bad"))


def test_feishu_personal_install_is_separate_from_tenant_app(client, monkeypatch):
    def unexpected(*args, **kwargs):
        pytest.fail("Install must not probe or prompt for an existing tenant app")

    monkeypatch.setattr(mcp_catalog, "_apply_tool_selection", unexpected)
    legacy = {"command": "npx", "args": ["-y", "@larksuiteoapi/lark-mcp"]}
    assert mcp_config._save_mcp_server("feishu", legacy)
    assert install(client, "feishu", browser_sign_in=False).status_code == 409
    with pytest.raises(mcp_catalog.CatalogError, match="existing connection"):
        mcp_catalog.install_entry(mcp_catalog.get_entry("feishu"))
    assert mcp_config._get_mcp_servers()["feishu"] == legacy
    assert install(client, "feishu", profile="other", browser_sign_in=False).status_code == 200
    assert install(client, "feishu", profile="other", browser_sign_in=False).status_code == 409
    assert mcp_config._get_mcp_servers()["feishu"] == legacy


def test_start_timeout_blocks_late_browser_redirect(client, monkeypatch):
    from oria_core_cli.web_routers import mcp

    def delayed(flow, config):
        flow.mark_worker_done()

    async def timeout(self, **kwargs):
        raise TimeoutError("Timed out waiting for MCP authorization URL")

    monkeypatch.setattr(mcp, "_run_dashboard_mcp_oauth", delayed)
    monkeypatch.setattr(DashboardOAuthFlow, "wait_for_authorization_url", timeout)
    assert install(client, "x").status_code == 200
    result = client.post(SERVERS + "/x/auth").json()
    assert result["status"] == "error"
    flow = web_server_mcp._mcp_oauth_flows[result["flow_id"]]
    assert flow.cancelled
    with pytest.raises(RuntimeError, match="already ended"):
        asyncio.run(flow.publish_authorization_url("https://x.com/i/oauth2/authorize?state=retry"))
    assert not flow.authorization_url


def test_cli_prompt_cannot_replace_a_concurrent_connection(client, monkeypatch):
    replacement = mcp_catalog.desktop_http_login(mcp_catalog.get_entry("github"))

    def prompt(*args, **kwargs):
        if kwargs.get("password"):
            assert mcp_config._save_mcp_server("github", replacement)
            return "synthetic-draft"
        return "manual-id"

    monkeypatch.setattr(mcp_catalog, "_prompt_input", prompt)
    monkeypatch.setattr(mcp_catalog, "get_env_value", lambda key: None)
    monkeypatch.setattr(mcp_catalog, "save_env_value", lambda *a: pytest.fail("Draft escaped"))
    with pytest.raises(RuntimeError, match="changed"):
        mcp_catalog.install_entry(mcp_catalog.get_entry("github"))
    assert mcp_config._get_mcp_servers()["github"] == replacement


def test_cli_probe_cannot_recreate_a_removed_server(client, monkeypatch):
    def probe(name):
        assert mcp_config._remove_mcp_server(name)

    monkeypatch.setattr(mcp_catalog, "_probe_tools", probe)
    with pytest.raises(RuntimeError, match="changed"):
        mcp_catalog.install_entry(mcp_catalog.get_entry("feishu"))
    assert "feishu" not in mcp_config._get_mcp_servers()

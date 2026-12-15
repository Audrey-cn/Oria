"""Offline contracts for local connector credentials, from provisioning to stdio launch."""
import os
import tarfile

import pytest

from oria_core_cli import mcp_config, profiles
from oria_core_cli.config import load_config, read_user_config_raw, save_config
from oria_core_cli.web_models import MCPServerCreate
from oria_core_cli.web_server_profiles import _config_profile_scope, _write_profile_mcp_servers
from oria_core_constants import get_oria_core_home
from tools.mcp_tool_config import _load_mcp_config
from tools.mcp_tool_transport import _connect_inputs


@pytest.fixture
def homes(monkeypatch, _isolate_oria_core_home):
    root = get_oria_core_home()
    other = root / "profiles" / "other"
    other.mkdir(parents=True)
    # No downloads or external packages. Exercise the complete subprocess env merge.
    monkeypatch.setattr("tools.mcp_tool_config._managed_launcher", lambda launcher: None)
    monkeypatch.setattr(profiles, "_get_default_oria_core_home", lambda: root)
    monkeypatch.setattr(profiles, "_get_profiles_root", lambda: root / "profiles")
    for home in (root, other):
        (home / "config.yaml").write_text("{}\n")
        (home / ".env").write_text("APP_SECRET=unrelated-token\n")
    return root, other


@pytest.fixture
def client(homes):
    from starlette.testclient import TestClient
    from oria_core_cli.web_server import app, _SESSION_HEADER_NAME, _SESSION_TOKEN

    return TestClient(app, headers={_SESSION_HEADER_NAME: _SESSION_TOKEN})


def _launch(name, config):
    # The actual inputs consumed by the stdio SDK, without running third-party packages.
    return _connect_inputs(name, config)[0][1]


_MCP = "/api/mcp/servers"
_GOOGLE = {"gmail": "gmail", "google-drive": "drive", "google-calendar": "calendar",
           "google-docs": "docs", "google-sheets": "sheets"}


@pytest.mark.parametrize("name,command,args,keys", [
    *((name, "uvx", ["workspace-mcp", "--transport", "stdio", "--single-user", "--tools", service],
       ["GOOGLE_OAUTH_CLIENT_ID", "GOOGLE_OAUTH_CLIENT_SECRET"]) for name, service in _GOOGLE.items()),
    ("slack", "npx", ["-y", "slack-mcp-server@latest", "--transport", "stdio"], ["SLACK_MCP_XOXP_TOKEN"]),
    ("outlook", "npx", ["-y", "@juststas/graph-mcp"], ["AZURE_CLIENT_ID"]),
    ("icloud-mail", "uvx", ["icloud-mcp"], ["ICLOUD_USERNAME", "ICLOUD_APP_PASSWORD"]),
    ("feishu", "npx", ["-y", "@larksuiteoapi/lark-mcp", "mcp", "--token-mode", "tenant_access_token"],
     ["APP_ID", "APP_SECRET"]),
    ("telegram", "npx", ["-y", "@node2flow/telegram-bot-mcp"], ["TELEGRAM_BOT_TOKEN"]),
    ("obsidian", "npx", ["-y", "obsidian-mcp-server"], ["OBSIDIAN_API_KEY"]),
    ("postgresql", "uvx", ["postgres-mcp", "--access-mode=restricted"], ["DATABASE_URI"]),
])
def test_local_template_values_only_reach_the_intended_stdio_child(client, homes, name, command, args, keys):
    _, other = homes
    values = {k: f"synthetic-{name}-{k}-${{APP_SECRET}}-测试" for k in keys}
    response = client.post(_MCP, params={"profile": "other"},
                           json={"name": name, "command": command, "args": args, "env": values})
    assert response.status_code == 200
    listing = client.get(_MCP, params={"profile": "other"}).text
    with _config_profile_scope("other"):
        cfg = _load_mcp_config()[name]
        assert set(cfg["env"]) == set(keys)
        assert cfg["env"] == read_user_config_raw()["mcp_servers"][name]["env"]
        # Re-saving the expanded config must not materialise values.
        save_config(load_config())
        child = _launch(name, cfg)
        assert {k: child[k] for k in keys} == values
        assert not set(keys).intersection(_launch("other-server", {"command": command}))
    assert (other / ".env").read_text() == "APP_SECRET=unrelated-token\n"
    assert set(values.values()).isdisjoint(os.environ.values())
    assert "synthetic-" not in response.text + listing
    assert all(b"synthetic-" not in path.read_bytes() for path in other.rglob("*") if path.is_file())


def test_profile_isolation_duplicate_rejection_and_removal(client, homes, tmp_path):
    root, other = homes
    configs = {}
    for profile in ("default", "other"):
        body = {"name": "local", "command": "npx", "env": {"APP_SECRET": f"private-{profile}"}}
        assert client.post(_MCP, params={"profile": profile}, json=body).status_code == 200
        duplicate = dict(body, env={"APP_SECRET": "replacement"})
        assert client.post(_MCP, params={"profile": profile}, json=duplicate).status_code == 409
        with _config_profile_scope(profile):
            configs[profile] = load_config()["mcp_servers"]["local"]
            assert _launch("local", configs[profile])["APP_SECRET"] == f"private-{profile}"
    assert configs["default"] != configs["other"]
    with _config_profile_scope("other"):
        for name, config in [("local", configs["default"]), ("different", configs["other"]),
                             ("local", dict(configs["other"], args=["different"])),
                             ("local", dict(configs["other"], command="uvx"))]:
            with pytest.raises(ValueError, match="credentials"):
                _launch(name, config)
        archive = profiles.export_profile("other", str(tmp_path / "export.tar.gz"))
        with tarfile.open(archive) as exported:
            for member in exported.getmembers():
                assert "/vault/" not in member.name
                if member.isfile():
                    assert b"private-other" not in exported.extractfile(member).read()
    assert client.delete(f"{_MCP}/local", params={"profile": "other"}).status_code == 200
    with _config_profile_scope("other"), pytest.raises(ValueError, match="credentials"):
        _launch("local", configs["other"])
    assert _launch("local", configs["default"])["APP_SECRET"] == "private-default"
    assert (root / ".env").read_bytes() == (other / ".env").read_bytes()


def test_profile_builder_preserves_existing_and_handles_save_failure(client, homes, monkeypatch):
    from agent.vault_store import VaultStore

    _, other = homes
    old = {"command": "old", "env": {"NAME": "legacy", "TOKEN": "${APP_SECRET}"}}
    with _config_profile_scope("other"):
        save_config({"mcp_servers": {"old": old}})
    servers = [MCPServerCreate(name=name, command="npx", env={"TOKEN": "builder-credential"})
               for name in ("old", "new", "new")]
    assert _write_profile_mcp_servers(other, servers) == 1
    before = (other / "config.yaml").read_bytes()
    assert b"builder-credential" not in before
    with _config_profile_scope("other"):
        assert read_user_config_raw()["mcp_servers"]["old"] == old
        assert _launch("new", load_config()["mcp_servers"]["new"])["TOKEN"] == "builder-credential"

    def fail(*args, **kwargs):
        raise OSError("credential-input-should-not-appear")

    body = {"name": "extra", "command": "npx", "env": {"TOKEN": "credential-input-should-not-appear"}}
    for target, method in [(VaultStore, "_write_all"), (mcp_config, "_save_mcp_server")]:
        with monkeypatch.context() as patch:
            patch.setattr(target, method, fail)
            response = client.post(_MCP, params={"profile": "other"}, json=body)
        assert response.status_code == 400
        assert "credential-input-should-not-appear" not in response.text
        assert (other / "config.yaml").read_bytes() == before
    with _config_profile_scope("other"):
        assert _launch("new", load_config()["mcp_servers"]["new"])["TOKEN"] == "builder-credential"
    assert client.post(_MCP, params={"profile": "other"}, json=body).status_code == 200


def test_bad_credentials_are_rejected_before_persistence(client, homes):
    root, other = homes
    for key, value in (("BAD=NAME", "token"), ("ORIA_CORE_HOME", "other"), ("TOKEN", "invalid\0value")):
        response = client.post(_MCP, json={"name": "invalid", "command": "npx", "env": {key: value}})
        assert response.status_code == 400
    conflict = client.post(_MCP, params={"profile": "other"},
                           json={"name": "invalid", "command": "npx", "profile": "default", "env": {"TOKEN": "v"}})
    assert conflict.status_code == 400
    for home in (root, other):
        assert (home / "config.yaml").read_text() == "{}\n"
        assert (home / ".env").read_text() == "APP_SECRET=unrelated-token\n"


def test_probe_starts_local_fixture_with_saved_profile_credentials(client, homes, tmp_path):
    """A real SDK child, with no provider login or network calls, verifies a synthetic URI."""
    import hashlib
    import sys

    _, other = homes
    value = "postgresql://demo:pass=#${APP_SECRET}@fixture.invalid/sample"
    script = tmp_path / "fixture.py"
    script.write_text(
        """import hashlib, os, sys
from mcp.server import MCPServer

if hashlib.sha256(os.environ["DATABASE_URI"].encode()).hexdigest() != sys.argv[1]:
    sys.exit(1)
if "APP_SECRET" in os.environ or os.environ["ORIA_CORE_HOME"] != sys.argv[2]:
    sys.exit(2)
server = MCPServer("offline")
@server.tool()
def fixture_ready() -> str:
    return "ok"
server.run(transport="stdio")
""", encoding="utf-8")
    args = ["-I", "-B", str(script), hashlib.sha256(value.encode()).hexdigest(), str(other)]
    response = client.post(_MCP, params={"profile": "other"}, json={
        "name": "fixture", "command": sys.executable, "args": args, "env": {"DATABASE_URI": value}})
    assert response.status_code == 200
    result = client.post(f"{_MCP}/fixture/test", params={"profile": "other"}).json()
    assert result["ok"] and [tool["name"] for tool in result["tools"]] == ["fixture_ready"], result
    assert value not in str(result)


def test_corrupt_vault_blocks_new_writes_and_keeps_earlier_config_recoverable(client, homes):
    root, _ = homes
    body = {"name": "existing", "command": "npx", "env": {"APP_SECRET": "synthetic-secret"}}
    assert client.post(_MCP, json=body).status_code == 200
    old = load_config()["mcp_servers"]["existing"]
    vault = root / "vault" / "mcp-stdio" / "vault.json.enc"
    if os.name == "posix":
        assert not vault.stat().st_mode & 0o077
        assert not (vault.parent / "vault.key").stat().st_mode & 0o077
    original = vault.read_bytes()
    vault.write_bytes(b"corrupt")
    assert client.post(_MCP, json=dict(body, name="extra")).status_code == 400
    assert vault.read_bytes() == b"corrupt"
    assert read_user_config_raw()["mcp_servers"] == {"existing": old}
    with pytest.raises(ValueError, match="credentials"):
        _launch("existing", old)
    vault.write_bytes(original)
    assert _launch("existing", old)["APP_SECRET"] == "synthetic-secret"


def test_reference_mixing_wrong_scope_and_full_map_removal(client, homes):
    from agent.secret_scope import reset_secret_scope, set_secret_scope

    _, other = homes
    for name in ("one-two", "one_two"):
        body = {"name": name, "command": "custom", "env": {"ID": name, "TOKEN": f"secret-{name}"}}
        assert client.post(_MCP, json=body).status_code == 200
    servers = read_user_config_raw()["mcp_servers"]
    first, second = servers["one-two"], servers["one_two"]
    assert _launch("one-two", first)["TOKEN"] == "secret-one-two"
    mixed = dict(first, env={**first["env"], "TOKEN": second["env"]["TOKEN"]})
    with pytest.raises(ValueError, match="credentials"):
        _launch("one-two", mixed)
    token = set_secret_scope({}, profile_home=str(other))
    try:
        with pytest.raises(ValueError, match="credentials"):
            _launch("one-two", first)
    finally:
        reset_secret_scope(token)
    assert client.put(_MCP, json={"servers": {"one_two": second}}).status_code == 200
    with pytest.raises(ValueError, match="credentials"):
        _launch("one-two", first)
    assert _launch("one_two", second)["TOKEN"] == "secret-one_two"


@pytest.mark.platforms("posix")
def test_linked_vault_cannot_read_or_change_another_profile(client, homes):
    root, other = homes
    body = {"name": "local", "command": "custom", "env": {"TOKEN": "synthetic-default-secret"}}
    assert client.post(_MCP, json=body).status_code == 200
    original = read_user_config_raw()["mcp_servers"]["local"]
    (other / "vault").symlink_to(root / "vault", target_is_directory=True)
    with _config_profile_scope("other"), pytest.raises(ValueError, match="credentials"):
        _launch("local", original)
    assert client.post(_MCP, json=body, params={"profile": "other"}).status_code == 400
    assert _launch("local", original)["TOKEN"] == "synthetic-default-secret"

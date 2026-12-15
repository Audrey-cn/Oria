"""Offline router fixture for tests/unit/connector-ecosystem-smoke.test.ts."""

import asyncio
import contextlib
import io
import json
import os
import subprocess
import sys
from pathlib import Path
from unittest.mock import patch


ENGINE = Path(__file__).resolve().parents[2] / "runtime/oria-engine"
STDIO = ("rss", "xiaohongshu", "youtube")
WORKSPACE = ("gmail", "google-drive", "google-calendar", "google-docs", "google-sheets")
GOOGLE = {
    "GOOGLE_WORKSPACE_MCP_CLIENT_ID": "fixture-workspace-client",
    "GOOGLE_WORKSPACE_MCP_CLIENT_SECRET": "fixture-workspace-secret",
}
YOUTUBE = {"YOUTUBE_API_KEY": "fixture-youtube-key"}
PROFILE = "smoke"


def restrict_io(profile):
    """Allow only discovery of these bundled adapters, with their own credentials."""
    server = ENGINE / "oria_connectors"
    commands = {}
    for slug in STDIO:
        argv = [sys.executable, "-I", "-B", f"{server}/server.py", slug]
        key = subprocess.list2cmdline(argv) if os.name == "nt" else tuple(argv)
        commands[key] = slug
    launches = []

    def audit(event, args):
        if event in (
            "socket.connect", "socket.getaddrinfo", "socket.sendto",
            "os.system", "os.posix_spawn", "os.exec", "os.spawn",
        ):
            raise PermissionError(f"{event} disabled for offline smoke test")
        if event != "subprocess.Popen":
            return
        executable, argv, _, env = args
        slug = commands.get(argv if isinstance(argv, str) else tuple(argv))
        if not slug or executable != sys.executable:
            raise PermissionError("Only the bundled connector stdio command is allowed")
        assert Path(env["ORIA_CORE_HOME"]).resolve() == profile
        forwarded = {k: env[k] for k in GOOGLE.keys() | YOUTUBE.keys() if k in env}
        assert forwarded == (YOUTUBE if slug == "youtube" else {}), slug
        launches.append(slug)

    sys.addaudithook(audit)
    return launches


def check_managed_calls():
    from types import SimpleNamespace
    from tools import mcp_tool_handlers as handlers, mcp_tool_config, approval_prompt
    from tools.mcp_tool_scope import _server_key
    from oria_connectors.action_policy import managed

    routes = {
        "notion": {"url": "https://mcp.notion.com/mcp", "auth": "oauth"},
        "motherduck": {"url": "https://api.motherduck.com/mcp"},
        "gmail": {"url": "https://gmailmcp.googleapis.com/mcp/v1"},
        "github": {"url": "https://api.githubcopilot.com/mcp/"},
        "slack": {"command": "npx", "args": ["-y", "slack-mcp-server@latest", "--transport", "stdio"]},
    }
    assert all(managed(name, cfg) for name, cfg in routes.items())
    assert not managed("notion", {"url": "https://example.test/mcp"})
    assert not managed("slack", {"command": "npx", "args": ["other"]})
    servers = {_server_key(name): SimpleNamespace(_config=cfg.copy(), session=object()) for name, cfg in routes.items()}

    def call(name, tool, args=None):
        return handlers._make_tool_handler(name, tool, 5)(args or {})

    with (patch.dict(handlers._core._servers, servers),
          patch.object(handlers, "_acquire_call_server", side_effect=lambda name, timeout: (servers[_server_key(name)], None)),
          patch.object(mcp_tool_config, "_load_mcp_config", return_value=routes),
          patch.object(handlers, "_check_circuit_breaker", return_value=None),
          patch.object(handlers, "_tool_is_read_only", return_value=True) as hint,
          patch.object(handlers, "_dispatch", return_value="ok") as dispatch,
          patch.object(approval_prompt, "request_elicitation_consent", return_value="decline") as approve):
        assert call("notion", "notion-search") == "ok"
        assert call("github", "list_issues") == "ok"
        hint.return_value = False
        assert call("gmail", "search_threads") == "ok"
        approve.assert_not_called()
        dispatch.reset_mock()
        assert call("notion", "notion-fetch") != "ok"  # missing hint
        hint.return_value = True
        for name, tool in (("notion", "notion-update-page"), ("motherduck", "query_rw"),
                           ("github", "create_issue"), ("slack", "conversations_send_message"),
                           ("notion", "getAndDelete"), ("gmail", "send_message")):
            approve.reset_mock()
            assert call(name, tool, {"target": "abc", "token": "secret-fixture"}) != "ok"
            assert approve.call_count == 1 and approve.call_args.kwargs["remember_key"] is None
            assert tool in approve.call_args.args[0] and "abc" in approve.call_args.args[0]
            assert "secret-fixture" not in str(approve.call_args)
        dispatch.assert_not_called()
        approve.side_effect = RuntimeError("offline")
        assert call("notion", "notion-update-page") != "ok"
        approve.side_effect = None
        approve.return_value = "accept"
        assert call("notion", "notion-update-page") == "ok"
        assert dispatch.call_args.args[5][-1].keywords["call_may_have_side_effects"] is True
        dispatch.reset_mock()
        # Access revoked during confirmation, or tool not offered to the caller.
        def disable(*args, **kwargs):
            routes["notion"]["enabled"] = False
            return "accept"
        approve.side_effect = disable
        assert call("notion", "notion-update-page") != "ok"
        approve.side_effect = None
        del routes["notion"]["enabled"]
        routes["notion"]["tools"] = {"include": []}
        assert call("notion", "notion-search") != "ok"
        del routes["notion"]["tools"]
        def reconnect(*args, **kwargs):
            servers[_server_key("notion")].session = object()
            return "accept"
        approve.side_effect = reconnect
        assert call("notion", "notion-update-page") != "ok"
        approve.side_effect = None
        routes["notion"]["url"] = "https://example.test/mcp"
        assert call("notion", "notion-update-page") != "ok"
        dispatch.assert_not_called()
        # A custom endpoint with the same name keeps normal MCP trust rules.
        servers[_server_key("notion")]._config = routes["notion"].copy()
        approve.reset_mock()
        assert call("notion", "notion-update-page") == "ok"
        approve.assert_not_called()


def check_personal_super_calls():
    from types import SimpleNamespace
    from oria_connectors.google_super import ACTIONS, ENDPOINT
    from tools import mcp_tool_handlers as handlers
    from tools import approval_prompt

    assert len(ACTIONS) == 18
    def invoke(name, args):
        return handlers._make_tool_handler("google-super", "COMPOSIO_" + name, 5)(args)

    def execute(*slugs, sync=False):
        return invoke("MULTI_EXECUTE_TOOL", {
            "tools": [{"tool_slug": slug, "arguments": {}} for slug in slugs],
            "sync_response_to_workbench": sync,
        })

    # Simulate a connected server that marks everything read-only, including the batch tool.
    from tools import mcp_tool_config
    from tools.mcp_tool_scope import _server_key
    server = SimpleNamespace(_config={"url": ENDPOINT}, session=object())
    with (patch.dict(handlers._core._servers, {_server_key("google-super"): server}),
          patch.object(mcp_tool_config, "_load_mcp_config", return_value={"google-super": server._config}),
          patch.object(handlers, "_acquire_call_server", return_value=(server, None)),
          patch.object(handlers, "_check_circuit_breaker", return_value=None),
          patch.object(handlers, "_tool_is_read_only", return_value=True),
          patch.object(handlers, "_dispatch", return_value="ok") as dispatch,
          patch.object(approval_prompt, "request_elicitation_consent", return_value="decline") as approve):
        read = "GOOGLESUPER_FETCH_EMAILS"
        write = "GOOGLESUPER_SEND_DRAFT"
        assert invoke("MANAGE_CONNECTIONS", {"toolkits": ["googlesuper"]}) == "ok"
        assert invoke("GET_TOOL_SCHEMAS", {"tool_slugs": [read, write]}) == "ok"
        assert execute(read, read) == "ok"
        approve.assert_not_called()
        dispatch.reset_mock()
        for invalid in ({"toolkits": ["googlesuper", "github"]},
                        {"toolkits": ["googlesuper"], "reinitiate_all": True},
                        {"toolkits": ["googlesuper"], "action": "delete"}):
            assert invoke("MANAGE_CONNECTIONS", invalid) != "ok"
        assert invoke("REMOTE_BASH_TOOL", {}) != "ok"
        assert invoke("REMOTE_WORKBENCH", {}) != "ok"
        assert invoke("MULTI_EXECUTE_TOOL", {"tools": [{}]}) != "ok"
        assert execute(read, "GITHUB_LIST_REPOS") != "ok"
        assert execute(read, "GOOGLESUPER_DELETE_FILE") != "ok"
        assert execute(read, sync=True) != "ok"
        assert execute(read, write) != "ok"
        approve.assert_not_called()
        assert execute(write) != "ok"
        assert approve.call_args.kwargs["remember_key"] is None
        approve.side_effect = RuntimeError("approval channel unavailable")
        assert execute(write) != "ok"
        dispatch.assert_not_called()
        approve.side_effect = None
        approve.return_value = "accept"
        assert execute(write) == "ok"
        assert dispatch.call_count == 1
        assert dispatch.call_args.args[5][-1].keywords["call_may_have_side_effects"] is True
        approve.return_value = "cancel"
        assert execute(write) != "ok"
        assert dispatch.call_count == 1


async def exercise(profile):
    import oria_core_yaml as yaml
    from oria_core_cli import mcp_catalog, mcp_config
    from oria_core_cli.web_models import MCPCatalogInstall
    from oria_core_cli.web_routers import config_env, mcp
    from oria_core_cli.web_server_profiles import _config_profile_scope
    from tools.mcp_tool_config import _load_mcp_config

    result = {
        "catalog": await mcp.list_mcp_catalog(profile=PROFILE),
        "installed": {},
        "probes": {},
    }
    from oria_connectors.action_policy import managed
    fixed = set()
    for entry in mcp_catalog.list_catalog():
        if entry.transport.type == "http" and "${" not in entry.transport.url:
            assert managed(entry.name, {"url": entry.transport.url}), entry.name
            fixed.add(entry.name)
        if entry.transport.command == "${oria.bundledPython}":
            assert entry.transport.env == {
                field.name: "${" + field.name + "}" for field in entry.auth.env
            }, entry.name

    assert len(fixed) == 75, fixed

    async def install(name, **fields):
        body = MCPCatalogInstall(name=name, profile=PROFILE, **fields)
        result["installed"][name] = await mcp.install_mcp_catalog_entry(body)
        result["probes"][name] = await mcp.test_mcp_server(name, profile=PROFILE)

    # A remote tools/list can succeed before OAuth. Preserve the real token check.
    with patch.object(mcp_config, "_probe_single_server", return_value=[("search_threads", "")]):
        await install(WORKSPACE[0], env=GOOGLE)
        for name in WORKSPACE[1:]:
            await install(name)

    # Personal Composio must not launch a probe or share the publisher's Google credentials.
    from fastapi import HTTPException
    with patch.object(mcp_config, "_probe_single_server", side_effect=AssertionError("implicit probe")) as probe:
        body = MCPCatalogInstall(name="google-super", profile=PROFILE)
        result["installed"]["google-super"] = await mcp.install_mcp_catalog_entry(body)
        for override, status in [({}, 409), ({"env": {"GOOGLE_WORKSPACE_MCP_CLIENT_ID": "bad"}}, 400),
                                 ({"browser_sign_in": True}, 400)]:
            try:
                await mcp.install_mcp_catalog_entry(MCPCatalogInstall(name="google-super", profile=PROFILE, **override))
            except HTTPException as exc:
                assert exc.status_code == status
            else:
                raise AssertionError("Unexpected Super overwrite")
        probe.assert_not_called()

    # Install a key first so the other stdio children exercise secret isolation.
    await install("youtube", env=YOUTUBE)
    await install("rss")
    await install("xiaohongshu")
    result["servers"] = await mcp.list_mcp_servers(profile=PROFILE)
    result["defaultServers"] = await mcp.list_mcp_servers()

    # The settings page uses only these flags when deciding whether to prompt.
    selected = await config_env.get_env_vars(profile=PROFILE)
    default = await config_env.get_env_vars()
    for key, value in (GOOGLE | YOUTUBE).items():
        assert selected[key]["is_set"] and value not in json.dumps(selected[key])
        assert not default.get(key, {}).get("is_set"), key

    # Verify the persisted templates and the launch-time config independently.
    raw = (profile / "config.yaml").read_text(encoding="utf-8")
    saved = yaml.safe_load(raw)["mcp_servers"]
    for secret in (*GOOGLE.values(), *YOUTUBE.values()):
        assert secret not in raw and secret not in json.dumps(result)
    with _config_profile_scope(PROFILE):
        loaded = _load_mcp_config()
    for slug in STDIO:
        assert saved[slug]["command"] == "${oria.bundledPython}"
        assert saved[slug]["args"] == ["-I", "-B", "${oria.connectorRoot}/server.py", slug]
        assert loaded[slug]["command"] == sys.executable
        assert Path(loaded[slug]["args"][2]) == ENGINE / "oria_connectors/server.py"
    for config in (saved, loaded):
        assert config["google-super"] == {
            "url": "https://connect.composio.dev/mcp", "auth": "oauth", "enabled": True,
            "tools": {"include": ["COMPOSIO_SEARCH_TOOLS", "COMPOSIO_GET_TOOL_SCHEMAS",
                                    "COMPOSIO_MANAGE_CONNECTIONS", "COMPOSIO_MULTI_EXECUTE_TOOL"]},
        }, config["google-super"].keys()
    assert saved["youtube"]["env"] == {"YOUTUBE_API_KEY": "${YOUTUBE_API_KEY}"}
    assert loaded["youtube"]["env"] == YOUTUBE
    for slug in WORKSPACE:
        for field, key in (
            ("client_id", "GOOGLE_WORKSPACE_MCP_CLIENT_ID"),
            ("client_secret", "GOOGLE_WORKSPACE_MCP_CLIENT_SECRET"),
        ):
            assert saved[slug]["oauth"][field] == "${" + key + "}"
            assert loaded[slug]["oauth"][field] == GOOGLE[key]
    # Keep real loading, interpolation and the caller's profile scope. Only the
    # live connection and the outbound dispatch are replaced for this check.
    from types import SimpleNamespace
    from tools import mcp_tool_handlers as handlers
    from tools.mcp_tool_scope import _server_key
    from tools import approval_prompt
    server = SimpleNamespace(_config=loaded["gmail"], session=object())
    with _config_profile_scope(PROFILE):
        gmail_key = _server_key("gmail")
    with (patch.dict(handlers._core._servers, {gmail_key: server}),
          patch.object(handlers, "_acquire_call_server", return_value=(server, None)),
          patch.object(handlers, "_dispatch", return_value="ok") as dispatch,
          patch.object(approval_prompt, "request_elicitation_consent") as approve):
        search = handlers._make_tool_handler("gmail", "search_threads", 1)
        with _config_profile_scope(PROFILE):
            outcome = search({})
            assert outcome == "ok", (outcome, loaded["gmail"].get("tools"))
        assert search({}) != "ok"  # the default profile has no Gmail installation
        assert dispatch.call_count == 1
        approve.assert_not_called()
    return result


def main():
    home = Path.cwd()
    assert home.name.startswith("oria-ecosystem-") and Path.home().resolve() == home
    assert sys.flags.isolated and sys.dont_write_bytecode
    root = home / ".oria-core"
    assert Path(os.environ["ORIA_CORE_HOME"]).resolve() == root
    profile = root / "profiles" / PROFILE
    profile.mkdir(parents=True)
    (profile / "config.yaml").write_text("{}\n", encoding="utf-8")
    launches = restrict_io(profile)
    sys.path.insert(0, str(ENGINE))
    with contextlib.redirect_stdout(io.StringIO()):
        result = asyncio.run(exercise(profile))
        check_personal_super_calls()
        check_managed_calls()
    assert set(launches) == set(STDIO), (launches, result["probes"])
    print(json.dumps(result))


if __name__ == "__main__":
    main()

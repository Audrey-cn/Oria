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
    for entry in mcp_catalog.list_catalog():
        if entry.transport.command == "${oria.bundledPython}":
            assert entry.transport.env == {
                field.name: "${" + field.name + "}" for field in entry.auth.env
            }, entry.name

    async def install(name, **fields):
        body = MCPCatalogInstall(name=name, profile=PROFILE, **fields)
        result["installed"][name] = await mcp.install_mcp_catalog_entry(body)
        result["probes"][name] = await mcp.test_mcp_server(name, profile=PROFILE)

    # A remote tools/list can succeed before OAuth. Preserve the real token check.
    with patch.object(mcp_config, "_probe_single_server", return_value=[("sample", "")]):
        await install(WORKSPACE[0], env=GOOGLE)
        for name in WORKSPACE[1:]:
            await install(name)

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
    assert saved["youtube"]["env"] == {"YOUTUBE_API_KEY": "${YOUTUBE_API_KEY}"}
    assert loaded["youtube"]["env"] == YOUTUBE
    for slug in WORKSPACE:
        for field, key in (
            ("client_id", "GOOGLE_WORKSPACE_MCP_CLIENT_ID"),
            ("client_secret", "GOOGLE_WORKSPACE_MCP_CLIENT_SECRET"),
        ):
            assert saved[slug]["oauth"][field] == "${" + key + "}"
            assert loaded[slug]["oauth"][field] == GOOGLE[key]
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
    assert set(launches) == set(STDIO), (launches, result["probes"])
    print(json.dumps(result))


if __name__ == "__main__":
    main()

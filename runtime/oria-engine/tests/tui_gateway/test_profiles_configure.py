"""profiles.describe / profiles.configure use the MCP ``enabled`` key the runtime reads.

Every runtime resolver (``enabled_mcp_server_names``, coding_context, oneshot, the gateway's
tool-name resolver) keys an MCP server's on/off state off ``mcp_servers.<name>.enabled``. The
profile editor used to read and write a separate ``disabled`` key, so a server toggled off in
the editor stayed live at runtime and a server with ``enabled: false`` showed as on.
"""

from __future__ import annotations

from pathlib import Path

import pytest
import oria_core_yaml as yaml

from tui_gateway import server


@pytest.fixture
def profile_dir(tmp_path, monkeypatch) -> Path:
    """A temp ORIA_CORE_HOME root with one named profile, ``bot``, at ``<root>/profiles/bot``."""
    root = tmp_path / "hermes_home"
    path = root / "profiles" / "bot"
    path.mkdir(parents=True)
    monkeypatch.setenv("ORIA_CORE_HOME", str(root))
    return path


def _write_mcp(profile_dir: Path, servers: dict) -> None:
    (profile_dir / "config.yaml").write_text(yaml.safe_dump({"mcp_servers": servers}), encoding="utf-8")


def _read_mcp(profile_dir: Path) -> dict:
    return yaml.safe_load((profile_dir / "config.yaml").read_text(encoding="utf-8"))["mcp_servers"]


def _call(method: str, params: dict) -> dict:
    resp = server._methods[method](1, {"name": "bot", **params})
    assert "error" not in resp, resp.get("error")
    return resp["result"]


def _described() -> dict:
    return {s["name"]: s["enabled"] for s in _call("profiles.describe", {})["mcp_servers"]}


def test_describe_matches_the_runtime_once_legacy_disabled_is_migrated(profile_dir):
    """Describe reads ``enabled``; a legacy ``disabled: true`` reads as off, and the config
    migration turns it into the ``enabled: false`` the runtime resolver honours."""
    from oria_core_cli.config_migrations import run_migrations
    from oria_core_cli.tools_config import enabled_mcp_server_names
    from oria_core_constants import reset_oria_core_home_override, set_oria_core_home_override

    _write_mcp(profile_dir, {
        "on": {"command": "on", "enabled": True},
        "off": {"command": "off", "enabled": False},
        # `hermes mcp add` writes `enabled: true`; the old editor then only added `disabled: true`.
        "legacy-off": {"command": "legacy", "enabled": True, "disabled": True},
        "implicit-on": {"command": "implicit"},
    })
    expected = {"on": True, "off": False, "legacy-off": False, "implicit-on": True}
    assert _described() == expected

    token = set_oria_core_home_override(profile_dir)
    try:
        run_migrations(45, {"env_added": [], "config_added": [], "warnings": []}, quiet=True)
    finally:
        reset_oria_core_home_override(token)

    live = enabled_mcp_server_names({"mcp_servers": _read_mcp(profile_dir)})
    assert {name: name in live for name in expected} == expected == _described()


def test_configure_toggle_is_what_the_runtime_resolver_and_describe_see(profile_dir):
    from oria_core_cli.tools_config import enabled_mcp_server_names

    _write_mcp(profile_dir, {
        "keep": {"command": "keep", "enabled": False},
        "drop": {"command": "drop"},
        "legacy": {"command": "legacy", "disabled": True},
    })

    _call("profiles.configure", {"enabled_mcp_servers": ["keep", "legacy"]})

    on_disk = _read_mcp(profile_dir)
    assert not any("disabled" in entry for entry in on_disk.values())
    assert enabled_mcp_server_names({"mcp_servers": on_disk}) == {"keep", "legacy"}
    assert _described() == {"keep": True, "drop": False, "legacy": True}


def test_describe_inherits_launch_servers_with_bot_overrides(profile_dir):
    launch = profile_dir.parent.parent
    _write_mcp(launch, {
        "tracker": {"url": "https://example.test/mcp", "transport": "sse"},
        "disabled": {"command": "disabled", "enabled": False},
        "override-off": {"command": "off"},
        "override-on": {"command": "on", "enabled": False},
        "invalid": None,
    })
    _write_mcp(profile_dir, {
        "override-off": {"command": "off", "enabled": False},
        "override-on": {"command": "on"},
        "private": {"command": "private"},
    })

    described = {item["name"]: item for item in _call("profiles.describe", {})["mcp_servers"]}
    assert {name: item["enabled"] for name, item in described.items()} == {
        "tracker": True, "disabled": False, "override-off": False,
        "override-on": True, "private": True,
    }
    assert described["tracker"]["transport"] == "sse"

    _call("profiles.configure", {"enabled_mcp_servers": ["override-on", "private"]})
    assert _described()["tracker"] is False
    assert _read_mcp(profile_dir)["tracker"] == {"enabled": False}
    assert "enabled" not in _read_mcp(launch)["tracker"]

    _call("profiles.configure", {"enabled_mcp_servers": ["tracker", "override-on", "private"]})
    assert _described()["tracker"] is True
    assert _read_mcp(profile_dir)["tracker"] == {
        "enabled": True, "url": "https://example.test/mcp", "transport": "sse",
    }

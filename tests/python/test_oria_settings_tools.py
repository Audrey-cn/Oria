import json
import sys
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "runtime/oria-engine"))
from tools import oria_settings
from tools.registry import registry
from toolsets import TOOLSETS


def test_registered_tools_use_current_private_descriptor(tmp_path, monkeypatch):
    descriptor = tmp_path / "settings-bridge.json"
    monkeypatch.setenv("ORIA_SETTINGS_BRIDGE_FILE", str(descriptor))
    assert not oria_settings._available()
    with patch.object(oria_settings.http.client, "HTTPConnection") as connect:
        response = connect.return_value.getresponse.return_value
        response.status = 200
        for port, tool, args, reply in [
            (41601, "oria_settings_get", {}, {"ok": True, "settings": {"theme": "dark"}}),
            (41602, "oria_settings_set", {"patch": {"runMode": "free"}},
             {"ok": False, "requires_confirmation": True, "error": "Use an oria-proposal card"}),
        ]:
            token = ("%064x" % port)
            descriptor.write_text(json.dumps({"port": port, "token": token}))
            assert tool in TOOLSETS["desktop_ui"]["tools"]
            assert registry.get_entry(tool).check_fn()
            response.read.return_value = json.dumps(reply).encode()
            assert json.loads(registry.dispatch(tool, args)) == reply
            connect.assert_called_with("127.0.0.1", port, timeout=5)
            method, path, body, headers = connect.return_value.request.call_args.args
            assert (method, path, json.loads(body)) == ("POST", "/" + tool, args)
            assert headers["Authorization"] == "Bearer " + token


def test_invalid_descriptor_fails_closed(tmp_path, monkeypatch):
    descriptor = tmp_path / "settings-bridge.json"
    descriptor.write_text(json.dumps({"port": 90000, "token": "secret-value"}))
    monkeypatch.setenv("ORIA_SETTINGS_BRIDGE_FILE", str(descriptor))
    with patch.object(oria_settings.http.client, "HTTPConnection") as connect:
        result = registry.dispatch("oria_settings_get", {})
        assert "unavailable" in json.loads(result)["error"]
        assert "secret-value" not in result
        connect.assert_not_called()


def test_oria_connectors_list_dispatches_profile_and_filters(tmp_path, monkeypatch):
    descriptor = tmp_path / "settings-bridge.json"
    token = "%064x" % 41609
    descriptor.write_text(json.dumps({"port": 41609, "token": token}))
    monkeypatch.setenv("ORIA_SETTINGS_BRIDGE_FILE", str(descriptor))
    assert "oria_connectors_list" in TOOLSETS["desktop_ui"]["tools"]
    assert registry.get_entry("oria_connectors_list").check_fn()

    reply = {"ok": True, "profile": "default", "connectors": [{"id": "gmail", "status": "available"}]}
    with patch.object(oria_settings.http.client, "HTTPConnection") as connect:
        response = connect.return_value.getresponse.return_value
        response.status = 200
        response.read.return_value = json.dumps(reply).encode()
        out = json.loads(
            registry.dispatch("oria_connectors_list", {"query": "gmail", "status": "available"})
        )
        assert out == reply
        method, path, body, headers = connect.return_value.request.call_args.args
        assert method == "POST"
        assert path == "/oria_connectors_list"
        parsed = json.loads(body)
        assert parsed["query"] == "gmail"
        assert parsed["status"] == "available"
        assert isinstance(parsed["profile"], str) and parsed["profile"]
        assert headers["Authorization"] == "Bearer " + token


def test_desktop_host_gates_unbridged_cloud_and_hermes_ui_tools(monkeypatch):
    from types import SimpleNamespace
    from gateway import local_desktop_ui
    from tools import annotate_preview_tool, drive_preview_tool, set_theme_tool, setup_beat_tool, tip_tool, tour_tool
    from tools.connectors import tool as connectors_tool
    from tools.connectors.gateway import config as connector_config

    assert all(
        mod is not None
        for mod in (
            annotate_preview_tool,
            drive_preview_tool,
            set_theme_tool,
            setup_beat_tool,
            tip_tool,
            tour_tool,
            connectors_tool,
        )
    )

    monkeypatch.setenv("ORIA_DISABLE_HOSTED_CONNECTORS", "1")
    monkeypatch.setenv("ORIA_DESKTOP_HOST", "1")

    assert connector_config.connectors_available() is False
    assert connector_config.guest_identity_pending() is False
    assert registry.get_entry("manage_connections").check_fn() is False

    for tool_name in (
        "manage_catalog",
        "set_theme",
        "gui_tour",
        "show_tip",
        "drive_preview",
        "annotate_preview",
        "setup_beat",
    ):
        entry = registry.get_entry(tool_name)
        assert entry is not None, f"missing registry entry for {tool_name}"
        assert entry.check_fn is not None and entry.check_fn() is False, (
            f"{tool_name} must be hidden under ORIA_DESKTOP_HOST=1"
        )

    turn = SimpleNamespace(
        _approval_owner=(SimpleNamespace(sessions={}, profile_id=None), "sid-1", 1),
        _ctx=SimpleNamespace(session_id="sid-1", session_key="key-1", _loop_for_step=None),
        _publish_execution=lambda event, payload: None,
    )
    agent = SimpleNamespace()
    tok = local_desktop_ui.wire(turn, agent)
    try:
        assert callable(agent.read_terminal_callback)
        assert callable(agent.read_preview_callback)
        assert callable(agent.read_window_below_callback)
        assert agent.connection_callback is None
        assert agent.theme_callback is None
        assert agent.tour_callback is None
        assert agent.drive_preview_callback is None
        assert agent.setup_beat_callback is None
    finally:
        local_desktop_ui.release(tok)

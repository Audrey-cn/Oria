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
    assert "oria_connectors_list" not in TOOLSETS["desktop_ui"]["tools"]
    assert TOOLSETS["oria_connectors"]["tools"] == ["oria_connectors_list"]
    assert registry.get_entry("oria_connectors_list").toolset == "oria_connectors"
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


def test_connectors_list_reaches_non_gui_host_sessions(tmp_path, monkeypatch):
    """cron / Custody / delegated / channel-Bot sessions never get desktop_ui, yet the Connector-First
    prompt sends them to oria_connectors_list: the host folds the read-only toolset in for them."""
    import model_tools

    descriptor = tmp_path / "settings-bridge.json"
    descriptor.write_text(json.dumps({"port": 41610, "token": "%064x" % 41610}))
    monkeypatch.setenv("ORIA_SETTINGS_BRIDGE_FILE", str(descriptor))
    monkeypatch.setenv("ORIA_DESKTOP_HOST", "1")
    for enabled in (["hermes-telegram"], ["hermes-feishu"], ["hermes-cli"], ["web", "file"]):
        names = model_tools._select_tool_names(enabled, None, True)
        assert "oria_connectors_list" in names, enabled
        assert "oria_settings_set" not in names, enabled  # desktop-only
    assert "oria_connectors_list" not in model_tools._select_tool_names(["hermes-webhook"], None, True)
    # agent.disabled_toolsets still wins
    assert "oria_connectors_list" not in model_tools._select_tool_names(
        ["hermes-telegram"], ["oria_connectors"], True)
    # GUI sessions keep the settings tools and the inventory
    gui = model_tools._select_tool_names(["hermes-cli", "desktop_ui"], None, True)
    assert {"oria_settings_get", "oria_settings_set", "oria_connectors_list"} <= gui
    # Outside the Oria host nothing is added.
    monkeypatch.delenv("ORIA_DESKTOP_HOST")
    assert "oria_connectors_list" not in model_tools._select_tool_names(["hermes-telegram"], None, True)


def test_connectors_list_fails_clearly_when_app_is_down(tmp_path, monkeypatch):
    descriptor = tmp_path / "settings-bridge.json"
    descriptor.write_text(json.dumps({"port": 41611, "token": "%064x" % 41611}))
    monkeypatch.setenv("ORIA_SETTINGS_BRIDGE_FILE", str(descriptor))
    with patch.object(oria_settings.http.client, "HTTPConnection", side_effect=ConnectionRefusedError):
        error = json.loads(registry.dispatch("oria_connectors_list", {}))["error"]
    assert "unavailable" in error and "do not guess" in error
    descriptor.unlink()
    error = json.loads(registry.dispatch("oria_connectors_list", {}))["error"]
    assert "not running" in error or "unavailable" in error


def test_connector_boundary_wording_is_conditional_on_desktop(monkeypatch):
    from agent import prompt_builder

    monkeypatch.delenv("ORIA_SHARED_DESKTOP_TARGET", raising=False)
    assert prompt_builder.oria_connector_boundary("cron") == ""
    desktop = prompt_builder.oria_connector_boundary("desktop")
    assert "emit an oria-connector-action card" in desktop
    assert "Settings → Connections & Channels → MCP servers" in desktop
    assert "Skills & plugins" not in desktop
    monkeypatch.setenv("ORIA_SHARED_DESKTOP_TARGET", "/tmp/target")
    headless = prompt_builder.oria_connector_boundary("telegram")
    assert "do not emit an oria-connector-action card" in headless
    assert "Settings → Connections & Channels → MCP servers" in headless
    assert "{" not in headless


TASK_TOOLS = ["oria_task_list", "oria_task_start", "oria_task_steer", "oria_task_cancel"]


def test_task_tools_register_in_their_own_toolset_and_fail_closed(tmp_path, monkeypatch):
    descriptor = tmp_path / "settings-bridge.json"
    monkeypatch.setenv("ORIA_SETTINGS_BRIDGE_FILE", str(tmp_path / "missing.json"))
    assert TOOLSETS["oria_tasks"]["tools"] == TASK_TOOLS
    assert TOOLSETS["oria_tasks_readonly"]["tools"] == ["oria_task_list"]
    for tool in TASK_TOOLS:
        assert tool not in TOOLSETS["desktop_ui"]["tools"]
        assert registry.get_entry(tool).toolset == "oria_tasks"
        assert registry.get_entry(tool).check_fn() is False
    descriptor.write_text(json.dumps({"port": 41620, "token": "%064x" % 41620}))
    monkeypatch.setenv("ORIA_SETTINGS_BRIDGE_FILE", str(descriptor))
    assert all(registry.get_entry(tool).check_fn() for tool in TASK_TOOLS)


def test_task_tools_post_only_declared_string_arguments(tmp_path, monkeypatch):
    descriptor = tmp_path / "settings-bridge.json"
    token = "%064x" % 41621
    descriptor.write_text(json.dumps({"port": 41621, "token": token}))
    monkeypatch.setenv("ORIA_SETTINGS_BRIDGE_FILE", str(descriptor))
    reply = {"ok": True, "requires_confirmation": True, "proposal_id": "p1"}
    cases = [
        ("oria_task_list", {"status": "active", "bot": "default", "profile": "x"},
         {"status": "active", "bot": "default"}),
        ("oria_task_start",
         {"bot": "default", "prompt": "  ship it ", "mode": "overnight", "title": "", "extra": "no"},
         {"bot": "default", "prompt": "ship it", "mode": "overnight"}),
        ("oria_task_steer", {"task_id": "t1", "note": "focus on tests", "status": "done"},
         {"task_id": "t1", "note": "focus on tests"}),
        ("oria_task_cancel", {"task_id": "t1"}, {"task_id": "t1"}),
    ]
    with patch.object(oria_settings.http.client, "HTTPConnection") as connect:
        response = connect.return_value.getresponse.return_value
        response.status = 200
        response.read.return_value = json.dumps(reply).encode()
        for tool, args, expected in cases:
            out = json.loads(registry.dispatch(tool, args))
            out.pop("_warning", None)  # the registry flags undeclared arguments
            assert out == reply
            method, path, body, headers = connect.return_value.request.call_args.args
            assert (method, path, json.loads(body)) == ("POST", "/" + tool, expected)
            assert headers["Authorization"] == "Bearer " + token


def test_task_tools_report_an_unreachable_app_without_connector_wording(tmp_path, monkeypatch):
    descriptor = tmp_path / "settings-bridge.json"
    descriptor.write_text(json.dumps({"port": 41622, "token": "%064x" % 41622}))
    monkeypatch.setenv("ORIA_SETTINGS_BRIDGE_FILE", str(descriptor))
    with patch.object(oria_settings.http.client, "HTTPConnection", side_effect=ConnectionRefusedError):
        error = json.loads(registry.dispatch("oria_task_start", {"bot": "a", "prompt": "b", "mode": "custody"}))["error"]
    assert "unavailable" in error and "connector" not in error.lower()


def test_gui_sessions_get_task_control_and_other_host_sessions_get_list_only(tmp_path, monkeypatch):
    import model_tools

    descriptor = tmp_path / "settings-bridge.json"
    descriptor.write_text(json.dumps({"port": 41623, "token": "%064x" % 41623}))
    monkeypatch.setenv("ORIA_SETTINGS_BRIDGE_FILE", str(descriptor))
    monkeypatch.setenv("ORIA_DESKTOP_HOST", "1")
    gui = model_tools._select_tool_names(["hermes-cli", "desktop_ui"], None, True)
    assert set(TASK_TOOLS) <= gui
    for enabled in (["hermes-telegram"], ["hermes-feishu"], ["hermes-cli"], ["web", "file"]):
        names = model_tools._select_tool_names(enabled, None, True)
        assert "oria_task_list" in names, enabled
        assert not {"oria_task_start", "oria_task_steer", "oria_task_cancel"} & names, enabled
    assert not set(TASK_TOOLS) & model_tools._select_tool_names(["hermes-webhook"], None, True)
    # agent.disabled_toolsets still wins, including over the read-only fold-in
    assert "oria_task_list" not in model_tools._select_tool_names(
        ["hermes-telegram"], ["oria_tasks_readonly"], True)
    assert not set(TASK_TOOLS) & model_tools._select_tool_names(
        ["hermes-cli", "desktop_ui"], ["oria_tasks"], True)
    monkeypatch.delenv("ORIA_DESKTOP_HOST")
    assert not set(TASK_TOOLS) & model_tools._select_tool_names(["hermes-telegram", "desktop_ui"], None, True)

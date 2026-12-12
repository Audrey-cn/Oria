from importlib.metadata import EntryPoint
from types import SimpleNamespace

from oria_core_cli.plugin_compat import enable_legacy_imports, select_entry_points, version_requirement
from oria_core_environment import consume_legacy_keys, expose_plugin_environment, normalize_assignments


def test_old_plugin_imports_share_core_module_objects():
    import oria_core_constants
    from oria_core_cli import plugins_manifest

    enable_legacy_imports()
    import hermes_constants
    import hermes_cli.plugins_manifest as old_manifest

    assert old_manifest is plugins_manifest
    assert hermes_constants is oria_core_constants
    assert hermes_constants.get_hermes_home is oria_core_constants.get_oria_core_home


def test_entrypoint_priority_and_version_gate():
    new = EntryPoint("dual", "modern:register", "oria_core.plugins")
    shadow = EntryPoint("dual", "old:register", "hermes_agent.plugins")
    old = EntryPoint("old", "compat:register", "hermes_agent.plugins")
    assert select_entry_points([old, shadow, new], "oria_core.plugins") == [new, old]
    assert version_requirement({"requires_hermes": ">=1"}) == ">=1"
    assert version_requirement({"requires_hermes": ">=1", "requires_oria_core": ">=2"}) == ">=2"


def test_old_environment_at_profile_boundaries():
    env = {"HERMES_HOME": "/native", "ORIA_CORE_HOME": "/served", "HERMES_PROFILE": "work"}
    consume_legacy_keys(env)
    assert env == {"ORIA_CORE_HOME": "/served", "ORIA_CORE_PROFILE": "work"}
    expose_plugin_environment(env)
    assert env["HERMES_HOME"] == "/served"
    assert dict(normalize_assignments([("HERMES_HOME", "/old"), ("ORIA_CORE_HOME", "/new"),
                                       ("FILE", "${HERMES_HOME}/file")])) == {
        "ORIA_CORE_HOME": "/new", "FILE": "${ORIA_CORE_HOME}/file",
    }


def test_gateway_protocol_accepts_only_matching_public_name_and_one_ticket():
    from oria_core_cli.web_server_boundary import _gateway_ws_ticket_from_subprotocol

    def redeem(raw):
        ws = SimpleNamespace(headers={"sec-websocket-protocol": raw})
        return _gateway_ws_ticket_from_subprotocol(ws), getattr(ws, "_oria_core_negotiated_protocol", None)

    assert redeem("hermes-gateway-v1, hermes-gateway-ticket.old") == (("old", "ok"), "hermes-gateway-v1")
    assert redeem("oria-core-gateway-v1, oria-core-gateway-ticket.new") == (("new", "ok"), "oria-core-gateway-v1")
    assert redeem("oria-core-gateway-v1, hermes-gateway-ticket.old") == (("", "invalid"), None)
    assert redeem("oria-core-gateway-v1, oria-core-gateway-ticket.new, hermes-gateway-ticket.old") == (("", "invalid"), None)


def test_native_shell_does_not_redirect_the_standalone_home(tmp_path, monkeypatch):
    from oria_core_environment import consume_process_environment
    from oria_core_constants import _platform_default_oria_core_home
    import sys

    env = {"HERMES_HOME": str(tmp_path / ".hermes" / "profiles" / "work"), "HERMES_PROFILE": "work"}
    consume_process_environment(env)
    assert env == {}
    monkeypatch.setattr(sys, "platform", "linux")
    assert _platform_default_oria_core_home({}, lambda: tmp_path) == tmp_path / ".oria-core"
    monkeypatch.setattr(sys, "platform", "win32")
    assert _platform_default_oria_core_home({"LOCALAPPDATA": str(tmp_path)}, lambda: tmp_path) == tmp_path / "oria-core"


def test_host_managers_use_distinct_default_and_multi_instance_names(monkeypatch):
    from oria_core_cli import gateway, gateway_launchd, gateway_windows, update_restart_recovery, uninstall
    from gateway.status import _gateway_command_subcommand
    monkeypatch.setattr(gateway_windows, "_assert_windows", lambda: None)
    for profile, suffix in (("default", ""), ("work", "work")):
        monkeypatch.setattr(gateway, "_profile_suffix", lambda: suffix)
        service = "oria-core-gateway" + ("-" + suffix if suffix else "")
        assert gateway.get_service_name() == service
        assert gateway_launchd.get_launchd_label() == "app.oria.core.gateway" + ("-" + suffix if suffix else "")
        assert gateway_windows.get_task_name() == "Oria_Core_Gateway" + ("_" + suffix if suffix else "")
        assert update_restart_recovery._systemd_unit_candidates(profile) == (service + ".service",)
    assert all("hermes" not in p for p in uninstall._LAUNCHD_GATEWAY_PLIST_PATTERNS)
    assert gateway_windows.hermes_owns_windows_service("Oria_Core_Gateway_work", "", ())
    assert not gateway_windows.hermes_owns_windows_service("Hermes_Gateway", "", ())
    for cmd in ("hermes gateway run", "python -m hermes_cli.main gateway run", "python -m gateway.run"):
        assert _gateway_command_subcommand(cmd, owned_only=True) is None
    assert _gateway_command_subcommand("python -m oria_core_cli.main gateway run", owned_only=True) == "run"
    assert _gateway_command_subcommand("python -m gateway.run", owned_only=True, owned_generic=True) == "run"


def test_canonical_and_historical_bot_mentions_preserve_real_names():
    from tools.bot_mode_probe import _handle, _profile_for_handle, _bots_meta
    assert _handle("default", []) == "oria-core"
    assert _handle("default", ["Oria-Core"]) == "default"
    for handle in ("Hermes", "Oria-Core"):
        assert _profile_for_handle(handle, []) == "default"
        assert _profile_for_handle(handle, [handle]) == handle.lower()
    assert _bots_meta({"ui_meta": {"hermes-bots": {"managed": True}}}) == {"managed": True}


def test_virtual_model_alias_does_not_capture_provider_models():
    from gateway.platforms.api_server import _request_agent_overrides
    for alias in ("oria-core", "hermes-agent"):
        assert _request_agent_overrides({"model": alias}, virtual_model="oria-core") == {}
    foreign = "NousResearch/Hermes-3-Llama-3.1-70B"
    assert _request_agent_overrides({"model": foreign}, virtual_model="oria-core") == {"requested_model": foreign}
    assert _request_agent_overrides({"model": "hermes-agent"}, virtual_model="custom") == {"requested_model": "hermes-agent"}


def test_legacy_plugin_class_and_keyword_share_the_canonical_implementation(tmp_path):
    from cli import HermesCLI, OriaCoreCLI
    from tools.mcp_oauth import HermesTokenStorage, OriaCoreTokenStorage
    assert HermesCLI is OriaCoreCLI
    assert HermesTokenStorage is OriaCoreTokenStorage
    assert vars(HermesTokenStorage("test", hermes_home=tmp_path)) == vars(OriaCoreTokenStorage("test", oria_core_home=tmp_path))


def test_legacy_and_canonical_memory_initializers_get_the_same_profile_home(tmp_path):
    from oria_core_cli.plugin_compat import initialize_memory_provider

    class Historical:
        def initialize(self, session_id, *, hermes_home):
            return session_id, hermes_home

    class Current:
        def initialize(self, session_id, *, oria_core_home):
            return session_id, oria_core_home

    for provider in [Historical(), Current()]:
        assert initialize_memory_provider(provider, "id", {"oria_core_home": str(tmp_path)}) == ("id", str(tmp_path))

"""Regression tests verifying Oria Desktop decouples upstream Hermes takeovers."""

from __future__ import annotations

import asyncio
import json
import sys
from pathlib import Path

import pytest

ENGINE_ROOT = Path(__file__).resolve().parents[2] / "runtime" / "oria-engine"
if str(ENGINE_ROOT) not in sys.path:
    sys.path.insert(0, str(ENGINE_ROOT))


@pytest.fixture
def oria_desktop_env(monkeypatch):
    monkeypatch.setenv("ORIA_DESKTOP_HOST", "1")
    monkeypatch.setenv("ORIA_DISABLE_HOSTED_CONNECTORS", "1")


def test_nous_guest_and_managed_tools_disabled_on_oria_desktop(oria_desktop_env):
    from oria_core_cli import anon_auth
    from tools import tool_backend_helpers
    from tools.connectors.gateway import config as conn_config

    assert anon_auth.guest_allowed() is False
    assert anon_auth.free_inference_active() is False
    assert anon_auth.trial_model() == ""
    assert tool_backend_helpers.managed_nous_tools_enabled() is False
    assert conn_config.connectors_available() is False
    assert conn_config.guest_identity_pending() is False
    err = conn_config.ensure_guest_identity()
    assert isinstance(err, str) and "oria_connectors_list" in err


def test_nous_telemetry_and_diagnostics_upload_blocked_on_oria_desktop(oria_desktop_env):
    from oria_core_cli import diagnostics_upload
    from oria_core_cli.observability.shared_metrics_send_config import resolve_send_config

    cfg = resolve_send_config({"telemetry": {"shared_metrics": {"enabled": True, "send": True}}})
    assert cfg.enabled is True
    assert cfg.send is False

    local_cfg = resolve_send_config(
        {
            "telemetry": {
                "shared_metrics": {
                    "enabled": True,
                    "send": True,
                    "endpoint": "http://127.0.0.1:18999/metrics",
                }
            }
        }
    )
    assert local_cfg.send is True

    with pytest.raises(RuntimeError, match="Oria Settings"):
        diagnostics_upload.request_upload_url(size_bytes=128)


def test_gateway_policy_onboarding_and_connections_decoupled(oria_desktop_env):
    from gateway import session_connections, session_onboarding, session_policy

    resolved = session_policy._resolve_toolsets(
        {},
        {"platform_toolsets": {"cli": ["file", "connections", "onboarding"]}},
        "gui",
        safe_mode=False,
    )
    assert "desktop_ui" in resolved
    assert "project" in resolved
    assert "catalog" not in resolved
    assert "connections" not in resolved
    assert "onboarding" not in resolved

    class _FakePolicy:
        def current_toolsets(self, _cfg):
            return ["file", "desktop_ui", "connections", "catalog", "onboarding"]

    turn_toolsets = session_policy.policy_turn_toolsets(None, _FakePolicy(), {}, "sess-1")
    assert turn_toolsets == ["file", "desktop_ui"]

    assert session_onboarding.arm_onboarding_turn(object(), ("auth", "s1", 1), []) is None
    with pytest.raises(session_onboarding.OnboardingRefusal) as exc_info:
        asyncio.run(session_onboarding.start(None, None, {}))
    assert exc_info.value.wire_code == "desktop_managed"
    assert asyncio.run(session_onboarding.skip(None, None, {})) == {"skipped": True}

    assert session_connections.pending_connection(None, "s1") is None
    with pytest.raises(session_connections.ConnectorRefusal) as conn_exc:
        asyncio.run(session_connections._handle(None, "connection.respond", None, {}))
    assert conn_exc.value.reason == "desktop_managed"


def test_inline_tool_executors_fail_fast_on_oria_desktop(oria_desktop_env):
    from agent import inline_tool_executors as ite

    ctx = ite.InlineToolContext(tool_call_id="tc-1", effective_task_id="t-1")
    for fn, expected_hint in (
        (ite._manage_connections, "oria_connectors_list"),
        (ite._manage_catalog, "oria_connectors_list"),
        (ite._setup_beat, "onboarding"),
        (ite._setup_mcp_shim, "oria_connectors_list"),
    ):
        payload = json.loads(fn(object(), {}, ctx))
        assert payload["success"] is False
        assert expected_hint in payload["error"]


def test_tool_search_strips_hosted_connector_framing_on_oria_desktop(oria_desktop_env):
    from tools import tool_search

    desc = tool_search._search_description(0, None, "", connections_granted=True)
    assert "manage_connections" not in desc
    assert "remote connector tools" not in desc

    called = {"remote": False}

    def _forbid_remote(*_args, **_kwargs):
        called["remote"] = True
        return []

    raw = tool_search.dispatch_tool_search(
        {"queries": ["gmail"]},
        current_tool_defs=[{"type": "function", "function": {"name": "manage_connections"}}],
        connector_search=_forbid_remote,
    )
    data = json.loads(raw)
    assert called["remote"] is False
    assert "connectors" not in data


def test_upstream_hermes_manual_skill_suppressed_on_oria_desktop(oria_desktop_env, monkeypatch):
    from agent import skill_utils

    monkeypatch.setattr(skill_utils, "_skills_cfg", lambda: None)
    assert "oria-core" in skill_utils.get_disabled_skill_names()

    monkeypatch.setattr(skill_utils, "_skills_cfg", lambda: {"disabled": ["some-other"]})
    disabled = skill_utils.get_disabled_skill_names()
    assert {"oria-core", "some-other"} <= disabled


def test_hermes_slash_commands_filtered_and_refused_on_oria_desktop(oria_desktop_env):
    from gateway import session_commands
    from tui_gateway import command_discovery

    for blocked in ("update", "skin", "pet", "hatch", "subscription", "login", "topup"):
        assert session_commands.command_verdict(blocked) == "refused"
    assert session_commands.command_verdict("debug", "") == "refused"
    assert session_commands.command_verdict("debug", "nous") == "refused"
    assert session_commands.command_verdict("debug", "local") != "refused"
    assert session_commands.command_verdict("status") == "read"

    catalog = command_discovery.command_catalog(load_cfg=lambda: {})
    keys = {pair[0] for pair in catalog["pairs"]}
    for hidden in ("/update", "/skin", "/pet", "/hatch", "/subscription", "/login", "/topup", "/debug"):
        assert hidden not in keys
    assert "/status" in keys


def test_prompt_boundary_and_hud_note_use_oria_native_guidance(oria_desktop_env):
    from agent import prompt_builder

    boundary = prompt_builder.oria_connector_boundary("desktop")
    assert "oria_connectors_list" in boundary
    assert "oria-connector-action" in boundary
    assert "hermes setup" in boundary

    hud = prompt_builder.hud_surface_note({"read_window_below"})
    assert "floating Oria window" in hud
    assert "Hermes" not in hud

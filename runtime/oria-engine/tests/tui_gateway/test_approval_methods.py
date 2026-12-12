"""Contracts for Hermes-native approval RPC methods and events."""

import importlib
from unittest.mock import MagicMock, patch

import pytest


@pytest.fixture()
def server():
    with patch.dict(
        "sys.modules",
        {
            "oria_core_constants": MagicMock(
                get_oria_core_home=MagicMock(return_value="/tmp/hermes_approval_methods")
            ),
            "oria_core_cli.env_loader": MagicMock(),
            "oria_core_cli.banner": MagicMock(),
            "oria_core_state": MagicMock(),
        },
    ):
        mod = importlib.import_module("tui_gateway.server")

    methods = dict(mod._methods)
    yield mod
    mod._methods.clear()
    mod._methods.update(methods)


def test_approval_list_returns_pending_public_records(server, monkeypatch):
    session = {"session_key": "stored-1"}
    monkeypatch.setattr(server, "_sess_nowait", lambda _params, _rid: (session, None))
    monkeypatch.setattr(
        "tools.approval.list_gateway_approvals",
        lambda key: [
            {
                "approval_id": "approval-1",
                "command": "redacted-command",
                "description": "dangerous",
                "choices": ["once", "deny"],
                "created_at": 1.0,
                "expires_at": 2.0,
                "status": "pending",
            }
        ] if key == "stored-1" else [],
    )

    response = server._methods["approval.list"]("rid-list", {"session_id": "live-1"})

    assert response["result"]["approvals"][0]["approval_id"] == "approval-1"


def test_approval_list_does_not_build_a_lazy_session_agent(server, monkeypatch):
    session = {"session_key": "stored-lazy"}
    monkeypatch.setattr(
        server,
        "_sess_nowait",
        lambda _params, _rid: (session, None),
    )

    def fail_if_agent_build_starts(_params, _rid):
        raise AssertionError("approval.list must not initialize the session agent")

    monkeypatch.setattr(server, "_sess", fail_if_agent_build_starts)
    monkeypatch.setattr(
        "tools.approval.list_gateway_approvals",
        lambda key: [] if key == "stored-lazy" else None,
    )

    response = server._methods["approval.list"](
        "rid-lazy-list", {"session_id": "live-lazy"}
    )

    assert response["result"] == {"approvals": []}


def test_approval_respond_targets_exact_id_and_preserves_zero(server, monkeypatch):
    session = {"session_key": "stored-1"}
    calls = []
    monkeypatch.setattr(server, "_sess", lambda _params, _rid: (session, None))

    def resolve(session_key, choice, **kwargs):
        calls.append((session_key, choice, kwargs))
        return 0

    monkeypatch.setattr("tools.approval.resolve_gateway_approval", resolve)

    response = server._methods["approval.respond"](
        "rid-response",
        {
            "session_id": "live-1",
            "approval_id": "approval-stale",
            "choice": "session",
        },
    )

    assert response["result"] == {
        "resolved": 0,
        "approval_id": "approval-stale",
        "choice": "session",
    }
    assert calls == [
        (
            "stored-1",
            "session",
            {"resolve_all": False, "approval_id": "approval-stale"},
        )
    ]


def test_approval_respond_rejects_unknown_choice(server, monkeypatch):
    monkeypatch.setattr(
        server,
        "_sess",
        lambda _params, _rid: ({"session_key": "stored-1"}, None),
    )

    response = server._methods["approval.respond"](
        "rid-bad",
        {"session_id": "live-1", "approval_id": "approval-1", "choice": "yes"},
    )

    assert response["error"]["code"] == 4004


def test_approval_events_preserve_public_identity(server, monkeypatch):
    monkeypatch.setitem(server._sessions, "live-1", {"_newcc_legacy_prompt_events": True})
    emitted = []
    monkeypatch.setattr(
        server,
        "_emit",
        lambda event, sid, payload=None: emitted.append((event, sid, payload)),
    )
    request = {
        "approval_id": "approval-1",
        "tool_id": "tool-1",
        "command": "redacted-command",
        "description": "dangerous",
        "choices": ["once", "deny"],
        "created_at": 1.0,
        "expires_at": 2.0,
        "status": "pending",
    }
    resolved = {**request, "status": "denied", "choice": "deny"}

    server._emit_approval_request("live-1", request)
    server._emit_approval_resolved("live-1", resolved)

    assert emitted == [
        ("approval.request", "live-1", request),
        ("approval.resolved", "live-1", resolved),
    ]
    assert "pattern_keys" not in emitted[0][2]

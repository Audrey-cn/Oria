import asyncio
from types import SimpleNamespace

import pytest

from gateway.run import build_resume_recovery_note
from gateway.run_compression_hold import hold_for_inflight_compression
from gateway.run_turn_setup_guard import (
    PreagentSetupStopped,
    PreagentSetupTimeout,
    cancel_preagent_setup,
    preagent_setup_guard,
)
from gateway.session_state import TurnState


def _runner():
    state = SimpleNamespace(turn=TurnState())
    return SimpleNamespace(_session_state=lambda _: state, _peek_session_state=lambda _: state)


@pytest.mark.asyncio
@pytest.mark.parametrize("stopped", [False, True])
async def test_setup_guard_settles_wedged_setup_without_cancelling_followup(monkeypatch, stopped):
    import gateway.run
    from gateway import run_turn_setup_guard

    runner = _runner()
    monkeypatch.setenv("ORIA_CORE_AGENT_TIMEOUT", "0.01")
    monkeypatch.setattr(gateway.run, "_dump_wedged_turn_stacks", lambda _: None)
    monkeypatch.setattr(run_turn_setup_guard, "STOP_GRACE_S", 0)
    expected = PreagentSetupStopped if stopped else PreagentSetupTimeout
    with pytest.raises(expected):
        async with preagent_setup_guard(runner, "route"):
            if stopped:
                assert cancel_preagent_setup(runner, "route")
            await asyncio.Event().wait()
    assert not cancel_preagent_setup(runner, "route")
    assert asyncio.current_task().cancelling() == 0
    await asyncio.sleep(0)


@pytest.mark.asyncio
@pytest.mark.parametrize("displaced", [False, True])
async def test_compression_hold_waits_for_commit_or_generation_change(monkeypatch, displaced):
    from gateway import run_compression_hold

    monkeypatch.setattr(run_compression_hold, "_hygiene_turn_hold_budget", lambda: 1)
    monkeypatch.setattr(run_compression_hold, "_POLL_SECONDS", 0.001)
    checked = asyncio.Event()
    compaction_held = True
    current = True

    async def check(_):
        checked.set()
        return compaction_held

    runner = SimpleNamespace(
        _session_has_compression_in_flight=check,
        _is_session_run_current=lambda *_: current,
    )
    hold = asyncio.create_task(hold_for_inflight_compression(runner, "route", 1))
    await asyncio.wait_for(checked.wait(), 1)
    assert not hold.done()
    if displaced:
        current = False
    else:
        compaction_held = False
    assert await asyncio.wait_for(hold, 1) is (not displaced)


def test_recovery_note_identifies_only_unanswered_calls_in_interrupted_turn():
    def call(name):
        return {"id": name, "function": {"name": name, "arguments": "{}"}}

    history = [
        {"role": "assistant", "tool_calls": [call("older")]},
        {"role": "user", "content": "Continue"},
        {"role": "assistant", "tool_calls": [call("recorded"), call("unknown_effect")]},
        {"role": "tool", "tool_call_id": "recorded", "content": "done"},
    ]
    note = build_resume_recovery_note("restart_timeout", interactive=False, history=history)
    assert "unknown_effect" in note
    assert "call id recorded" not in note
    assert "older" not in note
    assert "before retrying" in note


@pytest.mark.parametrize("state, expected", [("absent", "ensure"), ("draining", "draining")])
def test_daemon_handoff_preserves_attach_during_restart_wait(monkeypatch, state, expected):
    from gateway import control_socket, desktop_daemon
    from oria_core_cli import gateway_runtime

    endpoint = SimpleNamespace(pid=55, instance_id="old", capabilities=frozenset())
    ready = gateway_runtime.GatewayDiscovery("ready", endpoint)
    after_pause = gateway_runtime.GatewayDiscovery(
        state, endpoint if state == "draining" else None,
        "restart_wait" if state == "draining" else None,
    )
    discoveries = iter([ready, after_pause])
    monkeypatch.setattr(gateway_runtime, "discover_gateway_endpoint", lambda *_a, **_k: next(discoveries))
    monkeypatch.setattr(control_socket, "identify_gateway", lambda *_a, **_k: {"pid": 55, "start_time": 12})
    monkeypatch.setattr(desktop_daemon, "process_identity", lambda _pid: {"startTime": 12, "bootEpoch": 2})
    calls = []

    def pause(_home, verb, **kwargs):
        calls.append((verb, kwargs["params"]))
        return {"pid": 55, "pausing": True}

    monkeypatch.setattr(control_socket, "query_gateway_control", pause)
    assert desktop_daemon.coordinate(55, "old", 12, 2) == expected
    assert calls == [("pause-for-update", {"instance_id": "old", "pid": 55})]


def test_sidecar_reaper_preserves_a_live_parent_and_reused_child(monkeypatch):
    import psutil

    from gateway import desktop_daemon, status

    signs = []
    monkeypatch.setattr(psutil, "pid_exists", lambda _pid: True)
    monkeypatch.setattr(psutil, "Process", lambda pid: SimpleNamespace(
        pid=pid, terminate=lambda: signs.append(pid), wait=lambda **_: None,
    ))
    monkeypatch.setattr(status, "get_process_start_time", {15: 9, 25: 21}.get)
    entry = {"parentPid": 15, "parentStartMarker": "9", "pid": 25, "startMarker": "21"}
    assert desktop_daemon.reap_sidecar(entry) is False
    assert desktop_daemon.reap_sidecar({**entry, "parentStartMarker": "8", "startMarker": "20"}) is True
    assert signs == []
    assert desktop_daemon.reap_sidecar({**entry, "parentStartMarker": "8"}) is True
    assert signs == [25]

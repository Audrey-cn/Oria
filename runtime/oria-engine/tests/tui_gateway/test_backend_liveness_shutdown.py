"""The gateway must retire both TUI maintenance writers before closing state.db."""
import threading
import time
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest

from tui_gateway import server


@pytest.fixture
def live(monkeypatch):
    state = server._BackendLiveness()
    monkeypatch.setattr(server, "_backend_liveness", state)
    monkeypatch.setattr(server, "_heartbeat_refresher_started", False)
    monkeypatch.setattr(server, "_startup_orphan_sweep_ran", False)
    monkeypatch.setattr(server, "_WS_ORPHAN_REAP_GRACE_S", 3600)
    monkeypatch.setattr(server, "_session_orphan_reaper_enabled", lambda: True)
    monkeypatch.setattr(server, "_HEARTBEAT_REFRESH_S", 3600)
    monkeypatch.setattr(server, "_db", Mock())
    monkeypatch.setattr(server, "_backend_id_for_this_process", lambda: "backend")
    yield state
    assert server._stop_backend_liveness(2)


def test_exit_cancels_both_and_only_new_runtime_can_rearm(live, monkeypatch):
    old_db = server._db
    server._start_backend_heartbeat_refresher()
    server._schedule_startup_orphan_sweep()
    assert live.heartbeat.is_alive() and live.timer.is_alive()
    server._disarm_backend_liveness()
    server._start_backend_heartbeat_refresher()
    server._schedule_startup_orphan_sweep()
    assert server._stop_backend_liveness(2)
    assert not live.heartbeat.is_alive() and not live.timer.is_alive()
    server._exit_backend_liveness()
    old_db.register_backend_heartbeat.assert_called_once()
    old_db.clear_backend_heartbeat.assert_called_once_with("backend")
    old_db.sweep_orphaned_sessions.assert_not_called()
    server._reset_backend_liveness()
    assert server._db is None
    server._db = new_db = Mock()
    monkeypatch.setattr(server, "_HEARTBEAT_REFRESH_S", 0)
    server._start_backend_heartbeat_refresher()
    server._schedule_startup_orphan_sweep()
    assert server._backend_liveness.timer.is_alive()
    # A delayed callback from the previous runtime must remain inert.
    live.timer.function()
    new_db.sweep_orphaned_sessions.assert_not_called()
    server._exit_backend_liveness()
    new_db.register_backend_heartbeat.assert_called_once()
    new_db.clear_backend_heartbeat.assert_called_once_with("backend")


@pytest.mark.parametrize("work", ["heartbeat", "sweep", "clear", "initial"])
def test_gateway_skips_close_while_writer_is_still_live(live, monkeypatch, work):
    import oria_core_state_registry
    from gateway.run import GatewayRunner
    from gateway import run_shutdown

    entered, release = threading.Event(), threading.Event()
    db = server._db

    def hold(*args, **kwargs):
        entered.set()
        release.wait(10)

    if work == "sweep":
        monkeypatch.setattr(server, "_WS_ORPHAN_REAP_GRACE_S", 0.001)
        monkeypatch.setattr(server, "_sweep_orphaned_session_rows", hold)
        server._schedule_startup_orphan_sweep()
    elif work == "clear":
        db.clear_backend_heartbeat.side_effect = hold
        server._start_backend_heartbeat_refresher()
        server._disarm_backend_liveness()
    elif work == "initial":
        db.register_backend_heartbeat.side_effect = hold
        starter = threading.Thread(target=server._start_backend_heartbeat_refresher)
        starter.start()
    else:
        monkeypatch.setattr(server, "_HEARTBEAT_REFRESH_S", 0.001)
        db.register_backend_heartbeat.side_effect = lambda **kw: hold() if db.register_backend_heartbeat.call_count > 1 else None
        server._start_backend_heartbeat_refresher()
    try:
        assert entered.wait(2)
        runner = SimpleNamespace(
            _session_db=SimpleNamespace(_db=db), _active_cron_job_count=lambda: 0, _active_api_worker_count=lambda: 0,
            session_runtime_descriptor={"state": "draining"},
        )
        ctx = run_shutdown.GatewayShutdownMixin._StopContext(lambda: 0, started_at=time.monotonic())
        monkeypatch.setattr(run_shutdown, "managed_turn_count", lambda _: 0)
        monkeypatch.setattr(run_shutdown, "resolve_shutdown_watchdog_delay", lambda _: 1.0)
        close = Mock(return_value=0)
        monkeypatch.setattr(oria_core_state_registry, "close_all", close)
        GatewayRunner._stop_quiesce_and_close_session_dbs(runner, 0, ctx)
        close.assert_not_called()
        db.close.assert_not_called()
    finally:
        release.set()
        if work == "initial":
            starter.join(2)
    assert server._stop_backend_liveness(2)
    GatewayRunner._stop_quiesce_and_close_session_dbs(runner, 0, ctx)
    close.assert_called_once()
    if work != "sweep":
        db.clear_backend_heartbeat.assert_called_once_with("backend")


@pytest.mark.asyncio
@pytest.mark.parametrize(("running", "draining"), [(True, True), (False, False)])
async def test_old_socket_cannot_rearm_maintenance_after_restart(live, monkeypatch, running, draining):
    from tui_gateway import ws

    runner = SimpleNamespace(_running=running, _draining=draining)
    conn = SimpleNamespace(authority=SimpleNamespace(runner=runner),
                           actor=SimpleNamespace(profile_id="default"), close=AsyncMock())
    monkeypatch.setattr(ws, "_authority_connection", lambda *args: conn)
    monkeypatch.setattr(ws, "_note_dashboard_client_activity", lambda **kw: None)
    monkeypatch.setattr(server, "_ensure_skin_watcher", lambda: None)
    monkeypatch.setattr(server, "_ensure_lease_watcher", lambda: None)
    monkeypatch.setattr(server, "_skin_home_for", lambda *_: None)
    monkeypatch.setattr(server, "resolve_skin", dict)
    socket = SimpleNamespace(accept=AsyncMock(), send_text=AsyncMock(), close=AsyncMock(),
                             receive_text=AsyncMock(side_effect=ws._WebSocketDisconnect()))
    await ws.handle_ws(socket)
    socket.send_text.assert_awaited()
    server._db.register_backend_heartbeat.assert_not_called()
    assert live.timer is None and live.heartbeat is None

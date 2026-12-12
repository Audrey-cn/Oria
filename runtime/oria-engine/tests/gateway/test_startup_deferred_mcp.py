"""Client-launched gateways publish readiness before optional MCP connections."""
from __future__ import annotations

import asyncio
import threading
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from gateway import run as gateway_run, run_bootstrap, run_runtime


@pytest.mark.asyncio
@pytest.mark.parametrize("desktop,idle_exit", [(True, False), (False, True), (False, False)])
async def test_client_boot_does_not_wait_for_mcp(monkeypatch, desktop, idle_exit):
    monkeypatch.setenv("NEW_CC_GLOBAL_MODEL_LIBRARY", "1" if desktop else "0")
    runner = SimpleNamespace(config=object(), start=AsyncMock(return_value=True),
                             should_exit_cleanly=False, _running=True)
    release, entered = asyncio.Event(), asyncio.Event()

    async def discover(config):
        entered.set()
        await release.wait()

    monkeypatch.setattr(gateway_run, "_discover_gateway_mcp_tools", discover)
    options = {"idle_exit": True} if idle_exit else {}
    task = asyncio.create_task(run_bootstrap._start_gateway_run_runner(runner, [False], **options))
    try:
        if desktop or idle_exit:
            done, _ = await asyncio.wait({task}, timeout=2)
            assert task in done, "optional MCP connection held client startup before READY"
            assert task.result() is None
            runner.start.assert_awaited_once()
            assert not entered.is_set()
            assert runner._mcp_discovery_pending is True
        else:
            await asyncio.wait_for(entered.wait(), 2)
            runner.start.assert_not_awaited()
            assert not task.done(), "service startup lost its MCP-before-adapter contract"
    finally:
        release.set()
        await task


@pytest.mark.asyncio
async def test_desktop_mcp_waits_for_ready_frame_and_runs_once(monkeypatch):
    monkeypatch.setenv("NEW_CC_GLOBAL_MODEL_LIBRARY", "1")
    runner = object.__new__(gateway_run.GatewayRunner)
    runner.config = SimpleNamespace(multiplex_profiles=False)
    runner.session_runtime_descriptor = {"state": "starting"}
    listener = asyncio.get_running_loop().create_future()
    runner.session_api = SimpleNamespace(task=listener)
    runner._running, runner._draining = True, False
    runner._background_tasks = set()
    runner._mcp_discovery_pending = True
    release, entered = asyncio.Event(), asyncio.Event()
    states = []

    async def discover(config, **kwargs):
        states.append(runner.session_runtime_descriptor["state"])
        entered.set()
        await release.wait()

    monkeypatch.setattr(gateway_run, "_discover_gateway_mcp_tools", discover)
    monkeypatch.setattr("gateway.session_hosted_service.start_ready_hosted_services", lambda runner: None)
    monkeypatch.setattr(run_runtime, "warm_gateway_model_context", AsyncMock())
    runner._build_startup_channel_directory = AsyncMock()
    runner._send_startup_update_notification = AsyncMock()
    try:
        run_runtime.publish_gateway_runtime_ready(runner)
        await asyncio.sleep(0)
        assert not entered.is_set(), "discovery competed with the desktop ready handshake"
        run_runtime.note_gateway_client_ready(runner)
        await asyncio.wait_for(entered.wait(), 2)
        assert states == ["ready"]
        assert "durable-admission-v1" in runner.session_runtime_descriptor["capabilities"]
        run_runtime.note_gateway_client_ready(runner)
        assert states == ["ready"]
        assert runner._mcp_discovery_pending is False
    finally:
        release.set()
        await asyncio.gather(*tuple(runner._background_tasks), return_exceptions=True)
        listener.cancel()


@pytest.mark.asyncio
async def test_cancelled_background_discovery_cleans_up_late_connections(monkeypatch):
    from tools import mcp_tool_discovery, mcp_tool_lifecycle

    entered, release, cleaned = threading.Event(), threading.Event(), threading.Event()
    stop = threading.Event()

    def discover():
        entered.set()
        assert release.wait(5)

    monkeypatch.setattr(mcp_tool_discovery, "discover_mcp_tools", discover)
    monkeypatch.setattr(mcp_tool_lifecycle, "shutdown_mcp_servers", lambda **kwargs: cleaned.set())
    task = asyncio.create_task(gateway_run._discover_gateway_mcp_tools(
        SimpleNamespace(multiplex_profiles=False), stop_event=stop))
    try:
        assert await asyncio.to_thread(entered.wait, 2)
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        assert stop.is_set(), "cancelling discovery did not fence the executor worker"
        assert not cleaned.is_set()
        release.set()
        assert await asyncio.to_thread(cleaned.wait, 2), "late MCP worker outlived shutdown without cleanup"
    finally:
        stop.set()
        release.set()
        await asyncio.gather(task, return_exceptions=True)


@pytest.mark.asyncio
async def test_cancelled_multiplex_discovery_keeps_owner_scope_and_skips_remaining_profiles(monkeypatch, tmp_path):
    from oria_core_constants import get_oria_core_home, oria_core_home_key
    from tools import mcp_tool_discovery, mcp_tool_lifecycle
    from tools.mcp_oauth import _is_interactive, force_interactive_oauth

    homes = [("default", tmp_path / "default"), ("worker", tmp_path / "worker")]
    for _, home in homes:
        home.mkdir()
    entered, release, cleaned = threading.Event(), threading.Event(), threading.Event()
    seen, cleanup = [], []

    def discover():
        seen.append((get_oria_core_home(), _is_interactive()))
        entered.set()
        assert release.wait(5)

    def shutdown(**kwargs):
        cleanup.append((get_oria_core_home(), kwargs["scope"]))
        cleaned.set()

    monkeypatch.setattr(gateway_run, "_multiplex_profile_homes", lambda config: homes)
    monkeypatch.setattr(mcp_tool_discovery, "discover_mcp_tools", discover)
    monkeypatch.setattr(mcp_tool_lifecycle, "shutdown_mcp_servers", shutdown)
    stop = threading.Event()
    with force_interactive_oauth():
        task = asyncio.create_task(gateway_run._discover_gateway_mcp_tools(
            SimpleNamespace(multiplex_profiles=True), stop_event=stop))
    try:
        assert await asyncio.to_thread(entered.wait, 2)
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        assert stop.is_set()
        release.set()
        assert await asyncio.to_thread(cleaned.wait, 2)
        assert seen == [(homes[0][1], False)]
        assert cleanup == [(homes[0][1], oria_core_home_key(homes[0][1]))]
    finally:
        stop.set()
        release.set()
        await asyncio.gather(task, return_exceptions=True)


def test_cancelled_discovery_does_not_hold_asyncio_run_exit(monkeypatch):
    from tools import mcp_tool_discovery, mcp_tool_lifecycle

    release, exited, cleaned = threading.Event(), threading.Event(), threading.Event()
    errors = []

    async def lifetime():
        loop = asyncio.get_running_loop()
        entered = asyncio.Event()

        def discover():
            loop.call_soon_threadsafe(entered.set)
            assert release.wait(5)

        monkeypatch.setattr(mcp_tool_discovery, "discover_mcp_tools", discover)
        task = asyncio.create_task(gateway_run._discover_gateway_mcp_tools(
            SimpleNamespace(multiplex_profiles=False), stop_event=threading.Event()))
        await asyncio.wait_for(entered.wait(), 2)
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)

    def gateway_process():
        try:
            asyncio.run(lifetime())
        except BaseException as exc:
            errors.append(exc)
        finally:
            exited.set()

    monkeypatch.setattr(mcp_tool_lifecycle, "shutdown_mcp_servers", lambda **kwargs: cleaned.set())
    process = threading.Thread(target=gateway_process)
    process.start()
    try:
        assert exited.wait(2), "cancelled MCP discovery kept asyncio.run joining its default executor"
        assert not errors
    finally:
        release.set()
        process.join(5)
        assert cleaned.wait(5), "late discovery cleanup did not finish"

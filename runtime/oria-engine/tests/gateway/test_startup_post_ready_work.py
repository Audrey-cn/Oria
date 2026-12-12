"""Optional network work must not precede canonical runtime readiness."""
from __future__ import annotations

import asyncio
import threading
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from gateway import run as gateway_run, run_runtime


def test_required_warmup_does_not_wait_for_model_catalog(monkeypatch):
    import model_tools
    import run_agent  # Keep the regression about the catalog, not import latency.

    release = threading.Event()
    completed = threading.Event()
    attempted = []
    errors = []

    def resolve():
        attempted.append(True)
        release.wait(5)
        return SimpleNamespace(model="m", context_length=1000, context_source="catalog")

    def warm():
        try:
            assert gateway_run._warm_turn_machinery_sync() == 2
        except BaseException as exc:
            errors.append(exc)
        finally:
            completed.set()

    monkeypatch.setattr(model_tools, "get_tool_definitions", lambda **kw: ["a", "b"])
    monkeypatch.setattr("oria_core_cli.config.load_config_readonly", lambda: {"agent": {"environment_probe": False}})
    monkeypatch.setattr(gateway_run, "_resolve_gateway_model_context", resolve)
    worker = threading.Thread(target=warm)
    worker.start()
    try:
        assert completed.wait(2), "required startup warmup waited for optional model metadata"
        assert not attempted, "optional model catalog was touched before runtime ready"
        assert not errors
    finally:
        release.set()
        worker.join(5)


@pytest.mark.asyncio
async def test_required_services_keep_startup_hook_but_do_not_await_directory_or_update(monkeypatch, tmp_path):
    monkeypatch.setattr(gateway_run, "_oria_core_home", tmp_path)
    runner = object.__new__(gateway_run.GatewayRunner)
    runner._ensure_hosted_room_worker = AsyncMock()
    runner._hosted_room_worker_watcher = AsyncMock()
    runner._spawn_supervised = lambda *args: None
    runner._start_loop_heartbeat_task = lambda: None
    runner._start_heartbeat_poller = lambda: None
    runner.hooks = SimpleNamespace(loaded_hooks=["safety-hook"], emit=AsyncMock())
    runner.adapters = {}
    release = asyncio.Event()
    optional_attempts = []

    async def optional(*args):
        optional_attempts.append(True)
        await release.wait()
        return {}

    monkeypatch.setattr("gateway.run_heartbeat_restore.restore_heartbeat_watches", AsyncMock())
    monkeypatch.setattr("gateway.channel_directory.build_channel_directory", optional)
    runner._send_update_notification = optional
    task = asyncio.create_task(runner._start_post_connect_services(0))
    try:
        done, _ = await asyncio.wait({task}, timeout=2)
        assert task in done, "optional network work blocked required startup services"
        task.result()
        runner.hooks.emit.assert_awaited_once_with("gateway:startup", {"platforms": []})
        assert not optional_attempts
    finally:
        release.set()
        await task


@pytest.mark.asyncio
async def test_ready_publication_starts_optional_work_without_waiting_for_it(monkeypatch):
    from gateway.run_runtime import publish_gateway_runtime_ready

    runner = object.__new__(gateway_run.GatewayRunner)
    runner.config = SimpleNamespace(multiplex_profiles=False)
    runner.session_runtime_descriptor = {"state": "starting"}
    listener = asyncio.get_running_loop().create_future()
    runner.session_api = SimpleNamespace(task=listener)
    runner._running = True
    runner._draining = False
    runner._background_tasks = set()
    release_model = threading.Event()
    model_started = threading.Event()
    directory_started = asyncio.Event()
    update_started = asyncio.Event()
    release_optional = asyncio.Event()
    states = []

    def resolve():
        states.append(runner.session_runtime_descriptor["state"])
        model_started.set()
        release_model.wait(5)
        return SimpleNamespace(model="m", context_length=1000, context_source="catalog")

    async def directory(adapters):
        states.append(runner.session_runtime_descriptor["state"])
        directory_started.set()
        await release_optional.wait()
        return {}

    async def update():
        states.append(runner.session_runtime_descriptor["state"])
        update_started.set()
        await release_optional.wait()
        return True

    monkeypatch.setattr(gateway_run, "_resolve_gateway_model_context", resolve)
    monkeypatch.setattr("gateway.channel_directory.build_channel_directory", directory)
    monkeypatch.setattr("gateway.session_hosted_service.start_ready_hosted_services", lambda runner: None)
    runner.adapters = {}
    runner._send_update_notification = update
    try:
        publish_gateway_runtime_ready(runner)
        assert runner.session_runtime_descriptor["state"] == "ready"
        assert not states, "optional probes ran inline in readiness publication"
        await asyncio.sleep(0)
        assert runner._background_tasks, "runtime ready did not schedule optional startup work"
        assert await asyncio.to_thread(model_started.wait, 2)
        await asyncio.wait_for(directory_started.wait(), 2)
        await asyncio.wait_for(update_started.wait(), 2)
        assert states == ["ready"] * 3
        # No optional probe has returned, yet native readiness and its capabilities are real.
        assert "durable-admission-v1" in runner.session_runtime_descriptor["capabilities"]
        tasks = set(runner._background_tasks)
        publish_gateway_runtime_ready(runner)
        assert set(runner._background_tasks) == tasks, "ready republish duplicated network work"
    finally:
        release_model.set()
        release_optional.set()
        if runner._background_tasks:
            await asyncio.gather(*tuple(runner._background_tasks), return_exceptions=True)
        listener.cancel()


@pytest.mark.asyncio
async def test_failed_listener_does_not_schedule_optional_startup(monkeypatch):
    from gateway.run_runtime import publish_gateway_runtime_ready

    listener = asyncio.get_running_loop().create_future()
    listener.set_result(None)
    monkeypatch.setattr(run_runtime, "start_post_ready_work",
                        lambda runner: pytest.fail("failed listener started optional work"))
    runner = SimpleNamespace(session_runtime_descriptor={"state": "starting"},
                             session_api=SimpleNamespace(task=listener), _running=True, _draining=False)
    with pytest.raises(RuntimeError, match="before session API readiness"):
        publish_gateway_runtime_ready(runner)
    assert runner.session_runtime_descriptor["state"] == "starting"


@pytest.mark.asyncio
@pytest.mark.parametrize("state,running,draining", [
    ("starting", True, False), ("ready", False, False), ("ready", True, True),
])
async def test_optional_work_cannot_start_before_ready_or_during_shutdown(state, running, draining):
    runner = object.__new__(gateway_run.GatewayRunner)
    runner.session_runtime_descriptor = {"state": state}
    runner._running, runner._draining = running, draining
    runner._background_tasks = set()
    run_runtime.start_post_ready_work(runner)
    await asyncio.sleep(0)
    assert not runner._background_tasks
    assert not getattr(runner, "_post_ready_work_started", False)


@pytest.mark.asyncio
async def test_disabled_warmup_also_disables_optional_metadata_prefetch(monkeypatch):
    monkeypatch.setenv("ORIA_CORE_STARTUP_WARMUP_TIMEOUT", "0")
    monkeypatch.setattr(run_runtime, "warm_gateway_model_context_sync", lambda: pytest.fail("disabled warmup ran"))
    runner = object.__new__(gateway_run.GatewayRunner)
    await run_runtime.warm_gateway_model_context(runner)


@pytest.mark.asyncio
async def test_desktop_probes_wait_for_emitted_ready_frame(monkeypatch):
    monkeypatch.setenv("NEW_CC_GLOBAL_MODEL_LIBRARY", "1")
    runner = object.__new__(gateway_run.GatewayRunner)
    runner.session_runtime_descriptor = {"state": "ready"}
    runner._running, runner._draining = True, False
    runner._background_tasks = set()
    attempts = []

    async def optional():
        attempts.append(True)

    monkeypatch.setattr(run_runtime, "warm_gateway_model_context", lambda runner: optional())
    runner._build_startup_channel_directory = optional
    runner._send_startup_update_notification = optional
    run_runtime.start_post_ready_work(runner)
    await asyncio.sleep(0)
    assert not runner._background_tasks, "desktop probes started before gateway.ready was sent"
    run_runtime.note_gateway_client_ready(runner)
    await asyncio.gather(*tuple(runner._background_tasks))
    assert len(attempts) == 3


@pytest.mark.asyncio
@pytest.mark.parametrize("desktop,idle_exit", [(True, False), (False, False), (False, True)])
async def test_dashboard_import_does_not_compete_with_desktop_handshake(monkeypatch, desktop, idle_exit):
    from gateway import run_api, run_bootstrap

    monkeypatch.setenv("NEW_CC_GLOBAL_MODEL_LIBRARY", "1" if desktop else "0")
    runner = object.__new__(gateway_run.GatewayRunner)
    runner.config = SimpleNamespace(multiplex_profiles=False)
    runner.session_runtime_descriptor = {"state": "starting"}
    runner.session_api = SimpleNamespace(task=asyncio.get_running_loop().create_future())
    runner._running, runner._draining, runner._exit_cleanly = True, False, False
    runner._background_tasks = set()
    runner.start = AsyncMock(return_value=True)
    runner._build_startup_channel_directory = AsyncMock()
    runner._send_startup_update_notification = AsyncMock()
    monkeypatch.setattr(run_runtime, "warm_gateway_model_context", AsyncMock())
    monkeypatch.setattr(gateway_run, "_discover_gateway_mcp_tools", AsyncMock())
    monkeypatch.setattr("gateway.session_hosted_service.start_ready_hosted_services", lambda runner: None)
    attempts = []
    monkeypatch.setattr(run_api, "warm_gateway_dashboard", lambda owner: attempts.append(owner))
    await run_bootstrap._start_gateway_run_runner(runner, [False], idle_exit=idle_exit)
    run_runtime.publish_gateway_runtime_ready(runner)
    assert attempts == ([] if desktop or idle_exit else [runner])
    run_runtime.note_gateway_client_ready(runner)
    run_runtime.note_gateway_client_ready(runner)
    await asyncio.gather(*tuple(runner._background_tasks))
    assert attempts == ([] if idle_exit else [runner])
    runner.session_api.task.cancel()

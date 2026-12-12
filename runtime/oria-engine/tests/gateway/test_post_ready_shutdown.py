"""Lifecycle of optional startup probes while the gateway withdraws admission."""
import asyncio
from contextlib import asynccontextmanager
from contextvars import ContextVar
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from gateway import run, run_runtime


@pytest.mark.asyncio
async def test_drain_joins_optional_probes_without_cancelling_admitted_work(monkeypatch):
    runner = object.__new__(run.GatewayRunner)
    runner.session_runtime_descriptor = {'state': 'ready'}
    runner._running, runner._draining = True, False
    runner.adapters = {}
    runner._mcp_discovery_pending = True
    runner._client_ready_emitted = True
    started, finished = set(), set()

    async def probe(*args):
        name = asyncio.current_task().get_name()
        started.add(name)
        try:
            await asyncio.Future()
        finally:
            await asyncio.sleep(0)
            finished.add(name)

    monkeypatch.setattr('gateway.session_hosted_service.stop_hosted_service', AsyncMock())
    monkeypatch.setattr(run_runtime, 'warm_gateway_model_context', probe)
    monkeypatch.setattr(run_runtime, 'discover_gateway_mcp_after_ready', probe)
    runner._build_startup_channel_directory = probe
    runner._send_startup_update_notification = probe
    admitted = runner._retain_background_task(asyncio.create_task(asyncio.Event().wait()))
    try:
        run_runtime.start_post_ready_work(runner)
        await asyncio.sleep(0)
        assert started == {'model-context-prefetch', 'initial-channel-directory',
                           'startup-update-notification', 'mcp-discovery'}
        await run_runtime.drain_gateway_runtime(runner)
        assert finished == started
        assert runner._background_tasks == {admitted}
        assert not admitted.done()
        await run_runtime.drain_gateway_runtime(runner)
        assert not admitted.done()
    finally:
        tasks = tuple(runner._background_tasks)
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)


@pytest.mark.asyncio
async def test_drain_keeps_slow_cleanup_tracked_without_waiting_forever(monkeypatch):
    runner = object.__new__(run.GatewayRunner)
    runner.session_runtime_descriptor = {'state': 'ready'}
    runner.adapters = {}
    runner._post_ready_tasks = set()
    release = asyncio.Event()
    cleaning = asyncio.Event()

    async def slow_probe():
        try:
            await asyncio.Future()
        finally:
            cleaning.set()
            await release.wait()

    monkeypatch.setattr('gateway.session_hosted_service.stop_hosted_service', AsyncMock())
    task = runner._retain_background_task(asyncio.create_task(slow_probe()))
    runner._track_task_in(runner._post_ready_tasks, task)
    try:
        await asyncio.sleep(0)
        await asyncio.wait_for(run_runtime.drain_gateway_runtime(runner), timeout=2)
        assert cleaning.is_set()
        assert not task.done()
        assert task in runner._background_tasks
    finally:
        release.set()
        if not cleaning.is_set():
            task.cancel()
        await asyncio.gather(task, return_exceptions=True)
    assert not runner._post_ready_tasks
    assert not runner._background_tasks


@pytest.mark.asyncio
async def test_failing_scoped_boot_probe_is_never_retried_unscoped(monkeypatch):
    runner = object.__new__(run.GatewayRunner)
    runner.config = SimpleNamespace(multiplex_profiles=True)
    scoped = ContextVar('scoped', default=False)
    attempts = []

    @asynccontextmanager
    async def scope(home):
        token = scoped.set(True)
        try:
            yield
        finally:
            scoped.reset(token)

    def fail():
        attempts.append(scoped.get())
        raise RuntimeError('probe error')

    monkeypatch.setattr(run, '_async_profile_runtime_scope', scope)
    with pytest.raises(RuntimeError, match='probe error'):
        await runner._run_boot_probe_in_launch_scope(fail)
    assert attempts == [True]
    assert not scoped.get()

"""Boot probes run inside the launch profile's scope under multiplex.

``get_tool_definitions`` runs every ``check_fn``; the vision probe resolves Nous runtime
credentials, whose Portal / inference routing overrides read through ``agent.secret_scope.get_secret``.
With multiplex active and no scope on the executor thread that read fails closed, the override is
absent, and a non-production Portal's refresh token is POSTed to the production Portal. The warm-up
must run under the same binding a routed turn gets, and the binding must reach the executor thread.
"""
from __future__ import annotations

import asyncio
import types

import pytest

from agent import secret_scope
from gateway import run as gateway_run, run_runtime
from gateway.run_startup import GatewayStartupMixin

PORTAL = "https://portal.staging-nousresearch.com"


@pytest.fixture
def multiplex_home(tmp_path, monkeypatch):
    home = tmp_path / "home"
    home.mkdir()
    (home / ".env").write_text(f"ORIA_CORE_PORTAL_BASE_URL={PORTAL}\n")
    monkeypatch.setenv("ORIA_CORE_HOME", str(home))
    monkeypatch.delenv("ORIA_CORE_PORTAL_BASE_URL", raising=False)
    monkeypatch.delenv("NOUS_PORTAL_BASE_URL", raising=False)
    secret_scope.set_multiplex_active(True)
    try:
        yield home
    finally:
        secret_scope.set_multiplex_active(False)


def _probe(seen: dict):
    def probe() -> int:
        from oria_core_cli.auth_nous import _nous_portal_env_override
        seen["scope_installed"] = secret_scope._SECRET_SCOPE.get() is not None
        seen["portal_override"] = _nous_portal_env_override()
        return 1
    return probe


class _Runner(GatewayStartupMixin):
    def __init__(self, *, multiplex: bool):
        self.config = types.SimpleNamespace(multiplex_profiles=multiplex)


def _run_warmup(monkeypatch, *, multiplex: bool, metadata: bool = False) -> dict:
    """Drive ``_warm_turn_prerequisites`` with the sync warm-up replaced by a probe that records what
    the executor thread can see, then what the loop task sees once the warm-up has returned."""
    seen: dict = {}
    monkeypatch.setattr(run_runtime if metadata else gateway_run,
                        "warm_gateway_model_context_sync" if metadata else "_warm_turn_machinery_sync", _probe(seen))

    async def drive() -> None:
        runner = _Runner(multiplex=multiplex)
        await (run_runtime.warm_gateway_model_context(runner) if metadata else runner._warm_turn_prerequisites())
        # Same task as the warm-up (asyncio.run copies the context, so the caller's view proves nothing).
        from oria_core_constants import get_oria_core_home_override
        seen["scope_after"] = secret_scope._SECRET_SCOPE.get()
        seen["home_override_after"] = get_oria_core_home_override()

    asyncio.run(drive())
    return seen


def test_multiplex_warmup_runs_check_fns_inside_the_launch_profile_scope(multiplex_home, monkeypatch):
    """The executor thread sees the launch profile's secret scope, so the .env routing override resolves
    exactly as it does on a routed turn — never the fail-closed 'absent' that heals to production. The
    binding is per activity: once the warm-up returns, the loop thread is unscoped again."""
    seen = _run_warmup(monkeypatch, multiplex=True)
    assert seen["scope_installed"] is True
    assert seen["portal_override"] == PORTAL
    assert seen["scope_after"] is None
    assert seen["home_override_after"] is None


def test_single_profile_warmup_keeps_environ_semantics(tmp_path, monkeypatch):
    """Multiplex off: no scope is installed and the process env stays the override source."""
    home = tmp_path / "home"
    home.mkdir()
    monkeypatch.setenv("ORIA_CORE_HOME", str(home))
    monkeypatch.setenv("ORIA_CORE_PORTAL_BASE_URL", PORTAL)
    secret_scope.set_multiplex_active(False)
    seen = _run_warmup(monkeypatch, multiplex=False)
    assert seen["scope_installed"] is False
    assert seen["portal_override"] == PORTAL


def test_post_ready_metadata_keeps_launch_profile_scope(multiplex_home, monkeypatch):
    seen = _run_warmup(monkeypatch, multiplex=True, metadata=True)
    assert seen["scope_installed"] is True
    assert seen["portal_override"] == PORTAL
    assert seen["scope_after"] is None
    assert seen["home_override_after"] is None

"""Real cross-surface contracts for model-runtime transactions."""

from __future__ import annotations

import dataclasses
import json
from pathlib import Path

import pytest
import oria_core_yaml as yaml

from agent.model_runtime import ModelRouteIdentity
from oria_core_cli.model_runtime_transaction import ensure_model_runtime_ready
from tests.gateway.test_model_runtime_transaction import _runner, _source
from tests.oria_core_cli.test_cli_model_runtime_transaction import (
    _Agent,
    _CLI,
    _result,
    _write_config,
)
from tests.tui_gateway.test_model_runtime_transaction import _session


_SECRET = "target-secret"
_SUCCESS = {"committed", "session_only", "deferred"}


def _identity(*, model: str, provider: str, base_url: str, api_mode: str):
    return ModelRouteIdentity(model, provider, base_url, api_mode)


def _agent_route(agent: _Agent) -> ModelRouteIdentity:
    return _identity(
        model=agent.model,
        provider=agent.provider,
        base_url=agent.base_url,
        api_mode=agent.api_mode,
    )


def _config_route(home: Path) -> ModelRouteIdentity:
    config = yaml.safe_load((home / "config.yaml").read_text(encoding="utf-8"))
    model = config["model"]
    return _identity(
        model=str(model.get("default") or ""),
        provider=str(model.get("provider") or ""),
        base_url=str(model.get("base_url") or ""),
        api_mode=str(model.get("api_mode") or ""),
    )


def _profile_home(tmp_path: Path, profile: str) -> Path:
    if profile == "main":
        return tmp_path / ".oria-core"
    return tmp_path / ".oria-core" / "profiles" / "qa"


def _write_contract_config(home: Path) -> None:
    _write_config(home)
    config_path = home / "config.yaml"
    config = yaml.safe_load(config_path.read_text(encoding="utf-8"))
    config["providers"]["qa-proxy"]["key_env"] = "QA_PROXY_KEY"
    config_path.write_text(yaml.safe_dump(config), encoding="utf-8")
    (home / ".env").write_text(f"QA_PROXY_KEY={_SECRET}\n", encoding="utf-8")


def _capture_real_outcome(monkeypatch):
    import oria_core_cli.model_runtime_transaction as coordinator

    real_execute = coordinator.execute_model_runtime_switch
    captured = []

    def execute(*args, **kwargs):
        outcome = real_execute(*args, **kwargs)
        captured.append(outcome)
        return outcome

    monkeypatch.setattr(coordinator, "execute_model_runtime_switch", execute)
    return captured


def _assert_contract(
    *,
    outcome,
    scope: str,
    home: Path,
    agent: _Agent,
    published_route: ModelRouteIdentity | None,
    success_is_visible: bool,
) -> None:
    installed_agent_route = _agent_route(agent)
    assert success_is_visible is (outcome.status in _SUCCESS)
    if outcome.status in _SUCCESS:
        assert published_route == installed_agent_route
        if scope == "global":
            assert _config_route(home) == installed_agent_route
    serialized_outcome = json.dumps(dataclasses.asdict(outcome), default=str)
    assert _SECRET not in serialized_outcome


def _exercise_cli(scope: str, home: Path, monkeypatch):
    monkeypatch.setenv("ORIA_CORE_HOME", str(home))
    monkeypatch.setattr("agent.credential_pool.load_pool", lambda _provider: None)
    agent = _Agent()
    cli_obj = _CLI(agent)
    outcome = __import__("cli").OriaCoreCLI._execute_resolved_model_switch(
        cli_obj, _result(), scope=scope
    )
    published = _identity(
        model=cli_obj.model,
        provider=cli_obj.provider,
        base_url=cli_obj.base_url,
        api_mode=cli_obj.api_mode,
    )
    return outcome, agent, published, published == outcome.route


def _exercise_tui(scope: str, home: Path, monkeypatch):
    from tui_gateway import server

    monkeypatch.setattr(server, "_oria_core_home", home)
    monkeypatch.setattr(
        "oria_core_cli.model_switch.switch_model", lambda **_kwargs: _result()
    )
    monkeypatch.setattr(
        "oria_core_cli.model_cost_guard.expensive_model_warning",
        lambda *_args, **_kwargs: None,
    )
    monkeypatch.setattr("agent.credential_pool.load_pool", lambda _provider: None)
    monkeypatch.setattr(server, "_restart_slash_worker", lambda *_args: None)
    monkeypatch.setattr(server, "_persist_live_session_runtime", lambda *_args: None)
    monkeypatch.setattr(
        server, "_persist_live_session_system_prompt", lambda *_args: None
    )
    emitted = []
    monkeypatch.setattr(server, "_emit", lambda *args, **_kwargs: emitted.append(args))
    captured = _capture_real_outcome(monkeypatch)
    agent = _Agent()
    session = _session(agent, home)
    raw = f"qa-proxy/model --provider qa-proxy --{scope}"
    try:
        result = server._apply_model_switch(
            "sid", session, raw, confirm_expensive_model=True
        )
        visible = result["value"] == _result().new_model
    except ValueError:
        visible = False
    published = None
    for event in emitted:
        if event[:2] == ("session.info", "sid"):
            payload = event[2]
            published = _identity(
                model=str(payload.get("model") or ""),
                provider=str(payload.get("provider") or ""),
                base_url=str(payload.get("base_url") or ""),
                api_mode=str(payload.get("api_mode") or ""),
            )
    return captured[-1], agent, published, visible


async def _exercise_gateway(scope: str, home: Path, monkeypatch):
    import oria_core_constants
    import oria_core_cli.config as config_module

    real_get_oria_core_home = oria_core_constants.get_oria_core_home
    gateway_shell = home.parent / "gateway-shell"
    gateway_shell.mkdir(parents=True, exist_ok=True)
    runner, session_key, _config_path, _store, _db, _adapter = _runner(
        gateway_shell, monkeypatch
    )
    # The borrowed Gateway shell pins its launch home for its own unit tests.
    # This matrix passes an exact Main/named Profile into the production
    # adapter, so restore the real context-aware resolver before exercising it.
    monkeypatch.setattr(oria_core_constants, "get_oria_core_home", real_get_oria_core_home)
    monkeypatch.setattr(config_module, "get_oria_core_home", real_get_oria_core_home)
    _write_contract_config(home)
    agent = _Agent()
    runner._agent_cache[session_key] = (agent, 0.0, "sig")
    state = runner._session_state(session_key).persistent
    outcome, published = await runner._execute_gateway_model_runtime_switch_admitted(
        result=_result(),
        session_key=session_key,
        source=_source(),
        current_model="old-model",
        profile_home=home,
        scope=scope,
        agent=agent,
        request_ticket=None,
        boundary_generation=state.model_runtime_boundary_generation,
    )
    if scope == "once":
        visible_route = _agent_route(agent) if published else None
    else:
        override = runner._session_model_overrides.get(session_key)
        visible_route = (
            _identity(
                model=str(override.get("model") or ""),
                provider=str(override.get("provider") or ""),
                base_url=str(override.get("base_url") or ""),
                api_mode=str(override.get("api_mode") or ""),
            )
            if override
            else None
        )
    return outcome, agent, visible_route, published, home


@pytest.mark.asyncio
@pytest.mark.parametrize("surface", ["cli", "tui", "gateway"])
@pytest.mark.parametrize("scope", ["global", "session", "once"])
@pytest.mark.parametrize("profile", ["main", "named"])
async def test_cross_surface_success_contract_matrix(
    surface, scope, profile, tmp_path, monkeypatch
):
    """Breaking any adapter's commit/install/publication order fails one row."""
    home = _profile_home(tmp_path, profile)
    _write_contract_config(home)

    if surface == "cli":
        outcome, agent, published, visible = _exercise_cli(scope, home, monkeypatch)
    elif surface == "tui":
        outcome, agent, published, visible = _exercise_tui(scope, home, monkeypatch)
    else:
        outcome, agent, published, visible, home = await _exercise_gateway(
            scope, home, monkeypatch
        )

    _assert_contract(
        outcome=outcome,
        scope=scope,
        home=home,
        agent=agent,
        published_route=published,
        success_is_visible=visible,
    )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "surface,scope,profile,failure",
    [
        ("cli", "global", "main", "stale"),
        ("tui", "session", "named", "preparation"),
        ("gateway", "once", "main", "close"),
        ("gateway", "global", "named", "recovery"),
    ],
)
async def test_cross_surface_failure_and_rehydration_contract_matrix(
    surface, scope, profile, failure, tmp_path, monkeypatch
):
    """Failure rows cannot publish, leak secrets, or bypass exact rehydration."""
    import oria_core_cli.model_runtime_transaction as coordinator

    home = _profile_home(tmp_path, profile)
    _write_contract_config(home)
    real_prepare = coordinator.prepare_model_runtime
    real_install = coordinator.install_prepared_model_runtime
    fail_install = {"armed": failure == "recovery"}

    if failure == "stale":

        def prepare_then_stale(*args, **kwargs):
            prepared = real_prepare(*args, **kwargs)
            config = yaml.safe_load((home / "config.yaml").read_text())
            config["model"]["matrix_revision"] = "newer"
            (home / "config.yaml").write_text(yaml.safe_dump(config))
            return prepared

        monkeypatch.setattr(coordinator, "prepare_model_runtime", prepare_then_stale)
    elif failure == "preparation":
        pass
    elif failure == "close":
        from agent.model_runtime import close_model_runtime_owner

        def prepare_then_close(agent, *args, **kwargs):
            prepared = real_prepare(agent, *args, **kwargs)
            close_model_runtime_owner(agent)
            return prepared

        monkeypatch.setattr(coordinator, "prepare_model_runtime", prepare_then_close)
    else:

        def install_once(*args, **kwargs):
            if fail_install["armed"]:
                fail_install["armed"] = False
                raise RuntimeError("install invariant target-secret")
            return real_install(*args, **kwargs)

        monkeypatch.setattr(coordinator, "install_prepared_model_runtime", install_once)

    if surface == "cli":
        if failure == "preparation":
            monkeypatch.setattr(
                _Agent,
                "_build_candidate",
                lambda *_args, **_kwargs: (_ for _ in ()).throw(
                    RuntimeError("candidate target-secret")
                ),
            )
        outcome, agent, published, visible = _exercise_cli(scope, home, monkeypatch)
    elif surface == "tui":
        if failure == "preparation":
            monkeypatch.setattr(
                _Agent,
                "_build_candidate",
                lambda *_args, **_kwargs: (_ for _ in ()).throw(
                    RuntimeError("candidate target-secret")
                ),
            )
        outcome, agent, published, visible = _exercise_tui(scope, home, monkeypatch)
    else:
        outcome, agent, published, visible, home = await _exercise_gateway(
            scope, home, monkeypatch
        )

    _assert_contract(
        outcome=outcome,
        scope=scope,
        home=home,
        agent=agent,
        published_route=published,
        success_is_visible=visible,
    )
    if failure == "recovery":
        assert outcome.status == "rehydrate_required"
        ensure_model_runtime_ready(agent)
        assert _config_route(home) == _agent_route(agent)

"""Compatibility coverage for CLI ``/model --once`` lifecycle semantics."""

from __future__ import annotations

from agent.model_runtime import PreviousRuntimeHandle
from tests.oria_core_cli.test_cli_model_runtime_transaction import (
    _Agent,
    _CLI,
    _patch_cli_switch_dependencies,
    _result,
    _write_config,
)


def _install_once(monkeypatch, tmp_path):
    import cli as cli_mod

    home = tmp_path / "profile"
    _write_config(home)
    monkeypatch.setenv("ORIA_CORE_HOME", str(home))
    agent = _Agent()
    old_client = agent.client
    cli_obj = _CLI(agent)
    cli_obj._pending_model_switch_note = None
    printed: list[str] = []
    _patch_cli_switch_dependencies(monkeypatch, _result(), printed)

    cli_mod.OriaCoreCLI._handle_model_switch(
        cli_obj, "/model qa-proxy/model --provider qa-proxy --once"
    )
    return cli_mod, cli_obj, agent, old_client, printed


def test_cli_model_once_records_opaque_restore_and_does_not_persist(
    monkeypatch, tmp_path
):
    _cli_mod, cli_obj, _agent, _old_client, printed = _install_once(
        monkeypatch, tmp_path
    )

    assert isinstance(cli_obj._pending_one_turn_model_restore, PreviousRuntimeHandle)
    assert any("next turn only" in line for line in printed)


def test_cli_once_restore_reuses_retained_runtime(monkeypatch, tmp_path):
    cli_mod, cli_obj, agent, old_client, _printed = _install_once(
        monkeypatch, tmp_path
    )
    handle = cli_obj._pending_one_turn_model_restore
    candidate = agent.client
    agent._create_openai_client = lambda *_args, **_kwargs: (_ for _ in ()).throw(
        AssertionError("restore must not construct a client")
    )

    outcome = cli_mod.OriaCoreCLI._restore_one_turn_model_runtime(cli_obj, handle)

    assert outcome.status == "session_only"
    assert agent.client is old_client
    assert agent.model == "old-model"
    assert agent.provider == "old-provider"
    assert candidate.close_count == 1


def test_cli_once_cancel_disposes_retained_runtime(monkeypatch, tmp_path):
    cli_mod, cli_obj, _agent, old_client, _printed = _install_once(
        monkeypatch, tmp_path
    )

    cli_mod.OriaCoreCLI._cancel_pending_one_turn_model_restore(cli_obj)

    assert cli_obj._pending_one_turn_model_restore is None
    assert old_client.close_count == 1

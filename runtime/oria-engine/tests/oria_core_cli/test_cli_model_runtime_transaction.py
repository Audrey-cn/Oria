"""CLI integration contracts for prepared model-runtime transactions."""

from __future__ import annotations

import dataclasses
from pathlib import Path
from types import SimpleNamespace

import pytest
import oria_core_yaml as yaml

from agent.model_runtime import (
    ModelRouteIdentity,
    PreviousRuntimeHandle,
    close_model_runtime_owner,
)
from oria_core_cli.model_runtime_transaction import (
    ModelRuntimeSwitchOutcome,
    restore_previous_model_runtime,
)
from oria_core_cli.model_switch import ModelSwitchResult


class _Client:
    def __init__(self, label: str) -> None:
        self.label = label
        self.close_count = 0

    def close(self) -> None:
        self.close_count += 1


class _Agent:
    def __init__(self) -> None:
        self.model = "old-model"
        self.provider = "old-provider"
        self.requested_provider = self.provider
        self.base_url = "https://old.example/v1"
        self.api_mode = "chat_completions"
        self.api_key = "old-secret"
        self.client = _Client("old")
        self._anthropic_client = None
        self._anthropic_api_key = ""
        self._anthropic_base_url = None
        self._is_anthropic_oauth = False
        self._client_kwargs = {}
        self._credential_pool = None
        self._credential_pool_entry_id = None
        self._config_context_length = 77_777
        self._use_prompt_caching = False
        self._use_native_cache_layout = False
        self.reasoning_config = None
        self._primary_runtime = {}
        self._fallback_chain = []
        self._fallback_model = None
        self._fallback_activated = False
        self._fallback_index = 0
        self._transport_cache = {}
        self.context_compressor = None
        self.created_clients: list[_Client] = []
        self.retired_clients: list[_Client] = []
        self.close_calls = 0
        self._create_openai_client = (
            lambda kwargs, **_kwargs: self._build_candidate(kwargs)
        )

    def _build_candidate(self, kwargs, **_kwargs):
        client = _Client(str(kwargs.get("base_url") or "candidate"))
        self.created_clients.append(client)
        return client

    def _anthropic_prompt_cache_policy(self, **_kwargs):
        return False, False

    def _retire_shared_openai_client(self, client, **_kwargs):
        self.retired_clients.append(client)
        client.close()

    def switch_model(self, **_kwargs):
        raise AssertionError("CLI must not call the fallible compatibility switch")

    def close(self):
        self.close_calls += 1
        close_model_runtime_owner(self)
        client = self.client
        self.client = None
        if client is not None:
            client.close()


from oria_core_cli.cli_model_switch_mixin import CLIModelSwitchMixin


class _CLI(CLIModelSwitchMixin):
    def __init__(self, agent: _Agent | None) -> None:
        self.agent = agent
        self.model = "old-model"
        self.provider = "old-provider"
        self.requested_provider = "old-provider"
        self.api_key = "old-secret"
        self.base_url = "https://old.example/v1"
        self.api_mode = "chat_completions"
        self.acp_command = None
        self.acp_args = []
        self._explicit_api_key = "old-secret"
        self._explicit_base_url = "https://old.example/v1"
        self.conversation_history = [
            {"role": "user", "content": "keep"},
            {"role": "assistant", "content": "exact"},
        ]
        self._pending_model_switch_note = "existing-note"
        self._pending_one_turn_model_restore = None

    def _confirm_expensive_model_switch(self, _result) -> bool:
        return True

    def _open_model_picker(self, *_args, **_kwargs):
        raise AssertionError("picker should not open")

    def _resolve_turn_agent_config(self, _message):
        return {
            "signature": (
                self.model,
                self.provider,
                self.requested_provider,
                self.base_url,
                self.api_mode,
                self.acp_command,
                tuple(self.acp_args),
            )
        }


def _provider(name: str, api: str) -> dict[str, object]:
    return {
        "name": name,
        "api": api,
        "transport": "openai_chat",
        "default_model": f"{name}/model",
        "models": {f"{name}/model": {}},
    }


def _write_config(home: Path) -> None:
    config = {
        "providers": {
            "old-provider": _provider("old-provider", "https://old.example/v1"),
            "qa-proxy": _provider("qa-proxy", "https://qa.example/v1"),
        },
        "model": {
            "default": "old-model",
            "provider": "old-provider",
            "base_url": "https://old.example/v1",
            "api_mode": "chat_completions",
            "context_length": 77_777,
            "fallbacks": ["preserve/model"],
        },
    }
    home.mkdir(parents=True, exist_ok=True)
    (home / "config.yaml").write_text(yaml.safe_dump(config), encoding="utf-8")


def _result(
    *,
    base_url: str = "https://qa.example/v1",
    api_mode: str = "chat_completions",
) -> ModelSwitchResult:
    return ModelSwitchResult(
        success=True,
        new_model="qa-proxy/model",
        target_provider="qa-proxy",
        provider_changed=True,
        api_key="target-secret",
        base_url=base_url,
        api_mode=api_mode,
        provider_label="QA Proxy",
        is_global=True,
    )


def _snapshot(cli_obj: _CLI) -> tuple:
    agent = cli_obj.agent
    return (
        cli_obj.model,
        cli_obj.provider,
        cli_obj.requested_provider,
        cli_obj.api_key,
        cli_obj.base_url,
        cli_obj.api_mode,
        cli_obj._explicit_api_key,
        cli_obj._explicit_base_url,
        cli_obj._pending_model_switch_note,
        cli_obj._pending_one_turn_model_restore,
        list(cli_obj.conversation_history),
        (
            agent.model,
            agent.provider,
            agent.base_url,
            agent.api_mode,
            agent.api_key,
            agent.client,
            agent._config_context_length,
        )
        if agent is not None
        else None,
    )


def _patch_cli_switch_dependencies(monkeypatch, result, printed):
    import cli as cli_mod

    monkeypatch.setattr("oria_core_cli.cli_model_switch_mixin._picker_offers_reasoning", lambda *_args: False)
    monkeypatch.setattr(cli_mod, "_cprint", lambda value="", **_kw: printed.append(str(value)))
    monkeypatch.setattr("agent.credential_pool.load_pool", lambda _provider: None)
    monkeypatch.setattr(
        "oria_core_cli.context_switch_guard.merge_preflight_compression_warning",
        lambda *_args, **_kwargs: None,
    )
    monkeypatch.setattr(
        "oria_core_cli.model_switch.resolve_display_context_length",
        lambda *_args, **_kwargs: None,
    )
    monkeypatch.setattr("oria_core_cli.model_switch.switch_model", lambda **_kwargs: result)
    monkeypatch.setattr(
        "oria_core_cli.inventory.load_picker_context",
        lambda: SimpleNamespace(
            user_providers=None,
            custom_providers=None,
            with_overrides=lambda **_kwargs: SimpleNamespace(
                user_providers=None, custom_providers=None
            ),
        ),
    )
    return cli_mod


@pytest.mark.parametrize("entrypoint", ["typed", "picker"])
@pytest.mark.parametrize("rejection", ["stale", "closed"])
def test_cli_rejected_global_switch_preserves_all_publication_state(
    entrypoint, rejection, monkeypatch, tmp_path
):
    home = tmp_path / "profile"
    _write_config(home)
    monkeypatch.setenv("ORIA_CORE_HOME", str(home))
    agent = _Agent()
    cli_obj = _CLI(agent)
    result = _result()
    printed: list[str] = []
    cli_mod = _patch_cli_switch_dependencies(monkeypatch, result, printed)
    before = _snapshot(cli_obj)

    import oria_core_cli.model_runtime_transaction as coordinator

    real_prepare = coordinator.prepare_model_runtime

    def prepare_then_reject(*args, **kwargs):
        prepared = real_prepare(*args, **kwargs)
        if rejection == "closed":
            close_model_runtime_owner(agent)
        else:
            config = yaml.safe_load((home / "config.yaml").read_text(encoding="utf-8"))
            config["model"]["external_revision_marker"] = True
            (home / "config.yaml").write_text(
                yaml.safe_dump(config), encoding="utf-8"
            )
        return prepared

    monkeypatch.setattr(coordinator, "prepare_model_runtime", prepare_then_reject)

    if entrypoint == "typed":
        cli_mod.OriaCoreCLI._handle_model_switch(
            cli_obj, "/model qa-proxy/model --provider qa-proxy --global"
        )
    else:
        cli_obj._model_picker_state = {
            "stage": "model",
            "selected": 0,
            "provider_data": {"slug": "qa-proxy"},
            "model_list": ["qa-proxy/model"],
            "user_provs": None,
            "custom_provs": None,
        }
        cli_obj._app = None
        cli_obj._close_model_picker = lambda: setattr(
            cli_obj, "_model_picker_state", None
        )
        cli_obj._apply_model_switch_result = (
            cli_mod.OriaCoreCLI._apply_model_switch_result.__get__(cli_obj)
        )
        cli_obj._confirm_and_apply_model_switch_result = (
            cli_mod.OriaCoreCLI._confirm_and_apply_model_switch_result.__get__(
                cli_obj
            )
        )
        cli_mod.OriaCoreCLI._handle_model_picker_selection(
            cli_obj, persist_global=True
        )

    assert _snapshot(cli_obj) == before
    assert agent.created_clients and agent.created_clients[0].close_count == 1
    assert "✓ Model switched" not in "\n".join(printed)
    assert not any("Saved to config" in line for line in printed)


def test_agentless_global_switch_clears_stale_route_and_preserves_siblings(
    monkeypatch, tmp_path
):
    home = tmp_path / "profile"
    _write_config(home)
    monkeypatch.setenv("ORIA_CORE_HOME", str(home))
    cli_obj = _CLI(None)
    result = _result(base_url="", api_mode="codex_responses")
    printed: list[str] = []
    cli_mod = _patch_cli_switch_dependencies(monkeypatch, result, printed)

    outcome = cli_mod.OriaCoreCLI._execute_resolved_model_switch(
        cli_obj, result, scope="global"
    )

    config = yaml.safe_load((home / "config.yaml").read_text(encoding="utf-8"))
    assert outcome.status == "committed"
    assert config["model"] == {
        "default": "qa-proxy/model",
        "provider": "qa-proxy",
        "api_mode": "codex_responses",
        "context_length": None,
        "fallbacks": ["preserve/model"],
    }
    assert cli_obj.base_url == ""
    assert cli_obj.api_mode == "codex_responses"


def test_once_restores_with_only_opaque_handle_and_no_second_client_build(
    monkeypatch, tmp_path
):
    home = tmp_path / "profile"
    _write_config(home)
    monkeypatch.setenv("ORIA_CORE_HOME", str(home))
    agent = _Agent()
    old_client = agent.client
    cli_obj = _CLI(agent)
    cli_obj._pending_model_switch_note = None
    result = _result()
    printed: list[str] = []
    cli_mod = _patch_cli_switch_dependencies(monkeypatch, result, printed)

    cli_mod.OriaCoreCLI._handle_model_switch(
        cli_obj, "/model qa-proxy/model --provider qa-proxy --once"
    )

    handle = cli_obj._pending_one_turn_model_restore
    assert isinstance(handle, PreviousRuntimeHandle)
    assert set(dataclasses.asdict(handle)) == {"token", "agent_generation"}
    assert "secret" not in repr(dataclasses.asdict(handle)).lower()
    candidate = agent.client
    agent._create_openai_client = lambda *_args, **_kwargs: (_ for _ in ()).throw(
        AssertionError("restore constructed a second client")
    )

    restored = cli_mod.OriaCoreCLI._restore_one_turn_model_runtime(cli_obj, handle)

    assert restored.status == "session_only"
    assert agent.client is old_client
    assert candidate.close_count == 1
    assert cli_obj.model == "old-model"
    assert cli_obj.provider == "old-provider"
    assert cli_obj._pending_one_turn_model_restore is None


def test_once_restores_after_one_chat_response(monkeypatch, tmp_path):
    from tests.oria_core_cli.test_cli_interrupt_ack_race import _make_cli

    home = tmp_path / "profile"
    _write_config(home)
    monkeypatch.setenv("ORIA_CORE_HOME", str(home))
    cli_obj = _make_cli()
    agent = _Agent()
    agent.session_id = cli_obj.session_id
    agent.max_iterations = 90
    agent.platform = "cli"
    agent._active_children = []
    old_client = agent.client
    client_seen_during_turn = []

    def run_conversation(**_kwargs):
        client_seen_during_turn.append(agent.client)
        return {
            "final_response": "done",
            "messages": [{"role": "assistant", "content": "done"}],
            "api_calls": 1,
            "completed": True,
            "partial": True,
            "response_previewed": True,
        }

    agent.run_conversation = run_conversation
    cli_obj.agent = agent
    cli_obj.model = agent.model
    cli_obj.provider = agent.provider
    cli_obj.requested_provider = agent.provider
    cli_obj.api_key = agent.api_key
    cli_obj.base_url = agent.base_url
    cli_obj.api_mode = agent.api_mode
    cli_obj._explicit_api_key = agent.api_key
    cli_obj._explicit_base_url = agent.base_url
    cli_obj._pending_model_switch_note = None
    cli_obj._pending_one_turn_model_restore = None
    cli_obj.conversation_history = []
    cli_obj._active_agent_route_signature = cli_obj._resolve_turn_agent_config(
        ""
    )["signature"]
    monkeypatch.setattr(cli_obj, "_ensure_runtime_credentials", lambda: True)
    monkeypatch.setattr(
        cli_obj,
        "_init_agent",
        lambda **_kwargs: cli_obj.agent is agent,
    )

    outcome = cli_obj._execute_resolved_model_switch(_result(), scope="once")
    candidate = agent.client
    assert outcome.status == "session_only"
    agent._create_openai_client = lambda *_args, **_kwargs: (_ for _ in ()).throw(
        AssertionError("post-response restore constructed a client")
    )

    response = cli_obj.chat("one response")

    assert response == "done"
    assert client_seen_during_turn == [candidate]
    assert cli_obj.agent is agent
    assert agent.client is old_client
    assert candidate.close_count == 1
    assert cli_obj._pending_one_turn_model_restore is None
    assert cli_obj._active_agent_route_signature == (
        cli_obj._resolve_turn_agent_config("")["signature"]
    )


@pytest.mark.parametrize("scope", ["session", "global"])
def test_session_and_global_switch_reuse_live_agent_on_next_response(
    scope, monkeypatch, tmp_path
):
    from tests.oria_core_cli.test_cli_interrupt_ack_race import _make_cli

    home = tmp_path / "profile"
    _write_config(home)
    monkeypatch.setenv("ORIA_CORE_HOME", str(home))
    cli_obj = _make_cli()
    agent = _Agent()
    agent.session_id = cli_obj.session_id
    agent.max_iterations = 90
    agent.platform = "cli"
    agent._active_children = []
    client_seen_during_turn = []

    def run_conversation(**_kwargs):
        client_seen_during_turn.append(agent.client)
        return {
            "final_response": "done",
            "messages": [{"role": "assistant", "content": "done"}],
            "api_calls": 1,
            "completed": True,
            "partial": True,
            "response_previewed": True,
        }

    agent.run_conversation = run_conversation
    cli_obj.agent = agent
    cli_obj.model = agent.model
    cli_obj.provider = agent.provider
    cli_obj.requested_provider = agent.provider
    cli_obj.api_key = agent.api_key
    cli_obj.base_url = agent.base_url
    cli_obj.api_mode = agent.api_mode
    cli_obj._explicit_api_key = agent.api_key
    cli_obj._explicit_base_url = agent.base_url
    cli_obj._pending_model_switch_note = None
    cli_obj._pending_one_turn_model_restore = None
    cli_obj.conversation_history = []
    cli_obj._active_agent_route_signature = cli_obj._resolve_turn_agent_config(
        ""
    )["signature"]
    monkeypatch.setattr(cli_obj, "_ensure_runtime_credentials", lambda: True)
    monkeypatch.setattr(
        cli_obj,
        "_init_agent",
        lambda **_kwargs: cli_obj.agent is agent,
    )

    outcome = cli_obj._execute_resolved_model_switch(_result(), scope=scope)
    candidate = agent.client
    assert outcome.status in {"committed", "session_only"}

    response = cli_obj.chat("one response")

    assert response == "done"
    assert cli_obj.agent is agent
    assert client_seen_during_turn == [candidate]
    assert len(agent.created_clients) == 1
    assert cli_obj._active_agent_route_signature == (
        cli_obj._resolve_turn_agent_config("")["signature"]
    )


def test_cancelling_installed_once_disposes_retained_previous_runtime(
    monkeypatch, tmp_path
):
    home = tmp_path / "profile"
    _write_config(home)
    monkeypatch.setenv("ORIA_CORE_HOME", str(home))
    agent = _Agent()
    old_client = agent.client
    cli_obj = _CLI(agent)
    cli_obj._pending_model_switch_note = None
    result = _result()
    printed: list[str] = []
    cli_mod = _patch_cli_switch_dependencies(monkeypatch, result, printed)

    cli_mod.OriaCoreCLI._handle_model_switch(
        cli_obj, "/model qa-proxy/model --provider qa-proxy --once"
    )
    handle = cli_obj._pending_one_turn_model_restore

    cli_mod.OriaCoreCLI._cancel_pending_one_turn_model_restore(cli_obj)

    assert cli_obj._pending_one_turn_model_restore is None
    assert old_client.close_count == 1
    rejected = restore_previous_model_runtime(agent, handle, profile_home=home)
    assert rejected.status == "rejected"


def test_failed_once_restore_disposes_retained_previous_runtime(
    monkeypatch, tmp_path
):
    home = tmp_path / "profile"
    _write_config(home)
    monkeypatch.setenv("ORIA_CORE_HOME", str(home))
    agent = _Agent()
    old_client = agent.client
    cli_obj = _CLI(agent)
    cli_obj._pending_model_switch_note = None
    printed: list[str] = []
    cli_mod = _patch_cli_switch_dependencies(monkeypatch, _result(), printed)

    cli_mod.OriaCoreCLI._handle_model_switch(
        cli_obj, "/model qa-proxy/model --provider qa-proxy --once"
    )
    handle = cli_obj._pending_one_turn_model_restore
    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.restore_previous_model_runtime",
        lambda *_args, **_kwargs: ModelRuntimeSwitchOutcome(
            status="stale",
            route=ModelRouteIdentity(
                "qa-proxy/model",
                "qa-proxy",
                "https://qa.example/v1",
                "chat_completions",
            ),
            config_revision="revision",
            install_generation=1,
            error_code="stale_generation",
            error_message="Model runtime request became stale.",
        ),
    )

    outcome = cli_mod.OriaCoreCLI._restore_one_turn_model_runtime(cli_obj, handle)

    assert outcome.status == "stale"
    assert cli_obj._pending_one_turn_model_restore is None
    assert old_client.close_count == 1
    rejected = restore_previous_model_runtime(agent, handle, profile_home=home)
    assert rejected.status == "rejected"


def _install_once_for_exit(monkeypatch, tmp_path):
    home = tmp_path / "profile"
    _write_config(home)
    monkeypatch.setenv("ORIA_CORE_HOME", str(home))
    agent = _Agent()
    old_client = agent.client
    cli_obj = _CLI(agent)
    cli_obj._pending_model_switch_note = None
    cli_obj._pending_resume_sessions = None
    printed: list[str] = []
    cli_mod = _patch_cli_switch_dependencies(monkeypatch, _result(), printed)
    cli_mod.OriaCoreCLI._handle_model_switch(
        cli_obj, "/model qa-proxy/model --provider qa-proxy --once"
    )
    return cli_mod, cli_obj, agent, old_client, agent.client


@pytest.mark.parametrize("exit_path", ["command", "single_query_cleanup"])
def test_exit_paths_dispose_pending_once_and_close_owner_exactly_once(
    exit_path, monkeypatch, tmp_path
):
    cli_mod, cli_obj, agent, old_client, candidate = _install_once_for_exit(
        monkeypatch, tmp_path
    )
    cli_obj._release_active_session = lambda: None
    monkeypatch.setattr(
        cli_mod, "_notify_single_query_session_finalize", lambda *_args, **_kwargs: None
    )
    old_ref = cli_mod._active_agent_ref
    old_done = cli_mod._cleanup_done
    cli_mod._active_agent_ref = agent
    cli_mod._cleanup_done = False
    try:
        if exit_path == "command":
            assert cli_mod.OriaCoreCLI._cmd_exit(cli_obj, "/exit") is False
            cli_mod._run_cleanup(notify_session_finalize=False)
            assert cli_mod.OriaCoreCLI._cmd_exit(cli_obj, "/exit") is False
            cli_mod._run_cleanup(notify_session_finalize=False)
        else:
            cli_mod._finalize_single_query(cli_obj)
            cli_mod._finalize_single_query(cli_obj)

        assert cli_obj._pending_one_turn_model_restore is None
        assert old_client.close_count == 1
        assert candidate.close_count == 1
        assert agent.close_calls == 1
    finally:
        cli_mod._active_agent_ref = old_ref
        cli_mod._cleanup_done = old_done


def test_cleanup_after_completed_once_restore_does_not_double_close(
    monkeypatch, tmp_path
):
    cli_mod, cli_obj, agent, old_client, candidate = _install_once_for_exit(
        monkeypatch, tmp_path
    )
    cli_obj._release_active_session = lambda: None
    monkeypatch.setattr(
        cli_mod, "_notify_single_query_session_finalize", lambda *_args, **_kwargs: None
    )
    handle = cli_obj._pending_one_turn_model_restore
    restored = cli_mod.OriaCoreCLI._restore_one_turn_model_runtime(cli_obj, handle)
    assert restored.status == "session_only"
    old_ref = cli_mod._active_agent_ref
    old_done = cli_mod._cleanup_done
    cli_mod._active_agent_ref = agent
    cli_mod._cleanup_done = False
    try:
        cli_mod._finalize_single_query(cli_obj)
        cli_mod._finalize_single_query(cli_obj)

        assert cli_obj._pending_one_turn_model_restore is None
        assert candidate.close_count == 1
        assert old_client.close_count == 1
        assert agent.close_calls == 1
    finally:
        cli_mod._active_agent_ref = old_ref
        cli_mod._cleanup_done = old_done


def test_agentless_session_and_once_are_rejected_without_cli_mutation(
    monkeypatch, tmp_path
):
    home = tmp_path / "profile"
    _write_config(home)
    monkeypatch.setenv("ORIA_CORE_HOME", str(home))
    result = _result()

    for scope in ("session", "once"):
        cli_obj = _CLI(None)
        before = _snapshot(cli_obj)
        printed: list[str] = []
        cli_mod = _patch_cli_switch_dependencies(monkeypatch, result, printed)

        outcome = cli_mod.OriaCoreCLI._execute_resolved_model_switch(
            cli_obj, result, scope=scope
        )

        assert outcome.status == "rejected"
        assert outcome.error_code == "agent_required"
        assert _snapshot(cli_obj) == before
        assert "✓ Model switched" not in "\n".join(printed)


@pytest.mark.parametrize("flag", ["--session", "--once"])
def test_typed_agentless_live_scope_rejects_before_any_resolution_read(
    flag, monkeypatch, tmp_path
):
    home = tmp_path / "profile"
    _write_config(home)
    monkeypatch.setenv("ORIA_CORE_HOME", str(home))
    cli_obj = _CLI(None)
    before = _snapshot(cli_obj)
    printed: list[str] = []
    reads: list[str] = []

    def forbidden(name):
        def fail(*_args, **_kwargs):
            reads.append(name)
            raise AssertionError(f"agentless {flag} reached {name}")

        return fail

    import cli as cli_mod

    monkeypatch.setattr(
        cli_mod, "_cprint", lambda value="", **_kw: printed.append(str(value))
    )
    monkeypatch.setattr(
        "oria_core_cli.inventory.load_picker_context", forbidden("inventory")
    )
    monkeypatch.setattr(
        "oria_core_cli.model_switch.switch_model", forbidden("model resolver")
    )
    monkeypatch.setattr(
        "oria_core_cli.config.load_config", forbidden("config")
    )
    monkeypatch.setattr(
        "agent.credential_pool.load_pool", forbidden("credentials")
    )

    outcome = cli_mod.OriaCoreCLI._handle_model_switch(
        cli_obj, f"/model qa-proxy/model {flag}"
    )

    assert outcome is None
    assert reads == []
    assert _snapshot(cli_obj) == before
    assert "live Agent" in "\n".join(printed)


def test_new_session_adopts_current_exact_route_when_cached_model_is_unchanged(
    monkeypatch, tmp_path
):
    from tests.oria_core_cli.test_cli_new_session import _make_cli

    home = tmp_path / "profile"
    monkeypatch.setenv("ORIA_CORE_HOME", str(home))
    old_config = {
        "providers": {
            "old-provider": {
                **_provider("old-provider", "https://old.example/v1"),
                "models": {"shared-model": {}},
            },
            "qa-proxy": {
                **_provider("qa-proxy", "https://qa.example/v2"),
                "models": {"shared-model": {}},
            },
        },
        "model": {
            "default": "shared-model",
            "provider": "old-provider",
            "base_url": "https://old.example/v1",
            "api_mode": "anthropic_messages",
        },
        "agent": {},
    }
    home.mkdir(parents=True, exist_ok=True)
    (home / "config.yaml").write_text(
        yaml.safe_dump(old_config), encoding="utf-8"
    )
    cli_obj = _make_cli()
    agent = _Agent()
    agent.model = "shared-model"
    agent.provider = "old-provider"
    agent.requested_provider = "old-provider"
    agent.base_url = "https://old.example/v1"
    agent.api_mode = "anthropic_messages"
    agent.session_id = cli_obj.session_id
    agent.session_start = cli_obj.session_start
    agent.reasoning_config = None
    agent.reset_session_state = lambda: None
    cli_obj.agent = agent
    cli_obj.model = agent.model
    cli_obj.provider = agent.provider
    cli_obj.requested_provider = agent.provider
    cli_obj.api_key = agent.api_key
    cli_obj.base_url = agent.base_url
    cli_obj.api_mode = agent.api_mode
    cli_obj._explicit_api_key = agent.api_key
    cli_obj._explicit_base_url = agent.base_url
    cli_obj._pending_one_turn_model_restore = None
    cli_obj.conversation_history = []

    current_config = {
        **old_config,
        "model": {
            "default": "shared-model",
            "provider": "qa-proxy",
            "base_url": "https://qa.example/v2",
            "api_mode": "chat_completions",
        },
    }
    expected_yaml = yaml.safe_dump(current_config)
    (home / "config.yaml").write_text(expected_yaml, encoding="utf-8")
    monkeypatch.setattr(
        "oria_core_cli.models_validate.validate_requested_model",
        lambda *_args, **_kwargs: {
            "accepted": True,
            "persist": True,
            "recognized": True,
            "message": "",
        },
    )
    monkeypatch.setattr(
        "oria_core_cli.runtime_provider.resolve_runtime_provider",
        lambda **kwargs: {
            "provider": kwargs.get("requested") or "qa-proxy",
            "api_key": kwargs.get("explicit_api_key") or "target-secret",
            "base_url": kwargs.get("explicit_base_url")
            or "https://qa.example/v2",
            "api_mode": "chat_completions",
        },
    )

    cli_obj.new_session(silent=True)

    assert (agent.model, agent.provider, agent.base_url, agent.api_mode) == (
        "shared-model",
        "qa-proxy",
        "https://qa.example/v2",
        "chat_completions",
    )
    assert (cli_obj.model, cli_obj.provider, cli_obj.base_url, cli_obj.api_mode) == (
        "shared-model",
        "qa-proxy",
        "https://qa.example/v2",
        "chat_completions",
    )
    assert len(agent.created_clients) == 1
    assert (home / "config.yaml").read_text(encoding="utf-8") == expected_yaml

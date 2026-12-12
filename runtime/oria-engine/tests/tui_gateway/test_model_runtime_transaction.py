"""TUI/Desktop Gateway contracts for transactional model-runtime switches."""

from __future__ import annotations

import dataclasses
import json
import threading
from pathlib import Path

import pytest
import oria_core_yaml as yaml

from agent.model_runtime import (
    ModelRouteIdentity,
    PreviousRuntimeHandle,
    close_model_runtime_owner,
)
from oria_core_cli.model_runtime_transaction import ModelRuntimeSwitchOutcome
from oria_core_cli.model_switch import ModelSwitchResult
from tui_gateway import server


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
        self.switch_calls = 0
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

    def switch_model(self, **kwargs):
        self.switch_calls += 1
        self.model = kwargs["new_model"]
        self.provider = kwargs["new_provider"]
        raise AssertionError("TUI must not call the compatibility switch")

    def close(self):
        self.close_calls += 1
        close_model_runtime_owner(self)
        client = self.client
        self.client = None
        if client is not None:
            client.close()


def _provider(name: str, api: str) -> dict[str, object]:
    return {
        "name": name,
        "api": api,
        "transport": "openai_chat",
        "default_model": f"{name}/model",
        "models": {f"{name}/model": {}},
    }


def _write_config(home: Path, *, old_model: str = "old-model") -> None:
    config = {
        "providers": {
            "old-provider": _provider(
                "old-provider", "https://old.example/v1"
            ),
            "qa-proxy": _provider("qa-proxy", "https://qa.example/v1"),
        },
        "model": {
            "default": old_model,
            "provider": "old-provider",
            "base_url": "https://old.example/v1",
            "api_mode": "chat_completions",
            "context_length": 77_777,
            "fallbacks": ["preserve/model"],
        },
    }
    home.mkdir(parents=True, exist_ok=True)
    (home / "config.yaml").write_text(
        yaml.safe_dump(config), encoding="utf-8"
    )


def _write_key_env_config(home: Path) -> None:
    config = {
        "providers": {
            "secure-proxy": {
                "name": "Secure Proxy",
                "api": "https://secure.example/v1",
                "key_env": "SECURE_PROXY_KEY",
                "transport": "openai_chat",
                "default_model": "secure/model",
                "models": {"secure/model": {}},
            }
        },
        "model": {"default": "secure/model", "provider": "secure-proxy"},
    }
    home.mkdir(parents=True, exist_ok=True)
    (home / "config.yaml").write_text(
        yaml.safe_dump(config), encoding="utf-8"
    )


def _write_api_key_ref_config(home: Path) -> None:
    config = {
        "providers": {
            "secure-proxy": {
                "name": "Secure Proxy",
                "api": "https://secure.example/v1",
                "api_key": "${SECURE_PROXY_KEY}",
                "transport": "openai_chat",
                "default_model": "secure/model",
                "models": {"secure/model": {}},
            }
        },
        "model": {"default": "secure/model", "provider": "secure-proxy"},
    }
    home.mkdir(parents=True, exist_ok=True)
    (home / "config.yaml").write_text(
        yaml.safe_dump(config), encoding="utf-8"
    )


def _result() -> ModelSwitchResult:
    return ModelSwitchResult(
        success=True,
        new_model="qa-proxy/model",
        target_provider="qa-proxy",
        provider_changed=True,
        api_key="target-secret",
        base_url="https://qa.example/v1",
        api_mode="chat_completions",
        provider_label="QA Proxy",
        is_global=True,
    )


def _session(agent: _Agent | None, profile_home: Path) -> dict:
    return {
        "agent": agent,
        "session_key": "session-key",
        "profile_home": str(profile_home),
        "history": [
            {"role": "user", "content": "keep"},
            {"role": "assistant", "content": "exact"},
        ],
        "history_lock": threading.Lock(),
        "history_version": 0,
        "running": False,
        "slash_worker": None,
        "model_override": {
            "model": "old-model",
            "provider": "old-provider",
            "base_url": "https://old.example/v1",
            "api_mode": "chat_completions",
        },
    }


@pytest.fixture(autouse=True)
def _clean_sessions():
    server._sessions.clear()
    yield
    server._sessions.clear()


def _patch_resolved_switch(monkeypatch) -> None:
    monkeypatch.setattr(
        "oria_core_cli.model_switch.switch_model", lambda **_kwargs: _result()
    )
    monkeypatch.setattr(
        "oria_core_cli.model_cost_guard.expensive_model_warning",
        lambda *_args, **_kwargs: None,
    )


def _patch_agent_build_shell(monkeypatch) -> None:
    monkeypatch.setattr(
        "tui_gateway.entry.ensure_mcp_discovery_started", lambda: None
    )
    monkeypatch.setattr(server, "_wire_callbacks", lambda _sid: None)
    monkeypatch.setattr(server, "_config_model_target", lambda: ("", ""))
    monkeypatch.setattr(server, "_register_approval_notifiers", lambda *_args: None)
    monkeypatch.setattr(server, "_start_notification_poller", lambda *_args: None)
    monkeypatch.setattr(server, "_notify_session_boundary", lambda *_args: None)
    monkeypatch.setattr(server, "_probe_config_health", lambda *_args: None)
    monkeypatch.setattr(server, "_schedule_mcp_late_refresh", lambda *_args: None)
    monkeypatch.setattr(server, "_emit", lambda *_args, **_kwargs: None)


def _patch_prompt_turn_shell(monkeypatch, tmp_path) -> None:
    class _ImmediateThread:
        def __init__(self, target=None, daemon=None, **_kwargs):
            self._target = target

        def start(self):
            if self._target is not None:
                self._target()

        def is_alive(self):
            return False

    monkeypatch.setattr(server.threading, "Thread", _ImmediateThread)
    monkeypatch.setattr(server, "_emit", lambda *_args, **_kwargs: None)
    monkeypatch.setattr(server, "make_stream_renderer", lambda _cols: None)
    monkeypatch.setattr(server, "render_message", lambda _raw, _cols: None)
    monkeypatch.setattr(server, "_wire_callbacks", lambda _sid: None)
    monkeypatch.setattr(server, "_sync_agent_model_with_config", lambda *_args: None)
    monkeypatch.setattr(server, "_session_cwd", lambda _session: str(tmp_path))
    monkeypatch.setattr(server, "_register_session_cwd", lambda _session: None)
    monkeypatch.setattr(
        server, "_set_session_context", lambda *_args, **_kwargs: []
    )
    monkeypatch.setattr(server, "_clear_session_context", lambda _tokens: None)
    monkeypatch.setattr(server, "_session_info", lambda *_args: {})
    monkeypatch.setattr(server, "_get_usage", lambda _agent: {})
    monkeypatch.setattr(
        server, "_sync_session_key_after_compress", lambda *_args, **_kwargs: None
    )
    monkeypatch.setattr(server, "_drain_queued_prompt", lambda *_args: False)
    monkeypatch.setattr(server, "_voice_tts_enabled", lambda: False)
    monkeypatch.setattr(server, "_get_db", lambda: None)
    monkeypatch.setattr(server, "record_turn_start", lambda *_args, **_kwargs: None)
    monkeypatch.setattr(server, "clear_turn_marker", lambda *_args, **_kwargs: None)


def _deferred_outcome(route) -> ModelRuntimeSwitchOutcome:
    return ModelRuntimeSwitchOutcome(
        status="deferred",
        route=ModelRouteIdentity(
            route.model, route.provider, route.base_url, route.api_mode
        ),
        config_revision="deferred-revision",
        install_generation=0,
    )


def _blocked_outcome(status: str) -> ModelRuntimeSwitchOutcome:
    return ModelRuntimeSwitchOutcome(
        status=status,
        route=ModelRouteIdentity(
            "qa-proxy/model",
            "qa-proxy",
            "https://qa.example/v1",
            "chat_completions",
        ),
        config_revision="rev-a",
        install_generation=0,
        error_code=f"{status}_test",
        error_message="Model runtime publication was rejected.",
    )


@pytest.mark.parametrize("status", ["rejected", "stale", "rehydrate_required"])
def test_rejected_live_switch_has_zero_publication_side_effects(
    monkeypatch, tmp_path, status
):
    """A rejected transaction must catch direct mutation or early publication."""
    home = tmp_path / "qa"
    _write_config(home)
    agent = _Agent()
    session = _session(agent, home)
    before_history = list(session["history"])
    before_override = dict(session["model_override"])
    published: list[str] = []
    _patch_resolved_switch(monkeypatch)
    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.execute_model_runtime_switch",
        lambda *_args, **_kwargs: _blocked_outcome(status),
    )
    monkeypatch.setattr(
        server,
        "_restart_slash_worker",
        lambda *_args: published.append("restart"),
    )
    monkeypatch.setattr(
        server,
        "_persist_live_session_runtime",
        lambda *_args: published.append("runtime"),
    )
    monkeypatch.setattr(
        server,
        "_persist_live_session_system_prompt",
        lambda *_args: published.append("prompt"),
    )
    monkeypatch.setattr(
        server,
        "_emit",
        lambda *_args, **_kwargs: published.append("emit"),
    )

    with pytest.raises(ValueError, match="publication was rejected"):
        server._apply_model_switch(
            "sid",
            session,
            "qa-proxy/model --provider qa-proxy --session",
        )

    assert agent.switch_calls == 0
    assert (agent.model, agent.provider) == ("old-model", "old-provider")
    assert session["history"] == before_history
    assert session["model_override"] == before_override
    assert session.get("one_turn_model_restore") is None
    assert published == []


def test_stale_publication_gate_is_not_reported_as_success(monkeypatch, tmp_path):
    home = tmp_path / "qa"
    _write_config(home)
    agent = _Agent()
    session = _session(agent, home)
    before_history = list(session["history"])
    before_override = dict(session["model_override"])
    published: list[str] = []
    _patch_resolved_switch(monkeypatch)
    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.execute_model_runtime_switch",
        lambda _agent, route, **_kwargs: ModelRuntimeSwitchOutcome(
            status="session_only",
            route=ModelRouteIdentity(
                route.model, route.provider, route.base_url, route.api_mode
            ),
            config_revision="rev",
            install_generation=1,
        ),
    )
    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.publish_model_runtime_outcome",
        lambda *_args, **_kwargs: False,
    )
    monkeypatch.setattr(
        server, "_restart_slash_worker", lambda *_args: published.append("restart")
    )
    monkeypatch.setattr(
        server,
        "_persist_live_session_runtime",
        lambda *_args: published.append("runtime"),
    )
    monkeypatch.setattr(
        server,
        "_persist_live_session_system_prompt",
        lambda *_args: published.append("prompt"),
    )
    monkeypatch.setattr(
        server, "_emit", lambda *_args, **_kwargs: published.append("emit")
    )

    with pytest.raises(ValueError, match="superseded"):
        server._apply_model_switch(
            "sid", session, "qa-proxy/model --provider qa-proxy --session"
        )

    assert session["history"] == before_history
    assert session["model_override"] == before_override
    assert published == []


def test_busy_queue_only_latest_generation_can_publish(monkeypatch, tmp_path):
    home = tmp_path / "qa"
    _write_config(home)
    agent = _Agent()
    session = _session(agent, home)
    session["_model_switch_queue_generation"] = 1
    session["pending_model_switch"] = {
        "raw": "first/model --provider qa-proxy --session",
        "confirm_expensive_model": True,
        "display_model": "first/model",
        "display_provider": "qa-proxy",
        "generation": 1,
    }
    published: list[str] = []

    def resolved_switch(*, raw_input, **_kwargs):
        result = _result()
        result.new_model = raw_input
        return result

    def execute(_agent, route, **_kwargs):
        if route.model == "first/model":
            server._queue_model_switch(
                session,
                raw="second/model --provider qa-proxy --session",
                confirm_expensive_model=True,
                display_model="second/model",
                display_provider="qa-proxy",
            )
        return ModelRuntimeSwitchOutcome(
            status="session_only",
            route=ModelRouteIdentity(
                route.model, route.provider, route.base_url, route.api_mode
            ),
            config_revision="rev",
            install_generation=1,
        )

    monkeypatch.setattr("oria_core_cli.model_switch.switch_model", resolved_switch)
    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.execute_model_runtime_switch", execute
    )
    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.publish_model_runtime_outcome",
        lambda _agent, _outcome, publish: publish() is None,
    )
    monkeypatch.setattr(
        server, "_restart_slash_worker", lambda *_args: published.append("restart")
    )
    monkeypatch.setattr(
        server,
        "_persist_live_session_runtime",
        lambda *_args: published.append("runtime"),
    )
    monkeypatch.setattr(
        server,
        "_persist_live_session_system_prompt",
        lambda *_args: published.append("prompt"),
    )
    monkeypatch.setattr(
        server, "_emit", lambda *_args, **_kwargs: published.append("emit")
    )

    server._apply_pending_model_switch("sid", session)

    assert published == ["restart", "runtime", "prompt", "emit"]
    assert session["model_override"]["model"] == "second/model"
    markers = [
        item
        for item in session["history"]
        if item.get("display_kind") == "model_switch"
    ]
    assert len(markers) == 1
    assert "second/model" in markers[0]["content"]
    assert "first/model" not in markers[0]["content"]


@pytest.mark.parametrize("scope", ["session", "global"])
def test_busy_queue_reserves_task2_generation_before_install_or_commit(
    monkeypatch, tmp_path, scope
):
    from agent.model_runtime import ModelRuntimePreparationError
    from oria_core_cli import model_runtime_transaction as transaction

    home = tmp_path / "qa"
    _write_config(home)
    agent = _Agent()
    session = _session(agent, home)
    server._sessions["sid"] = session
    original_prepare = transaction.prepare_model_runtime

    def resolved_switch(*, raw_input, **_kwargs):
        return dataclasses.replace(_result(), new_model=raw_input)

    def prepare(*args, **kwargs):
        route = args[1]
        if route.model == "second/model":
            raise ModelRuntimePreparationError("second request rejected")
        prepared = original_prepare(*args, **kwargs)
        suffix = " --global" if scope == "global" else " --session"
        server._queue_model_switch(
            session,
            raw=f"second/model --provider qa-proxy{suffix}",
            confirm_expensive_model=True,
            display_model="second/model",
            display_provider="qa-proxy",
        )
        return prepared

    monkeypatch.setattr("oria_core_cli.model_switch.switch_model", resolved_switch)
    monkeypatch.setattr(transaction, "prepare_model_runtime", prepare)
    monkeypatch.setattr(server, "_restart_slash_worker", lambda *_args: None)
    monkeypatch.setattr(server, "_persist_live_session_runtime", lambda *_args: None)
    monkeypatch.setattr(
        server, "_persist_live_session_system_prompt", lambda *_args: None
    )
    monkeypatch.setattr(server, "_emit", lambda *_args, **_kwargs: None)
    suffix = " --global" if scope == "global" else " --session"
    server._queue_model_switch(
        session,
        raw=f"first/model --provider qa-proxy{suffix}",
        confirm_expensive_model=True,
        display_model="first/model",
        display_provider="qa-proxy",
    )

    server._apply_pending_model_switch("sid", session)

    assert (agent.model, agent.provider) == ("old-model", "old-provider")
    config = yaml.safe_load((home / "config.yaml").read_text(encoding="utf-8"))
    assert config["model"]["default"] == "old-model"
    assert session["model_override"]["model"] == "old-model"


def test_concurrent_busy_rpc_queue_keeps_latest_ticket_and_pending_atomic(
    monkeypatch, tmp_path
):
    from oria_core_cli import model_runtime_transaction as transaction

    home = tmp_path / "qa"
    _write_config(home)
    agent = _Agent()
    session = _session(agent, home)
    session["running"] = True
    server._sessions["sid"] = session
    first_reserved = threading.Event()
    release_first = threading.Event()
    second_started = threading.Event()
    original_reserve = transaction.reserve_model_runtime_switch

    def reserve(*args, **kwargs):
        ticket = original_reserve(*args, **kwargs)
        if ticket.request_generation == 1:
            first_reserved.set()
            assert release_first.wait(timeout=5)
        return ticket

    monkeypatch.setattr(transaction, "reserve_model_runtime_switch", reserve)
    responses: dict[str, dict] = {}

    def request(label: str, model: str) -> None:
        if label == "second":
            second_started.set()
        responses[label] = server.handle_request(
            {
                "id": label,
                "method": "config.set",
                "params": {
                    "session_id": "sid",
                    "key": "model",
                    "value": f"{model} --provider qa-proxy --session",
                    "confirm_expensive_model": True,
                },
            }
        )

    first = threading.Thread(target=request, args=("first", "first/model"))
    second = threading.Thread(target=request, args=("second", "second/model"))
    first.start()
    assert first_reserved.wait(timeout=5)
    second.start()
    assert second_started.wait(timeout=5)
    # In the broken implementation request 2 can reserve and store while
    # request 1 is paused between its Task 2 ticket and session publication.
    # A bounded release also lets the atomic implementation linearize request
    # 1 first, then request 2, without a negative timing assertion.
    release_timer = threading.Timer(2.0, release_first.set)
    release_timer.start()
    first.join(timeout=5)
    second.join(timeout=5)
    release_timer.cancel()

    assert not first.is_alive()
    assert not second.is_alive()
    assert responses["first"]["result"]["deferred"] is True
    assert responses["second"]["result"]["deferred"] is True
    pending = session["pending_model_switch"]
    assert pending["raw"].startswith("second/model ")
    assert pending["request_ticket"].request_generation == 2

    def resolved_switch(*, raw_input, **_kwargs):
        return dataclasses.replace(_result(), new_model=raw_input)

    monkeypatch.setattr("oria_core_cli.model_switch.switch_model", resolved_switch)
    monkeypatch.setattr(
        "oria_core_cli.model_cost_guard.expensive_model_warning",
        lambda *_args, **_kwargs: None,
    )
    monkeypatch.setattr(server, "_restart_slash_worker", lambda *_args: None)
    monkeypatch.setattr(server, "_persist_live_session_runtime", lambda *_args: None)
    monkeypatch.setattr(
        server, "_persist_live_session_system_prompt", lambda *_args: None
    )
    monkeypatch.setattr(server, "_emit", lambda *_args, **_kwargs: None)
    session["running"] = False

    server._apply_pending_model_switch("sid", session)

    assert (agent.model, agent.provider) == ("second/model", "qa-proxy")
    assert "pending_model_switch" not in session


def test_busy_config_global_preserves_requested_scope(monkeypatch, tmp_path):
    home = tmp_path / "qa"
    _write_config(home)
    session = _session(_Agent(), home)
    session["running"] = True
    server._sessions["sid"] = session

    response = server.handle_request(
        {
            "id": "config.set",
            "method": "config.set",
            "params": {
                "session_id": "sid",
                "key": "model",
                "value": "qa-proxy/model --provider qa-proxy --global",
            },
        }
    )

    assert response["result"]["scope"] == "global"
    assert session["pending_model_switch"]["raw"].endswith("--global")


@pytest.mark.parametrize("turn_mode", ["success", "error", "cancelled"])
def test_busy_once_is_claimed_and_restored_by_same_turn_finally(
    monkeypatch, tmp_path, turn_mode
):
    home = tmp_path / "qa"
    _write_config(home)
    agent = _Agent()
    session = _session(agent, home)
    session["running"] = True
    server._sessions["sid"] = session
    seen_models: list[str] = []
    turn_count = 0

    def run_conversation(_prompt, **_kwargs):
        nonlocal turn_count
        turn_count += 1
        seen_models.append(agent.model)
        if turn_count == 1 and turn_mode == "error":
            raise RuntimeError("turn failed")
        if turn_count == 1 and turn_mode == "cancelled":
            return {
                "final_response": "",
                "messages": list(session["history"]),
                "failed": True,
                "error": "cancelled",
            }
        return {"final_response": "ok", "messages": list(session["history"])}

    agent.run_conversation = run_conversation
    _patch_prompt_turn_shell(monkeypatch, tmp_path)
    _patch_resolved_switch(monkeypatch)
    monkeypatch.setattr(server, "_restart_slash_worker", lambda *_args: None)
    monkeypatch.setattr(server, "_persist_live_session_runtime", lambda *_args: None)
    monkeypatch.setattr(
        server, "_persist_live_session_system_prompt", lambda *_args: None
    )
    server._queue_model_switch(
        session,
        raw="qa-proxy/model --provider qa-proxy --once",
        confirm_expensive_model=True,
        display_model="qa-proxy/model",
        display_provider="qa-proxy",
    )

    server._run_prompt_submit("rid-1", "sid", session, "turn one")

    assert seen_models == ["qa-proxy/model"]
    assert (agent.model, agent.provider) == ("old-model", "old-provider")
    assert session.get("one_turn_model_restore") is None
    assert len(agent.created_clients) == 1
    assert agent.created_clients[0].close_count == 1

    session["running"] = True
    server._run_prompt_submit("rid-2", "sid", session, "turn two")

    assert seen_models == ["qa-proxy/model", "old-model"]
    assert (agent.model, agent.provider) == ("old-model", "old-provider")
    assert session.get("one_turn_model_restore") is None
    assert agent.created_clients[0].close_count == 1


def test_live_global_switch_uses_exact_session_profile_and_publishes_secret_free(
    monkeypatch, tmp_path
):
    launch_home = tmp_path / "launch"
    qa_home = tmp_path / "profiles" / "qa"
    _write_config(launch_home, old_model="launch-model")
    _write_config(qa_home, old_model="old-model")
    monkeypatch.setenv("ORIA_CORE_HOME", str(launch_home))
    monkeypatch.setattr(server, "_oria_core_home", launch_home)
    agent = _Agent()
    session = _session(agent, qa_home)
    server._sessions["sid"] = session
    _patch_resolved_switch(monkeypatch)
    monkeypatch.setattr(server, "_restart_slash_worker", lambda *_args: None)
    monkeypatch.setattr(server, "_persist_live_session_runtime", lambda *_args: None)
    monkeypatch.setattr(
        server, "_persist_live_session_system_prompt", lambda *_args: None
    )
    monkeypatch.setattr(server, "_emit", lambda *_args, **_kwargs: None)

    response = server.handle_request(
        {
            "id": "switch",
            "method": "config.set",
            "params": {
                "session_id": "sid",
                "key": "model",
                "value": "qa-proxy/model --provider qa-proxy --global",
            },
        }
    )

    assert response["result"] == {
        "key": "model",
        "value": "qa-proxy/model",
        "warning": "",
        "confirm_required": False,
        "confirm_message": "",
        "scope": "global",
    }
    assert agent.switch_calls == 0
    assert (agent.model, agent.provider, agent.base_url, agent.api_mode) == (
        "qa-proxy/model",
        "qa-proxy",
        "https://qa.example/v1",
        "chat_completions",
    )
    launch = yaml.safe_load(
        (launch_home / "config.yaml").read_text(encoding="utf-8")
    )
    named = yaml.safe_load((qa_home / "config.yaml").read_text(encoding="utf-8"))
    assert launch["model"]["default"] == "launch-model"
    assert named["model"] == {
        "default": "qa-proxy/model",
        "provider": "qa-proxy",
        "base_url": "https://qa.example/v1",
        "api_mode": "chat_completions",
        "context_length": None,
        "fallbacks": ["preserve/model"],
    }
    assert session["model_override"] == {
        "model": "qa-proxy/model",
        "provider": "qa-proxy",
        "base_url": "https://qa.example/v1",
        "api_mode": "chat_completions",
    }
    assert "target-secret" not in repr(response)
    assert "target-secret" not in repr(session["model_override"])


def test_named_profile_switch_resolves_key_env_from_profile_secret_scope(
    monkeypatch, tmp_path
):
    launch_home = tmp_path / "launch"
    named_home = tmp_path / "profiles" / "qa"
    _write_key_env_config(launch_home)
    _write_key_env_config(named_home)
    (named_home / ".env").write_text(
        "SECURE_PROXY_KEY=named-secret\n", encoding="utf-8"
    )
    monkeypatch.setenv("ORIA_CORE_HOME", str(launch_home))
    monkeypatch.setenv("SECURE_PROXY_KEY", "launch-secret")
    monkeypatch.setattr(server, "_oria_core_home", launch_home)
    captured: list[str] = []
    session = _session(None, named_home)

    def execute(_agent, route, **_kwargs):
        captured.append(route.api_key)
        return ModelRuntimeSwitchOutcome(
            status="deferred",
            route=ModelRouteIdentity(
                route.model, route.provider, route.base_url, route.api_mode
            ),
            config_revision="named-revision",
            install_generation=0,
        )

    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.execute_model_runtime_switch", execute
    )
    result = server._apply_model_switch(
        "sid",
        session,
        "secure/model --provider secure-proxy --session",
        confirm_expensive_model=True,
    )

    assert result["deferred"] is True
    assert captured == ["named-secret"]
    assert "named-secret" not in repr(session)
    assert "launch-secret" not in repr(session)


def test_profile_scoped_handler_binds_named_profile_secret_scope(
    monkeypatch, tmp_path
):
    from agent import secret_scope

    launch_home = tmp_path / "launch"
    named_home = tmp_path / "profiles" / "qa"
    launch_home.mkdir(parents=True)
    named_home.mkdir(parents=True)
    (named_home / ".env").write_text(
        "SECURE_PROXY_KEY=named-secret\n", encoding="utf-8"
    )
    monkeypatch.setenv("ORIA_CORE_HOME", str(launch_home))
    monkeypatch.setenv("SECURE_PROXY_KEY", "launch-secret")
    monkeypatch.setattr(server, "_profile_home", lambda _profile: named_home)

    @server._profile_scoped
    def read_scoped_secret(_rid, _params):
        return secret_scope.get_secret("SECURE_PROXY_KEY")

    captured = read_scoped_secret("rid", {"profile": "qa"})

    assert captured == "named-secret"


def test_named_profile_switch_missing_key_env_fails_closed(monkeypatch, tmp_path):
    launch_home = tmp_path / "launch"
    named_home = tmp_path / "profiles" / "qa"
    _write_key_env_config(launch_home)
    _write_key_env_config(named_home)
    monkeypatch.setenv("ORIA_CORE_HOME", str(launch_home))
    monkeypatch.setenv("SECURE_PROXY_KEY", "launch-secret")
    monkeypatch.setattr(server, "_oria_core_home", launch_home)
    coordinator_calls: list[str] = []
    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.execute_model_runtime_switch",
        lambda *_args, **_kwargs: coordinator_calls.append("called"),
    )
    with pytest.raises(ValueError) as exc_info:
        server._apply_model_switch(
            "sid",
            _session(None, named_home),
            "secure/model --provider secure-proxy --session",
            confirm_expensive_model=True,
        )

    assert coordinator_calls == []
    assert "launch-secret" not in str(exc_info.value)


def test_named_profile_api_key_reference_cannot_fall_back_to_launch_env(
    monkeypatch, tmp_path
):
    launch_home = tmp_path / "launch"
    named_home = tmp_path / "profiles" / "qa"
    _write_api_key_ref_config(launch_home)
    _write_api_key_ref_config(named_home)
    monkeypatch.setenv("ORIA_CORE_HOME", str(launch_home))
    monkeypatch.setenv("SECURE_PROXY_KEY", "launch-api-ref-secret")
    monkeypatch.setattr(server, "_oria_core_home", launch_home)
    coordinator_calls: list[str] = []
    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.execute_model_runtime_switch",
        lambda *_args, **_kwargs: coordinator_calls.append("called"),
    )

    with pytest.raises(ValueError) as exc_info:
        server._apply_model_switch(
            "sid",
            _session(None, named_home),
            "secure/model --provider secure-proxy --session",
            confirm_expensive_model=True,
        )

    assert coordinator_calls == []
    assert "launch-api-ref-secret" not in str(exc_info.value)


def test_named_profile_builtin_provider_cannot_use_launch_env(
    monkeypatch, tmp_path
):
    launch_home = tmp_path / "launch"
    named_home = tmp_path / "profiles" / "qa"
    _write_config(launch_home)
    _write_config(named_home)
    monkeypatch.setenv("ORIA_CORE_HOME", str(launch_home))
    monkeypatch.setenv("OPENROUTER_API_KEY", "launch-built-in-secret")
    monkeypatch.setattr(server, "_oria_core_home", launch_home)
    coordinator_calls: list[str] = []
    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.execute_model_runtime_switch",
        lambda *_args, **_kwargs: coordinator_calls.append("called"),
    )

    with pytest.raises(ValueError) as exc_info:
        server._apply_model_switch(
            "sid",
            _session(None, named_home),
            "openai/gpt-4o --provider openrouter --session",
            confirm_expensive_model=True,
        )

    assert coordinator_calls == []
    assert "launch-built-in-secret" not in str(exc_info.value)


def test_named_profile_builtin_provider_accepts_its_auth_pool(
    monkeypatch, tmp_path
):
    from oria_core_cli import runtime_provider
    from oria_core_constants import get_oria_core_home

    launch_home = tmp_path / ".oria-core"
    named_home = launch_home / "profiles" / "qa"
    _write_config(launch_home)
    _write_config(named_home)
    launch_token = "launch-pool-token"
    named_token = "named-pool-token"

    def write_pool(home: Path, token: str) -> None:
        (home / "auth.json").write_text(
            json.dumps(
                {
                    "version": 1,
                    "credential_pool": {
                        "anthropic": [
                            {
                                "id": f"{home.name}-credential",
                                "label": home.name,
                                "auth_type": "api_key",
                                "priority": 0,
                                "source": "manual",
                                "access_token": token,
                            }
                        ]
                    },
                }
            ),
            encoding="utf-8",
        )

    write_pool(launch_home, launch_token)
    write_pool(named_home, named_token)
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    monkeypatch.setenv("ORIA_CORE_HOME", str(launch_home))
    monkeypatch.setenv("ANTHROPIC_API_KEY", "launch-env-token")
    monkeypatch.setattr(server, "_oria_core_home", launch_home)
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
        "oria_core_cli.model_cost_guard.expensive_model_warning",
        lambda *_args, **_kwargs: None,
    )
    observed_resolution: list[tuple[Path, str, str, str]] = []
    original_resolve = runtime_provider.resolve_runtime_provider

    def resolve(**kwargs):
        runtime = original_resolve(**kwargs)
        observed_resolution.append(
            (
                get_oria_core_home(),
                str(runtime.get("source") or ""),
                str(runtime.get("api_key") or ""),
                str(getattr(runtime.get("credential_pool"), "provider", "")),
            )
        )
        return runtime

    monkeypatch.setattr(runtime_provider, "resolve_runtime_provider", resolve)
    captured_routes = []

    def execute(_agent, route, **_kwargs):
        captured_routes.append(route)
        return _deferred_outcome(route)

    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.execute_model_runtime_switch", execute
    )
    session = _session(None, named_home)

    result = server._apply_model_switch(
        "sid",
        session,
        "claude-sonnet-4-5 --provider anthropic --session",
        confirm_expensive_model=True,
    )

    assert result["deferred"] is True
    assert observed_resolution == [
        (named_home, "manual", named_token, "anthropic")
    ]
    assert len(captured_routes) == 1
    assert captured_routes[0].api_key == named_token
    assert launch_token not in repr(session)
    assert named_token not in repr(session)


def test_named_profile_builtin_provider_cannot_fall_back_to_launch_auth_pool(
    monkeypatch, tmp_path
):
    launch_home = tmp_path / ".oria-core"
    named_home = launch_home / "profiles" / "qa"
    _write_config(launch_home)
    _write_config(named_home)
    launch_token = "launch-auth-pool-token"
    (launch_home / "auth.json").write_text(
        json.dumps(
            {
                "version": 1,
                "credential_pool": {
                    "anthropic": [
                        {
                            "id": "launch-only",
                            "label": "launch",
                            "auth_type": "api_key",
                            "priority": 0,
                            "source": "manual",
                            "access_token": launch_token,
                        }
                    ]
                },
            }
        ),
        encoding="utf-8",
    )
    (named_home / "auth.json").write_text(
        json.dumps({"version": 1, "credential_pool": {}}), encoding="utf-8"
    )
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    monkeypatch.setenv("ORIA_CORE_HOME", str(launch_home))
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    monkeypatch.setattr(server, "_oria_core_home", launch_home)
    monkeypatch.setattr(
        "oria_core_cli.models_validate.validate_requested_model",
        lambda *_args, **_kwargs: {
            "accepted": True,
            "persist": True,
            "recognized": True,
            "message": "",
        },
    )
    coordinator_calls: list[str] = []

    def execute(_agent, route, **_kwargs):
        coordinator_calls.append("called")
        return _deferred_outcome(route)

    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.execute_model_runtime_switch",
        execute,
    )

    with pytest.raises(ValueError) as exc_info:
        server._apply_model_switch(
            "sid",
            _session(None, named_home),
            "claude-sonnet-4-5 --provider anthropic --session",
            confirm_expensive_model=True,
        )

    assert coordinator_calls == []
    assert launch_token not in str(exc_info.value)


def test_main_profile_key_env_keeps_process_environment_fallback(
    monkeypatch, tmp_path
):
    launch_home = tmp_path / "launch"
    _write_key_env_config(launch_home)
    monkeypatch.setenv("ORIA_CORE_HOME", str(launch_home))
    monkeypatch.setenv("SECURE_PROXY_KEY", "main-process-secret")
    monkeypatch.setattr(server, "_oria_core_home", launch_home)
    captured: list[str] = []

    def execute(_agent, route, **_kwargs):
        captured.append(route.api_key)
        return _deferred_outcome(route)

    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.execute_model_runtime_switch", execute
    )

    result = server._apply_model_switch(
        "sid",
        _session(None, launch_home),
        "secure/model --provider secure-proxy --session",
        confirm_expensive_model=True,
    )

    assert result["deferred"] is True
    assert captured == ["main-process-secret"]


def test_immediate_named_config_set_keeps_profile_scope_through_preparation(
    monkeypatch, tmp_path
):
    from agent.secret_scope import get_secret
    from oria_core_cli import model_runtime_transaction as transaction
    from oria_core_constants import get_oria_core_home

    launch_home = tmp_path / "launch"
    named_home = tmp_path / "profiles" / "qa"
    _write_key_env_config(launch_home)
    _write_key_env_config(named_home)
    (named_home / ".env").write_text(
        "SECURE_PROXY_KEY=named-secret\n", encoding="utf-8"
    )
    monkeypatch.setenv("ORIA_CORE_HOME", str(launch_home))
    monkeypatch.setenv("SECURE_PROXY_KEY", "launch-secret")
    monkeypatch.setattr(server, "_oria_core_home", launch_home)
    agent = _Agent()
    session = _session(agent, named_home)
    server._sessions["sid"] = session
    observed: list[tuple[Path, str | None]] = []
    original_prepare = transaction.prepare_model_runtime

    def prepare(*args, **kwargs):
        observed.append((get_oria_core_home(), get_secret("SECURE_PROXY_KEY")))
        return original_prepare(*args, **kwargs)

    monkeypatch.setattr(transaction, "prepare_model_runtime", prepare)
    monkeypatch.setattr(server, "_restart_slash_worker", lambda *_args: None)
    monkeypatch.setattr(server, "_persist_live_session_runtime", lambda *_args: None)
    monkeypatch.setattr(
        server, "_persist_live_session_system_prompt", lambda *_args: None
    )
    monkeypatch.setattr(server, "_emit", lambda *_args, **_kwargs: None)

    response = server.handle_request(
        {
            "id": "config.set",
            "method": "config.set",
            "params": {
                "session_id": "sid",
                "key": "model",
                "value": "secure/model --provider secure-proxy --session",
                "confirm_expensive_model": True,
            },
        }
    )

    assert "error" not in response
    assert observed == [(named_home, "named-secret")]


def test_lazy_model_set_session_is_validated_deferred_and_secret_free(
    monkeypatch, tmp_path
):
    launch_home = tmp_path / "launch"
    qa_home = tmp_path / "profiles" / "qa"
    _write_config(launch_home, old_model="launch-model")
    _write_config(qa_home)
    monkeypatch.setenv("ORIA_CORE_HOME", str(launch_home))
    monkeypatch.setattr(server, "_oria_core_home", launch_home)
    monkeypatch.setattr(server, "_profile_home", lambda name: qa_home if name == "qa" else None)
    monkeypatch.setattr("oria_core_cli.profiles.profile_exists", lambda name: name == "qa")
    session = _session(None, qa_home)
    server._sessions["sid"] = session
    _patch_resolved_switch(monkeypatch)
    monkeypatch.setattr(server, "_model_picker_context", lambda _agent: object())
    monkeypatch.setattr(
        "oria_core_cli.inventory.build_model_options_payload",
        lambda *_args, **_kwargs: {
            "providers": [{"slug": "qa-proxy", "models": ["qa-proxy/model"]}],
            "model": "old-model",
            "provider": "old-provider",
        },
    )
    monkeypatch.setattr(
        server,
        "_start_agent_build",
        lambda *_args: (_ for _ in ()).throw(
            AssertionError("lazy session switch must not build an Agent")
        ),
    )

    response = server.handle_request(
        {
            "id": "model.set",
            "method": "model.set",
            "params": {
                "profile": "qa",
                "session_id": "sid",
                "scope": "session",
                "provider": "qa-proxy",
                "model": "qa-proxy/model",
                "confirm_expensive_model": True,
            },
        }
    )

    assert response["result"] == {
        "provider": "qa-proxy",
        "model": "qa-proxy/model",
        "scope": "session",
        "deferred": True,
        "confirmation_required": False,
        "message": "",
    }
    assert session["agent"] is None
    assert session["model_override"] == {
        "model": "qa-proxy/model",
        "provider": "qa-proxy",
    }
    assert session["_deferred_model_override"] == session["model_override"]
    assert "target-secret" not in repr(session)


def test_lazy_model_set_once_rejects_without_runtime_or_override(
    monkeypatch, tmp_path
):
    qa_home = tmp_path / "qa"
    _write_config(qa_home)
    monkeypatch.setenv("ORIA_CORE_HOME", str(qa_home))
    monkeypatch.setattr(server, "_oria_core_home", qa_home)
    session = _session(None, qa_home)
    session["profile_home"] = None
    server._sessions["sid"] = session
    _patch_resolved_switch(monkeypatch)
    monkeypatch.setattr(server, "_model_picker_context", lambda _agent: object())
    monkeypatch.setattr(
        "oria_core_cli.inventory.build_model_options_payload",
        lambda *_args, **_kwargs: {
            "providers": [{"slug": "qa-proxy", "models": ["qa-proxy/model"]}],
            "model": "old-model",
            "provider": "old-provider",
        },
    )
    before = dict(session["model_override"])

    response = server.handle_request(
        {
            "id": "model.set",
            "method": "model.set",
            "params": {
                "session_id": "sid",
                "scope": "once",
                "provider": "qa-proxy",
                "model": "qa-proxy/model",
                "confirm_expensive_model": True,
            },
        }
    )

    assert response["error"]["code"] == 5001
    assert "live session" in response["error"]["message"]
    assert session["model_override"] == before


def test_lazy_deferred_switch_rejects_while_agent_build_consumes_prior_pick(
    monkeypatch, tmp_path
):
    home = tmp_path / "qa"
    _write_config(home)
    ready = threading.Event()
    entered = threading.Event()
    release = threading.Event()
    session = _session(None, home)
    first = {"model": "first/model", "provider": "qa-proxy"}
    session.update(
        {
            "agent_ready": ready,
            "_deferred_model_override": dict(first),
            "_deferred_model_generation": 1,
            "model_override": dict(first),
        }
    )
    server._sessions["sid"] = session
    _patch_agent_build_shell(monkeypatch)

    def make_agent(*_args, **kwargs):
        entered.set()
        assert release.wait(timeout=5)
        agent = _Agent()
        agent.model = kwargs["model_override"]["model"]
        agent.provider = kwargs["model_override"]["provider"]
        return agent

    second = dataclasses.replace(_result(), new_model="second/model")
    monkeypatch.setattr(server, "_make_agent", make_agent)
    monkeypatch.setattr(
        "oria_core_cli.model_switch.switch_model", lambda **_kwargs: second
    )
    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.execute_model_runtime_switch",
        lambda _agent, route, **_kwargs: _deferred_outcome(route),
    )

    server._start_agent_build("sid", session)
    assert entered.wait(timeout=5)
    try:
        with pytest.raises(ValueError, match="initialization is in progress"):
            server._apply_model_switch(
                "sid",
                session,
                "second/model --provider qa-proxy --session",
                confirm_expensive_model=True,
            )
        assert session["model_override"] == first
    finally:
        release.set()
    assert ready.wait(timeout=5)
    assert session["agent"].model == "first/model"
    assert "_deferred_model_override" not in session


def test_failed_agent_build_keeps_deferred_pick_retriable(monkeypatch, tmp_path):
    home = tmp_path / "qa"
    _write_config(home)
    ready = threading.Event()
    session = _session(None, home)
    first = {"model": "first/model", "provider": "qa-proxy"}
    session.update(
        {
            "agent_ready": ready,
            "_deferred_model_override": dict(first),
            "_deferred_model_generation": 1,
            "model_override": dict(first),
        }
    )
    server._sessions["sid"] = session
    _patch_agent_build_shell(monkeypatch)
    attempts: list[str] = []

    def make_agent(*_args, **kwargs):
        model = kwargs["model_override"]["model"]
        attempts.append(model)
        if len(attempts) == 1:
            raise RuntimeError("first build failed")
        agent = _Agent()
        agent.model = model
        agent.provider = kwargs["model_override"]["provider"]
        return agent

    second = dataclasses.replace(_result(), new_model="second/model")
    monkeypatch.setattr(server, "_make_agent", make_agent)
    monkeypatch.setattr(
        "oria_core_cli.model_switch.switch_model", lambda **_kwargs: second
    )
    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.execute_model_runtime_switch",
        lambda _agent, route, **_kwargs: _deferred_outcome(route),
    )

    server._start_agent_build("sid", session)
    assert ready.wait(timeout=5)
    assert session.get("agent") is None

    result = server._apply_model_switch(
        "sid",
        session,
        "second/model --provider qa-proxy --session",
        confirm_expensive_model=True,
    )
    assert result["deferred"] is True
    server._start_agent_build("sid", session)
    assert ready.wait(timeout=5)

    assert attempts == ["first/model", "second/model"]
    assert session["agent"].model == "second/model"
    assert "_deferred_model_override" not in session


def test_named_deferred_build_does_not_borrow_launch_secret_after_key_removal(
    monkeypatch, tmp_path
):
    from agent.secret_scope import get_secret

    launch_home = tmp_path / "launch"
    named_home = tmp_path / "profiles" / "qa"
    _write_key_env_config(launch_home)
    _write_key_env_config(named_home)
    named_env = named_home / ".env"
    named_env.write_text("SECURE_PROXY_KEY=named-secret\n", encoding="utf-8")
    monkeypatch.setenv("ORIA_CORE_HOME", str(launch_home))
    monkeypatch.setenv("SECURE_PROXY_KEY", "launch-secret")
    monkeypatch.setattr(server, "_oria_core_home", launch_home)
    ready = threading.Event()
    session = _session(None, named_home)
    session.update(
        {
            "agent_ready": ready,
            "_deferred_model_override": {
                "model": "secure/model",
                "provider": "secure-proxy",
            },
            "_deferred_model_generation": 1,
        }
    )
    server._sessions["sid"] = session
    _patch_agent_build_shell(monkeypatch)
    observed: list[str | None] = []

    def make_agent(*_args, **_kwargs):
        observed.append(get_secret("SECURE_PROXY_KEY"))
        raise RuntimeError("credential unavailable")

    monkeypatch.setattr(server, "_make_agent", make_agent)
    # The deferred response carried no credential. Remove the named authority
    # before consumption to prove build-time resolution cannot borrow launch.
    named_env.unlink()

    server._start_agent_build("sid", session)

    assert ready.wait(timeout=5)
    assert observed == [None]
    assert session.get("agent") is None
    assert "launch-secret" not in str(session.get("agent_error"))


def test_once_restore_uses_opaque_handle_without_resolution_or_client_build(
    monkeypatch, tmp_path
):
    home = tmp_path / "qa"
    _write_config(home)
    monkeypatch.setenv("ORIA_CORE_HOME", str(home))
    monkeypatch.setattr(server, "_oria_core_home", home)
    agent = _Agent()
    session = _session(agent, home)
    _patch_resolved_switch(monkeypatch)
    monkeypatch.setattr(server, "_restart_slash_worker", lambda *_args: None)
    monkeypatch.setattr(server, "_persist_live_session_runtime", lambda *_args: None)
    monkeypatch.setattr(
        server, "_persist_live_session_system_prompt", lambda *_args: None
    )
    monkeypatch.setattr(server, "_emit", lambda *_args, **_kwargs: None)

    result = server._apply_model_switch(
        "sid",
        session,
        "qa-proxy/model --provider qa-proxy --once",
    )
    handle = session["one_turn_model_restore"]
    assert result["scope"] == "once"
    assert isinstance(handle, PreviousRuntimeHandle)
    assert "old-secret" not in repr(dataclasses.asdict(handle))
    monkeypatch.setattr(
        "oria_core_cli.runtime_provider.resolve_runtime_provider",
        lambda **_kwargs: (_ for _ in ()).throw(
            AssertionError("restore must not resolve credentials")
        ),
    )
    agent._create_openai_client = lambda *_args, **_kwargs: (
        (_ for _ in ()).throw(AssertionError("restore must not construct a client"))
    )

    outcome = server._restore_one_turn_model_runtime("sid", session, handle)

    assert outcome.status == "session_only"
    assert (agent.model, agent.provider, agent.base_url, agent.api_mode) == (
        "old-model",
        "old-provider",
        "https://old.example/v1",
        "chat_completions",
    )
    markers = [
        item
        for item in session["history"]
        if item.get("display_kind") == "model_switch"
    ]
    assert len(markers) == 1
    assert "old-model" in markers[0]["content"]
    assert "qa-proxy/model" not in markers[0]["content"]


def test_once_restore_unexpected_error_disposes_handle_exactly_once(
    monkeypatch, tmp_path
):
    home = tmp_path / "qa"
    _write_config(home)
    agent = _Agent()
    session = _session(agent, home)
    handle = PreviousRuntimeHandle("opaque", 1)
    disposed: list[PreviousRuntimeHandle] = []
    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.restore_previous_model_runtime",
        lambda *_args, **_kwargs: (_ for _ in ()).throw(RuntimeError("restore boom")),
    )
    monkeypatch.setattr(
        "agent.model_runtime.dispose_previous_model_runtime",
        lambda _agent, retained: disposed.append(retained),
    )

    with pytest.raises(RuntimeError, match="restore boom"):
        server._restore_one_turn_model_runtime("sid", session, handle)

    assert disposed == [handle]


def test_teardown_invalidates_owner_before_late_preparation_can_publish(
    monkeypatch, tmp_path
):
    home = tmp_path / "qa"
    _write_config(home)
    monkeypatch.setenv("ORIA_CORE_HOME", str(home))
    monkeypatch.setattr(server, "_oria_core_home", home)
    entered = threading.Event()
    release = threading.Event()
    agent = _Agent()
    session = _session(agent, home)
    server._sessions["sid"] = session
    _patch_resolved_switch(monkeypatch)
    published: list[str] = []

    def blocked_candidate(kwargs, **_kwargs):
        client = _Client(str(kwargs.get("base_url") or "candidate"))
        agent.created_clients.append(client)
        entered.set()
        assert release.wait(timeout=5)
        return client

    def blocked_compatibility_switch(**kwargs):
        agent.switch_calls += 1
        entered.set()
        assert release.wait(timeout=5)
        agent.model = kwargs["new_model"]
        agent.provider = kwargs["new_provider"]

    agent._create_openai_client = blocked_candidate
    agent.switch_model = blocked_compatibility_switch
    monkeypatch.setattr(
        server,
        "_restart_slash_worker",
        lambda *_args: published.append("restart"),
    )
    monkeypatch.setattr(
        server,
        "_persist_live_session_runtime",
        lambda *_args: published.append("runtime"),
    )
    monkeypatch.setattr(
        server,
        "_persist_live_session_system_prompt",
        lambda *_args: published.append("prompt"),
    )
    monkeypatch.setattr(
        server,
        "_emit",
        lambda *_args, **_kwargs: published.append("emit"),
    )
    errors: list[BaseException] = []

    def switch() -> None:
        try:
            server._apply_model_switch(
                "sid",
                session,
                "qa-proxy/model --provider qa-proxy --session",
            )
        except BaseException as exc:
            errors.append(exc)

    thread = threading.Thread(target=switch)
    thread.start()
    assert entered.wait(timeout=5)
    server._teardown_session(session)
    release.set()
    thread.join(timeout=5)

    assert not thread.is_alive()
    assert errors and "cancelled" in str(errors[0]).lower()
    assert agent.switch_calls == 0
    assert published == []
    assert session.get("one_turn_model_restore") is None
    assert session["model_override"]["model"] == "old-model"
    assert len(agent.created_clients) == 1
    assert agent.created_clients[0].close_count == 1


def test_teardown_consumes_retained_once_handle_exactly_once(monkeypatch, tmp_path):
    home = tmp_path / "qa"
    _write_config(home)
    agent = _Agent()
    old_client = agent.client
    session = _session(agent, home)
    _patch_resolved_switch(monkeypatch)
    monkeypatch.setattr(server, "_restart_slash_worker", lambda *_args: None)
    monkeypatch.setattr(server, "_persist_live_session_runtime", lambda *_args: None)
    monkeypatch.setattr(
        server, "_persist_live_session_system_prompt", lambda *_args: None
    )
    monkeypatch.setattr(server, "_emit", lambda *_args, **_kwargs: None)

    server._apply_model_switch(
        "sid", session, "qa-proxy/model --provider qa-proxy --once"
    )
    new_client = agent.client

    server._teardown_session(session)

    assert session.get("one_turn_model_restore") is None
    assert old_client.close_count == 1
    assert new_client.close_count == 1


def test_lazy_deferred_override_is_consumed_at_agent_creation(
    monkeypatch, tmp_path
):
    home = tmp_path / "qa"
    _write_config(home)
    ready = threading.Event()
    built = threading.Event()
    captured: list[dict] = []
    session = _session(None, home)
    session["agent_ready"] = ready
    session["_deferred_model_override"] = {
        "model": "qa-proxy/model",
        "provider": "qa-proxy",
    }
    server._sessions["sid"] = session

    def make_agent(*_args, **kwargs):
        captured.append(kwargs)
        built.set()
        return _Agent()

    monkeypatch.setattr(server, "_make_agent", make_agent)
    monkeypatch.setattr(
        "tui_gateway.entry.ensure_mcp_discovery_started", lambda: None
    )
    monkeypatch.setattr(server, "_wire_callbacks", lambda _sid: None)
    monkeypatch.setattr(server, "_config_model_target", lambda: ("", ""))
    monkeypatch.setattr(server, "_register_approval_notifiers", lambda *_args: None)
    monkeypatch.setattr(server, "_start_notification_poller", lambda *_args: None)
    monkeypatch.setattr(server, "_notify_session_boundary", lambda *_args: None)
    monkeypatch.setattr(server, "_probe_config_health", lambda *_args: None)
    monkeypatch.setattr(server, "_schedule_mcp_late_refresh", lambda *_args: None)
    monkeypatch.setattr(server, "_emit", lambda *_args, **_kwargs: None)

    server._start_agent_build("sid", session)
    assert built.wait(timeout=2)
    assert ready.wait(timeout=2)

    assert captured[0]["model_override"] == {
        "model": "qa-proxy/model",
        "provider": "qa-proxy",
    }
    assert "_deferred_model_override" not in session

"""Transactional model-runtime preparation and installation contracts."""

from __future__ import annotations

import dataclasses
import gc
import os
import weakref
from dataclasses import replace
from pathlib import Path
from types import MappingProxyType, SimpleNamespace
from typing import Any
from unittest.mock import patch

import pytest

from agent.model_runtime import (
    ModelRoute,
    ModelRuntimeInstallError,
    PreviousRuntimeHandle,
    PreparedRuntimeFields,
    begin_model_runtime_request,
    dispose_prepared_model_runtime,
    dispose_previous_model_runtime,
    install_prepared_model_runtime,
    invalidate_model_runtime_owner,
    prepare_model_runtime,
)


@pytest.fixture(autouse=True)
def _active_profile_home(tmp_path, monkeypatch):
    monkeypatch.setenv("ORIA_CORE_HOME", str(tmp_path))


class _ClosableClient:
    def __init__(self, label: str) -> None:
        self.label = label
        self.close_count = 0

    def close(self) -> None:
        self.close_count += 1


class _FakeCompressor:
    def __init__(self) -> None:
        self.model = "old-model"
        self.context_length = 64_000
        self.base_url = "https://old.example/v1"
        self.api_key = "old-key"
        self.provider = "old-provider"
        self.api_mode = "chat_completions"
        self.threshold_percent = 0.5
        self._config_threshold_percent = 0.5
        self._base_threshold_percent = 0.5
        self.model_thresholds = {}
        self.max_tokens = 4_096
        self.threshold_tokens_cap = None
        self.threshold_tokens = 32_000
        self.summary_target_ratio = 0.25
        self.tail_token_budget = 8_000
        self.max_summary_tokens = 3_200
        self.last_prompt_tokens = 41
        self.last_completion_tokens = 42
        self.last_total_tokens = 83
        self.last_real_prompt_tokens = 40
        self.last_rough_tokens_when_real_prompt_fit = 44
        self.last_compression_rough_tokens = 45
        self._pending_request_rough_tokens = 46

    @staticmethod
    def _effective_threshold_percent(context_length: int, percent: float) -> float:
        return max(percent, 0.75) if context_length < 512_000 else percent

    @staticmethod
    def _compute_threshold_tokens(
        context_length: int, percent: float, max_tokens: int | None = None,
    ) -> int:
        return int((context_length - (max_tokens or 0)) * percent)

    def update_model(self, **_kwargs: Any) -> None:
        raise AssertionError("install must not call the mutating/probing update_model path")


def _make_agent() -> SimpleNamespace:
    old_client = _ClosableClient("old")
    compressor = _FakeCompressor()
    agent = SimpleNamespace(
        model="old-model",
        provider="old-provider",
        requested_provider="old-provider",
        base_url="https://old.example/v1",
        api_mode="chat_completions",
        api_key="old-key",
        client=old_client,
        _anthropic_client=None,
        _anthropic_api_key="",
        _anthropic_base_url=None,
        _is_anthropic_oauth=False,
        _client_kwargs={"api_key": "old-key", "base_url": "https://old.example/v1"},
        _credential_pool=SimpleNamespace(
            provider="old-provider",
            entry_id_for_api_key=lambda _key: "old-entry",
        ),
        _credential_pool_entry_id="old-entry",
        _config_context_length=64_000,
        _use_prompt_caching=False,
        _use_native_cache_layout=False,
        reasoning_config={"effort": "low"},
        context_compressor=compressor,
        _primary_runtime={"model": "old-model"},
        _fallback_chain=[
            {"model": "old-fallback", "provider": "old-provider"},
            {"model": "new-fallback", "provider": "lmstudio"},
            {"model": "kept", "provider": "backup"},
        ],
        _fallback_model={"model": "old-fallback", "provider": "old-provider"},
        _fallback_activated=True,
        _provider_fallback_active=True,
        _provider_fallback_route=("old-model", "old-provider"),
        _hidden_fallback_notice="previous fallback",
        _fallback_index=2,
        _cached_system_prompt="stable-prefix",
        _transport_cache={"wire": object()},
        _stale_response_streak=7,
        _session_db=None,
        session_id=None,
    )
    agent._anthropic_prompt_cache_policy = lambda **_kwargs: (True, True)
    agent._create_openai_client = lambda kwargs, **_meta: _ClosableClient(
        f"new:{kwargs['base_url']}"
    )
    agent._retire_shared_openai_client = lambda client, **_kwargs: client.close()
    return agent


def _snapshot_live_runtime(agent: SimpleNamespace) -> tuple[Any, ...]:
    compressor = agent.context_compressor
    return (
        agent.model,
        agent.provider,
        agent.requested_provider,
        agent.base_url,
        agent.api_mode,
        agent.api_key,
        agent.client,
        agent._anthropic_client,
        agent._anthropic_api_key,
        agent._anthropic_base_url,
        agent._is_anthropic_oauth,
        dict(agent._client_kwargs),
        agent._credential_pool,
        agent._credential_pool_entry_id,
        agent._config_context_length,
        agent._use_prompt_caching,
        agent._use_native_cache_layout,
        dict(agent.reasoning_config),
        dict(agent._primary_runtime),
        tuple(agent._fallback_chain),
        agent._fallback_model,
        agent._fallback_activated,
        agent._provider_fallback_active,
        agent._provider_fallback_route,
        agent._hidden_fallback_notice,
        agent._fallback_index,
        agent._cached_system_prompt,
        dict(agent._transport_cache),
        tuple(sorted(vars(compressor).items())),
    )


def _snapshot_config(base_url: str) -> MappingProxyType:
    return MappingProxyType({
        "providers": {
            "lmstudio": {
                "base_url": base_url,
                "ssl_verify": False,
                "request_timeout_seconds": 37.5,
                "extra_headers": {"X-Snapshot": "yes"},
                "models": {"new-model": {"context_length": 222_222}},
            },
        },
        "model": {"default_headers": {"X-User-Snapshot": "yes"}},
        "agent": {
            "reasoning_effort": "low",
            "reasoning_overrides": {"new-model": "high"},
        },
    })


def _prepare(
    agent: SimpleNamespace, profile_home: Path, *, begin_request: bool = True,
):
    route = ModelRoute(
        model="new-model",
        provider="lmstudio",
        api_key=lambda: "callable-key",
        base_url="http://127.0.0.1:1234/v1",
        api_mode="chat_completions",
    )
    ticket = (
        begin_model_runtime_request(agent)
        if begin_request
        else SimpleNamespace(agent_generation=0, request_generation=1)
    )
    return prepare_model_runtime(
        agent,
        route,
        profile_home=profile_home,
        config_snapshot=_snapshot_config(route.base_url),
        config_revision="rev-a",
        expected_generation=ticket.agent_generation,
        request_generation=ticket.request_generation,
    )


def test_recovery_route_does_not_borrow_launch_secret_for_named_profile(
    tmp_path, monkeypatch
):
    from oria_core_cli.auth import AuthError
    from oria_core_cli.model_runtime_transaction import _resolve_committed_model_route

    launch_home = tmp_path / "launch"
    profile_home = tmp_path / "profiles" / "work"
    launch_home.mkdir()
    profile_home.mkdir(parents=True)
    monkeypatch.setenv("ORIA_CORE_HOME", str(launch_home))
    monkeypatch.setenv("ANTHROPIC_API_KEY", "launch-only-secret")
    monkeypatch.delenv("ANTHROPIC_TOKEN", raising=False)
    monkeypatch.delenv("CLAUDE_CODE_OAUTH_TOKEN", raising=False)
    config = {
        "model": {
            "provider": "anthropic",
            "default": "claude-sonnet-4-5",
        }
    }

    with pytest.raises(AuthError, match="No Anthropic credentials found"):
        _resolve_committed_model_route(profile_home, config)

    launch_route = _resolve_committed_model_route(launch_home, config)
    assert launch_route.api_key == "launch-only-secret"


def test_failed_preparation_leaves_every_live_runtime_field_unchanged(tmp_path):
    agent = _make_agent()
    before = _snapshot_live_runtime(agent)

    def fail_after_recording(kwargs, **_metadata):
        assert kwargs["base_url"] == "http://127.0.0.1:1234/v1"
        assert kwargs["ssl_verify"] is False
        raise RuntimeError("candidate client failed")

    agent._create_openai_client = fail_after_recording
    with patch(
        "oria_core_cli.models_local.ensure_lmstudio_model_loaded",
        return_value=SimpleNamespace(
            context_length=200_000, rejected=False, load_attempted=True,
        ),
    ):
        with pytest.raises(RuntimeError, match="candidate client failed"):
            _prepare(agent, tmp_path, begin_request=False)

    assert _snapshot_live_runtime(agent) == before


def test_preparation_uses_only_snapshot_and_builds_complete_runtime(tmp_path):
    agent = _make_agent()
    captured: dict[str, Any] = {}
    pool = SimpleNamespace(
        provider="lmstudio",
        entry_id_for_api_key=lambda _key: "pool-entry-new",
    )

    def build_client(kwargs, **metadata):
        captured.update(kwargs)
        captured.update(metadata)
        return _ClosableClient("candidate")

    agent._create_openai_client = build_client
    load_result = SimpleNamespace(
        context_length=200_000, rejected=False, load_attempted=True,
    )
    conflicting = {
        "providers": {"lmstudio": {"base_url": "http://127.0.0.1:1234/v1", "ssl_verify": True}},
        "agent": {"reasoning_effort": "none"},
    }

    with (
        patch("agent.credential_pool.load_pool", return_value=pool),
        patch("oria_core_cli.config.load_config", return_value=conflicting),
        patch("oria_core_cli.config.load_config_readonly", return_value=conflicting),
        patch("oria_core_cli.models_local.ensure_lmstudio_model_loaded", return_value=load_result),
        patch("agent.model_metadata.get_model_context_length", return_value=180_000) as context_probe,
        patch("oria_core_cli.timeouts.get_provider_request_timeout", return_value=37.5),
    ):
        prepared = _prepare(agent, tmp_path)

    values = prepared.runtime.values
    assert set(values) == {
        "_reasoning_echo_flag", "_cached_system_prompt", "request_overrides", "runtime_capabilities", "_custom_providers",
        "model",
        "provider",
        "requested_provider",
        "base_url",
        "api_mode",
        "api_key",
        "client",
        "_anthropic_client",
        "_anthropic_api_key",
        "_anthropic_base_url",
        "_is_anthropic_oauth",
        "_client_kwargs",
        "_credential_pool",
        "_credential_pool_entry_id",
        "_config_context_length",
        "_use_prompt_caching",
        "_use_native_cache_layout",
        "reasoning_config",
        "_primary_runtime",
        "_fallback_chain",
        "_fallback_model",
    }
    assert prepared.route.model == "new-model"
    assert prepared.route.provider == "lmstudio"
    assert prepared.route.base_url == "http://127.0.0.1:1234/v1"
    assert prepared.route.api_mode == "chat_completions"
    assert callable(values["api_key"])
    assert values["_credential_pool"] is pool
    assert values["_credential_pool_entry_id"] == "pool-entry-new"
    assert captured["ssl_verify"] is False
    assert captured["default_headers"] == {
        "X-User-Snapshot": "yes",
        "X-Snapshot": "yes",
    }
    assert captured["timeout"] == 37.5
    assert values["_config_context_length"] == 222_222
    assert values["_use_prompt_caching"] is True
    assert values["_use_native_cache_layout"] is True
    assert dict(values["reasoning_config"]) == {"enabled": True, "effort": "high"}
    assert values["_primary_runtime"]["compressor_context_length"] == 180_000
    assert values["_primary_runtime"]["compressor_provider"] == "lmstudio"
    assert values["_fallback_chain"] == ({"model": "kept", "provider": "backup"},)
    assert values["_fallback_model"] == {"model": "kept", "provider": "backup"}
    assert context_probe.call_count == 1


def test_preparation_does_not_mutate_process_proxy_environment(tmp_path, monkeypatch):
    agent = _make_agent()
    route = ModelRoute(
        model="claude-test",
        provider="anthropic",
        api_key="sk-ant-api03-test",
        base_url="https://api.anthropic.com",
        api_mode="anthropic_messages",
    )
    ticket = begin_model_runtime_request(agent)
    monkeypatch.setenv("HTTP_PROXY", "socks://127.0.0.1:7890")
    before = dict(os.environ)
    fake_sdk = SimpleNamespace(
        Anthropic=lambda **_kwargs: _ClosableClient("anthropic-candidate"), Omit=object
    )

    with (
        patch("agent.anthropic_adapter._get_anthropic_sdk", return_value=fake_sdk),
        patch("agent.credential_pool.load_pool", return_value=None),
        patch("agent.model_metadata.get_model_context_length", return_value=200_000),
    ):
        prepared = prepare_model_runtime(
            agent,
            route,
            profile_home=tmp_path,
            config_snapshot={"providers": {}, "model": {}},
            config_revision="rev-a",
            expected_generation=ticket.agent_generation,
            request_generation=ticket.request_generation,
        )

    assert dict(os.environ) == before
    dispose_prepared_model_runtime(prepared)


def test_preparation_preserves_same_route_owned_context_pin(tmp_path):
    agent = _make_agent()
    route = ModelRoute(
        model=agent.model,
        provider=agent.provider,
        api_key=agent.api_key,
        base_url=agent.base_url,
        api_mode=agent.api_mode,
    )
    ticket = begin_model_runtime_request(agent)
    config_snapshot = {
        "providers": {},
        "model": {
            "default": route.model,
            "provider": route.provider,
            "base_url": route.base_url,
            "api_mode": route.api_mode,
            "context_length": 96_000,
        },
    }

    def context_from_pin(*_args, config_context_length=None, **_kwargs):
        return config_context_length or 200_000

    with patch(
        "agent.model_metadata.get_model_context_length",
        side_effect=context_from_pin,
    ):
        prepared = prepare_model_runtime(
            agent,
            route,
            profile_home=tmp_path,
            config_snapshot=config_snapshot,
            config_revision="rev-a",
            expected_generation=ticket.agent_generation,
            request_generation=ticket.request_generation,
        )

    assert prepared.runtime.values["_config_context_length"] == 96_000
    assert prepared.runtime.values["_primary_runtime"][
        "compressor_context_length"
    ] == 96_000
    dispose_prepared_model_runtime(prepared)


def test_install_is_deterministic_and_does_not_construct_or_probe(tmp_path):
    agent = _make_agent()
    with (
        patch("agent.credential_pool.load_pool", return_value=None),
        patch(
            "oria_core_cli.models_local.ensure_lmstudio_model_loaded",
            return_value=SimpleNamespace(context_length=200_000, rejected=False, load_attempted=True),
        ),
        patch("agent.model_metadata.get_model_context_length", return_value=180_000),
    ):
        prepared = _prepare(agent, tmp_path)

    old_client = agent.client
    def fail_client_construction(*_args, **_kwargs):
        raise AssertionError("install constructed a client")

    agent._create_openai_client = fail_client_construction
    with (
        patch("agent.credential_pool.load_pool", side_effect=AssertionError("install loaded pool")),
        patch("oria_core_cli.config.load_config", side_effect=AssertionError("install read config")),
        patch("oria_core_cli.models_local.ensure_lmstudio_model_loaded", side_effect=AssertionError("install loaded model")),
        patch("agent.model_metadata.get_model_context_length", side_effect=AssertionError("install probed context")),
    ):
        installed = install_prepared_model_runtime(
            agent, prepared, expected_generation=prepared.agent_generation,
        )

    assert installed.previous is None
    assert agent.model == "new-model"
    assert agent.provider == "lmstudio"
    assert agent.client is prepared.runtime.values["client"]
    assert agent.context_compressor.model == "new-model"
    assert agent.context_compressor.context_length == 180_000
    assert agent.context_compressor.last_prompt_tokens == 0
    assert agent._transport_cache == {}
    assert agent._fallback_activated is False
    assert agent._provider_fallback_active is False
    assert agent._provider_fallback_route is None
    assert agent._hidden_fallback_notice is None
    assert agent._fallback_index == 0
    assert old_client.close_count == 1


@pytest.mark.parametrize("invalid", ["reused", "profile", "generation", "superseded", "disposed"])
def test_invalid_bundle_rejects_before_any_mutation(tmp_path, monkeypatch, invalid):
    agent = _make_agent()
    with (
        patch("agent.credential_pool.load_pool", return_value=None),
        patch(
            "oria_core_cli.models_local.ensure_lmstudio_model_loaded",
            return_value=SimpleNamespace(context_length=200_000, rejected=False, load_attempted=True),
        ),
        patch("agent.model_metadata.get_model_context_length", return_value=180_000),
    ):
        prepared = _prepare(agent, tmp_path)

    if invalid == "reused":
        install_prepared_model_runtime(agent, prepared, expected_generation=0)
        before = _snapshot_live_runtime(agent)
    else:
        before = _snapshot_live_runtime(agent)
        if invalid == "profile":
            prepared = replace(prepared, profile_home=tmp_path / "other")
        elif invalid == "generation":
            invalidate_model_runtime_owner(agent)
        elif invalid == "superseded":
            begin_model_runtime_request(agent)
        elif invalid == "disposed":
            dispose_prepared_model_runtime(prepared)

    with pytest.raises(ModelRuntimeInstallError):
        install_prepared_model_runtime(agent, prepared, expected_generation=0)
    assert _snapshot_live_runtime(agent) == before


def test_dispose_is_exactly_once_and_closes_only_candidate_resources(tmp_path):
    agent = _make_agent()
    old_client = agent.client
    with (
        patch("agent.credential_pool.load_pool", return_value=None),
        patch(
            "oria_core_cli.models_local.ensure_lmstudio_model_loaded",
            return_value=SimpleNamespace(context_length=200_000, rejected=False, load_attempted=True),
        ),
        patch("agent.model_metadata.get_model_context_length", return_value=180_000),
    ):
        prepared = _prepare(agent, tmp_path)
    candidate = prepared.runtime.values["client"]

    dispose_prepared_model_runtime(prepared)
    dispose_prepared_model_runtime(prepared)

    assert candidate.close_count == 1
    assert old_client.close_count == 0


def test_retain_previous_returns_secret_free_disposable_handle(tmp_path):
    agent = _make_agent()
    old_client = agent.client
    with (
        patch("agent.credential_pool.load_pool", return_value=None),
        patch(
            "oria_core_cli.models_local.ensure_lmstudio_model_loaded",
            return_value=SimpleNamespace(context_length=200_000, rejected=False, load_attempted=True),
        ),
        patch("agent.model_metadata.get_model_context_length", return_value=180_000),
    ):
        prepared = _prepare(agent, tmp_path)

    installed = install_prepared_model_runtime(
        agent, prepared, expected_generation=0, retain_previous=True,
    )
    assert isinstance(installed.previous, PreviousRuntimeHandle)
    assert set(dataclasses.asdict(installed.previous)) == {
        "token",
        "agent_generation",
    }
    assert old_client.close_count == 0

    dispose_previous_model_runtime(agent, installed.previous)
    assert old_client.close_count == 1
    with pytest.raises(ModelRuntimeInstallError):
        dispose_previous_model_runtime(agent, installed.previous)


def test_owner_and_request_generations_are_independent():
    agent = _make_agent()
    first = begin_model_runtime_request(agent)
    second = begin_model_runtime_request(agent)
    new_owner_generation = invalidate_model_runtime_owner(agent)
    third = begin_model_runtime_request(agent)

    assert first.agent_generation == second.agent_generation == 0
    assert (first.request_generation, second.request_generation) == (1, 2)
    assert new_owner_generation == 1
    assert third.agent_generation == 1
    assert third.request_generation == 1


def test_cross_provider_prepare_builds_client_for_target_gemini_route(tmp_path):
    """The candidate factory must select transport from the target, not live route."""
    from run_agent import AIAgent

    class OpenAISentinel:
        def __init__(self, **_kwargs):
            pass

    class GeminiSentinel:
        def __init__(self, **_kwargs):
            pass

    agent = _make_agent()
    agent._build_keepalive_http_client = lambda *_args, **_kwargs: None
    agent._client_log_context = lambda: "test"
    agent._create_openai_client = AIAgent._create_openai_client.__get__(agent)
    route = ModelRoute(
        model="gemini-2.5-pro",
        provider="gemini",
        api_key="gemini-key",
        base_url="https://generativelanguage.googleapis.com/v1beta",
        api_mode="chat_completions",
    )
    ticket = begin_model_runtime_request(agent)

    with (
        patch("agent.process_bootstrap.OpenAI", OpenAISentinel),
        patch("agent.gemini_native_adapter.GeminiNativeClient", GeminiSentinel),
        patch("agent.credential_pool.load_pool", return_value=None),
        patch("agent.model_metadata.get_model_context_length", return_value=1_000_000),
    ):
        prepared = prepare_model_runtime(
            agent,
            route,
            profile_home=tmp_path,
            config_snapshot={},
            config_revision="rev-gemini",
            expected_generation=ticket.agent_generation,
            request_generation=ticket.request_generation,
        )

    assert isinstance(prepared.runtime.values["client"], GeminiSentinel)


def test_forged_copy_of_registered_bundle_is_rejected_before_mutation(tmp_path):
    agent = _make_agent()
    with (
        patch("agent.credential_pool.load_pool", return_value=None),
        patch(
            "oria_core_cli.models_local.ensure_lmstudio_model_loaded",
            return_value=SimpleNamespace(
                context_length=200_000, rejected=False, load_attempted=True,
            ),
        ),
        patch("agent.model_metadata.get_model_context_length", return_value=180_000),
    ):
        prepared = _prepare(agent, tmp_path)
    before = _snapshot_live_runtime(agent)
    forged = replace(
        prepared,
        runtime=PreparedRuntimeFields(
            values=MappingProxyType({"model": "forged-model"}),
            disposable_resources=(),
        ),
    )

    with pytest.raises(ModelRuntimeInstallError, match="canonical"):
        install_prepared_model_runtime(agent, forged, expected_generation=0)

    assert _snapshot_live_runtime(agent) == before


def test_consumed_token_tombstone_does_not_retain_displaced_client(tmp_path):
    agent = _make_agent()
    with (
        patch("agent.credential_pool.load_pool", return_value=None),
        patch(
            "oria_core_cli.models_local.ensure_lmstudio_model_loaded",
            return_value=SimpleNamespace(
                context_length=200_000, rejected=False, load_attempted=True,
            ),
        ),
        patch("agent.model_metadata.get_model_context_length", return_value=180_000),
    ):
        first = _prepare(agent, tmp_path)
        install_prepared_model_runtime(agent, first, expected_generation=0)
        first_client_ref = weakref.ref(first.runtime.values["client"])

        second = _prepare(agent, tmp_path)
        install_prepared_model_runtime(agent, second, expected_generation=0)

    del first
    gc.collect()

    assert first_client_ref() is None

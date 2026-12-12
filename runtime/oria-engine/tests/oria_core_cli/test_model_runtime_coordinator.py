"""Profile-scoped model-runtime transaction coordinator contracts."""

from __future__ import annotations

import dataclasses
import json
import threading
import traceback
from contextlib import contextmanager
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import pytest
import oria_core_yaml as yaml

from oria_core_cli.model_runtime_transaction import (
    ModelRuntimeRecoveryError,
    ModelRuntimeRecoveryState,
    commit_global_model_route,
    ensure_model_runtime_ready,
    execute_model_runtime_switch,
    model_runtime_config_revision,
    publish_model_runtime_outcome,
    restore_previous_model_runtime,
)
from agent.model_runtime import (
    ModelRoute,
    ModelRuntimeInvariantError,
    ModelRuntimeInstallError,
    PreviousRuntimeHandle,
    close_model_runtime_owner,
    dispose_previous_model_runtime,
    invalidate_model_runtime_owner,
)


class _Client:
    def __init__(self, label: str) -> None:
        self.label = label
        self.close_count = 0

    def close(self) -> None:
        self.close_count += 1


class _Agent:
    def __init__(self, label: str = "old") -> None:
        self.model = f"{label}-model"
        self.provider = f"{label}-provider"
        self.requested_provider = self.provider
        self.base_url = f"https://{label}.example/v1"
        self.api_mode = "chat_completions"
        self.api_key = f"{label}-secret"
        self.client = _Client(label)
        self._anthropic_client = None
        self._anthropic_api_key = ""
        self._anthropic_base_url = None
        self._is_anthropic_oauth = False
        self._client_kwargs = {}
        self._credential_pool = None
        self._credential_pool_entry_id = None
        self._config_context_length = None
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
        self.retired: list[_Client] = []

    # AIAgent.close is intentionally exercised on this minimal runtime owner.
    # Upstream split its independently guarded phases into named helpers.
    def _close_phase(self, *_args, **_kwargs):
        pass
    shutdown_memory_provider = _close_phase
    _close_task_resources = _close_phase
    _close_active_children = _close_phase
    _drop_shared_client = _close_phase
    _close_request_clients = _close_phase
    _close_codex_session = _close_phase
    _trim_process_memory = _close_phase
    _finalize_owned_session_row = _close_phase

    def _build_keepalive_http_client(self, *_args, **_kwargs):
        return None

    def _client_log_context(self):
        return "test-model-runtime-coordinator"

    def _anthropic_prompt_cache_policy(self, **_kwargs):
        return False, False

    def _create_openai_client(self, kwargs, **_kwargs):
        return _Client(str(kwargs.get("base_url") or "candidate"))

    def _retire_shared_openai_client(self, client, **_kwargs):
        self.retired.append(client)
        client.close()


class _ObservedRLock:
    def __init__(self, expected_contenders: int) -> None:
        self._lock = threading.RLock()
        self._state_lock = threading.Lock()
        self._contenders: set[int] = set()
        self.all_contended = threading.Event()
        self.expected_contenders = expected_contenders

    def acquire(self, blocking: bool = True, timeout: float = -1) -> bool:
        if self._lock.acquire(blocking=False):
            return True
        with self._state_lock:
            self._contenders.add(threading.get_ident())
            if len(self._contenders) >= self.expected_contenders:
                self.all_contended.set()
        if not blocking:
            return False
        return self._lock.acquire(timeout=timeout)

    def release(self) -> None:
        self._lock.release()

    def __enter__(self):
        self.acquire()
        return self

    def __exit__(self, *_args):
        self.release()


def _provider_entry(name: str, api: str) -> dict[str, object]:
    return {
        "name": name,
        "api": api,
        "transport": "openai_chat",
        "default_model": f"{name.lower()}/model",
        "models": {f"{name.lower()}/model": {}},
    }


def _write_config(
    home: Path,
    *,
    provider: str = "old-provider",
    model: str = "old-model",
    api: str = "https://old.example/v1",
) -> None:
    home.mkdir(parents=True, exist_ok=True)
    config = {
        "providers": {
            provider: _provider_entry(provider, api),
            "qa-proxy": _provider_entry("QA", "https://qa.example/v1"),
            "staging-proxy": _provider_entry(
                "Staging", "https://staging.example/v1"
            ),
        },
        "model": {
            "default": model,
            "provider": provider,
            "base_url": api,
            "api_mode": "chat_completions",
            "context_length": 32_000,
        },
    }
    (home / "config.yaml").write_text(yaml.safe_dump(config), encoding="utf-8")


def _read_config(home: Path) -> dict:
    return yaml.safe_load((home / "config.yaml").read_text(encoding="utf-8"))


def _route(
    provider: str = "qa-proxy",
    model: str = "qa/model",
    *,
    secret: str = "target-secret",
    base_url: str = "https://qa.example/v1",
) -> ModelRoute:
    return ModelRoute(
        model=model,
        provider=provider,
        api_key=secret,
        base_url=base_url,
        api_mode="chat_completions",
    )


@pytest.fixture(autouse=True)
def _runtime_dependencies(monkeypatch):
    monkeypatch.setattr("agent.credential_pool.load_pool", lambda _provider, **_kwargs: None)
    # Coordinator tests use synthetic routes; cold provider catalog discovery
    # must not consume the concurrency rendezvous deadline in a fresh worker.
    monkeypatch.setattr("agent.models_dev.fetch_models_dev", lambda *_args, **_kwargs: {})


def test_revision_hashes_only_canonical_preparation_authority():
    base = {
        "providers": {"qa": {"api": "https://qa.example/v1"}},
        "custom_providers": [{"name": "local", "base_url": "http://localhost"}],
        "model": {"provider": "qa", "default": "qa/model"},
        "display": {"skin": "gold"},
    }
    reordered = {
        "display": {"skin": "slate"},
        "model": {"default": "qa/model", "provider": "qa"},
        "custom_providers": [{"base_url": "http://localhost", "name": "local"}],
        "providers": {"qa": {"api": "https://qa.example/v1"}},
    }

    assert model_runtime_config_revision(base) == model_runtime_config_revision(reordered)
    changed = {**base, "model": {**base["model"], "default": "qa/other"}}
    assert model_runtime_config_revision(base) != model_runtime_config_revision(changed)

    import oria_core_cli.model_runtime_transaction as coordinator

    assert model_runtime_config_revision(base) == model_runtime_config_revision(
        coordinator._freeze(base)
    )


def test_global_commit_is_one_cas_and_returns_post_commit_revision(tmp_path):
    home = tmp_path / "profile"
    _write_config(home)
    before = _read_config(home)
    expected = model_runtime_config_revision(before)

    committed = commit_global_model_route(
        profile_home=home,
        expected_revision=expected,
        route=_route(),
    )

    persisted = _read_config(home)
    assert persisted["model"] == {
        "api_mode": "chat_completions",
        "base_url": "https://qa.example/v1",
        "context_length": None,
        "default": "qa/model",
        "provider": "qa-proxy",
    }
    assert committed == model_runtime_config_revision(persisted)


def test_global_commit_clears_empty_route_and_legacy_secret_in_exact_profile(
    tmp_path, monkeypatch
):
    launch_home = tmp_path / "launch"
    named_home = tmp_path / "profiles" / "qa"
    _write_config(launch_home)
    _write_config(named_home)
    monkeypatch.setenv("ORIA_CORE_HOME", str(launch_home))
    named = _read_config(named_home)
    named["model"]["api_key"] = "legacy-secret-must-not-survive"
    named["model"]["routing_hint"] = "preserve-me"
    (named_home / "config.yaml").write_text(
        yaml.safe_dump(named), encoding="utf-8"
    )
    launch_before = _read_config(launch_home)

    commit_global_model_route(
        profile_home=named_home,
        expected_revision=model_runtime_config_revision(named),
        route=ModelRoute(
            model="qa/model",
            provider="qa-proxy",
            api_key="runtime-secret-must-not-persist",
            base_url="",
            api_mode="",
        ),
    )

    persisted = _read_config(named_home)
    assert persisted["model"]["default"] == "qa/model"
    assert persisted["model"]["provider"] == "qa-proxy"
    assert persisted["model"]["routing_hint"] == "preserve-me"
    assert "base_url" not in persisted["model"]
    assert "api_mode" not in persisted["model"]
    assert "api_key" not in persisted["model"]
    assert _read_config(launch_home) == launch_before


def test_global_switch_rejects_provider_catalog_change_after_preparation(
    tmp_path, monkeypatch
):
    home = tmp_path / "profile"
    _write_config(home)
    monkeypatch.setenv("ORIA_CORE_HOME", str(home))
    agent = _Agent()
    prepared = threading.Event()
    resume = threading.Event()
    result: list[object] = []

    import oria_core_cli.model_runtime_transaction as coordinator

    real_prepare = coordinator.prepare_model_runtime

    def prepare_then_wait(*args, **kwargs):
        candidate = real_prepare(*args, **kwargs)
        prepared.set()
        assert resume.wait(5)
        return candidate

    monkeypatch.setattr(coordinator, "prepare_model_runtime", prepare_then_wait)
    worker = threading.Thread(
        target=lambda: result.append(
            execute_model_runtime_switch(
                agent, _route(), profile_home=home, scope="global"
            )
        )
    )
    worker.start()
    assert prepared.wait(5)
    current = _read_config(home)
    current["providers"].pop("qa-proxy")
    (home / "config.yaml").write_text(yaml.safe_dump(current), encoding="utf-8")
    resume.set()
    worker.join(5)

    assert len(result) == 1
    assert result[0].status == "stale"
    assert (agent.model, agent.provider, agent.base_url) == (
        "old-model",
        "old-provider",
        "https://old.example/v1",
    )
    assert _read_config(home)["model"]["default"] == "old-model"


def test_same_slug_is_resolved_against_the_exact_profile(tmp_path, monkeypatch):
    main_home = tmp_path / "main"
    named_home = tmp_path / "profiles" / "qa"
    _write_config(main_home)
    _write_config(named_home)
    main = _read_config(main_home)
    named = _read_config(named_home)
    main["providers"]["qa-proxy"]["api"] = "https://main-qa.example/v1"
    named["providers"]["qa-proxy"]["api"] = "https://named-qa.example/v1"
    (main_home / "config.yaml").write_text(yaml.safe_dump(main), encoding="utf-8")
    (named_home / "config.yaml").write_text(yaml.safe_dump(named), encoding="utf-8")
    monkeypatch.setenv("ORIA_CORE_HOME", str(named_home))

    main_revision = model_runtime_config_revision(main)
    named_revision = model_runtime_config_revision(named)
    commit_global_model_route(
        profile_home=named_home,
        expected_revision=named_revision,
        route=_route(base_url="https://named-qa.example/v1"),
    )

    assert model_runtime_config_revision(_read_config(main_home)) == main_revision
    assert _read_config(main_home)["model"]["default"] == "old-model"
    assert _read_config(named_home)["model"]["default"] == "qa/model"


def test_named_profile_global_switch_installs_against_exact_owner_identity(
    tmp_path, monkeypatch
):
    main_home = tmp_path / "main"
    named_home = tmp_path / "profiles" / "qa"
    _write_config(main_home)
    _write_config(named_home)
    monkeypatch.setenv("ORIA_CORE_HOME", str(main_home))
    agent = _Agent()

    outcome = execute_model_runtime_switch(
        agent,
        _route(base_url="https://qa.example/v1"),
        profile_home=named_home,
        scope="global",
    )

    assert outcome.status == "committed"
    assert (agent.model, agent.provider, agent.base_url) == (
        "qa/model",
        "qa-proxy",
        "https://qa.example/v1",
    )
    assert _read_config(main_home)["model"]["default"] == "old-model"
    assert _read_config(named_home)["model"]["default"] == "qa/model"
    assert agent._model_runtime_owner.recovery_state is None


def test_same_route_global_switch_installs_committed_context_pin(
    tmp_path, monkeypatch
):
    home = tmp_path / "profile"
    _write_config(home)
    monkeypatch.setenv("ORIA_CORE_HOME", str(home))
    agent = _Agent()

    outcome = execute_model_runtime_switch(
        agent,
        _route(
            provider="old-provider",
            model="old-model",
            secret="old-secret",
            base_url="https://old.example/v1",
        ),
        profile_home=home,
        scope="global",
    )

    assert outcome.status == "committed"
    assert _read_config(home)["model"]["context_length"] == 32_000
    assert agent._config_context_length == 32_000


def test_post_cas_install_rejection_sets_recovery_before_return(
    tmp_path, monkeypatch
):
    home = tmp_path / "profile"
    _write_config(home)
    monkeypatch.setenv("ORIA_CORE_HOME", str(home))
    agent = _Agent()

    import oria_core_cli.model_runtime_transaction as coordinator

    monkeypatch.setattr(
        coordinator,
        "install_prepared_model_runtime",
        lambda *_args, **_kwargs: (_ for _ in ()).throw(
            ModelRuntimeInstallError("forced post-CAS install rejection")
        ),
    )

    outcome = execute_model_runtime_switch(
        agent, _route(), profile_home=home, scope="global"
    )

    assert outcome.status == "rehydrate_required"
    assert _read_config(home)["model"]["default"] == "qa/model"
    state = agent._model_runtime_owner.recovery_state
    assert state is not None
    assert state.status == "pending"
    assert state.profile_home == home.resolve()


def test_switch_reads_one_immutable_snapshot_and_passes_its_revision(
    tmp_path, monkeypatch
):
    home = tmp_path / "profile"
    _write_config(home)
    monkeypatch.setenv("ORIA_CORE_HOME", str(home))
    agent = _Agent()
    reads = 0
    captured: dict[str, object] = {}

    import oria_core_cli.model_runtime_transaction as coordinator

    real_read = coordinator._read_exact_config
    real_prepare = coordinator.prepare_model_runtime

    def counted_read(profile_home):
        nonlocal reads
        reads += 1
        return real_read(profile_home)

    def capture_snapshot(*args, **kwargs):
        snapshot = kwargs["config_snapshot"]
        captured["snapshot"] = snapshot
        captured["revision"] = kwargs["config_revision"]
        with pytest.raises(TypeError):
            snapshot["model"]["default"] = "mutated"
        return real_prepare(*args, **kwargs)

    monkeypatch.setattr(coordinator, "_read_exact_config", counted_read)
    monkeypatch.setattr(coordinator, "prepare_model_runtime", capture_snapshot)

    outcome = execute_model_runtime_switch(
        agent, _route(), profile_home=home, scope="session"
    )

    assert outcome.status == "session_only"
    assert reads == 1
    assert captured["revision"] == model_runtime_config_revision(_read_config(home))


def test_two_global_preparations_from_revision_a_allow_only_one_cas_commit(
    tmp_path, monkeypatch
):
    home = tmp_path / "profile"
    _write_config(home)
    monkeypatch.setenv("ORIA_CORE_HOME", str(home))
    qa_agent = _Agent()
    staging_agent = _Agent()
    both_prepared = threading.Barrier(3)
    release = threading.Event()
    outcomes: dict[str, object] = {}

    import oria_core_cli.model_runtime_transaction as coordinator

    real_prepare = coordinator.prepare_model_runtime

    def synchronize_preparations(*args, **kwargs):
        candidate = real_prepare(*args, **kwargs)
        both_prepared.wait(5)
        assert release.wait(5)
        return candidate

    monkeypatch.setattr(
        coordinator, "prepare_model_runtime", synchronize_preparations
    )
    qa = threading.Thread(
        target=lambda: outcomes.setdefault(
            "qa",
            execute_model_runtime_switch(
                qa_agent, _route(), profile_home=home, scope="global"
            ),
        )
    )
    staging = threading.Thread(
        target=lambda: outcomes.setdefault(
            "staging",
            execute_model_runtime_switch(
                staging_agent,
                _route(
                    "staging-proxy",
                    "staging/model",
                    base_url="https://staging.example/v1",
                ),
                profile_home=home,
                scope="global",
            ),
        )
    )
    qa.start()
    staging.start()
    both_prepared.wait(5)
    release.set()
    qa.join(5)
    staging.join(5)

    statuses = {outcomes["qa"].status, outcomes["staging"].status}
    assert statuses == {"committed", "stale"}
    winner_name = "qa" if outcomes["qa"].status == "committed" else "staging"
    winner_agent = qa_agent if winner_name == "qa" else staging_agent
    loser_agent = staging_agent if winner_name == "qa" else qa_agent
    persisted = _read_config(home)["model"]
    assert (winner_agent.model, winner_agent.provider, winner_agent.base_url) == (
        persisted["default"],
        persisted["provider"],
        persisted["base_url"],
    )
    assert (loser_agent.model, loser_agent.provider, loser_agent.base_url) == (
        "old-model",
        "old-provider",
        "https://old.example/v1",
    )


def test_newer_session_request_wins_when_older_preparation_finishes_last(
    tmp_path, monkeypatch
):
    home = tmp_path / "profile"
    _write_config(home)
    monkeypatch.setenv("ORIA_CORE_HOME", str(home))
    agent = _Agent()
    older_entered = threading.Event()
    release_older = threading.Event()
    outcomes: dict[str, object] = {}

    import oria_core_cli.model_runtime_transaction as coordinator

    real_prepare = coordinator.prepare_model_runtime

    def ordered_prepare(agent_arg, route, **kwargs):
        if route.model == "qa/model":
            older_entered.set()
            assert release_older.wait(5)
        return real_prepare(agent_arg, route, **kwargs)

    monkeypatch.setattr(coordinator, "prepare_model_runtime", ordered_prepare)
    older = threading.Thread(
        target=lambda: outcomes.setdefault(
            "older",
            execute_model_runtime_switch(
                agent, _route(), profile_home=home, scope="session"
            ),
        )
    )
    older.start()
    assert older_entered.wait(5)
    newer = threading.Thread(
        target=lambda: outcomes.setdefault(
            "newer",
            execute_model_runtime_switch(
                agent,
                _route(
                    "staging-proxy",
                    "staging/model",
                    base_url="https://staging.example/v1",
                ),
                profile_home=home,
                scope="session",
            ),
        )
    )
    newer.start()
    newer.join(5)
    release_older.set()
    older.join(5)

    assert outcomes["newer"].status == "session_only"
    assert outcomes["older"].status == "rejected"
    assert (agent.model, agent.provider) == ("staging/model", "staging-proxy")


def test_commit_and_install_share_owner_lock_with_readiness_and_next_switch(
    tmp_path, monkeypatch
):
    home = tmp_path / "profile"
    _write_config(home)
    monkeypatch.setenv("ORIA_CORE_HOME", str(home))
    agent = _Agent()
    import oria_core_cli.model_runtime_transaction as coordinator

    owner = coordinator.model_runtime_owner(agent)
    observed_lock = _ObservedRLock(expected_contenders=2)
    owner.lock = observed_lock
    committed = threading.Event()
    release_commit = threading.Event()
    first_done = threading.Event()
    prompt_done = threading.Event()
    second_done = threading.Event()

    real_install = coordinator.install_prepared_model_runtime

    def install_then_wait(*args, **kwargs):
        committed.set()
        assert release_commit.wait(5)
        return real_install(*args, **kwargs)

    monkeypatch.setattr(
        coordinator, "install_prepared_model_runtime", install_then_wait
    )
    first = threading.Thread(
        target=lambda: (
            execute_model_runtime_switch(
                agent, _route(), profile_home=home, scope="global"
            ),
            first_done.set(),
        )
    )
    first.start()
    assert committed.wait(5)
    prompt = threading.Thread(
        target=lambda: (ensure_model_runtime_ready(agent), prompt_done.set())
    )
    second = threading.Thread(
        target=lambda: (
            execute_model_runtime_switch(
                agent,
                _route(
                    "staging-proxy",
                    "staging/model",
                    base_url="https://staging.example/v1",
                ),
                profile_home=home,
                scope="session",
            ),
            second_done.set(),
        )
    )
    prompt.start()
    second.start()
    assert observed_lock.all_contended.wait(5)
    release_commit.set()
    first.join(5)
    prompt.join(5)
    second.join(5)

    assert first_done.is_set()
    assert prompt_done.is_set()
    assert second_done.is_set()


def test_global_switch_obeys_provider_fence_before_agent_owner_lock(
    tmp_path, monkeypatch
):
    home = tmp_path / "profile"
    _write_config(home)
    monkeypatch.setenv("ORIA_CORE_HOME", str(home))
    agent = _Agent()
    import oria_core_cli.model_runtime_transaction as coordinator
    import oria_core_provider_reference

    owner = coordinator.model_runtime_owner(agent)
    real_fence = oria_core_provider_reference.provider_reference_fence
    switch_ident: list[int] = []
    switch_attempted_fence = threading.Event()
    fence_held = threading.Event()
    release_fence = threading.Event()
    owner_acquired_while_fenced: list[bool] = []
    outcome: list[object] = []

    @contextmanager
    def observed_fence(profile_home):
        if switch_ident and threading.get_ident() == switch_ident[0]:
            switch_attempted_fence.set()
        with real_fence(profile_home):
            yield

    monkeypatch.setattr(
        oria_core_provider_reference, "provider_reference_fence", observed_fence
    )

    def hold_provider_fence_then_take_owner():
        with real_fence(home):
            fence_held.set()
            assert switch_attempted_fence.wait(5)
            acquired = owner.lock.acquire(timeout=1)
            owner_acquired_while_fenced.append(acquired)
            if acquired:
                owner.lock.release()
            release_fence.set()

    def run_switch():
        switch_ident.append(threading.get_ident())
        outcome.append(
            execute_model_runtime_switch(
                agent, _route(), profile_home=home, scope="global"
            )
        )

    fence_owner = threading.Thread(target=hold_provider_fence_then_take_owner)
    switch = threading.Thread(target=run_switch)
    fence_owner.start()
    assert fence_held.wait(5)
    switch.start()
    assert release_fence.wait(5)
    fence_owner.join(5)
    switch.join(5)

    assert owner_acquired_while_fenced == [True]
    assert len(outcome) == 1
    assert outcome[0].status == "committed"


def test_successful_installs_increment_generation_and_late_publish_is_suppressed(
    tmp_path, monkeypatch
):
    home = tmp_path / "profile"
    _write_config(home)
    monkeypatch.setenv("ORIA_CORE_HOME", str(home))
    agent = _Agent()

    first = execute_model_runtime_switch(
        agent, _route(), profile_home=home, scope="session"
    )
    second = execute_model_runtime_switch(
        agent,
        _route(
            "staging-proxy",
            "staging/model",
            base_url="https://staging.example/v1",
        ),
        profile_home=home,
        scope="session",
    )
    published: list[str] = []

    assert first.install_generation + 1 == second.install_generation
    assert publish_model_runtime_outcome(
        agent, first, lambda: published.append("first")
    ) is False
    assert publish_model_runtime_outcome(
        agent, second, lambda: published.append("second")
    ) is True
    assert published == ["second"]
    assert (agent.model, agent.provider) == ("staging/model", "staging-proxy")


@pytest.mark.parametrize("invalidate", [invalidate_model_runtime_owner, close_model_runtime_owner])
def test_owner_invalidation_or_close_suppresses_preexisting_publication(
    tmp_path, monkeypatch, invalidate
):
    home = tmp_path / "profile"
    _write_config(home)
    monkeypatch.setenv("ORIA_CORE_HOME", str(home))
    agent = _Agent()
    outcome = execute_model_runtime_switch(
        agent, _route(), profile_home=home, scope="session"
    )
    published: list[str] = []

    invalidate(agent)

    assert publish_model_runtime_outcome(
        agent, outcome, lambda: published.append("stale")
    ) is False
    assert published == []


def test_publication_rejects_reentrant_runtime_switch_before_live_mutation(
    tmp_path, monkeypatch
):
    home = tmp_path / "profile"
    _write_config(home)
    monkeypatch.setenv("ORIA_CORE_HOME", str(home))
    agent = _Agent()
    outcome = execute_model_runtime_switch(
        agent, _route(), profile_home=home, scope="session"
    )
    published_client = agent.client
    nested: list[object] = []

    def publish_with_nested_switch():
        nested.append(
            execute_model_runtime_switch(
                agent,
                _route(
                    "staging-proxy",
                    "staging/model",
                    base_url="https://staging.example/v1",
                ),
                profile_home=home,
                scope="session",
            )
        )

    assert publish_model_runtime_outcome(
        agent, outcome, publish_with_nested_switch
    ) is True
    assert nested[0].status == "rejected"
    assert (agent.model, agent.provider, agent.client) == (
        "qa/model",
        "qa-proxy",
        published_client,
    )
    assert published_client.close_count == 0


def test_publication_callback_cannot_mutate_nested_runtime_fields(
    tmp_path, monkeypatch
):
    home = tmp_path / "profile"
    _write_config(home)
    monkeypatch.setenv("ORIA_CORE_HOME", str(home))
    agent = _Agent()
    outcome = execute_model_runtime_switch(
        agent, _route(), profile_home=home, scope="session"
    )
    before = dict(agent._primary_runtime)

    def mutate_runtime():
        agent._primary_runtime["model"] = "published-mutation"

    with pytest.raises(ModelRuntimeInvariantError, match="publication"):
        publish_model_runtime_outcome(agent, outcome, mutate_runtime)
    assert agent._primary_runtime == before


def test_retained_previous_handle_is_asdict_safe_and_restores_exactly_once(
    tmp_path, monkeypatch
):
    home = tmp_path / "profile"
    _write_config(home)
    monkeypatch.setenv("ORIA_CORE_HOME", str(home))
    agent = _Agent()
    old_client = agent.client
    outcome = execute_model_runtime_switch(
        agent,
        _route(secret="target-secret-never-serialize"),
        profile_home=home,
        scope="session",
        retain_previous=True,
    )

    handle = outcome.previous_runtime
    assert isinstance(handle, PreviousRuntimeHandle)
    assert set(dataclasses.asdict(handle)) == {"token", "agent_generation"}
    serialized = json.dumps(dataclasses.asdict(outcome), default=str)
    assert "old-secret" not in serialized
    assert "target-secret-never-serialize" not in serialized
    assert old_client.close_count == 0

    agent._create_openai_client = lambda *_args, **_kwargs: (_ for _ in ()).throw(
        AssertionError("restore constructed a client")
    )
    restored = restore_previous_model_runtime(agent, handle, profile_home=home)
    assert restored.status == "session_only"
    assert (agent.model, agent.provider, agent.client) == (
        "old-model",
        "old-provider",
        old_client,
    )
    before = (agent.model, agent.provider, agent.client)
    reused = restore_previous_model_runtime(agent, handle, profile_home=home)
    assert reused.status == "rejected"
    assert (agent.model, agent.provider, agent.client) == before


def test_live_once_switch_returns_session_outcome_with_previous_handle(
    tmp_path, monkeypatch
):
    home = tmp_path / "profile"
    _write_config(home)
    monkeypatch.setenv("ORIA_CORE_HOME", str(home))
    agent = _Agent()

    outcome = execute_model_runtime_switch(
        agent, _route(), profile_home=home, scope="once"
    )

    assert outcome.status == "session_only"
    assert isinstance(outcome.previous_runtime, PreviousRuntimeHandle)


def test_raw_credential_resolution_error_never_reaches_logs_or_outcome(
    tmp_path, monkeypatch, caplog
):
    home = tmp_path / "profile"
    _write_config(home)
    monkeypatch.setenv("ORIA_CORE_HOME", str(home))
    agent = _Agent()
    secret = "credential-pool-secret-error"
    monkeypatch.setattr(
        "agent.credential_pool.load_pool",
        lambda _provider, **_kwargs: (_ for _ in ()).throw(RuntimeError(secret)),
    )

    outcome = execute_model_runtime_switch(
        agent, _route(), profile_home=home, scope="session"
    )

    assert outcome.status == "session_only"
    assert secret not in caplog.text
    assert secret not in repr(outcome)
    assert secret not in json.dumps(dataclasses.asdict(outcome), default=str)


def test_previous_handle_rejects_forgery_wrong_owner_and_disposes_once(
    tmp_path, monkeypatch
):
    home = tmp_path / "profile"
    _write_config(home)
    monkeypatch.setenv("ORIA_CORE_HOME", str(home))
    agent = _Agent()
    old_client = agent.client
    outcome = execute_model_runtime_switch(
        agent,
        _route(),
        profile_home=home,
        scope="session",
        retain_previous=True,
    )
    handle = outcome.previous_runtime
    assert handle is not None
    current = (agent.model, agent.provider, agent.client)

    forged = dataclasses.replace(handle)
    forged_result = restore_previous_model_runtime(agent, forged, profile_home=home)
    assert forged_result.status == "rejected"
    wrong_owner_result = restore_previous_model_runtime(
        _Agent("other"), handle, profile_home=home
    )
    assert wrong_owner_result.status == "rejected"
    assert (agent.model, agent.provider, agent.client) == current

    dispose_previous_model_runtime(agent, handle)
    assert old_client.close_count == 1
    with pytest.raises(ModelRuntimeInstallError):
        dispose_previous_model_runtime(agent, handle)
    after_dispose = restore_previous_model_runtime(agent, handle, profile_home=home)
    assert after_dispose.status == "rejected"
    assert (agent.model, agent.provider, agent.client) == current


def test_invariant_failure_after_global_cas_requires_secret_free_rehydration(
    tmp_path, monkeypatch, caplog
):
    home = tmp_path / "profile"
    _write_config(home)
    monkeypatch.setenv("ORIA_CORE_HOME", str(home))
    agent = _Agent()
    secret = "never-log-this-token"

    import oria_core_cli.model_runtime_transaction as coordinator

    real_assert = coordinator._assert_live_route_matches
    calls = 0

    def fail_once(*args, **kwargs):
        nonlocal calls
        calls += 1
        if calls == 1:
            raise ModelRuntimeInvariantError(f"wire mismatch: {secret}")
        return real_assert(*args, **kwargs)

    monkeypatch.setattr(coordinator, "_assert_live_route_matches", fail_once)
    outcome = execute_model_runtime_switch(
        agent,
        _route(secret=secret),
        profile_home=home,
        scope="global",
    )

    payload = json.dumps(dataclasses.asdict(outcome), default=str)
    assert outcome.status == "rehydrate_required"
    assert _read_config(home)["model"]["default"] == "qa/model"
    assert secret not in repr(outcome)
    assert secret not in payload
    assert secret not in caplog.text

    ensure_model_runtime_ready(agent)
    assert (agent.model, agent.provider) == ("qa/model", "qa-proxy")
    ensure_model_runtime_ready(agent)  # recovery cleared: stable no-op


@pytest.mark.parametrize("scope", ["session", "once", "global"])
def test_pending_recovery_fences_switch_before_config_or_runtime_work(
    tmp_path, monkeypatch, scope
):
    home = tmp_path / "profile"
    _write_config(home)
    monkeypatch.setenv("ORIA_CORE_HOME", str(home))
    agent = _Agent()

    import oria_core_cli.model_runtime_transaction as coordinator

    real_assert = coordinator._assert_live_route_matches
    assertions = 0

    def fail_once(*args, **kwargs):
        nonlocal assertions
        assertions += 1
        if assertions == 1:
            raise ModelRuntimeInvariantError("seed pending recovery")
        return real_assert(*args, **kwargs)

    monkeypatch.setattr(coordinator, "_assert_live_route_matches", fail_once)
    seeded = execute_model_runtime_switch(
        agent, _route(), profile_home=home, scope="global"
    )
    assert seeded.status == "rehydrate_required"
    owner = agent._model_runtime_owner
    pending = owner.recovery_state
    before_live = (agent.model, agent.provider, agent.base_url, agent.client)
    before_config = _read_config(home)
    before_request_generation = owner.request_generation
    before_install_generation = owner.install_generation
    operations: list[str] = []
    real_read = coordinator._read_exact_config
    real_prepare = coordinator.prepare_model_runtime
    real_install = coordinator.install_prepared_model_runtime
    real_commit = coordinator._commit_global_model_route

    def record_read(*args, **kwargs):
        operations.append("config_read")
        return real_read(*args, **kwargs)

    def record_prepare(*args, **kwargs):
        operations.append("prepare")
        return real_prepare(*args, **kwargs)

    def record_install(*args, **kwargs):
        operations.append("install")
        return real_install(*args, **kwargs)

    def record_commit(*args, **kwargs):
        operations.append("config_commit")
        return real_commit(*args, **kwargs)

    monkeypatch.setattr(coordinator, "_read_exact_config", record_read)
    monkeypatch.setattr(coordinator, "prepare_model_runtime", record_prepare)
    monkeypatch.setattr(
        coordinator, "install_prepared_model_runtime", record_install
    )
    monkeypatch.setattr(coordinator, "_commit_global_model_route", record_commit)

    outcome = execute_model_runtime_switch(
        agent,
        _route(
            "staging-proxy",
            "staging/model",
            base_url="https://staging.example/v1",
        ),
        profile_home=home,
        scope=scope,
    )

    assert outcome.status == "rehydrate_required"
    assert outcome.route == pending.route
    assert outcome.config_revision == pending.config_revision
    assert outcome.error_code == "rehydration_required"
    assert operations == []
    assert owner.request_generation == before_request_generation
    assert owner.install_generation == before_install_generation
    assert owner.recovery_state == pending
    assert (agent.model, agent.provider, agent.base_url, agent.client) == before_live
    assert _read_config(home) == before_config


@pytest.mark.parametrize("scope", ["session", "once"])
def test_agentless_live_switch_rejects_before_reading_or_mutating_config(
    scope, tmp_path, monkeypatch
):
    home = tmp_path / "profile"
    _write_config(home)
    before = _read_config(home)

    import oria_core_cli.model_runtime_transaction as coordinator

    monkeypatch.setattr(
        coordinator,
        "_read_exact_config",
        lambda *_args, **_kwargs: (_ for _ in ()).throw(
            AssertionError("agentless live switch read config")
        ),
    )

    outcome = execute_model_runtime_switch(
        None, _route(), profile_home=home, scope=scope
    )

    assert outcome.status == "rejected"
    assert outcome.error_code == "agent_required"
    assert _read_config(home) == before


def test_switch_resumes_after_recovery_completes(tmp_path, monkeypatch):
    home = tmp_path / "profile"
    _write_config(home)
    monkeypatch.setenv("ORIA_CORE_HOME", str(home))
    agent = _Agent()

    import oria_core_cli.model_runtime_transaction as coordinator

    real_assert = coordinator._assert_live_route_matches
    assertions = 0

    def fail_once(*args, **kwargs):
        nonlocal assertions
        assertions += 1
        if assertions == 1:
            raise ModelRuntimeInvariantError("seed pending recovery")
        return real_assert(*args, **kwargs)

    monkeypatch.setattr(coordinator, "_assert_live_route_matches", fail_once)
    seeded = execute_model_runtime_switch(
        agent, _route(), profile_home=home, scope="global"
    )
    assert seeded.status == "rehydrate_required"

    ensure_model_runtime_ready(agent)
    outcome = execute_model_runtime_switch(
        agent,
        _route(
            "staging-proxy",
            "staging/model",
            base_url="https://staging.example/v1",
        ),
        profile_home=home,
        scope="session",
    )

    assert outcome.status == "session_only"
    assert agent._model_runtime_owner.recovery_state is None
    assert (agent.model, agent.provider, agent.base_url) == (
        "staging/model",
        "staging-proxy",
        "https://staging.example/v1",
    )


@pytest.mark.parametrize("recovery_status", ["pending", "running", "failed"])
def test_recovery_fences_restore_before_live_profile_or_handle_reads(
    tmp_path, monkeypatch, recovery_status
):
    home = tmp_path / "profile"
    _write_config(home)
    monkeypatch.setenv("ORIA_CORE_HOME", str(home))
    agent = _Agent()
    outcome = execute_model_runtime_switch(
        agent,
        _route(),
        profile_home=home,
        scope="once",
    )
    handle = outcome.previous_runtime
    assert handle is not None
    owner = agent._model_runtime_owner
    owner.recovery_state = ModelRuntimeRecoveryState(
        profile_home=home.resolve(),
        route=outcome.route,
        config_revision=outcome.config_revision,
        error_code="install_invariant_failed",
        status=recovery_status,
    )
    protected = ("model", "provider", "base_url", "api_mode")
    before = {name: agent.__dict__[name] for name in protected}
    before_client = agent.client
    accesses: list[str] = []
    probe_active = True

    def route_property(name):
        def read(instance):
            if probe_active:
                accesses.append(f"live:{name}")
                raise AssertionError("live route read before recovery fence")
            return instance.__dict__[name]

        def write(instance, value):
            instance.__dict__[name] = value

        return property(read, write)

    for name in protected:
        monkeypatch.setattr(_Agent, name, route_property(name), raising=False)

    real_handle_getattribute = PreviousRuntimeHandle.__getattribute__

    def handle_getattribute(instance, name):
        if probe_active and instance is handle and name in {"token", "agent_generation"}:
            accesses.append(f"handle:{name}")
            raise AssertionError("handle payload read before recovery fence")
        return real_handle_getattribute(instance, name)

    monkeypatch.setattr(
        PreviousRuntimeHandle, "__getattribute__", handle_getattribute
    )

    class _UnreadableProfileHome:
        def __fspath__(self):
            accesses.append("profile_home")
            raise AssertionError("Profile payload read before recovery fence")

    blocked = restore_previous_model_runtime(
        agent, handle, profile_home=_UnreadableProfileHome()
    )

    assert blocked.status == "rehydrate_required"
    assert blocked.error_code == "rehydration_required"
    assert accesses == []
    assert {name: agent.__dict__[name] for name in protected} == before
    assert agent.client is before_client
    assert owner.recovery_state.status == recovery_status

    probe_active = False
    owner.recovery_state = None
    restored = restore_previous_model_runtime(agent, handle, profile_home=home)
    assert restored.status == "session_only"
    assert (agent.model, agent.provider) == ("old-model", "old-provider")


def test_recovery_rechecks_exact_revision_after_preparation_before_install(
    tmp_path, monkeypatch
):
    home = tmp_path / "profile"
    _write_config(home)
    monkeypatch.setenv("ORIA_CORE_HOME", str(home))
    agent = _Agent()

    import oria_core_cli.model_runtime_transaction as coordinator

    real_assert = coordinator._assert_live_route_matches
    assertions = 0

    def fail_initial_install(*args, **kwargs):
        nonlocal assertions
        assertions += 1
        if assertions == 1:
            raise ModelRuntimeInvariantError("seed recovery")
        return real_assert(*args, **kwargs)

    monkeypatch.setattr(coordinator, "_assert_live_route_matches", fail_initial_install)
    outcome = execute_model_runtime_switch(
        agent, _route(), profile_home=home, scope="global"
    )
    assert outcome.status == "rehydrate_required"
    before_generation = agent._model_runtime_owner.install_generation
    real_prepare = coordinator.prepare_model_runtime

    def prepare_then_commit_newer_config(*args, **kwargs):
        prepared = real_prepare(*args, **kwargs)
        current = _read_config(home)
        commit_global_model_route(
            profile_home=home,
            expected_revision=model_runtime_config_revision(current),
            route=_route(
                "staging-proxy",
                "staging/model",
                base_url="https://staging.example/v1",
            ),
        )
        return prepared

    monkeypatch.setattr(
        coordinator, "prepare_model_runtime", prepare_then_commit_newer_config
    )

    with pytest.raises(ModelRuntimeRecoveryError, match="rehydration"):
        ensure_model_runtime_ready(agent)

    assert agent._model_runtime_owner.install_generation == before_generation
    assert agent._model_runtime_owner.recovery_state is not None
    assert agent._model_runtime_owner.recovery_state.status == "failed"
    assert _read_config(home)["model"]["default"] == "staging/model"


def test_recovery_failure_stays_fenced_and_error_is_sanitized(tmp_path, monkeypatch):
    home = tmp_path / "profile"
    _write_config(home)
    monkeypatch.setenv("ORIA_CORE_HOME", str(home))
    agent = _Agent()
    secret = "credential-in-provider-error"

    import oria_core_cli.model_runtime_transaction as coordinator

    monkeypatch.setattr(
        coordinator,
        "_assert_live_route_matches",
        lambda *_args, **_kwargs: (_ for _ in ()).throw(
            ModelRuntimeInvariantError("forced invariant")
        ),
    )
    outcome = execute_model_runtime_switch(
        agent, _route(), profile_home=home, scope="global"
    )
    assert outcome.status == "rehydrate_required"
    monkeypatch.setattr(
        coordinator,
        "_resolve_committed_model_route",
        lambda *_args, **_kwargs: (_ for _ in ()).throw(RuntimeError(secret)),
    )

    for _ in range(2):
        with pytest.raises(ModelRuntimeRecoveryError, match="rehydration") as exc:
            ensure_model_runtime_ready(agent)
        assert secret not in str(exc.value)

    state = agent._model_runtime_owner.recovery_state
    assert state.status == "failed"
    assert secret not in json.dumps(dataclasses.asdict(state), default=str)


def test_recovery_error_detaches_secret_bearing_cause_context_and_traceback(
    tmp_path, monkeypatch, caplog
):
    home = tmp_path / "profile"
    _write_config(home)
    monkeypatch.setenv("ORIA_CORE_HOME", str(home))
    agent = _Agent()
    secret = "secret-bearing-low-level-recovery-error"

    import oria_core_cli.model_runtime_transaction as coordinator

    real_assert = coordinator._assert_live_route_matches
    assertions = 0

    def fail_once(*args, **kwargs):
        nonlocal assertions
        assertions += 1
        if assertions == 1:
            raise ModelRuntimeInvariantError("seed recovery")
        return real_assert(*args, **kwargs)

    monkeypatch.setattr(coordinator, "_assert_live_route_matches", fail_once)
    outcome = execute_model_runtime_switch(
        agent, _route(), profile_home=home, scope="global"
    )
    assert outcome.status == "rehydrate_required"
    monkeypatch.setattr(
        coordinator,
        "_resolve_committed_model_route",
        lambda *_args, **_kwargs: (_ for _ in ()).throw(RuntimeError(secret)),
    )

    with pytest.raises(ModelRuntimeRecoveryError) as caught:
        ensure_model_runtime_ready(agent)

    error = caught.value
    rendered = "".join(
        traceback.format_exception(type(error), error, error.__traceback__)
    )
    assert error.__cause__ is None
    assert error.__context__ is None
    assert secret not in repr(error)
    assert secret not in rendered
    assert secret not in caplog.text


@pytest.mark.parametrize(
    ("close_owner", "expected_status"),
    [(False, "stale"), (True, "cancelled")],
)
def test_owner_invalidation_during_preparation_is_typed_and_disposes_candidate(
    tmp_path, monkeypatch, close_owner, expected_status
):
    home = tmp_path / "profile"
    _write_config(home)
    monkeypatch.setenv("ORIA_CORE_HOME", str(home))
    agent = _Agent()
    prepared = threading.Event()
    resume = threading.Event()
    results: list[object] = []

    import oria_core_cli.model_runtime_transaction as coordinator

    real_build = agent._create_openai_client

    def build_then_wait(*args, **kwargs):
        client = real_build(*args, **kwargs)
        prepared.set()
        assert resume.wait(5)
        return client

    agent._create_openai_client = build_then_wait
    worker = threading.Thread(
        target=lambda: results.append(
            execute_model_runtime_switch(
                agent, _route(), profile_home=home, scope="session"
            )
        )
    )
    worker.start()
    assert prepared.wait(5)
    if close_owner:
        from run_agent import AIAgent

        AIAgent.close(agent)
    else:
        invalidate_model_runtime_owner(agent)
    resume.set()
    worker.join(5)

    assert results[0].status == expected_status
    assert (agent.model, agent.provider) == ("old-model", "old-provider")


def test_run_conversation_checks_recovery_before_entering_provider(monkeypatch):
    from run_agent import AIAgent

    agent = _Agent()
    reached_provider = False

    def fenced(_agent):
        raise ModelRuntimeRecoveryError("model runtime rehydration is required")

    def provider_call(*_args, **_kwargs):
        nonlocal reached_provider
        reached_provider = True
        return {}

    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.ensure_model_runtime_ready", fenced
    )
    monkeypatch.setattr("agent.conversation_loop.run_conversation", provider_call)

    with pytest.raises(ModelRuntimeRecoveryError, match="rehydration"):
        AIAgent.run_conversation(agent, "must not reach provider")
    assert reached_provider is False

"""Transactional model-runtime coverage for the messaging gateway."""

from __future__ import annotations

import asyncio
import dataclasses
import json
import queue
import threading
import time
from collections import OrderedDict
from datetime import datetime
from pathlib import Path
from types import SimpleNamespace

import pytest
import oria_core_yaml as yaml

import gateway.slash_commands_model as slash_commands
from agent.model_runtime import ModelRouteIdentity, PreviousRuntimeHandle
from gateway.config import GatewayConfig, Platform
from gateway.platforms.base import MessageEvent, MessageType
from gateway.run import GatewayRunner
from gateway.session import (
    SessionEntry,
    SessionSource,
    SessionStore,
    build_session_key,
    sanitize_model_runtime_projection_recovery,
)
from gateway.session_state import (
    ModelRuntimeProjectionRecovery,
    OneTurnProjectionRepairOwner,
)
from oria_core_cli.model_runtime_transaction import ModelRuntimeSwitchOutcome
from oria_core_cli.model_switch import ModelSwitchResult


class _PickerAdapter:
    def __init__(self) -> None:
        self.callback = None

    async def send_model_picker(self, *, on_model_selected, **_kwargs):
        self.callback = on_model_selected
        return SimpleNamespace(success=True)


class _CachedAgent:
    def __init__(self) -> None:
        self.model = "old-model"
        self.provider = "openrouter"
        self.requested_provider = "openrouter"
        self.base_url = "https://old.example/v1"
        self.api_mode = "chat_completions"
        self.api_key = "old-secret"

    def switch_model(self, **_kwargs) -> None:
        raise AssertionError("gateway must not call the compatibility switch")


class _SyncSessionDB:
    def __init__(self) -> None:
        self.updates: list[tuple[str, str]] = []
        self.current_model = "old-model"

    def update_session_model(self, session_id: str, model: str) -> None:
        self.updates.append((session_id, model))
        self.current_model = model


class _SessionStore:
    def __init__(self, entry: SessionEntry) -> None:
        self.entry = entry
        self.persisted: list[tuple[str, dict | None]] = []
        self.current_override: dict | None = None
        self.current_recovery: dict | None = None

    def get_or_create_session(
        self, _source: SessionSource, **_kwargs: object
    ) -> SessionEntry:
        return self.entry

    def set_model_override(
        self,
        session_key: str,
        override: dict | None,
        *,
        expected_session_id: str | None = None,
    ) -> bool:
        if (
            expected_session_id is not None
            and self.entry.session_id != expected_session_id
        ):
            return False
        self.persisted.append((session_key, override))
        self.current_override = override
        return True

    def get_model_override(self, _session_key: str) -> dict | None:
        return self.current_override

    def get_model_override_with_owner(
        self, _session_key: str
    ) -> tuple[str, dict | None]:
        return self.entry.session_id, (
            dict(self.current_override) if self.current_override else None
        )

    def set_model_runtime_projection_recovery(
        self,
        _session_key: str,
        recovery: dict | None,
        *,
        expected_session_id: str | None = None,
    ) -> bool:
        if (
            expected_session_id is not None
            and self.entry.session_id != expected_session_id
        ):
            return False
        self.current_recovery = dataclasses.asdict(recovery) if dataclasses.is_dataclass(recovery) else (
            dict(recovery) if recovery is not None else None
        )
        return True

    def get_model_runtime_projection_recovery(
        self, _session_key: str
    ) -> dict | None:
        return dict(self.current_recovery) if self.current_recovery else None

    def get_session_source(self, _session_key: str) -> SessionSource | None:
        return self.entry.origin

    def get_session_id(self, _session_key: str) -> str:
        return self.entry.session_id


def _source(*, profile: str | None = None) -> SessionSource:
    return SessionSource(
        platform=Platform.TELEGRAM,
        user_id="u1",
        chat_id="c1",
        chat_type="dm",
        profile=profile,
    )


def _event(text: str, *, profile: str | None = None) -> MessageEvent:
    return MessageEvent(
        text=text,
        message_type=MessageType.TEXT,
        source=_source(profile=profile),
    )


def _result() -> ModelSwitchResult:
    return ModelSwitchResult(
        success=True,
        new_model="new-model",
        target_provider="openrouter",
        provider_changed=False,
        api_key="new-secret",
        base_url="https://new.example/v1",
        api_mode="chat_completions",
        provider_label="OpenRouter",
    )


def _outcome(status: str, *, generation: int = 0, previous=None):
    return ModelRuntimeSwitchOutcome(
        status=status,
        route=ModelRouteIdentity(
            model="new-model",
            provider="openrouter",
            base_url="https://new.example/v1",
            api_mode="chat_completions",
        ),
        config_revision="rev-new",
        install_generation=generation,
        previous_runtime=previous,
        error_code="config_revision_changed" if status == "stale" else "",
        error_message=(
            "Model runtime configuration changed during preparation."
            if status == "stale"
            else "Model runtime preparation failed."
            if status == "rejected"
            else ""
        ),
    )


def _runner(tmp_path: Path, monkeypatch, *, picker: bool = False):
    import gateway.run as gateway_run

    home = tmp_path / "home"
    home.mkdir()
    config_path = home / "config.yaml"
    config_path.write_text(
        yaml.safe_dump(
            {
                "marker": "launch",
                "model": {"default": "old-model", "provider": "openrouter"},
            }
        ),
        encoding="utf-8",
    )
    monkeypatch.setattr(gateway_run, "_oria_core_home", home)
    monkeypatch.setattr("oria_core_constants.get_oria_core_home", lambda: home)
    monkeypatch.setattr("oria_core_cli.config.get_oria_core_home", lambda: home)
    monkeypatch.setattr("agent.models_dev.fetch_models_dev", lambda: {})
    monkeypatch.setattr(
        "oria_core_cli.model_switch.switch_model", lambda **_kwargs: _result()
    )
    monkeypatch.setattr(
        "oria_core_cli.model_switch_providers.list_picker_providers",
        lambda **_kwargs: [
            {"slug": "openrouter", "name": "OpenRouter", "models": ["new-model"]}
        ],
    )
    monkeypatch.setattr(
        "oria_core_cli.model_cost_guard.expensive_model_warning",
        lambda *_args, **_kwargs: None,
    )

    runner = object.__new__(GatewayRunner)
    adapter = _PickerAdapter() if picker else None
    runner.adapters = {Platform.TELEGRAM: adapter} if adapter else {}
    runner._voice_mode = {}
    runner._session_model_overrides = {}
    runner._pending_one_turn_model_restores = {}
    runner._pending_model_notes = {}
    runner._running_agents = {}
    runner._agent_cache = {}
    runner._agent_cache_lock = threading.Lock()
    runner._session_sources = {}
    runner.config = SimpleNamespace(multiplex_profiles=False)

    source = _source()
    session_key = build_session_key(source)
    entry = SessionEntry(
        session_key=session_key,
        session_id="sess-1",
        created_at=datetime.now(),
        updated_at=datetime.now(),
        platform=Platform.TELEGRAM,
        chat_type="dm",
        origin=source,
    )
    store = _SessionStore(entry)
    db = _SyncSessionDB()
    runner.session_store = store
    runner._async_session_store = None
    runner._session_db = SimpleNamespace(_db=db)
    runner._agent_cache[session_key] = (_CachedAgent(), 0.0, "sig")
    runner._evictions = []
    runner._evict_cached_agent = lambda key: runner._evictions.append(key)
    runner._release_evicted_agent_soft = (
        lambda _agent: runner._evictions.append(session_key)
    )
    return runner, session_key, config_path, store, db, adapter


def _seed_pending_one_turn_restore(
    runner: GatewayRunner,
    session_key: str,
    handle: PreviousRuntimeHandle,
) -> None:
    """Seed the real per-conversation once owner used by production publish."""
    state = runner._session_state(session_key)
    state.conversation.one_turn_restore = handle
    state.conversation.one_turn_repair_owner = OneTurnProjectionRepairOwner(
        boundary_generation=(
            state.persistent.model_runtime_boundary_generation
        ),
        conversation_generation=(
            state.persistent.model_runtime_conversation_generation
        ),
        session_id=runner.session_store.entry.session_id,
    )


async def _drive_picker(runner: GatewayRunner, adapter: _PickerAdapter) -> str:
    assert await runner._handle_model_command(_event("/model --global")) is None
    assert adapter.callback is not None
    return await adapter.callback("c1", "new-model", "openrouter")


@pytest.mark.asyncio
async def test_picker_confirmation_resolves_against_current_exact_config(
    tmp_path, monkeypatch
):
    runner, _session_key, config_path, _store, _db, adapter = _runner(
        tmp_path, monkeypatch, picker=True
    )
    calls = []

    def resolve(**kwargs):
        calls.append(kwargs)
        return _result()

    monkeypatch.setattr("oria_core_cli.model_switch.switch_model", resolve)
    assert await runner._handle_model_command(_event("/model --global")) is None

    config_path.write_text(
        yaml.safe_dump(
            {
                "model": {
                    "default": "fresh-baseline",
                    "provider": "openrouter",
                    "base_url": "https://fresh.example/v1",
                },
                "providers": {"openrouter": {"api_key": "fresh-credential-ref"}},
            }
        ),
        encoding="utf-8",
    )
    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.execute_model_runtime_switch",
        lambda *_args, **_kwargs: _outcome("committed", generation=8),
    )
    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.publish_model_runtime_outcome",
        lambda _agent, _outcome_value, callback: (callback() or True),
    )

    reply = await adapter.callback("c1", "new-model", "openrouter")

    assert "new-model" in reply
    assert calls[-1]["current_model"] == "fresh-baseline"
    assert calls[-1]["current_base_url"] == "https://fresh.example/v1"
    assert calls[-1]["user_providers"] == {
        "openrouter": {"api_key": "fresh-credential-ref"}
    }


@pytest.mark.asyncio
async def test_expensive_confirmation_re_resolves_current_exact_config(
    tmp_path, monkeypatch
):
    runner, _session_key, config_path, _store, _db, _adapter = _runner(
        tmp_path, monkeypatch
    )
    calls = []
    captured = {}

    def resolve(**kwargs):
        calls.append(kwargs)
        return _result()

    async def request_confirm(**kwargs):
        captured["handler"] = kwargs["handler"]
        return "confirm-open"

    runner._request_slash_confirm = request_confirm
    monkeypatch.setattr("oria_core_cli.model_switch.switch_model", resolve)
    monkeypatch.setattr(
        "oria_core_cli.model_cost_guard.expensive_model_warning",
        lambda *_args, **_kwargs: SimpleNamespace(message="expensive"),
    )
    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.execute_model_runtime_switch",
        lambda *_args, **_kwargs: _outcome("committed", generation=9),
    )
    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.publish_model_runtime_outcome",
        lambda _agent, _outcome_value, callback: (callback() or True),
    )

    assert (
        await runner._handle_model_command(_event("/model new-model --global"))
        == "confirm-open"
    )
    config_path.write_text(
        yaml.safe_dump(
            {
                "model": {
                    "default": "confirmed-baseline",
                    "provider": "openrouter",
                    "base_url": "https://confirmed.example/v1",
                },
                "providers": {"openrouter": {"api_key": "confirmed-ref"}},
            }
        ),
        encoding="utf-8",
    )

    reply = await captured["handler"]("once")

    assert "new-model" in reply
    assert len(calls) == 2
    assert calls[-1]["current_model"] == "confirmed-baseline"
    assert calls[-1]["current_base_url"] == "https://confirmed.example/v1"
    assert calls[-1]["user_providers"] == {
        "openrouter": {"api_key": "confirmed-ref"}
    }


@pytest.mark.asyncio
@pytest.mark.parametrize("path", ["direct", "picker"])
@pytest.mark.parametrize("status", ["stale", "rejected"])
async def test_failed_live_switch_has_no_gateway_publication(
    tmp_path, monkeypatch, path, status
):
    """A failed Task 2 outcome cannot leak any Gateway success projection."""
    runner, session_key, config_path, store, db, adapter = _runner(
        tmp_path, monkeypatch, picker=path == "picker"
    )
    before = config_path.read_bytes()
    calls = []

    def execute(agent, route, **kwargs):
        calls.append((agent, route, kwargs))
        return _outcome(status)

    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.execute_model_runtime_switch",
        execute,
    )

    if path == "picker":
        reply = await _drive_picker(runner, adapter)
    else:
        reply = await runner._handle_model_command(
            _event("/model new-model --global")
        )

    assert calls, "Gateway bypassed the Task 2 coordinator"
    assert "switched" not in (reply or "").lower()
    assert config_path.read_bytes() == before
    assert db.updates == []
    assert store.persisted == []
    assert runner._session_model_overrides == {}
    assert runner._pending_model_notes == {}
    assert runner._pending_one_turn_model_restores == {}
    assert runner._evictions == []
    assert session_key in runner._agent_cache
    assert runner._agent_cache[session_key][0].model == "old-model"


@pytest.mark.asyncio
async def test_live_global_switch_offloads_transaction_then_publishes(
    tmp_path, monkeypatch
):
    """Commit/install must finish off-loop before DB/note/override publication."""
    runner, session_key, config_path, store, db, _adapter = _runner(
        tmp_path, monkeypatch
    )
    agent = runner._agent_cache[session_key][0]
    loop_thread = threading.current_thread()
    transaction_threads = []

    def execute(candidate, route, **_kwargs):
        transaction_threads.append(threading.current_thread())
        model_cfg = yaml.safe_load(config_path.read_text())["model"]
        model_cfg["default"] = route.model
        config_path.write_text(yaml.safe_dump({"marker": "launch", "model": model_cfg}))
        candidate.model = route.model
        candidate.provider = route.provider
        candidate.requested_provider = route.provider
        candidate.base_url = route.base_url
        candidate.api_mode = route.api_mode
        return _outcome("committed", generation=7)

    def publish(candidate, outcome, callback):
        assert candidate.model == "new-model"
        assert yaml.safe_load(config_path.read_text())["model"]["default"] == "new-model"
        callback()
        return True

    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.execute_model_runtime_switch", execute
    )
    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.publish_model_runtime_outcome", publish
    )

    reply = await runner._handle_model_command(
        _event("/model new-model --global")
    )

    assert "new-model" in (reply or "")
    assert transaction_threads and all(t is not loop_thread for t in transaction_threads)
    assert db.updates == [("sess-1", "new-model")]
    assert runner._pending_model_notes[session_key]
    assert runner._session_model_overrides[session_key]["model"] == "new-model"
    assert store.persisted[-1][1]["model"] == "new-model"
    assert runner._evictions == [session_key]
    assert session_key not in runner._agent_cache


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "failure_owner,failure_timing",
    [
        ("load", "before"),
        ("db", "before"),
        ("db", "after"),
        ("store", "before"),
        ("store", "after"),
    ],
)
async def test_global_projection_failure_is_recovery_required_and_retryable(
    tmp_path, monkeypatch, failure_owner, failure_timing
):
    """A committed global route never masquerades as fully published."""
    runner, session_key, config_path, store, db, _adapter = _runner(
        tmp_path, monkeypatch
    )
    agent = runner._agent_cache[session_key][0]
    failures_left = 1
    failure_armed = False

    def fail_once(owner: str, apply_write) -> None:
        nonlocal failures_left
        if not failure_armed or owner != failure_owner or failures_left == 0:
            apply_write()
            return
        failures_left -= 1
        if failure_timing == "after":
            apply_write()
        raise RuntimeError(f"{owner}-{failure_timing}-new-secret")

    original_db_write = db.update_session_model
    original_store_write = store.set_model_override
    original_load = store.get_or_create_session
    store.get_or_create_session = lambda source: (
        fail_once("load", lambda: None) or original_load(source)
    )
    db.update_session_model = lambda sid, model: fail_once(
        "db", lambda: original_db_write(sid, model)
    )
    store.set_model_override = lambda key, override, **kwargs: fail_once(
        "store", lambda: original_store_write(key, override, **kwargs)
    )

    def execute(candidate, route, **_kwargs):
        nonlocal failure_armed
        cfg = yaml.safe_load(config_path.read_text(encoding="utf-8"))
        cfg["model"]["default"] = route.model
        config_path.write_text(yaml.safe_dump(cfg), encoding="utf-8")
        candidate.model = route.model
        candidate.provider = route.provider
        candidate.requested_provider = route.provider
        candidate.base_url = route.base_url
        candidate.api_mode = route.api_mode
        candidate.api_key = route.api_key
        failure_armed = True
        return _outcome("committed", generation=11)

    def publish(_candidate, _outcome_value, callback):
        callback()
        return True

    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.execute_model_runtime_switch", execute
    )
    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.publish_model_runtime_outcome", publish
    )

    reply = await runner._handle_model_command(
        _event("/model new-model --global")
    )

    assert "switched" not in (reply or "").lower()
    assert "recovery" in (reply or "").lower()
    assert "new-secret" not in (reply or "")
    assert agent.model == "new-model", "committed global authority is preserved"
    assert session_key in runner._agent_cache
    assert runner._pending_model_notes == {}
    assert runner._session_model_overrides == {}
    anchor = runner._session_state(
        session_key
    ).persistent.model_runtime_projection_recovery
    assert anchor is not None
    assert "new-secret" not in repr(dataclasses.asdict(anchor))

    first_db_count = len(db.updates)
    first_store_count = len(store.persisted)
    assert await runner._retry_pending_model_runtime_projection(session_key)
    assert db.current_model == "new-model"
    assert store.current_override is not None
    assert store.current_override["model"] == "new-model"
    assert "api_key" not in store.current_override
    assert session_key not in runner._session_model_overrides
    assert runner._pending_model_notes[session_key]
    assert session_key not in runner._agent_cache
    assert (
        runner._session_state(session_key)
        .persistent.model_runtime_projection_recovery
        is None
    )
    completed_counts = (len(db.updates), len(store.persisted))
    assert completed_counts[0] >= first_db_count
    assert completed_counts[1] >= first_store_count
    assert await runner._retry_pending_model_runtime_projection(session_key)
    assert (len(db.updates), len(store.persisted)) == completed_counts


@pytest.mark.asyncio
async def test_missing_db_projection_owner_requires_recovery(
    tmp_path, monkeypatch
):
    runner, session_key, config_path, store, _db, _adapter = _runner(
        tmp_path, monkeypatch
    )
    runner._session_db = None

    def execute(candidate, route, **_kwargs):
        cfg = yaml.safe_load(config_path.read_text(encoding="utf-8"))
        cfg["model"]["default"] = route.model
        config_path.write_text(yaml.safe_dump(cfg), encoding="utf-8")
        candidate.model = route.model
        return _outcome("committed", generation=12)

    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.execute_model_runtime_switch", execute
    )
    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.publish_model_runtime_outcome",
        lambda _agent, _outcome_value, callback: (callback() or True),
    )

    reply = await runner._handle_model_command(_event("/model new-model --global"))

    assert "switched" not in (reply or "").lower()
    assert "recovery" in (reply or "").lower()
    assert store.current_recovery is not None
    assert store.current_recovery["pending"]["db"] is True
    assert session_key in runner._agent_cache


@pytest.mark.asyncio
async def test_missing_db_owner_fences_deferred_session_recovery(
    tmp_path, monkeypatch
):
    runner, session_key, _config_path, store, _db, _adapter = _runner(
        tmp_path, monkeypatch
    )
    runner._agent_cache.clear()
    runner._session_db = None
    loop = asyncio.get_running_loop()
    callback_delays = []
    original_recovery_write = store.set_model_runtime_projection_recovery

    def slow_recovery_write(key, recovery, **kwargs):
        started = time.monotonic()
        loop.call_soon_threadsafe(
            lambda: callback_delays.append(time.monotonic() - started)
        )
        time.sleep(0.12)
        original_recovery_write(key, recovery, **kwargs)

    store.set_model_runtime_projection_recovery = slow_recovery_write
    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.execute_model_runtime_switch",
        lambda *_args, **_kwargs: _outcome("deferred"),
    )

    reply = await runner._handle_model_command(
        _event("/model new-model --session")
    )

    assert "switched" not in (reply or "").lower()
    assert "recovery" in (reply or "").lower()
    assert store.current_override is None
    assert store.current_recovery is not None
    assert store.current_recovery["scope"] == "session"
    assert store.current_recovery["route"]["model"] == "old-model"
    assert session_key not in runner._session_model_overrides
    await asyncio.sleep(0)
    assert callback_delays
    assert max(callback_delays) < 0.08


@pytest.mark.asyncio
async def test_session_compensation_recovery_retries_without_switch_note(
    tmp_path, monkeypatch
):
    runner, session_key, config_path, store, db, _adapter = _runner(
        tmp_path, monkeypatch
    )
    agent = runner._agent_cache[session_key][0]
    previous = {
        "model": "old-model",
        "provider": "openrouter",
    }
    runner._record_previous_session_projection_recovery(
        session_key=session_key,
        source=_source(),
        profile_home=config_path.parent,
        boundary_generation=0,
        expected_session_id="sess-1",
        previous_model="old-model",
        previous_override=previous,
        agent=agent,
        outcome=_outcome("session_only", generation=9),
        failed_target_model="new-model",
    )

    assert store.current_recovery is not None
    runner.__dict__["_sessions"] = {}
    assert await runner._retry_pending_model_runtime_projection(session_key)

    assert db.current_model == "old-model"
    assert store.current_override == previous
    assert runner._pending_model_notes == {}
    assert session_key not in runner._session_model_overrides

@pytest.mark.asyncio
async def test_global_recovery_rebases_to_newer_exact_profile_authority(
    tmp_path, monkeypatch
):
    runner, session_key, config_path, store, db, _adapter = _runner(
        tmp_path, monkeypatch
    )
    failed = False
    original_store = store.set_model_override

    def store_write(key, override, **kwargs):
        nonlocal failed
        if not failed:
            failed = True
            raise RuntimeError("projection failed")
        original_store(key, override, **kwargs)

    store.set_model_override = store_write

    def execute(candidate, route, **_kwargs):
        cfg = yaml.safe_load(config_path.read_text(encoding="utf-8"))
        cfg["model"].update(
            {"default": route.model, "provider": route.provider}
        )
        config_path.write_text(yaml.safe_dump(cfg), encoding="utf-8")
        candidate.model = route.model
        return _outcome("committed", generation=13)

    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.execute_model_runtime_switch", execute
    )
    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.publish_model_runtime_outcome",
        lambda _agent, _outcome_value, callback: (callback() or True),
    )
    reply = await runner._handle_model_command(_event("/model new-model --global"))
    assert "switched" not in (reply or "").lower()

    cfg = yaml.safe_load(config_path.read_text(encoding="utf-8"))
    cfg["model"].update(
        {
            "default": "newer-model",
            "provider": "anthropic",
            "base_url": "https://newer.example/v1",
        }
    )
    config_path.write_text(yaml.safe_dump(cfg), encoding="utf-8")

    runner.__dict__["_sessions"] = {}
    assert await runner._retry_pending_model_runtime_projection(session_key)
    assert db.current_model == "newer-model"
    assert store.current_override == {
        "model": "newer-model",
        "provider": "anthropic",
        "base_url": "https://newer.example/v1",
    }
    assert "new-model" not in repr(store.persisted[-1])


@pytest.mark.asyncio
@pytest.mark.parametrize("transition", ["boundary", "eviction"])
async def test_global_recovery_distinguishes_boundary_from_cache_churn(
    tmp_path, monkeypatch, transition
):
    runner, session_key, config_path, store, db, _adapter = _runner(
        tmp_path, monkeypatch
    )
    original_store = store.set_model_override
    failed = False

    def store_write(key, override, **kwargs):
        nonlocal failed
        if not failed:
            failed = True
            raise RuntimeError("partial projection")
        original_store(key, override, **kwargs)

    store.set_model_override = store_write

    def execute(candidate, route, **_kwargs):
        cfg = yaml.safe_load(config_path.read_text(encoding="utf-8"))
        cfg["model"]["default"] = route.model
        config_path.write_text(yaml.safe_dump(cfg), encoding="utf-8")
        candidate.model = route.model
        return _outcome("committed", generation=14)

    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.execute_model_runtime_switch", execute
    )
    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.publish_model_runtime_outcome",
        lambda _agent, _outcome_value, callback: (callback() or True),
    )
    await runner._handle_model_command(_event("/model new-model --global"))
    assert (
        runner._session_state(session_key)
        .persistent.model_runtime_projection_recovery
        is not None
    )

    if transition == "boundary":
        GatewayRunner._clear_conversation_scope(
            runner, session_key, reason="auto_reset"
        )
    else:
        GatewayRunner._evict_cached_agent(runner, session_key)
    before = (len(db.updates), len(store.persisted))

    assert await runner._retry_pending_model_runtime_projection(session_key)
    if transition == "boundary":
        assert (len(db.updates), len(store.persisted)) == before
        assert store.current_override is None
        assert runner._pending_model_notes == {}
    else:
        assert db.current_model == "new-model"
        assert store.current_override["model"] == "new-model"
    assert (
        runner._session_state(session_key)
        .persistent.model_runtime_projection_recovery
        is None
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("failure_owner", ["db", "store"])
async def test_session_projection_failure_restores_live_and_durable_state(
    tmp_path, monkeypatch, failure_owner
):
    runner, session_key, _config_path, store, db, _adapter = _runner(
        tmp_path, monkeypatch
    )
    agent = runner._agent_cache[session_key][0]
    handle = PreviousRuntimeHandle(token="session-rollback", agent_generation=4)
    prior_override = {"model": "old-model", "provider": "openrouter"}
    store.current_override = prior_override
    failure_armed = False
    failures_left = 1

    original_db_write = db.update_session_model
    original_store_write = store.set_model_override

    def maybe_fail(owner, apply_write):
        nonlocal failures_left
        apply_write()
        if failure_armed and owner == failure_owner and failures_left:
            failures_left -= 1
            raise RuntimeError(f"{owner}-lost-response-new-secret")

    db.update_session_model = lambda sid, model: maybe_fail(
        "db", lambda: original_db_write(sid, model)
    )
    store.set_model_override = lambda key, override, **kwargs: maybe_fail(
        "store", lambda: original_store_write(key, override, **kwargs)
    )

    def execute(candidate, route, **_kwargs):
        nonlocal failure_armed
        candidate.model = route.model
        candidate.provider = route.provider
        candidate.api_key = route.api_key
        candidate.base_url = route.base_url
        candidate.api_mode = route.api_mode
        failure_armed = True
        return _outcome("session_only", generation=4, previous=handle)

    def restore(candidate, received, **_kwargs):
        assert received is handle
        candidate.model = "old-model"
        candidate.provider = "openrouter"
        candidate.api_key = "old-secret"
        candidate.base_url = "https://old.example/v1"
        candidate.api_mode = "chat_completions"
        return SimpleNamespace()

    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.execute_model_runtime_switch", execute
    )
    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.publish_model_runtime_outcome",
        lambda _agent, _outcome_value, callback: (callback() or True),
    )
    monkeypatch.setattr("agent.model_runtime.install_previous_model_runtime", restore)

    reply = await runner._handle_model_command(_event("/model new-model --session"))

    assert "switched" not in (reply or "").lower()
    assert "new-secret" not in (reply or "")
    assert agent.model == "old-model"
    assert db.current_model == "old-model"
    assert store.current_override == prior_override
    assert runner._pending_model_notes == {}
    assert runner._session_model_overrides[session_key] == prior_override
    assert session_key in runner._agent_cache
    assert (
        runner._session_state(session_key)
        .persistent.model_runtime_projection_recovery
        is None
    )


@pytest.mark.asyncio
async def test_once_projection_failure_restores_without_orphan_handle(
    tmp_path, monkeypatch
):
    runner, session_key, _config_path, store, db, _adapter = _runner(
        tmp_path, monkeypatch
    )
    agent = runner._agent_cache[session_key][0]
    handle = PreviousRuntimeHandle(token="once-rollback", agent_generation=5)
    original_db_write = db.update_session_model
    failed = False

    def db_write(sid, model):
        nonlocal failed
        original_db_write(sid, model)
        if model == "new-model" and not failed:
            failed = True
            raise RuntimeError("lost-response-new-secret")

    db.update_session_model = db_write

    def execute(candidate, route, **_kwargs):
        candidate.model = route.model
        return _outcome("session_only", generation=5, previous=handle)

    def restore(candidate, received, **_kwargs):
        assert received is handle
        candidate.model = "old-model"
        return SimpleNamespace()

    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.execute_model_runtime_switch", execute
    )
    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.publish_model_runtime_outcome",
        lambda _agent, _outcome_value, callback: (callback() or True),
    )
    monkeypatch.setattr("agent.model_runtime.install_previous_model_runtime", restore)

    reply = await runner._handle_model_command(_event("/model new-model --once"))

    assert "switched" not in (reply or "").lower()
    assert "new-secret" not in (reply or "")
    assert agent.model == "old-model"
    assert db.current_model == "old-model"
    assert store.current_override is None
    assert runner._pending_one_turn_model_restores == {}
    assert runner._pending_model_notes == {}


@pytest.mark.asyncio
async def test_session_projection_restore_error_disposes_and_evicts_target(
    tmp_path, monkeypatch
):
    from agent.model_runtime import ModelRuntimeInstallError

    runner, session_key, _config_path, store, db, _adapter = _runner(
        tmp_path, monkeypatch
    )
    agent = runner._agent_cache[session_key][0]
    handle = PreviousRuntimeHandle(token="restore-error", agent_generation=7)
    original_db = db.update_session_model
    failed = False
    disposed = []

    def db_write(sid, model):
        nonlocal failed
        original_db(sid, model)
        if model == "new-model" and not failed:
            failed = True
            raise RuntimeError("lost response")

    db.update_session_model = db_write

    def execute(candidate, route, **_kwargs):
        candidate.model = route.model
        return _outcome("session_only", generation=7, previous=handle)

    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.execute_model_runtime_switch", execute
    )
    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.publish_model_runtime_outcome",
        lambda _agent, _outcome_value, callback: (callback() or True),
    )
    monkeypatch.setattr(
        "agent.model_runtime.install_previous_model_runtime",
        lambda *_args, **_kwargs: (_ for _ in ()).throw(
            ModelRuntimeInstallError("unavailable")
        ),
    )
    monkeypatch.setattr(
        "agent.model_runtime.dispose_previous_model_runtime",
        lambda candidate, received: disposed.append((candidate, received)),
    )

    reply = await runner._handle_model_command(_event("/model new-model --session"))

    assert "switched" not in (reply or "").lower()
    assert disposed == [(agent, handle)]
    assert db.current_model == "old-model"
    assert store.current_override is None
    assert runner._pending_model_notes == {}
    assert session_key not in runner._agent_cache
    assert (
        runner._session_state(session_key)
        .persistent.model_runtime_projection_recovery
        is None
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("failure_owner", ["db", "store"])
async def test_agentless_deferred_session_failure_rolls_back_without_success(
    tmp_path, monkeypatch, failure_owner
):
    runner, session_key, _config_path, store, db, _adapter = _runner(
        tmp_path, monkeypatch
    )
    runner._agent_cache.clear()
    armed = False
    failures = 1
    original_db = db.update_session_model
    original_store = store.set_model_override

    def fail(owner, apply):
        nonlocal failures
        apply()
        if armed and owner == failure_owner and failures:
            failures -= 1
            raise RuntimeError(f"{owner}-agentless-new-secret")

    db.update_session_model = lambda sid, model: fail(
        "db", lambda: original_db(sid, model)
    )
    store.set_model_override = lambda key, override, **kwargs: fail(
        "store", lambda: original_store(key, override, **kwargs)
    )

    def execute(*_args, **_kwargs):
        nonlocal armed
        armed = True
        return _outcome("deferred", generation=0)

    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.execute_model_runtime_switch", execute
    )

    reply = await runner._handle_model_command(_event("/model new-model --session"))

    assert "switched" not in (reply or "").lower()
    assert "new-secret" not in (reply or "")
    assert db.current_model == "old-model"
    assert store.current_override is None
    assert runner._pending_model_notes == {}
    assert runner._session_model_overrides == {}
    assert (
        runner._session_state(session_key)
        .persistent.model_runtime_projection_recovery
        is None
    )


@pytest.mark.asyncio
async def test_live_session_switch_installs_without_global_config_write(
    tmp_path, monkeypatch
):
    runner, session_key, config_path, store, db, _adapter = _runner(
        tmp_path, monkeypatch
    )
    agent = runner._agent_cache[session_key][0]
    before = config_path.read_bytes()

    def execute(candidate, route, **kwargs):
        assert candidate is agent
        assert kwargs["scope"] == "session"
        candidate.model = route.model
        candidate.provider = route.provider
        candidate.api_key = route.api_key
        candidate.base_url = route.base_url
        candidate.api_mode = route.api_mode
        return _outcome("session_only", generation=4)

    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.execute_model_runtime_switch", execute
    )
    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.publish_model_runtime_outcome",
        lambda _agent, _outcome, callback: (callback() or True),
    )

    reply = await runner._handle_model_command(_event("/model new-model"))

    assert "new-model" in (reply or "")
    assert config_path.read_bytes() == before
    assert agent.model == "new-model"
    assert db.updates == [("sess-1", "new-model")]
    assert runner._session_model_overrides[session_key]["model"] == "new-model"
    assert store.persisted[-1][1]["model"] == "new-model"
    assert runner._evictions == [session_key]
    assert session_key not in runner._agent_cache


@pytest.mark.asyncio
@pytest.mark.parametrize("path", ["direct", "picker"])
async def test_agentless_global_is_config_only_without_gateway_projection(
    tmp_path, monkeypatch, path
):
    runner, session_key, config_path, store, db, adapter = _runner(
        tmp_path, monkeypatch, picker=path == "picker"
    )
    runner._agent_cache.clear()

    def execute(agent, route, **kwargs):
        assert agent is None
        assert kwargs["scope"] == "global"
        config = yaml.safe_load(config_path.read_text())
        config["model"]["default"] = route.model
        config_path.write_text(yaml.safe_dump(config), encoding="utf-8")
        return _outcome("committed")

    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.execute_model_runtime_switch", execute
    )

    if path == "picker":
        reply = await _drive_picker(runner, adapter)
    else:
        reply = await runner._handle_model_command(
            _event("/model new-model --global")
        )

    assert "new-model" in (reply or "")
    assert yaml.safe_load(config_path.read_text())["model"]["default"] == "new-model"
    assert db.updates == []
    assert store.persisted == []
    assert runner._session_model_overrides == {}
    assert runner._pending_model_notes == {}
    assert runner._pending_one_turn_model_restores == {}
    assert session_key not in runner._agent_cache


@pytest.mark.asyncio
async def test_stale_publication_gate_has_no_gateway_success_projection(
    tmp_path, monkeypatch
):
    runner, session_key, config_path, store, db, _adapter = _runner(
        tmp_path, monkeypatch
    )
    before = config_path.read_bytes()

    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.execute_model_runtime_switch",
        lambda *_args, **_kwargs: _outcome("session_only", generation=7),
    )
    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.publish_model_runtime_outcome",
        lambda *_args, **_kwargs: False,
    )

    reply = await runner._handle_model_command(_event("/model new-model"))

    assert "failed" in (reply or "")
    assert "switched" not in (reply or "").lower()
    assert "new-secret" not in (reply or "")
    assert config_path.read_bytes() == before
    assert db.updates == []
    assert store.persisted == []
    assert runner._session_model_overrides == {}
    assert runner._pending_model_notes == {}
    assert runner._pending_one_turn_model_restores == {}
    assert runner._evictions == []
    assert session_key in runner._agent_cache


@pytest.mark.asyncio
async def test_request_ticket_precedes_resolution_so_slow_old_request_loses(
    tmp_path, monkeypatch
):
    runner, session_key, _config_path, _store, db, _adapter = _runner(
        tmp_path, monkeypatch
    )
    slow_started = threading.Event()
    release_slow = threading.Event()
    ticket_lock = threading.Lock()
    reservations = []

    def reserve(_agent, *, profile_home):
        with ticket_lock:
            ticket = SimpleNamespace(request_generation=len(reservations) + 1)
            reservations.append((ticket, Path(profile_home)))
            return ticket

    def resolve(*, raw_input, **_kwargs):
        if raw_input == "slow-model":
            slow_started.set()
            assert release_slow.wait(5)
        return dataclasses.replace(_result(), new_model=raw_input)

    def execute(candidate, route, **kwargs):
        ticket = kwargs.get("request_ticket")
        assert ticket is not None
        with ticket_lock:
            newest = reservations[-1][0]
        if ticket is not newest:
            return _outcome("stale", generation=newest.request_generation)
        candidate.model = route.model
        return dataclasses.replace(
            _outcome("session_only", generation=ticket.request_generation),
            route=ModelRouteIdentity(
                model=route.model,
                provider=route.provider,
                base_url=route.base_url,
                api_mode=route.api_mode,
            ),
        )

    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.reserve_model_runtime_switch", reserve
    )
    monkeypatch.setattr("oria_core_cli.model_switch.switch_model", resolve)
    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.execute_model_runtime_switch", execute
    )
    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.publish_model_runtime_outcome",
        lambda _agent, _outcome, callback: (callback() or True),
    )

    slow = asyncio.create_task(
        runner._handle_model_command(_event("/model slow-model --session"))
    )
    assert await asyncio.to_thread(slow_started.wait, 5)
    fast_reply = await runner._handle_model_command(
        _event("/model fast-model --session")
    )
    release_slow.set()
    slow_reply = await slow

    assert len(reservations) == 2
    assert "fast-model" in (fast_reply or "")
    assert "failed" in (slow_reply or "")
    assert db.updates == [("sess-1", "fast-model")]
    assert runner._session_model_overrides[session_key]["model"] == "fast-model"


@pytest.mark.asyncio
async def test_detached_old_agent_cannot_publish_over_new_cached_owner(
    tmp_path, monkeypatch
):
    runner, session_key, _config_path, store, db, _adapter = _runner(
        tmp_path, monkeypatch
    )
    old_agent = runner._agent_cache[session_key][0]
    slow_started = threading.Event()
    release_slow = threading.Event()

    def resolve(*, raw_input, **_kwargs):
        if raw_input == "slow-model":
            slow_started.set()
            assert release_slow.wait(5)
        return dataclasses.replace(_result(), new_model=raw_input)

    def execute(candidate, route, **_kwargs):
        candidate.model = route.model
        return ModelRuntimeSwitchOutcome(
            status="session_only",
            route=ModelRouteIdentity(
                model=route.model,
                provider=route.provider,
                base_url=route.base_url,
                api_mode=route.api_mode,
            ),
            config_revision=f"rev-{route.model}",
            install_generation=1,
        )

    monkeypatch.setattr("oria_core_cli.model_switch.switch_model", resolve)
    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.execute_model_runtime_switch", execute
    )
    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.publish_model_runtime_outcome",
        lambda _agent, _outcome, callback: (callback() or True),
    )

    slow = asyncio.create_task(
        runner._handle_model_command(_event("/model slow-model --session"))
    )
    assert await asyncio.to_thread(slow_started.wait, 5)
    GatewayRunner._evict_cached_agent(runner, session_key)
    new_agent = _CachedAgent()
    runner._agent_cache[session_key] = (new_agent, 0.0, "new-sig")

    new_reply = await runner._handle_model_command(
        _event("/model newest-model --session")
    )
    release_slow.set()
    old_reply = await slow

    assert old_agent is not new_agent
    assert "newest-model" in (new_reply or "")
    assert "failed" in (old_reply or "")
    assert db.updates == [("sess-1", "newest-model")]
    assert store.persisted[-1][1]["model"] == "newest-model"
    assert runner._session_model_overrides[session_key]["model"] == "newest-model"
    assert "newest-model" in runner._pending_model_notes[session_key]


@pytest.mark.asyncio
async def test_committed_global_detached_owner_persists_recovery_before_projection(
    tmp_path, monkeypatch
):
    runner, session_key, config_path, store, db, _adapter = _runner(
        tmp_path, monkeypatch
    )
    original_recovery_write = store.set_model_runtime_projection_recovery
    recovery_failures = 1

    def recovery_write(key, recovery, **kwargs):
        nonlocal recovery_failures
        if recovery_failures:
            recovery_failures -= 1
            raise RuntimeError("recovery owner transient failure")
        original_recovery_write(key, recovery, **kwargs)

    store.set_model_runtime_projection_recovery = recovery_write

    def execute(candidate, route, **_kwargs):
        cfg = yaml.safe_load(config_path.read_text(encoding="utf-8"))
        cfg["model"].update(
            {
                "default": route.model,
                "provider": route.provider,
                "base_url": route.base_url,
                "api_mode": route.api_mode,
            }
        )
        config_path.write_text(yaml.safe_dump(cfg), encoding="utf-8")
        candidate.model = route.model
        return _outcome("committed", generation=21)

    def publish(_candidate, _outcome_value, callback):
        runner._agent_cache[session_key] = (_CachedAgent(), 0.0, "replacement")
        callback()
        return True

    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.execute_model_runtime_switch", execute
    )
    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.publish_model_runtime_outcome", publish
    )

    reply = await runner._handle_model_command(_event("/model new-model --global"))

    assert "switched" not in (reply or "").lower()
    assert db.updates == []
    assert store.persisted == []
    assert store.current_recovery is not None
    assert store.current_recovery["config_revision"] == "rev-new"
    assert store.current_recovery["route"]["model"] == "new-model"
    assert "new-secret" not in repr(store.current_recovery)


@pytest.mark.asyncio
async def test_cancelled_committed_global_persists_durable_recovery_anchor(
    tmp_path, monkeypatch
):
    runner, _session_key, config_path, store, db, _adapter = _runner(
        tmp_path, monkeypatch
    )
    original_recovery_write = store.set_model_runtime_projection_recovery
    recovery_failures = 1

    def recovery_write(key, recovery, **kwargs):
        nonlocal recovery_failures
        if recovery_failures:
            recovery_failures -= 1
            raise RuntimeError("recovery owner transient failure")
        original_recovery_write(key, recovery, **kwargs)

    store.set_model_runtime_projection_recovery = recovery_write
    publication_started = threading.Event()
    release_publication = threading.Event()

    def execute(candidate, route, **_kwargs):
        cfg = yaml.safe_load(config_path.read_text(encoding="utf-8"))
        cfg["model"]["default"] = route.model
        config_path.write_text(yaml.safe_dump(cfg), encoding="utf-8")
        candidate.model = route.model
        return _outcome("committed", generation=22)

    def publish(_candidate, _outcome_value, callback):
        publication_started.set()
        assert release_publication.wait(5)
        callback()
        return True

    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.execute_model_runtime_switch", execute
    )
    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.publish_model_runtime_outcome", publish
    )

    task = asyncio.create_task(
        runner._handle_model_command(_event("/model new-model --global"))
    )
    assert await asyncio.to_thread(publication_started.wait, 5)
    task.cancel()
    await asyncio.sleep(0.05)
    release_publication.set()
    with pytest.raises(asyncio.CancelledError):
        await task

    assert db.updates == []
    assert store.persisted == []
    assert store.current_recovery is not None
    assert store.current_recovery["route"]["model"] == "new-model"


@pytest.mark.asyncio
async def test_cancelled_committed_global_keeps_emergency_latch_when_all_cursor_writes_fail(
    tmp_path, monkeypatch
):
    runner, session_key, config_path, store, _db, _adapter = _runner(
        tmp_path, monkeypatch
    )
    transaction_started = threading.Event()
    release_transaction = threading.Event()
    store.set_model_runtime_projection_recovery = (
        lambda *_args, **_kwargs: (_ for _ in ()).throw(
            RuntimeError("all-recovery-media-unavailable")
        )
    )

    def execute(candidate, route, **_kwargs):
        transaction_started.set()
        assert release_transaction.wait(5)
        cfg = yaml.safe_load(config_path.read_text(encoding="utf-8"))
        cfg["model"]["default"] = route.model
        config_path.write_text(yaml.safe_dump(cfg), encoding="utf-8")
        candidate.model = route.model
        return _outcome("committed", generation=23)

    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.execute_model_runtime_switch", execute
    )
    task = asyncio.create_task(
        runner._handle_model_command(_event("/model new-model --global"))
    )
    assert await asyncio.to_thread(transaction_started.wait, 5)
    task.cancel()
    release_transaction.set()

    with pytest.raises(asyncio.CancelledError):
        await task

    state = runner._session_state(session_key).persistent
    assert state.model_runtime_projection_recovery is not None
    assert state.model_runtime_projection_recovery.model == "new-model"
    assert state.model_runtime_recovery_agent is not None
    assert store.current_recovery is None


@pytest.mark.asyncio
async def test_cancelled_agentless_global_remains_config_only(
    tmp_path, monkeypatch
):
    runner, session_key, config_path, store, db, _adapter = _runner(
        tmp_path, monkeypatch
    )
    runner._agent_cache.clear()
    transaction_started = threading.Event()
    release_transaction = threading.Event()

    def execute(candidate, route, **_kwargs):
        assert candidate is None
        transaction_started.set()
        assert release_transaction.wait(5)
        cfg = yaml.safe_load(config_path.read_text(encoding="utf-8"))
        cfg["model"]["default"] = route.model
        config_path.write_text(yaml.safe_dump(cfg), encoding="utf-8")
        return _outcome("committed", generation=24)

    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.execute_model_runtime_switch", execute
    )
    task = asyncio.create_task(
        runner._handle_model_command(_event("/model new-model --global"))
    )
    assert await asyncio.to_thread(transaction_started.wait, 5)
    task.cancel()
    release_transaction.set()

    with pytest.raises(asyncio.CancelledError):
        await task

    state = runner._session_state(session_key).persistent
    assert yaml.safe_load(config_path.read_text())["model"]["default"] == "new-model"
    assert state.model_runtime_projection_recovery is None
    assert state.model_runtime_recovery_agent is None
    assert store.current_recovery is None
    assert store.current_override is None
    assert db.updates == []
    assert runner._pending_model_notes == {}


@pytest.mark.asyncio
async def test_durable_global_recovery_survives_process_state_restart(
    tmp_path, monkeypatch
):
    runner, session_key, config_path, store, db, _adapter = _runner(
        tmp_path, monkeypatch
    )
    store.current_override = {"model": "old-model", "provider": "openrouter"}
    failed = False
    original_store_write = store.set_model_override

    def store_write(key, override, **kwargs):
        nonlocal failed
        if not failed:
            failed = True
            raise RuntimeError("store unavailable")
        original_store_write(key, override, **kwargs)

    store.set_model_override = store_write

    execute_candidates = []

    def execute(candidate, route, **_kwargs):
        execute_candidates.append(candidate)
        cfg = yaml.safe_load(config_path.read_text(encoding="utf-8"))
        cfg["model"].update(
            {
                "default": route.model,
                "provider": route.provider,
                "base_url": route.base_url,
                "api_mode": route.api_mode,
            }
        )
        config_path.write_text(yaml.safe_dump(cfg), encoding="utf-8")
        if candidate is not None:
            candidate.model = route.model
        return _outcome("committed", generation=23)

    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.execute_model_runtime_switch", execute
    )
    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.publish_model_runtime_outcome",
        lambda _agent, _outcome_value, callback: (callback() or True),
    )

    reply = await runner._handle_model_command(_event("/model new-model --global"))
    assert "recovery" in (reply or "").lower()
    assert store.current_recovery is not None

    runner.__dict__["_sessions"] = {}
    runner._session_model_overrides = {}
    runner._pending_model_notes = {}
    runner._agent_cache = {}

    runner._rehydrate_session_model_override(session_key)
    assert session_key not in runner._session_model_overrides
    retry_reply = await runner._handle_model_command(
        _event("/model new-model --global")
    )
    assert "new-model" in (retry_reply or "")
    assert execute_candidates[-1] is None
    assert db.current_model == "new-model"
    assert store.current_override == {
        "model": "new-model",
        "provider": "openrouter",
        "base_url": "https://new.example/v1",
        "api_mode": "chat_completions",
    }
    assert store.current_recovery is None


@pytest.mark.asyncio
async def test_durable_recovery_profile_mismatch_fails_closed(
    tmp_path, monkeypatch
):
    runner, session_key, _config_path, store, db, _adapter = _runner(
        tmp_path, monkeypatch
    )
    runner.config = SimpleNamespace(multiplex_profiles=True)
    store.entry.origin = _source(profile="named")
    store.current_recovery = {
        "version": 1,
        "scope": "global",
        "config_revision": "rev-pending",
        "install_generation": 24,
        "route": {"model": "new-model", "provider": "openrouter"},
        "store_projection": {
            "model": "new-model",
            "provider": "openrouter",
        },
        "store_should_clear": False,
        "pending": {"db": True, "store": True},
        "previous_model": "old-model",
        "provider_label": "OpenRouter",
        "suppress_note": False,
        "profile": "different-profile",
        "attempt_count": 0,
    }
    runner.__dict__["_sessions"] = {}
    runner._resolve_profile_home_for_source = lambda _source: tmp_path / "named"

    assert not await runner._retry_pending_model_runtime_projection(session_key)
    assert db.updates == []
    assert store.persisted == []
    assert store.current_recovery is not None


@pytest.mark.asyncio
async def test_global_recovery_keeps_cursor_when_new_authority_is_malformed(
    tmp_path, monkeypatch
):
    runner, session_key, config_path, store, db, _adapter = _runner(
        tmp_path, monkeypatch
    )
    config_path.write_text(
        yaml.safe_dump({"model": {"default": "newer-model"}}),
        encoding="utf-8",
    )
    store.current_recovery = {
        "version": 1,
        "scope": "global",
        "config_revision": "superseded-revision",
        "install_generation": 24,
        "route": {"model": "old-target", "provider": "openrouter"},
        "store_projection": {
            "model": "old-target",
            "provider": "openrouter",
        },
        "store_should_clear": False,
        "pending": {"db": True, "store": True},
        "previous_model": "old-model",
        "provider_label": "OpenRouter",
        "suppress_note": False,
        "profile": "",
        "attempt_count": 0,
    }
    runner.__dict__["_sessions"] = {}

    assert not await runner._retry_pending_model_runtime_projection(session_key)
    assert db.updates == []
    assert store.persisted == []
    assert store.current_recovery is not None


@pytest.mark.asyncio
async def test_switch_admission_fences_recovery_created_after_resolution(
    tmp_path, monkeypatch
):
    runner, session_key, _config_path, store, db, _adapter = _runner(
        tmp_path, monkeypatch
    )
    store.current_recovery = {
        "version": 1,
        "scope": "session",
        "config_revision": "rev-pending",
        "install_generation": 24,
        "route": {"model": "old-model", "provider": "openrouter"},
        "store_projection": None,
        "store_should_clear": True,
        "pending": {"db": True, "store": True},
        "previous_model": "failed-target",
        "provider_label": "OpenRouter",
        "suppress_note": True,
        "profile": "",
        "attempt_count": 0,
    }
    runner.__dict__["_sessions"] = {}

    def fail_recovery(_session_id, _model):
        raise RuntimeError("projection owner unavailable")

    db.update_session_model = fail_recovery

    def must_not_execute(*_args, **_kwargs):
        raise AssertionError("Task 2 must not run before durable recovery")

    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.execute_model_runtime_switch",
        must_not_execute,
    )
    state = runner._session_state(session_key)

    outcome, published = await runner._execute_gateway_model_runtime_switch(
        result=_result(),
        session_key=session_key,
        source=store.entry.origin,
        current_model="old-model",
        profile_home=tmp_path / "home",
        scope="session",
        agent=runner._agent_cache[session_key][0],
        request_ticket=None,
        boundary_generation=state.persistent.model_runtime_boundary_generation,
    )

    assert not published
    assert outcome.error_code == "projection_recovery_required"
    assert store.current_recovery is not None


@pytest.mark.asyncio
async def test_switch_admission_reconciles_then_rejects_pre_recovery_resolution(
    tmp_path, monkeypatch
):
    runner, session_key, _config_path, store, db, _adapter = _runner(
        tmp_path, monkeypatch
    )
    store.current_recovery = {
        "version": 1,
        "scope": "session",
        "config_revision": "rev-pending",
        "install_generation": 24,
        "route": {"model": "prior-session", "provider": "openrouter"},
        "store_projection": {
            "model": "prior-session",
            "provider": "openrouter",
        },
        "store_should_clear": False,
        "pending": {"db": True, "store": True},
        "previous_model": "failed-target",
        "provider_label": "OpenRouter",
        "suppress_note": True,
        "profile": "",
        "attempt_count": 0,
    }
    runner.__dict__["_sessions"] = {}

    def must_not_execute(*_args, **_kwargs):
        raise AssertionError("stale resolved request must be retried")

    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.execute_model_runtime_switch",
        must_not_execute,
    )
    state = runner._session_state(session_key)

    outcome, published = await runner._execute_gateway_model_runtime_switch(
        result=_result(),
        session_key=session_key,
        source=store.entry.origin,
        current_model="old-model",
        profile_home=tmp_path / "home",
        scope="session",
        agent=runner._agent_cache[session_key][0],
        request_ticket=None,
        boundary_generation=state.persistent.model_runtime_boundary_generation,
    )

    assert not published
    assert outcome.error_code == "projection_recovered_retry_required"
    assert db.current_model == "prior-session"
    assert store.current_override["model"] == "prior-session"
    assert store.current_recovery is None


@pytest.mark.asyncio
async def test_model_command_refreshes_session_baseline_after_recovery(
    tmp_path, monkeypatch
):
    runner, session_key, _config_path, store, _db, _adapter = _runner(
        tmp_path, monkeypatch
    )
    store.current_recovery = {
        "version": 1,
        "scope": "session",
        "config_revision": "rev-pending",
        "install_generation": 24,
        "route": {"model": "prior-session", "provider": "openrouter"},
        "store_projection": {
            "model": "prior-session",
            "provider": "openrouter",
            "base_url": "https://prior.example/v1",
            "api_mode": "chat_completions",
        },
        "store_should_clear": False,
        "pending": {"db": True, "store": True},
        "previous_model": "failed-target",
        "provider_label": "OpenRouter",
        "suppress_note": True,
        "profile": "",
        "attempt_count": 0,
    }
    runner.__dict__["_sessions"] = {}
    captured = {}

    def resolve(**kwargs):
        captured.update(kwargs)
        result = _result()
        result.success = False
        result.error_message = "stop after baseline capture"
        return result

    monkeypatch.setattr("oria_core_cli.model_switch.switch_model", resolve)

    reply = await runner._handle_model_command(
        _event("/model next-model --session")
    )

    assert "stop after baseline capture" in (reply or "")
    assert captured["current_model"] == "prior-session"
    assert captured["current_provider"] == "openrouter"
    assert captured["current_base_url"] == "https://prior.example/v1"
    assert store.current_recovery is None


@pytest.mark.asyncio
async def test_recovered_baseline_resolution_cannot_overwrite_newer_memory_override(
    tmp_path, monkeypatch
):
    runner, session_key, _config_path, store, _db, _adapter = _runner(
        tmp_path, monkeypatch
    )
    store.current_override = {
        "model": "prior-session",
        "provider": "openrouter",
        "base_url": "https://prior.example/v1",
        "api_mode": "chat_completions",
    }
    runner.__dict__["_sessions"] = {}
    resolution_started = threading.Event()
    release_resolution = threading.Event()

    def slow_provider_resolution(_provider):
        resolution_started.set()
        assert release_resolution.wait(timeout=2)
        return {"api_key": "old-secret", "api_mode": "chat_completions"}

    monkeypatch.setattr(
        "gateway.run._resolve_runtime_agent_kwargs_for_provider",
        slow_provider_resolution,
    )

    def stop_switch(**_kwargs):
        result = _result()
        result.success = False
        result.error_message = "stop after baseline capture"
        return result

    monkeypatch.setattr("oria_core_cli.model_switch.switch_model", stop_switch)
    command = asyncio.create_task(
        runner._handle_model_command(_event("/model next-model --session"))
    )
    assert await asyncio.to_thread(resolution_started.wait, 1)
    runner._session_model_overrides[session_key] = {
        "model": "newer-session",
        "provider": "openrouter",
        "api_key": "newer-secret",
    }
    release_resolution.set()

    assert "stop after baseline capture" in ((await command) or "")
    assert runner._session_model_overrides[session_key]["model"] == "newer-session"
    assert runner._session_model_overrides[session_key]["api_key"] == "newer-secret"


@pytest.mark.asyncio
async def test_slow_persisted_baseline_is_rejected_across_conversation_boundary(
    tmp_path, monkeypatch
):
    runner, session_key, _config_path, store, _db, _adapter = _runner(
        tmp_path, monkeypatch
    )
    store.current_override = {
        "model": "prior-session",
        "provider": "openrouter",
    }
    runner.__dict__["_sessions"] = {}
    resolution_started = threading.Event()
    release_resolution = threading.Event()
    switch_calls = []

    def slow_provider_resolution(_provider):
        resolution_started.set()
        assert release_resolution.wait(timeout=2)
        return {"api_key": "old-secret", "api_mode": "chat_completions"}

    monkeypatch.setattr(
        "gateway.run._resolve_runtime_agent_kwargs_for_provider",
        slow_provider_resolution,
    )
    monkeypatch.setattr(
        "oria_core_cli.model_switch.switch_model",
        lambda **kwargs: switch_calls.append(kwargs) or _result(),
    )
    command = asyncio.create_task(
        runner._handle_model_command(_event("/model next-model --session"))
    )
    assert await asyncio.to_thread(resolution_started.wait, 1)
    runner._clear_conversation_scope(session_key, reason="test_new_boundary")
    store.current_override = None
    release_resolution.set()

    reply = await command

    assert "superseded" in (reply or "").lower()
    assert switch_calls == []


@pytest.mark.asyncio
async def test_cancelled_recovery_keeps_switch_lock_until_projection_worker_settles(
    tmp_path, monkeypatch
):
    runner, session_key, _config_path, store, db, _adapter = _runner(
        tmp_path, monkeypatch
    )
    store.current_recovery = {
        "version": 1,
        "scope": "session",
        "config_revision": "rev-pending",
        "install_generation": 24,
        "route": {"model": "old-model", "provider": "openrouter"},
        "store_projection": None,
        "store_should_clear": True,
        "pending": {"db": True, "store": True},
        "previous_model": "failed-target",
        "provider_label": "OpenRouter",
        "suppress_note": True,
        "profile": "",
        "attempt_count": 0,
    }
    runner.__dict__["_sessions"] = {}
    db_started = threading.Event()
    release_db = threading.Event()
    original_db_write = db.update_session_model

    def slow_db_write(session_id, model):
        original_db_write(session_id, model)
        db_started.set()
        assert release_db.wait(timeout=2)

    db.update_session_model = slow_db_write
    retry = asyncio.create_task(
        runner._retry_pending_model_runtime_projection(session_key)
    )
    assert await asyncio.to_thread(db_started.wait, 1)

    retry.cancel()
    await asyncio.sleep(0.05)
    assert not retry.done()

    release_db.set()
    with pytest.raises(asyncio.CancelledError):
        await retry
    assert store.current_recovery is None


@pytest.mark.asyncio
async def test_projection_retry_does_not_hold_boundary_lock_across_durable_clear(
    tmp_path, monkeypatch
):
    runner, session_key, _config_path, store, _db, _adapter = _runner(
        tmp_path, monkeypatch
    )
    state = runner._session_state(session_key)
    state.persistent.model_runtime_projection_recovery = ModelRuntimeProjectionRecovery(
        source=store.entry.origin,
        profile_home=tmp_path / "home",
        session_key=session_key,
        session_id=None,
        scope="session",
        model="new-model",
        provider="openrouter",
        base_url="https://new.example/v1",
        api_mode="chat_completions",
        config_revision="rev-pending",
        install_generation=24,
        boundary_generation=0,
        conversation_generation=0,
        previous_model="old-model",
        provider_label="OpenRouter",
        store_projection=None,
        store_should_clear=True,
    )
    state.persistent.model_runtime_projection_recovery.conversation_generation = 0
    state.persistent.model_runtime_conversation_generation = 1
    clear_started = threading.Event()
    release_clear = threading.Event()

    def slow_clear(_session_key, **_kwargs):
        clear_started.set()
        assert release_clear.wait(timeout=2)

    monkeypatch.setattr(
        runner, "_clear_model_runtime_projection_recovery_sync", slow_clear
    )
    retry = asyncio.create_task(
        runner._retry_pending_model_runtime_projection(session_key)
    )
    assert await asyncio.to_thread(clear_started.wait, 1)

    def acquire_boundary_lock():
        acquired = state.persistent.model_runtime_boundary_lock.acquire(timeout=0.2)
        if acquired:
            state.persistent.model_runtime_boundary_lock.release()
        return acquired

    try:
        assert await asyncio.to_thread(acquire_boundary_lock)
    finally:
        release_clear.set()
    assert await retry


@pytest.mark.asyncio
async def test_recovery_clear_cannot_publish_across_conversation_boundary(
    tmp_path, monkeypatch
):
    runner, session_key, _config_path, store, _db, _adapter = _runner(
        tmp_path, monkeypatch
    )
    state = runner._session_state(session_key)
    anchor = ModelRuntimeProjectionRecovery(
        source=store.entry.origin,
        profile_home=tmp_path / "home",
        session_key=session_key,
        session_id="sess-1",
        scope="session",
        model="recovered-model",
        provider="openrouter",
        base_url=None,
        api_mode="chat_completions",
        config_revision="rev-recovered",
        install_generation=24,
        boundary_generation=0,
        conversation_generation=0,
        previous_model="failed-target",
        provider_label="OpenRouter",
        store_projection={"model": "recovered-model", "provider": "openrouter"},
        db_pending=False,
        store_pending=False,
        suppress_note=False,
    )
    state.persistent.model_runtime_projection_recovery = anchor
    store.current_recovery = runner._model_runtime_projection_recovery_payload(anchor)
    clear_started = threading.Event()
    release_clear = threading.Event()
    original_clear = runner._clear_model_runtime_projection_recovery_sync

    def clear_then_pause(*args, **kwargs):
        original_clear(*args, **kwargs)
        clear_started.set()
        assert release_clear.wait(5)

    monkeypatch.setattr(
        runner, "_clear_model_runtime_projection_recovery_sync", clear_then_pause
    )
    retry = asyncio.create_task(
        runner._retry_pending_model_runtime_projection(session_key)
    )
    assert await asyncio.to_thread(clear_started.wait, 5)

    GatewayRunner._clear_conversation_scope(
        runner, session_key, reason="test_recovery_boundary"
    )
    replacement = _CachedAgent()
    replacement.model = "replacement-model"
    runner._agent_cache[session_key] = (replacement, 0.0, "replacement")
    runner._pending_model_notes[session_key] = "replacement note"
    release_clear.set()

    assert not await retry
    assert runner._agent_cache[session_key][0] is replacement
    assert runner._pending_model_notes[session_key] == "replacement note"


@pytest.mark.asyncio
async def test_normal_turn_reconciles_durable_projection_before_agent_construction(
    tmp_path, monkeypatch
):
    runner, session_key, _config_path, store, db, _adapter = _runner(
        tmp_path, monkeypatch
    )
    store.current_override = {
        "model": "failed-target",
        "provider": "openrouter",
    }
    store.current_recovery = {
        "version": 1,
        "scope": "session",
        "config_revision": "rev-pending",
        "install_generation": 24,
        "route": {"model": "old-model", "provider": "openrouter"},
        "store_projection": None,
        "store_should_clear": True,
        "pending": {"db": True, "store": True},
        "previous_model": "failed-target",
        "provider_label": "OpenRouter",
        "suppress_note": True,
        "profile": "",
        "attempt_count": 0,
    }
    runner.__dict__["_sessions"] = {}

    monkeypatch.setattr(
        runner, "_recover_telegram_topic_thread_id", lambda _source: None
    )

    class AgentConstructionReached(RuntimeError):
        pass

    def after_recovery(_source):
        raise AgentConstructionReached

    monkeypatch.setattr(runner, "_is_telegram_topic_lane", after_recovery)

    with pytest.raises(AgentConstructionReached):
        await runner._handle_message_with_agent(
            _event("hello"), store.entry.origin, session_key, 1
        )

    assert db.current_model == "old-model"
    assert store.current_override is None
    assert store.current_recovery is None


@pytest.mark.asyncio
async def test_normal_turn_fences_when_durable_projection_cannot_reconcile(
    tmp_path, monkeypatch
):
    runner, session_key, _config_path, store, _db, _adapter = _runner(
        tmp_path, monkeypatch
    )

    monkeypatch.setattr(
        runner, "_recover_telegram_topic_thread_id", lambda _source: None
    )

    async def cannot_reconcile(_session_key):
        return False

    monkeypatch.setattr(
        runner, "_retry_pending_model_runtime_projection", cannot_reconcile
    )

    reply = await runner._handle_message_with_agent(
        _event("hello"), store.entry.origin, session_key, 1
    )

    assert "recovery" in (reply or "").lower()


@pytest.mark.asyncio
async def test_invalid_durable_cursor_fences_normal_turn_and_model_command(
    tmp_path, monkeypatch
):
    runner, session_key, _config_path, store, db, _adapter = _runner(
        tmp_path, monkeypatch
    )
    store.current_recovery = {"version": 0, "invalid": True}
    runner.__dict__["_sessions"] = {}
    execute_calls = []

    monkeypatch.setattr(
        runner, "_recover_telegram_topic_thread_id", lambda _source: None
    )
    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.execute_model_runtime_switch",
        lambda *args, **kwargs: execute_calls.append((args, kwargs)),
    )

    prompt_reply = await runner._handle_message_with_agent(
        _event("hello"), store.entry.origin, session_key, 1
    )
    model_reply = await runner._handle_model_command(
        _event("/model new-model --session")
    )

    assert "recovery" in (prompt_reply or "").lower()
    assert "recovery" in (model_reply or "").lower()
    assert execute_calls == []
    assert db.updates == []
    assert store.current_recovery == {"version": 0, "invalid": True}
    assert runner._agent_cache[session_key][0].model == "old-model"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "projection,field,raw_json",
    [
        ("route", "model", "false"),
        ("route", "provider", "17"),
        ("route", "base_url", "1.5"),
        ("route", "api_mode", "NaN"),
        ("store_projection", "model", "Infinity"),
        ("store_projection", "provider", "-Infinity"),
        ("store_projection", "base_url", '["not-a-url"]'),
        (
            "store_projection",
            "api_mode",
            '{"secret":"must-not-leak"}',
        ),
        ("route", "model", "9" * 5000),
    ],
    ids=[
        "route-model-bool",
        "route-provider-int",
        "route-base-url-float",
        "route-api-mode-nan",
        "store-model-positive-infinity",
        "store-provider-negative-infinity",
        "store-base-url-array",
        "store-api-mode-object",
        "route-model-oversized-integer",
    ],
)
async def test_persisted_non_string_recovery_route_fails_closed_before_reconcile(
    tmp_path,
    monkeypatch,
    caplog,
    projection,
    field,
    raw_json,
):
    runner, session_key, _config_path, _store, db, _adapter = _runner(
        tmp_path, monkeypatch
    )

    import oria_core_state

    def sqlite_disabled():
        raise RuntimeError("SQLite disabled for mirror loader coverage")

    monkeypatch.setattr(oria_core_state, "SessionDB", sqlite_disabled)
    sessions_dir = tmp_path / "persisted-sessions"
    sessions_dir.mkdir()
    store = SessionStore(sessions_dir=sessions_dir, config=GatewayConfig())
    entry = store.get_or_create_session(_source())
    assert entry.session_key == session_key

    sessions_path = sessions_dir / "sessions.json"
    persisted = json.loads(sessions_path.read_text(encoding="utf-8"))
    recovery = {
        "version": 1,
        "scope": "session",
        "config_revision": "rev-pending",
        "install_generation": 24,
        "route": {"model": "old-model", "provider": "openrouter"},
        "store_projection": {
            "model": "old-model",
            "provider": "openrouter",
        },
        "store_should_clear": False,
        "pending": {"db": True, "store": True},
        "previous_model": "new-model",
        "provider_label": "OpenRouter",
        "suppress_note": True,
        "profile": "",
        "attempt_count": 0,
        "api_key": "must-not-leak",
    }
    marker = "__RAW_RECOVERY_ROUTE_VALUE__"
    recovery[projection][field] = marker
    persisted[session_key]["model_runtime_projection_recovery"] = recovery
    encoded = json.dumps(persisted).replace(f'"{marker}"', raw_json)
    assert marker not in encoded
    sessions_path.write_text(encoded, encoding="utf-8")

    restarted = SessionStore(sessions_dir=sessions_dir, config=GatewayConfig())
    runner.session_store = restarted
    runner.__dict__["_sessions"] = {}

    assert not await runner._retry_pending_model_runtime_projection(session_key)
    raw = restarted.get_model_runtime_projection_recovery(session_key)
    assert raw is not None
    assert sanitize_model_runtime_projection_recovery(raw) is None
    assert db.updates == []
    assert restarted.get_model_override(session_key) is None
    assert "must-not-leak" not in repr(raw)
    assert "must-not-leak" not in caplog.text
    if len(raw_json) > 1000:
        assert raw_json not in repr(raw)
        assert raw_json not in caplog.text


@pytest.mark.asyncio
async def test_quoted_parser_marker_model_reconciles_as_legal_string(
    tmp_path,
    monkeypatch,
):
    runner, session_key, _config_path, _store, db, _adapter = _runner(
        tmp_path, monkeypatch
    )

    import oria_core_state

    def sqlite_disabled():
        raise RuntimeError("SQLite disabled for mirror loader coverage")

    monkeypatch.setattr(oria_core_state, "SessionDB", sqlite_disabled)
    sessions_dir = tmp_path / "persisted-quoted-marker"
    sessions_dir.mkdir()
    store = SessionStore(sessions_dir=sessions_dir, config=GatewayConfig())
    entry = store.get_or_create_session(_source())
    assert entry.session_key == session_key

    legal_model = "__invalid_persisted_json_integer__"
    sessions_path = sessions_dir / "sessions.json"
    persisted = json.loads(sessions_path.read_text(encoding="utf-8"))
    persisted[session_key]["model_runtime_projection_recovery"] = {
        "version": 1,
        "scope": "session",
        "config_revision": "rev-pending",
        "install_generation": 24,
        "route": {"model": legal_model, "provider": "openrouter"},
        "store_projection": {
            "model": legal_model,
            "provider": "openrouter",
        },
        "store_should_clear": False,
        "pending": {"db": True, "store": True},
        "previous_model": "old-model",
        "provider_label": "OpenRouter",
        "suppress_note": True,
        "profile": "",
        "attempt_count": 0,
    }
    sessions_path.write_text(json.dumps(persisted), encoding="utf-8")

    restarted = SessionStore(sessions_dir=sessions_dir, config=GatewayConfig())
    runner.session_store = restarted
    runner.__dict__["_sessions"] = {}

    assert await runner._retry_pending_model_runtime_projection(session_key)
    assert db.updates == [(entry.session_id, legal_model)]
    assert restarted.get_model_override(session_key) == {
        "model": legal_model,
        "provider": "openrouter",
    }
    assert restarted.get_model_runtime_projection_recovery(session_key) is None


@pytest.mark.asyncio
async def test_emergency_recovery_latch_fails_closed_and_retries_next_request(
    tmp_path, monkeypatch
):
    runner, session_key, _config_path, store, _db, _adapter = _runner(
        tmp_path, monkeypatch
    )
    agent = runner._agent_cache[session_key][0]
    state = runner._session_state(session_key).persistent
    state.model_runtime_projection_recovery = ModelRuntimeProjectionRecovery(
        source=store.entry.origin,
        profile_home=tmp_path / "home",
        session_key=session_key,
        session_id="sess-1",
        scope="session",
        model="old-model",
        provider="openrouter",
        base_url="https://old.example/v1",
        api_mode="chat_completions",
        config_revision="rev-emergency",
        install_generation=1,
        boundary_generation=0,
        conversation_generation=0,
        previous_model="old-model",
        provider_label="OpenRouter",
        store_projection=None,
        db_pending=False,
        store_pending=False,
        store_should_clear=True,
        suppress_note=True,
    )
    state.model_runtime_recovery_agent = agent
    original_write = store.set_model_runtime_projection_recovery
    store.set_model_runtime_projection_recovery = (
        lambda *_args, **_kwargs: (_ for _ in ()).throw(
            RuntimeError("all-recovery-media-unavailable")
        )
    )

    assert not await runner._retry_pending_model_runtime_projection(session_key)
    assert state.model_runtime_projection_recovery is not None
    assert state.model_runtime_recovery_agent is agent

    store.set_model_runtime_projection_recovery = original_write
    assert await runner._retry_pending_model_runtime_projection(session_key)
    assert state.model_runtime_projection_recovery is None
    assert state.model_runtime_recovery_agent is None
    assert session_key not in runner._agent_cache
    assert runner._evictions == [session_key]


@pytest.mark.asyncio
async def test_invalidated_old_latch_cannot_clear_replacement_owner_cursor(
    tmp_path, monkeypatch
):
    runner, session_key, _config_path, store, _db, _adapter = _runner(
        tmp_path, monkeypatch
    )
    state = runner._session_state(session_key).persistent
    state.model_runtime_projection_recovery = ModelRuntimeProjectionRecovery(
        source=store.entry.origin,
        profile_home=tmp_path / "home",
        session_key=session_key,
        session_id="sess-1",
        scope="session",
        model="old-model",
        provider="openrouter",
        base_url=None,
        api_mode="chat_completions",
        config_revision="rev-old",
        install_generation=1,
        boundary_generation=0,
        conversation_generation=0,
        previous_model="failed-old",
        provider_label="OpenRouter",
        store_projection=None,
        store_should_clear=True,
        suppress_note=True,
    )
    state.model_runtime_conversation_generation = 1
    replacement_cursor = {
        "version": 1,
        "scope": "session",
        "config_revision": "rev-replacement",
        "install_generation": 2,
        "route": {"model": "replacement-model", "provider": "anthropic"},
        "store_projection": None,
        "store_should_clear": True,
        "pending": {"db": True, "store": True},
        "previous_model": "replacement-target",
        "provider_label": "Anthropic",
        "suppress_note": True,
        "profile": "",
        "attempt_count": 0,
    }
    store.entry.session_id = "sess-new"
    store.current_recovery = dict(replacement_cursor)

    applied, was_pending = (
        await runner._retry_pending_model_runtime_projection_admitted(session_key)
    )

    assert not applied
    assert was_pending
    assert store.current_recovery == replacement_cursor
    assert state.model_runtime_projection_recovery is not None
    assert state.model_runtime_projection_recovery.session_id == "sess-new"


@pytest.mark.asyncio
async def test_model_command_consumes_auto_reset_boundary_before_reservation(
    tmp_path, monkeypatch
):
    runner, session_key, _config_path, store, _db, _adapter = _runner(
        tmp_path, monkeypatch
    )
    store.entry.was_auto_reset = True
    state = runner._session_state(session_key)
    state.conversation.reasoning_override = {"effort": "high"}
    state.conversation.model_override = {
        "model": "stale-model",
        "provider": "openrouter",
    }
    state.persistent.approvals = {"command": "stale"}
    state.persistent.update_prompt_pending = True
    runner._pending_model_notes[session_key] = "stale note"
    runner._evict_cached_agent = GatewayRunner._evict_cached_agent.__get__(
        runner, GatewayRunner
    )
    observed = []

    def execute(candidate, _route, **_kwargs):
        current = runner._session_state(session_key)
        observed.append(
            (
                candidate,
                current.conversation.reasoning_override,
                current.persistent.approvals,
                current.persistent.update_prompt_pending,
                runner._pending_model_notes.get(session_key),
                current.persistent.model_runtime_conversation_generation,
            )
        )
        return _outcome("deferred")

    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.execute_model_runtime_switch", execute
    )

    reply = await runner._handle_model_command(_event("/model new-model --session"))

    assert "new-model" in (reply or "")
    assert observed == [(None, None, None, False, None, 1)]
    assert store.entry.was_auto_reset is False
    assert store.current_override["model"] == "new-model"


@pytest.mark.asyncio
async def test_prior_override_read_failure_rejects_before_live_install(
    tmp_path, monkeypatch
):
    runner, session_key, config_path, store, db, _adapter = _runner(
        tmp_path, monkeypatch
    )
    before = config_path.read_bytes()
    execute_calls = []

    def fail_read(_session_key):
        raise RuntimeError("prior-owner-unavailable-new-secret")

    store.get_model_override = fail_read
    store.get_model_override_with_owner = fail_read

    def execute(*args, **kwargs):
        execute_calls.append((args, kwargs))
        return _outcome("session_only", generation=31)

    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.execute_model_runtime_switch", execute
    )

    reply = await runner._handle_model_command(_event("/model new-model --session"))

    assert "switched" not in (reply or "").lower()
    assert "new-secret" not in (reply or "")
    assert execute_calls == []
    assert config_path.read_bytes() == before
    assert db.updates == []
    assert store.persisted == []
    assert runner._agent_cache[session_key][0].model == "old-model"


@pytest.mark.asyncio
@pytest.mark.parametrize("scope", ["session", "once"])
async def test_missing_prior_projection_owner_rejects_before_live_install(
    tmp_path, monkeypatch, scope
):
    runner, session_key, config_path, _store, db, _adapter = _runner(
        tmp_path, monkeypatch
    )
    before = config_path.read_bytes()
    runner.session_store = None
    execute_calls = []

    def execute(*args, **kwargs):
        execute_calls.append((args, kwargs))
        return _outcome("session_only", generation=31)

    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.execute_model_runtime_switch", execute
    )

    reply = await runner._handle_model_command(
        _event(f"/model new-model --{scope}")
    )

    assert "switched" not in (reply or "").lower()
    assert execute_calls == []
    assert config_path.read_bytes() == before
    assert db.updates == []
    assert runner._agent_cache[session_key][0].model == "old-model"


@pytest.mark.asyncio
async def test_missing_prior_projection_owner_does_not_block_global_commit(
    tmp_path, monkeypatch
):
    runner, session_key, config_path, _store, db, _adapter = _runner(
        tmp_path, monkeypatch
    )
    runner.session_store = None
    runner._agent_cache.clear()
    execute_calls = []

    def execute(*args, **kwargs):
        execute_calls.append((args, kwargs))
        return _outcome("committed", generation=31)

    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.execute_model_runtime_switch", execute
    )

    reply = await runner._handle_model_command(
        _event("/model new-model --global")
    )

    assert "new-model" in (reply or "")
    assert len(execute_calls) == 1
    assert db.updates == []
    assert session_key not in runner._agent_cache
    assert config_path.exists()


@pytest.mark.asyncio
async def test_live_once_publishes_only_opaque_restore_handle(
    tmp_path, monkeypatch
):
    runner, session_key, _config_path, store, db, _adapter = _runner(
        tmp_path, monkeypatch
    )
    handle = PreviousRuntimeHandle(token="opaque-once", agent_generation=3)

    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.execute_model_runtime_switch",
        lambda *_args, **_kwargs: _outcome(
            "session_only", generation=3, previous=handle
        ),
    )
    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.publish_model_runtime_outcome",
        lambda _agent, _outcome, callback: (callback() or True),
    )

    reply = await runner._handle_model_command(
        _event("/model new-model --once")
    )

    assert "new-model" in (reply or "")
    assert runner._pending_one_turn_model_restores[session_key] is handle
    assert runner._session_model_overrides == {}
    assert db.updates == [("sess-1", "new-model")]
    assert store.persisted == []
    assert runner._evictions == []


@pytest.mark.asyncio
async def test_once_publication_cannot_repopulate_state_after_boundary(
    tmp_path, monkeypatch
):
    runner, session_key, _config_path, _store, _db, _adapter = _runner(
        tmp_path, monkeypatch
    )
    handle = PreviousRuntimeHandle(token="boundary-once", agent_generation=3)
    constructor_started = threading.Event()
    release_constructor = threading.Event()
    real_owner = slash_commands.OneTurnProjectionRepairOwner
    runner._clear_session_boundary_security_state = lambda _key: None

    def paused_owner(**kwargs):
        constructor_started.set()
        assert release_constructor.wait(5)
        return real_owner(**kwargs)

    monkeypatch.setattr(
        slash_commands, "OneTurnProjectionRepairOwner", paused_owner
    )
    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.execute_model_runtime_switch",
        lambda *_args, **_kwargs: _outcome(
            "session_only", generation=3, previous=handle
        ),
    )
    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.publish_model_runtime_outcome",
        lambda _agent, _outcome, callback: (callback() or True),
    )
    monkeypatch.setattr(
        "agent.model_runtime.install_previous_model_runtime",
        lambda *_args, **_kwargs: _outcome("session_only", generation=4),
    )

    task = asyncio.create_task(
        runner._handle_model_command(_event("/model new-model --once"))
    )
    assert await asyncio.to_thread(constructor_started.wait, 5)
    GatewayRunner._clear_conversation_scope(
        runner, session_key, reason="test_boundary"
    )
    release_constructor.set()
    reply = await task

    state = runner._session_state(session_key)
    assert "switched" not in (reply or "").lower()
    assert state.conversation.one_turn_restore is None
    assert state.conversation.one_turn_repair_owner is None
    assert session_key not in runner._pending_model_notes


@pytest.mark.asyncio
async def test_replacing_pending_once_is_rejected_without_mutating_first(
    tmp_path, monkeypatch
):
    runner, session_key, _config_path, _store, _db, _adapter = _runner(
        tmp_path, monkeypatch
    )
    old_handle = PreviousRuntimeHandle(token="base-handle", agent_generation=2)
    _seed_pending_one_turn_restore(runner, session_key, old_handle)
    disposed = []

    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.execute_model_runtime_switch",
        lambda *_args, **_kwargs: pytest.fail(
            "replacement once must not start a second transaction"
        ),
    )
    monkeypatch.setattr(
        "agent.model_runtime.dispose_previous_model_runtime",
        lambda _agent, handle: disposed.append(handle),
    )

    reply = await runner._handle_model_command(
        _event("/model new-model --once")
    )

    assert "pending" in (reply or "")
    assert runner._pending_one_turn_model_restores[session_key] is old_handle
    assert disposed == []


@pytest.mark.asyncio
async def test_concurrent_once_requests_cannot_retain_a_transient_runtime(
    tmp_path, monkeypatch
):
    runner, session_key, _config_path, _store, _db, _adapter = _runner(
        tmp_path, monkeypatch
    )
    first_publish_started = threading.Event()
    release_first_publish = threading.Event()
    second_reserve_started = threading.Event()
    second_execute_started = threading.Event()
    reserve_count = 0
    execute_count = 0

    def reserve(*_args, **_kwargs):
        nonlocal reserve_count
        reserve_count += 1
        if reserve_count == 2:
            second_reserve_started.set()
        return SimpleNamespace(request_generation=reserve_count)

    def execute(*_args, **_kwargs):
        nonlocal execute_count
        execute_count += 1
        if execute_count == 2:
            second_execute_started.set()
        return _outcome(
            "session_only",
            generation=execute_count,
            previous=PreviousRuntimeHandle(
                token=f"base-{execute_count}", agent_generation=execute_count
            ),
        )

    def publish(_agent, _outcome, callback):
        if not first_publish_started.is_set():
            first_publish_started.set()
            assert release_first_publish.wait(5)
        callback()
        return True

    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.reserve_model_runtime_switch", reserve
    )
    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.execute_model_runtime_switch", execute
    )
    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.publish_model_runtime_outcome", publish
    )

    first = asyncio.create_task(
        runner._handle_model_command(_event("/model first-model --once"))
    )
    assert await asyncio.to_thread(first_publish_started.wait, 5)
    second = asyncio.create_task(
        runner._handle_model_command(_event("/model second-model --once"))
    )
    second_ran_during_publication = await asyncio.to_thread(
        second_execute_started.wait, 0.5
    )
    second_reserved_during_publication = second_reserve_started.is_set()
    release_first_publish.set()
    first_reply, second_reply = await asyncio.gather(first, second)

    assert not second_ran_during_publication
    assert not second_reserved_during_publication
    assert reserve_count == 1
    assert execute_count == 1
    assert "switched" in (first_reply or "").lower()
    assert "pending" in (second_reply or "")
    assert session_key in runner._pending_one_turn_model_restores


@pytest.mark.asyncio
async def test_once_publication_rejects_an_agent_evicted_after_install(
    tmp_path, monkeypatch
):
    runner, session_key, _config_path, store, db, _adapter = _runner(
        tmp_path, monkeypatch
    )
    agent = runner._agent_cache[session_key][0]
    handle = PreviousRuntimeHandle(token="evicted-before-publish", agent_generation=4)
    publish_started = threading.Event()
    release_publish = threading.Event()
    disposed = []

    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.execute_model_runtime_switch",
        lambda *_args, **_kwargs: _outcome(
            "session_only", generation=4, previous=handle
        ),
    )

    def publish(_agent, _outcome, callback):
        publish_started.set()
        assert release_publish.wait(5)
        callback()
        return True

    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.publish_model_runtime_outcome", publish
    )
    monkeypatch.setattr(
        "agent.model_runtime.dispose_previous_model_runtime",
        lambda candidate, received: disposed.append((candidate, received)),
    )

    switch = asyncio.create_task(
        runner._handle_model_command(_event("/model new-model --once"))
    )
    assert await asyncio.to_thread(publish_started.wait, 5)
    GatewayRunner._evict_cached_agent(runner, session_key)
    release_publish.set()
    reply = await switch

    assert "failed" in (reply or "")
    assert db.updates == []
    assert store.persisted == []
    assert runner._pending_model_notes == {}
    assert runner._pending_one_turn_model_restores == {}
    assert session_key not in runner._agent_cache
    assert disposed == [(agent, handle)]


@pytest.mark.asyncio
async def test_named_profile_direct_switch_uses_exact_authoritative_scope(
    tmp_path, monkeypatch
):
    from agent.secret_scope import get_secret, is_secret_scope_authoritative
    from gateway.run import _profile_runtime_scope

    runner, _main_key, launch_path, _store, _db, _adapter = _runner(
        tmp_path, monkeypatch
    )
    launch_before = launch_path.read_bytes()
    named_home = tmp_path / "profiles" / "named"
    named_home.mkdir(parents=True)
    named_path = named_home / "config.yaml"
    named_path.write_text(
        yaml.safe_dump(
            {
                "marker": "named",
                "model": {"default": "named-old", "provider": "openrouter"},
            }
        ),
        encoding="utf-8",
    )
    (named_home / ".env").write_text(
        "OPENROUTER_API_KEY=named-secret\n", encoding="utf-8"
    )
    monkeypatch.setenv("OPENROUTER_API_KEY", "launch-secret")
    runner.config = SimpleNamespace(multiplex_profiles=True)
    runner._resolve_profile_home_for_source = lambda _source: named_home
    event = _event("/model new-model --global", profile="named")
    session_key = runner._session_key_for_source(event.source)
    runner._agent_cache[session_key] = (_CachedAgent(), 0.0, "sig")
    loop_thread = threading.current_thread()
    resolution_threads = []
    transaction_threads = []

    def resolve(**_kwargs):
        resolution_threads.append(threading.current_thread())
        assert is_secret_scope_authoritative()
        assert get_secret("OPENROUTER_API_KEY") == "named-secret"
        return _result()

    def execute(candidate, route, **kwargs):
        transaction_threads.append(threading.current_thread())
        assert candidate is runner._agent_cache[session_key][0]
        assert Path(kwargs["profile_home"]) == named_home
        assert is_secret_scope_authoritative()
        assert get_secret("OPENROUTER_API_KEY") == "named-secret"
        named = yaml.safe_load(named_path.read_text(encoding="utf-8"))
        named["model"]["default"] = route.model
        named_path.write_text(yaml.safe_dump(named), encoding="utf-8")
        candidate.model = route.model
        return _outcome("committed", generation=2)

    monkeypatch.setattr("oria_core_cli.model_switch.switch_model", resolve)
    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.execute_model_runtime_switch", execute
    )
    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.publish_model_runtime_outcome",
        lambda _agent, _outcome, callback: (callback() or True),
    )

    with _profile_runtime_scope(named_home):
        reply = await runner._handle_model_command(event)

    assert "new-model" in (reply or "")
    assert launch_path.read_bytes() == launch_before
    assert yaml.safe_load(named_path.read_text())["model"]["default"] == "new-model"
    assert resolution_threads and all(t is not loop_thread for t in resolution_threads)
    assert transaction_threads and all(t is not loop_thread for t in transaction_threads)
    assert "named-secret" not in (reply or "")
    assert "launch-secret" not in (reply or "")


@pytest.mark.asyncio
async def test_one_turn_owner_restores_opaque_handle_off_loop_without_switching(
    tmp_path, monkeypatch
):
    runner, session_key, _config_path, _store, _db, _adapter = _runner(
        tmp_path, monkeypatch
    )
    agent = runner._agent_cache[session_key][0]
    agent.model = "temporary-model"
    handle = PreviousRuntimeHandle(token="opaque", agent_generation=1)
    _seed_pending_one_turn_restore(runner, session_key, handle)
    restored = []
    loop_thread = threading.current_thread()

    def restore(candidate, received, *, profile_home):
        restored.append(
            (candidate, received, Path(profile_home), threading.current_thread())
        )
        candidate.model = "old-model"
        candidate.provider = "openrouter"
        candidate.base_url = "https://old.example/v1"
        candidate.api_mode = "chat_completions"
        return ModelRuntimeSwitchOutcome(
            status="session_only",
            route=ModelRouteIdentity(
                model="old-model",
                provider="openrouter",
                base_url="https://old.example/v1",
                api_mode="chat_completions",
            ),
            config_revision="rev-old",
            install_generation=8,
        )

    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.restore_previous_model_runtime",
        restore,
    )
    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.publish_model_runtime_outcome",
        lambda _agent, _outcome, callback: (callback() or True),
    )

    await runner._restore_pending_one_turn_model_override(session_key)

    assert len(restored) == 1
    assert restored[0][:3] == (agent, handle, tmp_path / "home")
    assert restored[0][3] is not loop_thread
    assert session_key not in runner._pending_one_turn_model_restores
    assert agent.model == "old-model"
    assert runner._evictions == []


@pytest.mark.asyncio
async def test_one_turn_restore_failure_disposes_handle_exactly_once(
    tmp_path, monkeypatch
):
    runner, session_key, _config_path, store, db, _adapter = _runner(
        tmp_path, monkeypatch
    )
    agent = runner._agent_cache[session_key][0]
    handle = PreviousRuntimeHandle(token="opaque", agent_generation=1)
    _seed_pending_one_turn_restore(runner, session_key, handle)
    db.current_model = "temporary-model"
    runner._pending_model_notes[session_key] = "temporary model active"
    disposed = []

    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.restore_previous_model_runtime",
        lambda *_args, **_kwargs: _outcome("rejected", generation=7),
    )
    monkeypatch.setattr(
        "agent.model_runtime.dispose_previous_model_runtime",
        lambda candidate, received: disposed.append((candidate, received)),
    )

    await runner._restore_pending_one_turn_model_override(session_key)
    await runner._restore_pending_one_turn_model_override(session_key)

    assert disposed == [(agent, handle)]
    assert session_key not in runner._pending_one_turn_model_restores
    assert runner._evictions == [session_key]
    assert db.current_model == "old-model"
    assert session_key not in runner._pending_model_notes
    assert store.current_recovery is None


@pytest.mark.asyncio
@pytest.mark.parametrize("failure_mode", ["restore_exception", "missing_agent"])
async def test_failed_one_turn_restore_persists_durable_projection_repair(
    tmp_path, monkeypatch, failure_mode
):
    runner, session_key, _config_path, store, db, _adapter = _runner(
        tmp_path, monkeypatch
    )
    agent = runner._agent_cache[session_key][0]
    handle = PreviousRuntimeHandle(token="opaque-failed", agent_generation=1)
    _seed_pending_one_turn_restore(runner, session_key, handle)
    runner._pending_model_notes[session_key] = "temporary model active"
    store.current_override = {
        "model": "prior-session",
        "provider": "openrouter",
        "base_url": "https://prior.example/v1",
        "api_mode": "chat_completions",
    }
    disposed = []

    if failure_mode == "missing_agent":
        runner._agent_cache = {}

    def restore(*_args, **_kwargs):
        raise RuntimeError("restore failed")

    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.restore_previous_model_runtime",
        restore,
    )
    monkeypatch.setattr(
        "agent.model_runtime.dispose_previous_model_runtime",
        lambda candidate, received: disposed.append((candidate, received)),
    )
    db.update_session_model = lambda *_args: (_ for _ in ()).throw(
        RuntimeError("DB repair unavailable")
    )

    assert not await runner._restore_pending_one_turn_model_override(session_key)

    assert session_key not in runner._pending_one_turn_model_restores
    assert session_key not in runner._pending_model_notes
    assert store.current_recovery is not None
    assert store.current_recovery["scope"] == "once"
    assert store.current_recovery["route"]["model"] == "prior-session"
    assert "api_key" not in repr(store.current_recovery)
    if failure_mode == "restore_exception":
        assert disposed == [(agent, handle)]
    else:
        assert disposed == []


@pytest.mark.asyncio
@pytest.mark.parametrize("owner_mode", ["cached_agent", "missing_agent"])
async def test_failed_once_restore_never_repairs_a_new_conversation_owner(
    tmp_path, monkeypatch, owner_mode
):
    runner, session_key, _config_path, store, db, _adapter = _runner(
        tmp_path, monkeypatch
    )
    handle = PreviousRuntimeHandle(token="opaque-boundary", agent_generation=1)
    _seed_pending_one_turn_restore(runner, session_key, handle)
    runner._pending_model_notes[session_key] = "temporary model active"
    if owner_mode == "missing_agent":
        runner._agent_cache = {}
    fallback_started = threading.Event()
    release_fallback = threading.Event()

    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.restore_previous_model_runtime",
        lambda *_args, **_kwargs: _outcome("rejected", generation=7),
    )

    def slow_durable_model(_session_key):
        fallback_started.set()
        assert release_fallback.wait(timeout=2)
        return "old-model"

    monkeypatch.setattr(
        runner, "_durable_model_after_once_eviction", slow_durable_model
    )
    restore = asyncio.create_task(
        runner._restore_pending_one_turn_model_override(session_key)
    )
    assert await asyncio.to_thread(fallback_started.wait, 1)
    runner._clear_conversation_scope(session_key, reason="test_new_boundary")
    store.entry.session_id = "sess-new"
    replacement = _CachedAgent()
    runner._agent_cache[session_key] = (replacement, 0.0, "replacement")
    runner._pending_model_notes[session_key] = "new conversation switch"
    release_fallback.set()

    assert not await restore
    assert ("sess-new", "old-model") not in db.updates
    assert store.current_recovery is None
    assert runner._agent_cache[session_key][0] is replacement
    assert runner._pending_model_notes[session_key] == "new conversation switch"


@pytest.mark.asyncio
async def test_eviction_once_restore_never_projects_into_replacement_conversation(
    tmp_path, monkeypatch
):
    runner, session_key, _config_path, store, db, _adapter = _runner(
        tmp_path, monkeypatch
    )
    old_agent = runner._agent_cache[session_key][0]
    handle = PreviousRuntimeHandle(token="eviction-boundary", agent_generation=1)
    _seed_pending_one_turn_restore(runner, session_key, handle)
    restore_started = threading.Event()
    release_restore = threading.Event()
    settled = threading.Event()

    def restore(*_args, **_kwargs):
        restore_started.set()
        assert release_restore.wait(timeout=2)
        return _outcome("rejected", generation=7)

    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.restore_previous_model_runtime",
        restore,
    )
    monkeypatch.setattr(
        runner, "_release_evicted_agent_soft", lambda _agent: settled.set()
    )

    GatewayRunner._evict_cached_agent(runner, session_key)
    assert await asyncio.to_thread(restore_started.wait, 1)
    runner._clear_conversation_scope(session_key, reason="test_new_boundary")
    store.entry.session_id = "sess-new"
    replacement = _CachedAgent()
    runner._agent_cache[session_key] = (replacement, 0.0, "replacement")
    runner._pending_model_notes[session_key] = "new conversation switch"
    release_restore.set()
    assert await asyncio.to_thread(settled.wait, 1)

    assert ("sess-new", "old-model") not in db.updates
    assert store.current_recovery is None
    assert runner._agent_cache[session_key][0] is replacement
    assert runner._pending_model_notes[session_key] == "new conversation switch"
    assert old_agent is not replacement


@pytest.mark.asyncio
async def test_once_recovery_cursor_write_cas_rejects_replacement_session_entry(
    tmp_path, monkeypatch
):
    runner, session_key, _config_path, store, db, _adapter = _runner(
        tmp_path, monkeypatch
    )
    handle = PreviousRuntimeHandle(token="cursor-boundary", agent_generation=1)
    _seed_pending_one_turn_restore(runner, session_key, handle)
    record_started = threading.Event()
    release_record = threading.Event()
    original_record = runner._record_one_turn_projection_recovery_sync

    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.restore_previous_model_runtime",
        lambda *_args, **_kwargs: _outcome("rejected", generation=7),
    )
    db.update_session_model = lambda *_args: (_ for _ in ()).throw(
        RuntimeError("DB repair unavailable")
    )

    def slow_record(*args, **kwargs):
        record_started.set()
        assert release_record.wait(timeout=2)
        return original_record(*args, **kwargs)

    monkeypatch.setattr(
        runner, "_record_one_turn_projection_recovery_sync", slow_record
    )
    restore = asyncio.create_task(
        runner._restore_pending_one_turn_model_override(session_key)
    )
    assert await asyncio.to_thread(record_started.wait, 1)
    runner._clear_conversation_scope(session_key, reason="test_new_boundary")
    store.entry.session_id = "sess-new"
    release_record.set()

    assert not await restore
    assert store.current_recovery is None


@pytest.mark.asyncio
async def test_cancelled_restore_finishes_exact_handle_disposal(
    tmp_path, monkeypatch
):
    runner, session_key, _config_path, _store, _db, _adapter = _runner(
        tmp_path, monkeypatch
    )
    agent = runner._agent_cache[session_key][0]
    handle = PreviousRuntimeHandle(token="opaque", agent_generation=1)
    _seed_pending_one_turn_restore(runner, session_key, handle)
    started = threading.Event()
    resume = threading.Event()
    disposed = []

    def restore(*_args, **_kwargs):
        started.set()
        assert resume.wait(5)
        raise RuntimeError("forced restore failure")

    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.restore_previous_model_runtime",
        restore,
    )
    monkeypatch.setattr(
        "agent.model_runtime.dispose_previous_model_runtime",
        lambda candidate, received: disposed.append((candidate, received)),
    )

    task = asyncio.create_task(
        runner._restore_pending_one_turn_model_override(session_key)
    )
    assert await asyncio.to_thread(started.wait, 5)
    task.cancel()
    resume.set()
    with pytest.raises(asyncio.CancelledError):
        await task

    assert disposed == [(agent, handle)]
    assert session_key not in runner._pending_one_turn_model_restores


@pytest.mark.asyncio
async def test_cancelled_once_transaction_disposes_returned_handle_exactly_once(
    tmp_path, monkeypatch
):
    runner, session_key, _config_path, _store, _db, _adapter = _runner(
        tmp_path, monkeypatch
    )
    handle = PreviousRuntimeHandle(token="cancelled-once", agent_generation=2)
    started = threading.Event()
    resume = threading.Event()
    disposed = []

    def execute(*_args, **_kwargs):
        started.set()
        assert resume.wait(5)
        return _outcome("session_only", generation=2, previous=handle)

    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.execute_model_runtime_switch", execute
    )
    monkeypatch.setattr(
        "agent.model_runtime.dispose_previous_model_runtime",
        lambda agent, received: disposed.append((agent, received)),
    )

    task = asyncio.create_task(
        runner._handle_model_command(_event("/model new-model --once"))
    )
    assert await asyncio.to_thread(started.wait, 5)
    task.cancel()
    resume.set()
    with pytest.raises(asyncio.CancelledError):
        await task

    assert len(disposed) == 1
    assert disposed[0][1] is handle
    assert session_key not in runner._agent_cache


@pytest.mark.asyncio
async def test_cancelled_publication_waits_for_worker_and_suppresses_projection(
    tmp_path, monkeypatch
):
    runner, session_key, _config_path, store, db, _adapter = _runner(
        tmp_path, monkeypatch
    )
    publication_started = threading.Event()
    release_publication = threading.Event()

    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.execute_model_runtime_switch",
        lambda *_args, **_kwargs: _outcome("session_only", generation=3),
    )

    def publish(_agent, _outcome, callback):
        publication_started.set()
        assert release_publication.wait(5)
        callback()
        return True

    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.publish_model_runtime_outcome", publish
    )

    task = asyncio.create_task(
        runner._handle_model_command(_event("/model new-model --session"))
    )
    assert await asyncio.to_thread(publication_started.wait, 5)
    task.cancel()
    await asyncio.sleep(0.05)
    worker_was_still_owned = not task.done()
    release_publication.set()
    with pytest.raises(asyncio.CancelledError):
        await task

    assert worker_was_still_owned
    assert db.updates == []
    assert store.persisted == []
    assert runner._session_model_overrides == {}
    assert runner._pending_model_notes == {}
    assert session_key not in runner._agent_cache


@pytest.mark.asyncio
@pytest.mark.parametrize("scope", ["session", "once"])
async def test_cancelled_temporary_switch_after_db_write_restores_and_compensates(
    tmp_path, monkeypatch, scope
):
    runner, session_key, _config_path, store, db, _adapter = _runner(
        tmp_path, monkeypatch
    )
    agent = runner._agent_cache[session_key][0]
    handle = PreviousRuntimeHandle(token="cancel-db", agent_generation=6)
    db_written = threading.Event()
    release_db = threading.Event()
    original_db = db.update_session_model

    def db_write(sid, model):
        original_db(sid, model)
        if model == "new-model":
            db_written.set()
            assert release_db.wait(5)

    db.update_session_model = db_write

    def execute(candidate, route, **_kwargs):
        candidate.model = route.model
        candidate.provider = route.provider
        return _outcome("session_only", generation=6, previous=handle)

    def restore(candidate, received, **_kwargs):
        assert received is handle
        candidate.model = "old-model"
        candidate.provider = "openrouter"
        return SimpleNamespace()

    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.execute_model_runtime_switch", execute
    )
    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.publish_model_runtime_outcome",
        lambda _agent, _outcome_value, callback: (callback() or True),
    )
    monkeypatch.setattr("agent.model_runtime.install_previous_model_runtime", restore)

    task = asyncio.create_task(
        runner._handle_model_command(_event(f"/model new-model --{scope}"))
    )
    assert await asyncio.to_thread(db_written.wait, 5)
    task.cancel()
    await asyncio.sleep(0.05)
    release_db.set()
    with pytest.raises(asyncio.CancelledError):
        await task

    assert agent.model == "old-model"
    assert db.current_model == "old-model"
    assert store.current_override is None
    assert runner._pending_model_notes == {}
    assert runner._session_model_overrides == {}
    assert session_key in runner._agent_cache
    assert (
        runner._session_state(session_key)
        .persistent.model_runtime_projection_recovery
        is None
    )


@pytest.mark.asyncio
async def test_conversation_boundary_invalidates_paused_prepublication(
    tmp_path, monkeypatch
):
    runner, session_key, _config_path, store, db, _adapter = _runner(
        tmp_path, monkeypatch
    )
    publish_paused = threading.Event()
    release_publish = threading.Event()

    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.execute_model_runtime_switch",
        lambda *_args, **_kwargs: _outcome("committed", generation=12),
    )

    def publish(_agent, _outcome_value, callback):
        publish_paused.set()
        assert release_publish.wait(5)
        callback()
        return True

    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.publish_model_runtime_outcome", publish
    )
    switch = asyncio.create_task(
        runner._handle_model_command(_event("/model new-model --global"))
    )
    assert await asyncio.to_thread(publish_paused.wait, 5)

    GatewayRunner._clear_conversation_scope(
        runner, session_key, reason="auto_reset"
    )
    release_publish.set()
    reply = await switch

    assert "switched" not in (reply or "").lower()
    assert db.updates == []
    assert store.persisted == []
    assert runner._pending_model_notes == {}
    assert runner._session_model_overrides == {}


@pytest.mark.asyncio
@pytest.mark.parametrize("scope", ["global", "session", "once"])
async def test_cache_eviction_during_db_write_preserves_recovery_semantics(
    tmp_path, monkeypatch, scope
):
    runner, session_key, config_path, store, db, _adapter = _runner(
        tmp_path, monkeypatch
    )
    handle = PreviousRuntimeHandle(token="evict-db", agent_generation=8)
    db_applied = threading.Event()
    release_db = threading.Event()
    original_db = db.update_session_model

    def db_write(sid, model):
        original_db(sid, model)
        if model == "new-model":
            db_applied.set()
            assert release_db.wait(5)

    db.update_session_model = db_write

    def execute(candidate, route, **_kwargs):
        candidate.model = route.model
        if scope == "global":
            cfg = yaml.safe_load(config_path.read_text(encoding="utf-8"))
            cfg["model"]["default"] = route.model
            config_path.write_text(yaml.safe_dump(cfg), encoding="utf-8")
            return _outcome("committed", generation=8)
        return _outcome("session_only", generation=8, previous=handle)

    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.execute_model_runtime_switch", execute
    )
    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.publish_model_runtime_outcome",
        lambda _agent, _outcome_value, callback: (callback() or True),
    )
    monkeypatch.setattr(
        "agent.model_runtime.dispose_previous_model_runtime",
        lambda *_args, **_kwargs: None,
    )

    task = asyncio.create_task(
        runner._handle_model_command(
            _event(f"/model new-model --{scope}")
        )
    )
    assert await asyncio.to_thread(db_applied.wait, 5)
    GatewayRunner._evict_cached_agent(runner, session_key)
    release_db.set()
    reply = await task

    assert "switched" not in (reply or "").lower()
    if scope == "global":
        assert (
            runner._session_state(session_key)
            .persistent.model_runtime_projection_recovery
            is not None
        )
        assert await runner._retry_pending_model_runtime_projection(session_key)
        assert db.current_model == "new-model"
        assert store.current_override["model"] == "new-model"
    else:
        assert db.current_model == "old-model"
        assert store.current_override is None
        assert (
            runner._session_state(session_key)
            .persistent.model_runtime_projection_recovery
            is None
        )


@pytest.mark.asyncio
async def test_session_projection_and_rollback_never_write_replacement_entry(
    tmp_path, monkeypatch
):
    runner, session_key, _config_path, store, db, _adapter = _runner(
        tmp_path, monkeypatch
    )
    handle = PreviousRuntimeHandle(token="replacement-cas", agent_generation=8)
    db_applied = threading.Event()
    release_db = threading.Event()
    original_db = db.update_session_model
    replacement_override = {
        "model": "replacement-model",
        "provider": "anthropic",
    }

    def db_write(session_id, model):
        original_db(session_id, model)
        if model == "new-model":
            db_applied.set()
            assert release_db.wait(5)

    db.update_session_model = db_write
    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.execute_model_runtime_switch",
        lambda *_args, **_kwargs: _outcome(
            "session_only", generation=8, previous=handle
        ),
    )
    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.publish_model_runtime_outcome",
        lambda _agent, _outcome_value, callback: (callback() or True),
    )
    monkeypatch.setattr(
        "agent.model_runtime.install_previous_model_runtime",
        lambda *_args, **_kwargs: _outcome("session_only", generation=9),
    )

    task = asyncio.create_task(
        runner._handle_model_command(_event("/model new-model --session"))
    )
    assert await asyncio.to_thread(db_applied.wait, 5)
    store.entry.session_id = "sess-new"
    store.current_override = dict(replacement_override)
    release_db.set()
    reply = await task

    assert "switched" not in (reply or "").lower()
    assert ("sess-new", "old-model") not in db.updates
    assert store.current_override == replacement_override


@pytest.mark.asyncio
async def test_conversation_boundary_disposes_pending_once_handle_off_loop(
    tmp_path, monkeypatch
):
    runner, session_key, _config_path, _store, _db, _adapter = _runner(
        tmp_path, monkeypatch
    )
    agent = runner._agent_cache[session_key][0]
    handle = PreviousRuntimeHandle(token="opaque", agent_generation=1)
    _seed_pending_one_turn_restore(runner, session_key, handle)
    disposed = []
    started = threading.Event()
    resume = threading.Event()
    finished = threading.Event()
    runner._clear_session_boundary_security_state = lambda _key: None

    def dispose(candidate, received):
        started.set()
        assert resume.wait(5)
        disposed.append((candidate, received))
        finished.set()

    monkeypatch.setattr(
        "agent.model_runtime.dispose_previous_model_runtime",
        dispose,
    )

    timer = threading.Timer(0.25, resume.set)
    timer.start()
    before = time.monotonic()
    runner._clear_conversation_scope(session_key, reason="test")
    elapsed = time.monotonic() - before
    runner._clear_conversation_scope(session_key, reason="test-again")
    assert started.wait(5)
    assert elapsed < 0.1
    resume.set()
    assert finished.wait(5)
    timer.cancel()

    assert disposed == [(agent, handle)]
    assert session_key not in runner._pending_one_turn_model_restores


def test_cache_eviction_disposes_pending_once_handle_before_owner_release(
    tmp_path, monkeypatch
):
    runner, session_key, _config_path, _store, _db, _adapter = _runner(
        tmp_path, monkeypatch
    )
    agent = runner._agent_cache[session_key][0]
    handle = PreviousRuntimeHandle(token="opaque", agent_generation=1)
    _seed_pending_one_turn_restore(runner, session_key, handle)
    disposed = []
    disposed_done = threading.Event()
    released = []
    runner._release_evicted_agent_soft = lambda candidate: released.append(candidate)

    def dispose(candidate, received):
        disposed.append((candidate, received))
        disposed_done.set()

    monkeypatch.setattr(
        "agent.model_runtime.dispose_previous_model_runtime",
        dispose,
    )

    GatewayRunner._evict_cached_agent(runner, session_key)
    GatewayRunner._evict_cached_agent(runner, session_key)

    assert disposed_done.wait(5)
    assert disposed == [(agent, handle)]
    assert session_key not in runner._pending_one_turn_model_restores


def test_settled_once_eviction_restores_and_repairs_projection_before_release(
    tmp_path, monkeypatch
):
    runner, session_key, _config_path, _store, db, _adapter = _runner(
        tmp_path, monkeypatch
    )
    agent = runner._agent_cache[session_key][0]
    handle = PreviousRuntimeHandle(token="repair-on-evict", agent_generation=5)
    _seed_pending_one_turn_restore(runner, session_key, handle)
    runner._pending_model_notes[session_key] = "temporary model active"
    runner._session_sources[session_key] = _source()
    restored = []
    released = threading.Event()

    def restore(candidate, received, **_kwargs):
        restored.append((candidate, received))
        return ModelRuntimeSwitchOutcome(
            status="session_only",
            route=ModelRouteIdentity(
                model="old-model",
                provider="openrouter",
                base_url="https://old.example/v1",
                api_mode="chat_completions",
            ),
            config_revision="rev-old",
            install_generation=6,
        )

    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.restore_previous_model_runtime",
        restore,
    )
    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.publish_model_runtime_outcome",
        lambda _agent, _outcome_value, callback: (callback() or True),
    )
    runner._release_evicted_agent_soft = lambda _agent: released.set()

    GatewayRunner._evict_cached_agent(runner, session_key)

    assert released.wait(5)
    assert restored == [(agent, handle)]
    assert db.updates[-1] == ("sess-1", "old-model")
    assert session_key not in runner._pending_model_notes
    assert session_key not in runner._pending_one_turn_model_restores
    assert session_key not in runner._agent_cache


def test_once_eviction_does_not_rebind_old_handle_to_replacement_session(
    tmp_path, monkeypatch
):
    runner, session_key, _config_path, store, db, _adapter = _runner(
        tmp_path, monkeypatch
    )
    agent = runner._agent_cache[session_key][0]
    handle = PreviousRuntimeHandle(token="old-owner", agent_generation=5)
    state = runner._session_state(session_key)
    state.conversation.one_turn_restore = handle
    state.conversation.one_turn_repair_owner = OneTurnProjectionRepairOwner(
        boundary_generation=0,
        conversation_generation=0,
        session_id="sess-1",
    )
    store.entry.session_id = "sess-new"
    runner._pending_model_notes[session_key] = "new conversation note"
    released = threading.Event()

    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.restore_previous_model_runtime",
        lambda *_args, **_kwargs: ModelRuntimeSwitchOutcome(
            status="session_only",
            route=ModelRouteIdentity(
                model="old-model",
                provider="openrouter",
                base_url="https://old.example/v1",
                api_mode="chat_completions",
            ),
            config_revision="rev-old",
            install_generation=6,
        ),
    )
    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.publish_model_runtime_outcome",
        lambda _agent, _outcome_value, callback: (callback() or True),
    )
    runner._release_evicted_agent_soft = lambda _agent: released.set()

    GatewayRunner._evict_cached_agent(runner, session_key)

    assert released.wait(5)
    assert db.updates == []
    assert runner._pending_model_notes[session_key] == "new conversation note"
    assert store.current_recovery is None


def test_once_repair_store_io_never_holds_boundary_lock(tmp_path, monkeypatch):
    runner, session_key, _config_path, store, _db, _adapter = _runner(
        tmp_path, monkeypatch
    )
    state = runner._session_state(session_key)
    owner = OneTurnProjectionRepairOwner(
        boundary_generation=0,
        conversation_generation=0,
        session_id="sess-1",
    )
    blocked_calls: queue.Queue[threading.Event] = queue.Queue()

    def blocked_session_id(_session_key):
        release = threading.Event()
        blocked_calls.put(release)
        assert release.wait(5)
        return "sess-1"

    store.get_session_id = blocked_session_id
    worker = threading.Thread(
        target=runner._reconcile_failed_one_turn_restore_projection_sync,
        kwargs={"session_key": session_key, "repair_owner": owner},
    )
    worker.start()
    lock_results = []
    while worker.is_alive() or not blocked_calls.empty():
        try:
            release = blocked_calls.get(timeout=0.5)
        except queue.Empty:
            continue
        acquired = state.persistent.model_runtime_boundary_lock.acquire(
            timeout=0.2
        )
        lock_results.append(acquired)
        if acquired:
            state.persistent.model_runtime_boundary_lock.release()
        release.set()
    worker.join(5)
    assert not worker.is_alive()
    assert lock_results
    assert all(lock_results)


@pytest.mark.parametrize("restore_succeeds", [True, False])
def test_once_eviction_repair_failure_persists_durable_recovery(
    tmp_path, monkeypatch, restore_succeeds
):
    runner, session_key, _config_path, store, db, _adapter = _runner(
        tmp_path, monkeypatch
    )
    agent = runner._agent_cache[session_key][0]
    handle = PreviousRuntimeHandle(token="repair-failure", agent_generation=7)
    _seed_pending_one_turn_restore(runner, session_key, handle)
    runner._pending_model_notes[session_key] = "temporary model active"
    store.current_override = {
        "model": "old-model",
        "provider": "openrouter",
        "api_mode": "chat_completions",
    }

    def restore(_candidate, _received, **_kwargs):
        if not restore_succeeds:
            raise RuntimeError("retained runtime unavailable")
        return ModelRuntimeSwitchOutcome(
            status="session_only",
            route=ModelRouteIdentity(
                model="old-model",
                provider="openrouter",
                base_url="https://old.example/v1",
                api_mode="chat_completions",
            ),
            config_revision="rev-old",
            install_generation=8,
        )

    db.update_session_model = lambda *_args: (_ for _ in ()).throw(
        RuntimeError("db-repair-lost-response-new-secret")
    )
    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.restore_previous_model_runtime",
        restore,
    )
    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.publish_model_runtime_outcome",
        lambda _agent, _outcome_value, callback: (callback() or True),
    )

    runner._settle_one_turn_model_restore_for_eviction(
        session_key,
        agent,
        handle,
        runner._session_state(session_key).conversation.one_turn_repair_owner,
    )

    assert session_key not in runner._pending_model_notes
    assert store.current_recovery is not None
    assert store.current_recovery["scope"] == "once"
    assert store.current_recovery["route"]["model"] == "old-model"
    assert store.current_recovery["pending"] == {"db": True, "store": False}
    assert "new-secret" not in repr(store.current_recovery)


def test_once_eviction_cursor_persist_failure_keeps_emergency_owner_fenced(
    tmp_path, monkeypatch
):
    runner, session_key, _config_path, store, db, _adapter = _runner(
        tmp_path, monkeypatch
    )
    agent = runner._agent_cache.pop(session_key)[0]
    handle = PreviousRuntimeHandle(token="emergency-once", agent_generation=11)
    state = runner._session_state(session_key)
    owner = OneTurnProjectionRepairOwner(
        boundary_generation=0,
        conversation_generation=0,
        session_id="sess-1",
    )
    store.current_override = {
        "model": "old-model",
        "provider": "openrouter",
        "api_mode": "chat_completions",
    }
    store.set_model_runtime_projection_recovery = (
        lambda *_args, **_kwargs: (_ for _ in ()).throw(
            RuntimeError("all-recovery-media-unavailable")
        )
    )
    db.update_session_model = lambda *_args: (_ for _ in ()).throw(
        RuntimeError("db-repair-unavailable")
    )
    releases = []
    runner._release_evicted_agent_soft = lambda candidate: releases.append(candidate)

    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.restore_previous_model_runtime",
        lambda *_args, **_kwargs: ModelRuntimeSwitchOutcome(
            status="session_only",
            route=ModelRouteIdentity(
                model="old-model",
                provider="openrouter",
                base_url="https://old.example/v1",
                api_mode="chat_completions",
            ),
            config_revision="rev-old",
            install_generation=12,
        ),
    )
    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.publish_model_runtime_outcome",
        lambda _agent, _outcome_value, callback: (callback() or True),
    )

    runner._settle_then_release_evicted_agent(
        session_key, agent, handle, owner
    )

    assert state.persistent.model_runtime_projection_recovery is not None
    assert state.persistent.model_runtime_recovery_agent is agent
    assert releases == []


@pytest.mark.asyncio
async def test_normal_once_restore_repair_failure_fences_with_durable_recovery(
    tmp_path, monkeypatch
):
    runner, session_key, _config_path, store, db, _adapter = _runner(
        tmp_path, monkeypatch
    )
    handle = PreviousRuntimeHandle(token="normal-repair-failure", agent_generation=9)
    _seed_pending_one_turn_restore(runner, session_key, handle)
    runner._pending_model_notes[session_key] = "temporary model active"
    runner._session_sources[session_key] = _source()
    store.current_override = {
        "model": "old-model",
        "provider": "openrouter",
        "api_mode": "chat_completions",
    }

    def restore(_candidate, _received, **_kwargs):
        return ModelRuntimeSwitchOutcome(
            status="session_only",
            route=ModelRouteIdentity(
                model="old-model",
                provider="openrouter",
                base_url="https://old.example/v1",
                api_mode="chat_completions",
            ),
            config_revision="rev-old",
            install_generation=10,
        )

    db.update_session_model = lambda *_args: (_ for _ in ()).throw(
        RuntimeError("normal-repair-failure-new-secret")
    )
    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.restore_previous_model_runtime",
        restore,
    )
    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.publish_model_runtime_outcome",
        lambda _agent, _outcome_value, callback: (callback() or True),
    )

    restored = await runner._restore_pending_one_turn_model_override(session_key)

    assert restored is False
    assert store.current_recovery is not None
    assert store.current_recovery["pending"] == {"db": True, "store": False}
    assert session_key not in runner._pending_one_turn_model_restores


@pytest.mark.asyncio
async def test_normal_once_restore_cursor_failure_keeps_exact_emergency_owner(
    tmp_path, monkeypatch
):
    runner, session_key, _config_path, store, db, _adapter = _runner(
        tmp_path, monkeypatch
    )
    agent = runner._agent_cache[session_key][0]
    handle = PreviousRuntimeHandle(token="normal-emergency", agent_generation=9)
    original_cursor_write = store.set_model_runtime_projection_recovery
    original_db_write = db.update_session_model
    _seed_pending_one_turn_restore(runner, session_key, handle)
    runner._pending_model_notes[session_key] = "temporary model active"
    runner._session_sources[session_key] = _source()
    store.current_override = {
        "model": "old-model",
        "provider": "openrouter",
        "api_mode": "chat_completions",
    }
    store.set_model_runtime_projection_recovery = (
        lambda *_args, **_kwargs: (_ for _ in ()).throw(
            RuntimeError("all-recovery-media-unavailable")
        )
    )
    db.update_session_model = lambda *_args: (_ for _ in ()).throw(
        RuntimeError("normal-db-repair-unavailable")
    )

    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.restore_previous_model_runtime",
        lambda *_args, **_kwargs: ModelRuntimeSwitchOutcome(
            status="session_only",
            route=ModelRouteIdentity(
                model="old-model",
                provider="openrouter",
                base_url="https://old.example/v1",
                api_mode="chat_completions",
            ),
            config_revision="rev-old",
            install_generation=10,
        ),
    )
    monkeypatch.setattr(
        "oria_core_cli.model_runtime_transaction.publish_model_runtime_outcome",
        lambda _agent, _outcome_value, callback: (callback() or True),
    )

    restored = await runner._restore_pending_one_turn_model_override(session_key)

    state = runner._session_state(session_key).persistent
    assert restored is False
    assert state.model_runtime_projection_recovery is not None
    assert state.model_runtime_recovery_agent is agent
    assert runner._agent_cache[session_key][0] is agent

    store.set_model_runtime_projection_recovery = original_cursor_write
    db.update_session_model = original_db_write
    assert await runner._retry_pending_model_runtime_projection(session_key)
    assert state.model_runtime_projection_recovery is None
    assert state.model_runtime_recovery_agent is None
    assert session_key not in runner._agent_cache


@pytest.mark.parametrize("path", ["cap", "idle"])
def test_direct_cache_pressure_evictions_dispose_pending_exact_owner(
    tmp_path, monkeypatch, path
):
    runner, session_key, _config_path, _store, _db, _adapter = _runner(
        tmp_path, monkeypatch
    )
    agent = runner._agent_cache[session_key][0]
    agent._last_activity_ts = 0.0
    handle = PreviousRuntimeHandle(token=f"opaque-{path}", agent_generation=1)
    _seed_pending_one_turn_restore(runner, session_key, handle)
    runner._agent_cache = OrderedDict(
        [(session_key, (agent, "sig", 0, "sess-1"))]
    )
    disposed = []
    released = threading.Event()

    monkeypatch.setattr(
        "agent.model_runtime.dispose_previous_model_runtime",
        lambda candidate, received: disposed.append((candidate, received)),
    )
    runner._agent_cache_cap = lambda: 0
    runner._agent_cache_idle_ttl = lambda: 1
    runner.session_store = None
    runner._commit_then_release_soft = lambda *_args: released.set()
    runner._release_evicted_agent_soft = lambda *_args: released.set()

    if path == "cap":
        runner._enforce_agent_cache_cap()
    else:
        assert runner._sweep_idle_cached_agents() == 1

    assert released.wait(5)
    assert disposed == [(agent, handle)]
    assert session_key not in runner._pending_one_turn_model_restores
    assert session_key not in runner._agent_cache


def test_rss_pressure_eviction_disposes_pending_exact_owner(
    tmp_path, monkeypatch
):
    import gateway.agent_cache_pressure as cache_pressure

    runner, session_key, _config_path, _store, _db, _adapter = _runner(
        tmp_path, monkeypatch
    )
    agent = runner._agent_cache[session_key][0]
    agent._session_messages = [{"role": "user", "content": "persisted"}]
    agent._last_flushed_db_idx = 1
    handle = PreviousRuntimeHandle(token="opaque-rss", agent_generation=1)
    _seed_pending_one_turn_restore(runner, session_key, handle)
    runner._agent_cache = OrderedDict([(session_key, (agent, "sig"))])
    disposed = []
    released = threading.Event()

    monkeypatch.setattr(cache_pressure, "read_anon_rss_mb", lambda: 2)
    runner._agent_cache_bounds = lambda: SimpleNamespace(
        memory_high_mb=1,
        max_evictions_per_pass=1,
        protect_recent=0,
    )
    monkeypatch.setattr(
        "agent.model_runtime.dispose_previous_model_runtime",
        lambda candidate, received: disposed.append((candidate, received)),
    )
    runner._commit_then_release_soft = lambda *_args: released.set()

    assert runner._sweep_agent_cache_under_pressure() == 1

    assert released.wait(5)
    assert disposed == [(agent, handle)]
    assert session_key not in runner._pending_one_turn_model_restores
    assert session_key not in runner._agent_cache

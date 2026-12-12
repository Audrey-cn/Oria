"""Per-session /model overrides must survive gateway restarts (#3659 salvage).

``GatewayRunner._session_model_overrides`` is in-memory, so before persistence
a gateway restart silently reverted every session to the global default model.
The non-secret parts (model/provider/base_url/api_mode) are written through to the
session store (``SessionEntry.model_override`` in sessions.json) and lazily
rehydrated on first use after a restart, with credentials re-resolved through
the normal runtime provider resolution.

Covers:
  - the override survives a simulated restart (a second SessionStore instance
    reading the same sessions dir, and a fresh runner rehydrating from it)
  - /new (SessionStore.reset_session) clears the persisted override so a
    restart cannot resurrect it
  - api_key is NEVER serialized to sessions.json
"""
import json
import sys
from unittest.mock import patch

import pytest

from gateway.config import GatewayConfig, Platform
from gateway.session import (
    SessionEntry,
    SessionSource,
    SessionStore,
    sanitize_model_override,
    sanitize_model_runtime_projection_recovery,
)

OVERRIDE = {
    "model": "gpt-5o",
    "provider": "openai",
    "api_key": "sk-SUPER-SECRET-do-not-persist",
    "base_url": "https://api.openai.example/v1",
    "api_mode": "codex_responses",
}

_INT_DIGIT_LIMIT = (
    sys.get_int_max_str_digits() or sys.int_info.default_max_str_digits
)


def _json_with_raw_integer(data, raw_integer):
    marker = "__RAW_TEST_INTEGER__"
    encoded = json.dumps(data).replace(f'"{marker}"', raw_integer)
    assert marker not in encoded
    return encoded



def _make_source() -> SessionSource:
    return SessionSource(
        platform=Platform.TELEGRAM,
        user_id="u1",
        chat_id="c1",
        user_name="tester",
        chat_type="dm",
    )


@pytest.fixture
def store_factory(tmp_path, monkeypatch):
    """Build SessionStores over a shared sessions dir, without SQLite."""

    def _raise():
        raise RuntimeError("SQLite disabled in test")

    import oria_core_state

    monkeypatch.setattr(oria_core_state, "SessionDB", _raise)

    def _make() -> SessionStore:
        store = SessionStore(sessions_dir=tmp_path, config=GatewayConfig())
        assert store._db is None
        return store

    return _make


def _sessions_json(tmp_path) -> str:
    return (tmp_path / "sessions.json").read_text(encoding="utf-8")


def test_override_persists_and_survives_restart(store_factory, tmp_path):
    store = store_factory()
    entry = store.get_or_create_session(_make_source())
    session_key = entry.session_key

    store.set_model_override(session_key, OVERRIDE)

    # Simulated restart: a brand-new store instance reads the same dir.
    store2 = store_factory()
    persisted = store2.get_model_override(session_key)
    assert persisted == {
        "model": "gpt-5o",
        "provider": "openai",
        "base_url": "https://api.openai.example/v1",
        "api_mode": "codex_responses",
    }



def _make_runner(store):
    from gateway.run import GatewayRunner

    runner = object.__new__(GatewayRunner)
    runner._session_model_overrides = {}
    runner.session_store = store
    return runner


def test_runner_rehydrates_override_after_restart(store_factory):
    store = store_factory()
    entry = store.get_or_create_session(_make_source())
    session_key = entry.session_key
    store.set_model_override(session_key, OVERRIDE)

    # Simulated restart: fresh store + fresh runner with an empty in-memory
    # override map, credentials re-resolved via runtime provider resolution.
    runner = _make_runner(store_factory())
    with patch(
        "gateway.run._resolve_runtime_agent_kwargs_for_provider",
        return_value={
            "api_key": "sk-fresh-from-keychain",
            "api_mode": "chat_completions",
            "base_url": "https://api.openai.example/v1",
            "provider": "openai",
        },
    ):
        runner._rehydrate_session_model_override(session_key)

    override = runner._session_model_overrides[session_key]
    assert override["model"] == "gpt-5o"
    assert override["provider"] == "openai"
    assert override["base_url"] == "https://api.openai.example/v1"
    # Credentials come from live resolution, never from disk.
    assert override["api_key"] == "sk-fresh-from-keychain"
    assert override["api_mode"] == "codex_responses"



def test_rehydrate_llamacpp_override_follows_live_managed_port(store_factory):
    """The managed llama.cpp supervisor may come back on an ephemeral port (18434 busy). The persisted
    loopback URL is a snapshot of the previous boot, so rehydration must take the live endpoint."""
    store = store_factory()
    session_key = store.get_or_create_session(_make_source()).session_key
    store.set_model_override(session_key, {
        "model": "Local.Model-Q4_K_M", "provider": "llamacpp", "base_url": "http://127.0.0.1:51489/v1"})

    runner = _make_runner(store_factory())
    with patch(
        "gateway.run._resolve_runtime_agent_kwargs_for_provider",
        return_value={"api_key": "local-key", "base_url": "http://127.0.0.1:18434/v1",
                      "provider": "custom", "requested_provider": "llamacpp"},
    ):
        runner._rehydrate_session_model_override(session_key)

    override = runner._session_model_overrides[session_key]
    assert override["base_url"] == "http://127.0.0.1:18434/v1"
    assert override["api_key"] == "local-key"


def test_rehydrate_opencode_override_heals_relay_url_for_rederived_wire(store_factory):
    """api_mode is re-resolved from the target model, so a relay URL persisted by an older build for the
    previous wire (/v1-stripped for anthropic_messages) must be healed to match, not kept verbatim (#96066)."""
    store = store_factory()
    session_key = store.get_or_create_session(_make_source()).session_key
    store.set_model_override(session_key, {
        "model": "deepseek-v4-flash-vision-exp", "provider": "opencode-go", "base_url": "https://opencode.ai/zen/go"})

    runner = _make_runner(store_factory())
    with patch(
        "gateway.run._resolve_runtime_agent_kwargs_for_provider",
        return_value={"api_key": "go-key", "api_mode": "chat_completions",
                      "base_url": "https://opencode.ai/zen/go/v1", "provider": "opencode-go"},
    ):
        runner._rehydrate_session_model_override(session_key)

    override = runner._session_model_overrides[session_key]
    assert (override["api_mode"], override["base_url"]) == ("chat_completions", "https://opencode.ai/zen/go/v1")


@pytest.mark.parametrize("codex_on_turn", ["recovers", "still_unavailable"])
def test_codex_override_never_runs_on_the_default_providers_endpoint(store_factory, codex_on_turn):
    """A persisted openai-codex override whose credentials fail to re-resolve used to be layered over the
    DEFAULT provider's runtime (Nous URL + Nous key + chat_completions). The turn runs on ONE coherent
    route: the override's own provider when it resolves, else the whole default route with a notice."""
    store = store_factory()
    session_key = store.get_or_create_session(_make_source()).session_key
    store.set_model_override(session_key, {"model": "gpt-6-luna-900k", "provider": "openai-codex",
                                           "base_url": "https://inference-api.nousresearch.com/v1"})
    runner = _make_runner(store_factory())
    codex = {"provider": "openai-codex", "api_key": "codex-tok", "api_mode": "codex_responses",
             "base_url": "https://chatgpt.com/backend-api/codex"}
    nous = {"provider": "nous", "api_key": "nous-key", "api_mode": "chat_completions",
            "base_url": "https://inference-api.nousresearch.com/v1"}
    calls = iter([RuntimeError("refresh blip"), codex if codex_on_turn == "recovers" else RuntimeError("gone")])

    def _for_provider(provider, target_model=None):
        assert provider == "openai-codex"
        nxt = next(calls)
        if isinstance(nxt, Exception):
            raise nxt
        return dict(nxt)

    with patch("gateway.run._resolve_runtime_agent_kwargs_for_provider", side_effect=_for_provider), \
         patch("gateway.run._resolve_runtime_agent_kwargs", return_value=dict(nous)):
        model, runtime = runner._resolve_session_agent_runtime(
            session_key=session_key, user_config={"model": {"default": "openai/gpt-6-luna", "provider": "nous"}})

    expected_model, expected = ("gpt-6-luna-900k", codex) if codex_on_turn == "recovers" else ("openai/gpt-6-luna", nous)
    assert (model, {k: runtime[k] for k in expected}) == (expected_model, expected)
    assert bool(runner._pre_agent_fallback_notice) is (codex_on_turn == "still_unavailable")


def test_sanitize_model_override():
    assert sanitize_model_override(None) is None
    assert sanitize_model_override({}) is None
    assert sanitize_model_override({"api_key": "sk-x", "api_mode": "chat"}) is None
    assert sanitize_model_override(OVERRIDE) == {
        "model": "gpt-5o",
        "provider": "openai",
        "base_url": "https://api.openai.example/v1",
        "api_mode": "codex_responses",
    }
    malformed_recovery = {
        "version": 1,
        "scope": "global",
        "config_revision": "rev",
        "install_generation": "not-an-int",
        "route": {"model": "gpt-5o", "provider": "openai"},
        "pending": {"db": True, "store": True},
    }
    assert sanitize_model_runtime_projection_recovery(malformed_recovery) is None



def test_projection_recovery_cursor_survives_restart_without_secrets(
    store_factory, tmp_path
):
    store = store_factory()
    entry = store.get_or_create_session(_make_source())
    recovery = {
        "version": 1,
        "scope": "global",
        "config_revision": "rev-committed",
        "install_generation": 41,
        "route": {
            "model": "gpt-5.4",
            "provider": "openai",
            "base_url": "https://api.openai.example/v1",
            "api_mode": "codex_responses",
            "api_key": "must-not-persist",
        },
        "store_projection": {
            "model": "gpt-5.4",
            "provider": "openai",
            "base_url": "https://api.openai.example/v1",
            "api_mode": "codex_responses",
        },
        "pending": {"db": False, "store": True},
        "previous_model": "gpt-4o",
        "provider_label": "OpenAI",
        "profile": "",
        "attempt_count": 2,
    }

    store.set_model_runtime_projection_recovery(entry.session_key, recovery)

    assert "must-not-persist" not in _sessions_json(tmp_path)
    restarted = store_factory()
    persisted = restarted.get_model_runtime_projection_recovery(entry.session_key)
    assert persisted["route"] == {
        "model": "gpt-5.4",
        "provider": "openai",
        "base_url": "https://api.openai.example/v1",
        "api_mode": "codex_responses",
    }
    assert persisted["pending"] == {"db": False, "store": True}
    restarted.set_model_runtime_projection_recovery(entry.session_key, None)
    assert (
        store_factory().get_model_runtime_projection_recovery(entry.session_key)
        is None
    )



@pytest.mark.parametrize("version", [2, "future"])
def test_malformed_mirror_recovery_cursor_survives_as_fail_closed_state(
    store_factory, tmp_path, version
):
    store = store_factory()
    entry = store.get_or_create_session(_make_source())
    sessions_path = tmp_path / "sessions.json"
    data = json.loads(sessions_path.read_text(encoding="utf-8"))
    data[entry.session_key]["model_runtime_projection_recovery"] = {
        "version": version,
        "scope": "global",
        "api_key": "must-not-return",
    }
    sessions_path.write_text(json.dumps(data), encoding="utf-8")

    restarted = store_factory()
    raw = restarted.get_model_runtime_projection_recovery(entry.session_key)

    assert raw is not None
    assert sanitize_model_runtime_projection_recovery(raw) is None
    assert "must-not-return" not in repr(raw)



@pytest.mark.parametrize(
    "digit_count,negative",
    [
        (_INT_DIGIT_LIMIT, False),
        (_INT_DIGIT_LIMIT + 1, False),
        (_INT_DIGIT_LIMIT + 1, True),
        (5000, False),
    ],
    ids=[
        "at-parser-limit",
        "over-parser-limit",
        "negative-over-limit",
        "5000-digits",
    ],
)
def test_oversized_mirror_cursor_integer_keeps_entry_and_invalid_sentinel(
    store_factory, tmp_path, caplog, digit_count, negative
):
    store = store_factory()
    entry = store.get_or_create_session(_make_source())
    sessions_path = tmp_path / "sessions.json"
    data = json.loads(sessions_path.read_text(encoding="utf-8"))
    data[entry.session_key]["input_tokens"] = 37
    data[entry.session_key]["metadata"] = {"legal_integer": 17}
    recovery = {
        "version": 1,
        "scope": "global",
        "config_revision": "rev-invalid",
        "install_generation": "__RAW_TEST_INTEGER__",
        "route": {"model": "gpt-5o", "provider": "openai"},
        "pending": {"db": True, "store": True},
        "api_key": "must-not-return",
    }
    data[entry.session_key]["model_runtime_projection_recovery"] = recovery
    raw_integer = ("-" if negative else "") + ("9" * digit_count)
    sessions_path.write_text(
        _json_with_raw_integer(data, raw_integer), encoding="utf-8"
    )

    restarted = store_factory()
    raw = restarted.get_model_runtime_projection_recovery(entry.session_key)
    loaded = restarted._entries[entry.session_key]

    assert restarted.get_session_id(entry.session_key) == entry.session_id
    assert loaded.input_tokens == 37
    assert loaded.metadata == {"legal_integer": 17}
    assert raw is not None
    assert sanitize_model_runtime_projection_recovery(raw) is None
    assert "must-not-return" not in repr(raw)
    assert raw_integer not in repr(raw)
    assert raw_integer not in caplog.text



def test_db_less_saturated_cursor_epoch_remains_ordered_after_restart(
    store_factory,
):
    store = store_factory()
    entry = store.get_or_create_session(_make_source())
    entry.model_runtime_projection_epoch = (1 << 63) - 1
    recovery = {
        "version": 1,
        "scope": "global",
        "config_revision": "rev-db-less-boundary",
        "install_generation": 1,
        "route": {"model": "gpt-5o", "provider": "openai"},
        "pending": {"db": True, "store": True},
    }

    assert store.set_model_runtime_projection_recovery(entry.session_key, recovery)

    restarted = store_factory()
    persisted = restarted.get_model_runtime_projection_recovery(entry.session_key)
    loaded = restarted._entries[entry.session_key]
    assert persisted is not None
    assert persisted["config_revision"] == "rev-db-less-boundary"
    assert loaded.model_runtime_projection_epoch == 0
    assert loaded.model_runtime_projection_epoch_era == 1



@pytest.mark.parametrize(
    "field,value",
    [
        ("version", True),
        ("version", 2),
        ("version", "1"),
        ("install_generation", float("inf")),
        ("install_generation", float("-inf")),
        ("install_generation", float("nan")),
        ("install_generation", "not-an-integer"),
        ("install_generation", "1"),
        ("install_generation", True),
        ("install_generation", 1.5),
        ("install_generation", -1),
        ("install_generation", 10**100),
        ("install_generation", 1e100),
        ("attempt_count", float("inf")),
        ("attempt_count", float("-inf")),
        ("attempt_count", float("nan")),
        ("attempt_count", "not-an-integer"),
        ("attempt_count", "1"),
        ("attempt_count", True),
        ("attempt_count", 1.5),
        ("attempt_count", -1),
        ("attempt_count", 10**100),
        ("attempt_count", 1e100),
    ],
)
def test_malformed_mirror_cursor_number_keeps_entry_as_fail_closed_sentinel(
    store_factory, tmp_path, caplog, field, value
):
    store = store_factory()
    entry = store.get_or_create_session(_make_source())
    sessions_path = tmp_path / "sessions.json"
    data = json.loads(sessions_path.read_text(encoding="utf-8"))
    recovery = {
        "version": 1,
        "scope": "global",
        "config_revision": "rev-invalid",
        "install_generation": 1,
        "route": {"model": "gpt-5o", "provider": "openai"},
        "pending": {"db": True, "store": True},
        "attempt_count": 0,
        "api_key": "must-not-return",
    }
    recovery[field] = value
    data[entry.session_key]["model_runtime_projection_recovery"] = recovery
    sessions_path.write_text(json.dumps(data), encoding="utf-8")

    restarted = store_factory()
    raw = restarted.get_model_runtime_projection_recovery(entry.session_key)

    assert restarted.get_session_id(entry.session_key) == entry.session_id
    assert raw is not None
    assert sanitize_model_runtime_projection_recovery(raw) is None
    assert "must-not-return" not in repr(raw)
    assert "must-not-return" not in caplog.text



def test_projection_recovery_cursor_write_requires_exact_session_entry(
    store_factory,
):
    store = store_factory()
    entry = store.get_or_create_session(_make_source())
    recovery = {
        "version": 1,
        "scope": "once",
        "config_revision": "rev-old-owner",
        "install_generation": 0,
        "route": {"model": "gpt-5o", "provider": "openai"},
        "store_projection": {"model": "gpt-5o", "provider": "openai"},
        "pending": {"db": True, "store": False},
    }
    old_session_id = entry.session_id
    entry.session_id = "replacement-session"

    assert not store.set_model_runtime_projection_recovery(
        entry.session_key,
        recovery,
        expected_session_id=old_session_id,
    )
    assert store.get_model_runtime_projection_recovery(entry.session_key) is None



def test_projection_override_write_requires_exact_session_entry(store_factory):
    store = store_factory()
    entry = store.get_or_create_session(_make_source())
    old_session_id = entry.session_id
    entry.session_id = "replacement-session"

    assert not store.set_model_override(
        entry.session_key,
        OVERRIDE,
        expected_session_id=old_session_id,
    )
    assert store.get_model_override(entry.session_key) is None



@pytest.mark.parametrize("owner", ["override", "recovery"])
@pytest.mark.parametrize("timing", ["before", "after"])
def test_projection_store_write_failure_remains_retryable(
    store_factory, owner, timing
):
    store = store_factory()
    entry = store.get_or_create_session(_make_source())
    original_save = store._save
    recovery = {
        "version": 1,
        "scope": "global",
        "config_revision": "rev-retry",
        "install_generation": 43,
        "route": {"model": "gpt-5o", "provider": "openai"},
        "store_projection": {"model": "gpt-5o", "provider": "openai"},
        "pending": {"db": False, "store": True},
    }

    def fail_once():
        if timing == "after":
            original_save()
        raise RuntimeError("lost response")

    store._save = fail_once
    with pytest.raises(RuntimeError, match="lost response"):
        if owner == "override":
            store.set_model_override(entry.session_key, OVERRIDE)
        else:
            store.set_model_runtime_projection_recovery(
                entry.session_key, recovery
            )

    store._save = original_save
    if owner == "override":
        store.set_model_override(entry.session_key, OVERRIDE)
        assert store_factory().get_model_override(entry.session_key)["model"] == "gpt-5o"
    else:
        store.set_model_runtime_projection_recovery(entry.session_key, recovery)
        assert (
            store_factory()
            .get_model_runtime_projection_recovery(entry.session_key)["config_revision"]
            == "rev-retry"
        )



@pytest.mark.parametrize("scope", ["global", "session", "once"])
def test_pending_projection_recovery_fences_stale_override_rehydration(
    store_factory, scope
):
    store = store_factory()
    entry = store.get_or_create_session(_make_source())
    store.set_model_override(entry.session_key, OVERRIDE)
    store.set_model_runtime_projection_recovery(
        entry.session_key,
        {
            "version": 1,
            "scope": scope,
            "config_revision": "rev-pending",
            "install_generation": 42,
            "route": {"model": "gpt-4o", "provider": "openai"},
            "store_projection": {"model": "gpt-4o", "provider": "openai"},
            "pending": {"db": True, "store": True},
            "previous_model": "gpt-4o",
            "provider_label": "OpenAI",
            "profile": "",
        },
    )
    runner = _make_runner(store_factory())

    runner._rehydrate_session_model_override(entry.session_key)

    assert entry.session_key not in runner._session_model_overrides



@pytest.mark.parametrize(
    "provider,model,base_url,expected_mode,expected_base_url",
    [
        (
            "opencode-go",
            "minimax-m2.7",
            "https://opencode.ai/zen/go/v1",
            "anthropic_messages",
            "https://opencode.ai/zen/go",
        ),
        (
            "copilot",
            "gpt-5.4",
            "https://api.githubcopilot.com",
            "chat_completions",
            "https://api.githubcopilot.com",
        ),
        (
            "nous",
            "anthropic/claude-sonnet-4-6",
            "https://inference-api.nousresearch.com/v1",
            "chat_completions",
            "https://inference-api.nousresearch.com/v1",
        ),
    ],
)
def test_legacy_override_rehydrates_model_dependent_mode_and_endpoint(
    store_factory, provider, model, base_url, expected_mode, expected_base_url
):
    store = store_factory()
    entry = store.get_or_create_session(_make_source())
    store.set_model_override(
        entry.session_key,
        {"model": model, "provider": provider, "base_url": base_url},
    )
    runner = _make_runner(store_factory())

    with patch(
        "gateway.run._resolve_runtime_agent_kwargs_for_provider",
        return_value={
            "api_key": None,
            "api_mode": "chat_completions",
            "base_url": base_url,
            "provider": provider,
        },
    ):
        runner._rehydrate_session_model_override(entry.session_key)

    override = runner._session_model_overrides[entry.session_key]
    assert override["api_mode"] == expected_mode
    assert override["base_url"] == expected_base_url



"""Profile-scoped model-management Gateway contracts."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
import hashlib
import json
import logging
import os
from pathlib import Path
import secrets
import threading
import types

import oria_core_yaml as yaml

import pytest

from agent.model_runtime import ModelRuntimeRequestTicket
from oria_core_constants import get_oria_core_home
from tui_gateway import server


def request(method: str, params: dict[str, object]) -> dict[str, object]:
    return {"id": method, "method": method, "params": params}


@pytest.fixture
def model_profiles(monkeypatch, tmp_path):
    launch_home = tmp_path / "launch"
    qa_home = tmp_path / "profiles" / "qa"
    launch_home.mkdir(parents=True)
    qa_home.mkdir(parents=True)
    monkeypatch.setenv("ORIA_CORE_HOME", str(launch_home))
    monkeypatch.setattr(server, "_oria_core_home", launch_home)
    monkeypatch.setattr(
        server,
        "_profile_home",
        lambda profile: qa_home if profile == "qa" else None,
    )
    monkeypatch.setattr(
        "oria_core_cli.profiles.profile_exists",
        lambda profile: profile in {"default", "qa"},
    )
    return launch_home, qa_home


def test_model_options_uses_named_profile_inventory(model_profiles, monkeypatch):
    launch_home, qa_home = model_profiles
    seen_homes: list[Path] = []

    def fake_context():
        home = get_oria_core_home()
        seen_homes.append(home)
        return {"home": home}

    def fake_inventory(ctx, **_kwargs):
        return {
            "providers": [
                {
                    "slug": "qa-custom" if ctx["home"] == qa_home else "launch-only",
                    "name": "Test provider",
                    "models": ["qa/model"],
                }
            ],
            "model": "qa/model",
            "provider": "qa-custom",
        }

    monkeypatch.setattr(server, "_model_picker_context", lambda _agent: fake_context())
    monkeypatch.setattr(
        "oria_core_cli.inventory.build_model_options_payload", fake_inventory
    )

    response = server.handle_request(
        request("model.options", {"profile": "qa", "include_unconfigured": False})
    )

    assert response["result"]["profile"] == "qa"
    assert [row["slug"] for row in response["result"]["providers"]] == ["qa-custom"]
    assert "launch-only" not in response["result"]
    assert seen_homes == [qa_home]
    assert get_oria_core_home() == launch_home


def test_model_options_forwards_inventory_flags_unchanged(model_profiles, monkeypatch):
    _, qa_home = model_profiles
    seen: dict[str, object] = {}

    monkeypatch.setattr(server, "_model_picker_context", lambda _agent: object())

    def fake_inventory(ctx, **kwargs):
        seen["ctx"] = ctx
        seen["kwargs"] = kwargs
        seen["home"] = get_oria_core_home()
        return {"providers": [], "model": "", "provider": ""}

    monkeypatch.setattr(
        "oria_core_cli.inventory.build_model_options_payload", fake_inventory
    )

    response = server.handle_request(
        request(
            "model.options",
            {
                "profile": "qa",
                "include_unconfigured": False,
                "refresh": True,
                "explicit_only": True,
            },
        )
    )

    assert response["result"]["profile"] == "qa"
    assert seen["home"] == qa_home
    assert seen["kwargs"] == {
        "include_unconfigured": False,
        "refresh": True,
        "explicit_only": True,
    }


def test_model_advanced_reads_official_desktop_model_settings_from_named_profile(model_profiles):
    launch_home, qa_home = model_profiles
    (launch_home / "config.yaml").write_text(
        yaml.safe_dump(
            {
                "model": {"provider": "launch-only", "default": "launch/model"},
                "auxiliary": {
                    "compression": {"provider": "launch-only", "model": "launch/aux"}
                },
                "moa": {},
            }
        )
    )
    (qa_home / "config.yaml").write_text(
        yaml.safe_dump(
            {
                "model": {"provider": "anthropic", "default": "claude-sonnet-4-5"},
                "auxiliary": {
                    "vision": {"provider": "auto", "model": "", "base_url": ""},
                    "compression": {
                        "provider": "openrouter",
                        "model": "anthropic/claude-opus-4.7",
                        "base_url": "https://openrouter.ai/api/v1",
                    },
                },
                "moa": {
                    "default_preset": "default",
                    "active_preset": "review",
                    "presets": {
                        "default": {
                            "enabled": True,
                            "aggregator": {
                                "provider": "anthropic",
                                "model": "claude-sonnet-4-5",
                            },
                            "reference_models": [
                                {"provider": "openrouter", "model": "google/gemini-3-pro"}
                            ],
                        },
                        "review": {
                            "enabled": False,
                            "aggregator": {
                                "provider": "openrouter",
                                "model": "openai/gpt-5.1",
                            },
                            "reference_models": [],
                        },
                    },
                },
            }
        )
    )

    response = server.handle_request(request("model.advanced", {"profile": "qa"}))

    result = response["result"]
    assert result["profile"] == "qa"
    assert result["auxiliary"]["main"] == {
        "provider": "anthropic",
        "model": "claude-sonnet-4-5",
    }
    assert {
        "task": "compression",
        "provider": "openrouter",
        "model": "anthropic/claude-opus-4.7",
        "base_url": "https://openrouter.ai/api/v1",
    } in result["auxiliary"]["tasks"]
    assert result["moa"]["default_preset"] == "default"
    assert result["moa"]["active_preset"] == "review"
    assert "launch-only" not in json.dumps(result)


def test_model_options_returns_structured_error_for_unavailable_profile(monkeypatch):
    monkeypatch.setattr("oria_core_cli.profiles.profile_exists", lambda _profile: False)

    response = server.handle_request(request("model.options", {"profile": "gone"}))

    assert response["error"] == {
        "code": 4006,
        "message": "Profile 'gone' does not exist",
    }


def test_model_operations_fail_closed_when_named_profile_home_is_unavailable(
    monkeypatch,
):
    monkeypatch.setattr(server, "_profile_home", lambda _profile: None)
    monkeypatch.setattr("oria_core_cli.profiles.profile_exists", lambda _profile: False)
    monkeypatch.setattr(
        "oria_core_cli.inventory.build_model_options_payload",
        lambda *_args, **_kwargs: (_ for _ in ()).throw(
            AssertionError("named profile must not read launch inventory")
        ),
    )

    options = server.handle_request(request("model.options", {"profile": "qa"}))
    selection = server.handle_request(
        request(
            "model.set",
            {
                "profile": "qa",
                "scope": "profile",
                "provider": "qa-custom",
                "model": "qa/model",
            },
        )
    )

    expected = {"code": 4006, "message": "Profile 'qa' does not exist"}
    assert options["error"] == expected
    assert selection["error"] == expected


def test_model_set_rejects_renderer_supplied_stored_session_id(model_profiles):
    response = server.handle_request(
        request(
            "model.set",
            {
                "profile": "qa",
                "scope": "session",
                "provider": "qa-custom",
                "model": "qa/model",
                "stored_session_id": "durable-session-id",
            },
        )
    )

    assert response["error"]["code"] == 4000
    assert "stored_session_id" in response["error"]["message"]


def test_model_set_persists_canonical_profile_pick(model_profiles, monkeypatch):
    _, qa_home = model_profiles
    calls: list[dict[str, object]] = []

    monkeypatch.setattr(server, "_model_picker_context", lambda _agent: object())
    monkeypatch.setattr(
        "oria_core_cli.inventory.build_model_options_payload",
        lambda _ctx, **_kwargs: {
            "providers": [{"slug": "qa-custom", "models": ["qa/model"]}],
            "model": "",
            "provider": "",
        },
    )

    def fake_switch(sid, session, raw, **kwargs):
        calls.append(
            {
                "sid": sid,
                "session": session,
                "raw": raw,
                "kwargs": kwargs,
                "home": get_oria_core_home(),
            }
        )
        return {"value": "qa/model", "warning": "", "confirm_required": False}

    monkeypatch.setattr(server, "_apply_model_switch", fake_switch)

    response = server.handle_request(
        request(
            "model.set",
            {
                "profile": "qa",
                "scope": "profile",
                "provider": "qa-custom",
                "model": "qa/model",
                "confirm_expensive_model": True,
            },
        )
    )

    assert response["result"] == {
        "provider": "qa-custom",
        "model": "qa/model",
        "scope": "profile",
        "deferred": False,
        "confirmation_required": False,
        "message": "",
    }
    assert calls == [
        {
            "sid": "",
            "session": {"agent": None},
            "raw": "qa/model --provider qa-custom",
            "kwargs": {
                "confirm_expensive_model": True,
                "persist_override": True,
                "pin_session_override": False,
            },
            "home": qa_home,
        }
    ]


def test_model_set_returns_typed_expensive_confirmation(model_profiles, monkeypatch):
    monkeypatch.setattr(server, "_model_picker_context", lambda _agent: object())
    monkeypatch.setattr(
        "oria_core_cli.inventory.build_model_options_payload",
        lambda _ctx, **_kwargs: {
            "providers": [{"slug": "qa-custom", "models": ["qa/model"]}],
            "model": "",
            "provider": "",
        },
    )
    monkeypatch.setattr(
        server,
        "_apply_model_switch",
        lambda *_args, **_kwargs: {
            "value": "qa/model",
            "warning": "This model may be expensive.",
            "confirm_required": True,
            "confirm_message": "This model may be expensive.",
        },
    )

    response = server.handle_request(
        request(
            "model.set",
            {
                "profile": "qa",
                "scope": "profile",
                "provider": "qa-custom",
                "model": "qa/model",
            },
        )
    )

    assert response["result"] == {
        "provider": "qa-custom",
        "model": "qa/model",
        "scope": "profile",
        "deferred": False,
        "confirmation_required": True,
        "message": "This model may be expensive.",
    }


def test_running_model_set_requires_typed_expensive_confirmation_before_deferring(
    model_profiles, monkeypatch
):
    _, qa_home = model_profiles
    calls: list[dict[str, object]] = []
    session = {
        "agent": types.SimpleNamespace(),
        "profile_home": str(qa_home),
        "running": True,
    }
    server._sessions["public-session"] = session
    monkeypatch.setattr(server, "_model_picker_context", lambda _agent: object())
    monkeypatch.setattr(
        "oria_core_cli.inventory.build_model_options_payload",
        lambda _ctx, **_kwargs: {
            "providers": [{"slug": "qa-custom", "models": ["qa/model"]}],
            "model": "",
            "provider": "",
        },
    )

    def fake_switch(sid, current_session, raw, **kwargs):
        calls.append({"sid": sid, "session": current_session, "raw": raw, "kwargs": kwargs})
        assert kwargs["preview_only"] is True
        return {
            "value": "qa/model",
            "warning": "This model may be expensive.",
            "confirm_required": True,
            "confirm_message": "This model may be expensive.",
        }

    monkeypatch.setattr(server, "_apply_model_switch", fake_switch)
    try:
        first = server.handle_request(
            request(
                "model.set",
                {
                    "profile": "qa",
                    "scope": "session",
                    "session_id": "public-session",
                    "provider": "qa-custom",
                    "model": "qa/model",
                },
            )
        )
        assert first["result"] == {
            "provider": "qa-custom",
            "model": "qa/model",
            "scope": "session",
            "deferred": False,
            "confirmation_required": True,
            "message": "This model may be expensive.",
        }
        assert "pending_model_switch" not in session

        second = server.handle_request(
            request(
                "model.set",
                {
                    "profile": "qa",
                    "scope": "session",
                    "session_id": "public-session",
                    "provider": "qa-custom",
                    "model": "qa/model",
                    "confirm_expensive_model": True,
                },
            )
        )
        assert second["result"] == {
            "provider": "qa-custom",
            "model": "qa/model",
            "scope": "session",
            "deferred": True,
            "confirmation_required": False,
            "message": "",
        }
        pending = session["pending_model_switch"]
        assert isinstance(pending["request_ticket"], ModelRuntimeRequestTicket)
        public_pending = {
            key: value for key, value in pending.items() if key != "request_ticket"
        }
        assert public_pending == {
            "raw": "qa/model --provider qa-custom",
            "confirm_expensive_model": True,
            "display_model": "qa/model",
            "display_provider": "qa-custom",
            "generation": 1,
        }
        assert len(calls) == 1
    finally:
        server._sessions.pop("public-session", None)


def test_model_save_key_is_profile_scoped_and_secret_safe(
    model_profiles, monkeypatch, caplog, capsys
):
    launch_home, qa_home = model_profiles
    secret = secrets.token_urlsafe(24)
    env_var = "TEST_PROFILE_MODEL_KEY"
    monkeypatch.setattr(
        "oria_core_cli.auth.PROVIDER_REGISTRY",
        {
            "test-provider": types.SimpleNamespace(
                name="Test Provider",
                auth_type="api_key",
                api_key_env_vars=(env_var,),
            )
        },
    )
    monkeypatch.setattr("oria_core_cli.config.is_managed", lambda: False)
    monkeypatch.setattr(server, "_model_picker_context", lambda _agent: object())
    monkeypatch.setattr(
        "oria_core_cli.inventory.build_models_payload",
        lambda *_args, **_kwargs: {
            "providers": [
                {
                    "slug": "test-provider",
                    "name": "Test Provider",
                    "models": [],
                    "total_models": 0,
                }
            ]
        },
    )
    caplog.set_level(logging.DEBUG)

    response = server.handle_request(
        request(
            "model.save_key",
            {
                "profile": "qa",
                "provider": "test-provider",
                "api_key": secret,
            },
        )
    )

    assert response["result"]["provider"]["slug"] == "test-provider"
    assert (qa_home / ".env").exists()
    assert not (launch_home / ".env").exists()
    assert secret not in json.dumps(response)
    assert secret not in caplog.text
    captured = capsys.readouterr()
    assert secret not in captured.out
    assert secret not in captured.err


def test_named_profile_save_inventory_rebuild_keeps_authoritative_secret_fence(
    model_profiles, monkeypatch
):
    from agent.secret_scope import get_secret, is_secret_scope_authoritative

    _, qa_home = model_profiles
    env_var = "TEST_PROFILE_MODEL_KEY"
    monkeypatch.setenv("LAUNCH_ONLY_MODEL_SECRET", "launch-only-secret")
    monkeypatch.setattr(
        "oria_core_cli.auth.PROVIDER_REGISTRY",
        {
            "test-provider": types.SimpleNamespace(
                name="Test Provider",
                auth_type="api_key",
                api_key_env_vars=(env_var,),
            )
        },
    )
    monkeypatch.setattr("oria_core_cli.config.is_managed", lambda: False)
    monkeypatch.setattr(server, "_model_picker_context", lambda _agent: object())
    observed: list[tuple[bool, str | None]] = []

    def guarded_inventory(*_args, **_kwargs):
        observed.append(
            (
                is_secret_scope_authoritative(),
                get_secret("LAUNCH_ONLY_MODEL_SECRET"),
            )
        )
        return {
            "providers": [
                {
                    "slug": "test-provider",
                    "name": "Test Provider",
                    "models": [],
                    "total_models": 0,
                }
            ]
        }

    monkeypatch.setattr(
        "oria_core_cli.inventory.build_models_payload", guarded_inventory
    )

    response = server.handle_request(
        request(
            "model.save_key",
            {
                "profile": "qa",
                "provider": "test-provider",
                "api_key": "qa-secret",
            },
        )
    )

    assert "error" not in response, response
    assert observed == [(True, None)]
    assert "qa-secret" in (qa_home / ".env").read_text(encoding="utf-8")


def test_model_disconnect_is_profile_scoped(model_profiles, monkeypatch):
    launch_home, qa_home = model_profiles
    env_var = "TEST_PROFILE_MODEL_KEY"
    (qa_home / ".env").write_text(f"{env_var}=value-to-remove\n", encoding="utf-8")
    monkeypatch.setattr(
        "oria_core_cli.auth.PROVIDER_REGISTRY",
        {
            "test-provider": types.SimpleNamespace(
                name="Test Provider",
                auth_type="api_key",
                api_key_env_vars=(env_var,),
            )
        },
    )
    monkeypatch.setattr("oria_core_cli.auth.clear_provider_auth", lambda _provider: False)

    response = server.handle_request(
        request(
            "model.disconnect",
            {"profile": "qa", "provider": "test-provider"},
        )
    )

    assert response["result"] == {
        "slug": "test-provider",
        "name": "Test Provider",
        "disconnected": True,
    }
    assert env_var not in (qa_home / ".env").read_text(encoding="utf-8")
    assert not (launch_home / ".env").exists()


def test_copilot_disconnect_suppresses_all_ambient_token_sources(
    model_profiles, monkeypatch
):
    _, qa_home = model_profiles
    monkeypatch.setattr(
        "oria_core_cli.auth.PROVIDER_REGISTRY",
        {
            "copilot": types.SimpleNamespace(
                name="GitHub Copilot",
                auth_type="api_key",
                api_key_env_vars=(
                    "COPILOT_GITHUB_TOKEN",
                    "GH_TOKEN",
                    "GITHUB_TOKEN",
                ),
            )
        },
    )
    monkeypatch.setattr("oria_core_cli.auth.clear_provider_auth", lambda _provider: False)
    suppressed: list[tuple[str, str]] = []
    monkeypatch.setattr(
        "oria_core_cli.auth.suppress_credential_source",
        lambda provider, source: suppressed.append((provider, source)),
    )

    response = server.handle_request(
        request(
            "model.disconnect",
            {"profile": "qa", "provider": "copilot"},
        )
    )

    assert response["result"] == {
        "slug": "copilot",
        "name": "GitHub Copilot",
        "disconnected": True,
    }
    assert suppressed == [
        ("copilot", "env:COPILOT_GITHUB_TOKEN"),
        ("copilot", "env:GH_TOKEN"),
        ("copilot", "env:GITHUB_TOKEN"),
        ("copilot", "gh_cli"),
    ]


def test_named_profile_disconnect_owners_keep_authoritative_secret_fence(
    model_profiles, monkeypatch
):
    from agent.secret_scope import get_secret, is_secret_scope_authoritative
    from oria_core_cli import auth, credential_lifecycle

    _, qa_home = model_profiles
    env_var = "TEST_PROFILE_MODEL_KEY"
    (qa_home / ".env").write_text(f"{env_var}=qa-secret\n", encoding="utf-8")
    monkeypatch.setenv("LAUNCH_ONLY_MODEL_SECRET", "launch-only-secret")
    monkeypatch.setattr(
        "oria_core_cli.auth.PROVIDER_REGISTRY",
        {
            "test-provider": types.SimpleNamespace(
                name="Test Provider",
                auth_type="api_key",
                api_key_env_vars=(env_var,),
            )
        },
    )
    observations: list[tuple[str, bool, str | None]] = []
    real_remove = credential_lifecycle.remove_provider_env_credential
    real_clear = auth.clear_provider_auth

    def guarded_remove(*args, **kwargs):
        observations.append(
            (
                "remove",
                is_secret_scope_authoritative(),
                get_secret("LAUNCH_ONLY_MODEL_SECRET"),
            )
        )
        return real_remove(*args, **kwargs)

    def guarded_clear(*args, **kwargs):
        observations.append(
            (
                "clear",
                is_secret_scope_authoritative(),
                get_secret("LAUNCH_ONLY_MODEL_SECRET"),
            )
        )
        return real_clear(*args, **kwargs)

    monkeypatch.setattr(
        credential_lifecycle, "remove_provider_env_credential", guarded_remove
    )
    monkeypatch.setattr(auth, "clear_provider_auth", guarded_clear)

    response = server.handle_request(
        request(
            "model.disconnect",
            {"profile": "qa", "provider": "test-provider"},
        )
    )

    assert "error" not in response, response
    assert observations == [
        ("remove", True, None),
        ("clear", True, None),
    ]
    assert os.environ["LAUNCH_ONLY_MODEL_SECRET"] == "launch-only-secret"


@pytest.mark.parametrize(
    "method,params",
    [
        ("model.auth.start", {"profile": "qa", "provider": "anthropic"}),
        (
            "model.auth.status",
            {"profile": "qa", "provider": "anthropic", "attempt_id": "attempt"},
        ),
        (
            "model.auth.complete",
            {
                "profile": "qa",
                "provider": "anthropic",
                "attempt_id": "attempt",
                "authorization_code": "code",
            },
        ),
        (
            "model.auth.cancel",
            {"profile": "qa", "provider": "anthropic", "attempt_id": "attempt"},
        ),
    ],
)
def test_model_auth_methods_are_registered(method, params):
    response = server.handle_request(request(method, params))

    assert response.get("error", {}).get("code") != -32601


def test_named_profile_key_write_cannot_clobber_or_leak_into_launch_work(
    tmp_path, monkeypatch
):
    """Profile credential env mutation must be one serialized transaction."""
    from oria_core_cli import model_management_api as api
    from oria_core_constants import get_oria_core_home

    launch_home = tmp_path / "launch"
    named_home = tmp_path / "named"
    launch_home.mkdir()
    named_home.mkdir()
    monkeypatch.setenv("ORIA_CORE_HOME", str(launch_home))
    env_var = "TEST_CONCURRENT_PROFILE_KEY"
    monkeypatch.setenv(env_var, "launch-before")
    monkeypatch.setattr(
        "oria_core_cli.auth.PROVIDER_REGISTRY",
        {
            "test-provider": types.SimpleNamespace(
                name="Test Provider",
                auth_type="api_key",
                api_key_env_vars=(env_var,),
            )
        },
    )
    monkeypatch.setattr("oria_core_cli.config.is_managed", lambda: False)

    named_in_inventory = threading.Event()
    launch_started = threading.Event()
    launch_finished = threading.Event()
    launch_observed = []

    def fake_save(_env_var, value, *, update_process_env=True):
        if get_oria_core_home().resolve() == launch_home.resolve():
            launch_observed.append(os.environ.get(env_var))
        if update_process_env:
            os.environ[env_var] = value

    def fake_build(_context, **_kwargs):
        if get_oria_core_home().resolve() == named_home.resolve():
            named_in_inventory.set()
            # Without serialization the launch call finishes inside this
            # window, then the named call restores stale launch state.
            launch_finished.wait(timeout=0.25)
        return {"providers": [{"slug": "test-provider", "name": "Test Provider"}]}

    monkeypatch.setattr(
        "oria_core_cli.credential_lifecycle.save_provider_env_credential", fake_save
    )
    monkeypatch.setattr("oria_core_cli.inventory.build_models_payload", fake_build)

    errors = []

    def named_write():
        try:
            api.save_provider_key(
                profile_home=named_home,
                provider="test-provider",
                api_key="named-value",
                picker_context=object(),
            )
        except Exception as exc:  # pragma: no cover - diagnostic capture
            errors.append(exc)

    def launch_write():
        launch_started.set()
        try:
            api.save_provider_key(
                profile_home=launch_home,
                provider="test-provider",
                api_key="launch-after",
                picker_context=object(),
            )
        except Exception as exc:  # pragma: no cover - diagnostic capture
            errors.append(exc)
        finally:
            launch_finished.set()

    named_thread = threading.Thread(target=named_write)
    launch_thread = threading.Thread(target=launch_write)
    named_thread.start()
    assert named_in_inventory.wait(timeout=2)
    launch_thread.start()
    assert launch_started.wait(timeout=2)
    named_thread.join(timeout=2)
    launch_thread.join(timeout=2)

    assert not named_thread.is_alive()
    assert not launch_thread.is_alive()
    assert errors == []
    assert launch_observed == ["launch-before"]
    assert os.environ[env_var] == "launch-after"


def test_named_profile_key_write_never_changes_unrelated_launch_environment(
    tmp_path, monkeypatch
):
    """Unrelated launch readers do not participate in the adapter lock."""
    from agent.secret_scope import get_secret
    from oria_core_cli import model_management_api as api
    from oria_core_constants import get_oria_core_home

    launch_home = tmp_path / "launch"
    named_home = tmp_path / "named"
    launch_home.mkdir()
    named_home.mkdir()
    monkeypatch.setenv("ORIA_CORE_HOME", str(launch_home))
    env_var = "TEST_UNRELATED_PROFILE_KEY"
    launch_value = secrets.token_urlsafe(18)
    named_value = secrets.token_urlsafe(18)
    monkeypatch.setenv(env_var, launch_value)
    monkeypatch.setattr(
        "oria_core_cli.auth.PROVIDER_REGISTRY",
        {
            "test-provider": types.SimpleNamespace(
                name="Test Provider",
                auth_type="api_key",
                api_key_env_vars=(env_var,),
            )
        },
    )
    monkeypatch.setattr("oria_core_cli.config.is_managed", lambda: False)

    named_inventory_entered = threading.Event()
    release_named_inventory = threading.Event()
    named_inventory_saw_own_credential = []

    def fake_save(key, value, *, update_process_env=True):
        (get_oria_core_home() / ".env").write_text(f"{key}={value}\n")
        if update_process_env:
            os.environ[key] = value

    def fake_build(_context, **_kwargs):
        if get_oria_core_home().resolve() == named_home.resolve():
            named_inventory_saw_own_credential.append(get_secret(env_var) == named_value)
            named_inventory_entered.set()
            assert release_named_inventory.wait(timeout=2)
        return {"providers": [{"slug": "test-provider", "name": "Test Provider"}]}

    monkeypatch.setattr(
        "oria_core_cli.credential_lifecycle.save_provider_env_credential", fake_save
    )
    monkeypatch.setattr("oria_core_cli.inventory.build_models_payload", fake_build)

    errors = []

    def named_write():
        try:
            api.save_provider_key(
                profile_home=named_home,
                provider="test-provider",
                api_key=named_value,
                picker_context=object(),
            )
        except Exception as exc:  # pragma: no cover - diagnostic capture
            errors.append(exc)

    worker = threading.Thread(target=named_write)
    worker.start()
    assert named_inventory_entered.wait(timeout=2)

    # This deliberately bypasses model_management_api and its lock, matching
    # unrelated launch inventory/credential readers in the Gateway process.
    unrelated_launch_observed_own_credential = os.environ.get(env_var) == launch_value
    release_named_inventory.set()
    worker.join(timeout=2)

    assert not worker.is_alive()
    assert errors == []
    assert named_inventory_saw_own_credential == [True]
    assert unrelated_launch_observed_own_credential is True
    assert os.environ.get(env_var) == launch_value


def _custom_provider_params(**overrides):
    params = {
        "profile": "qa",
        "name": "QA Proxy",
        "base_url": "https://models.qa.example/v1",
        "api_mode": "chat_completions",
        "default_model": "qa/model-a",
        "models": ["qa/model-a", "qa/model-b"],
        "discovery": False,
    }
    params.update(overrides)
    return params


@pytest.mark.parametrize(
    "override",
    [
        {"base_url": "file:///tmp/models"},
        {"base_url": "https://user:password@models.qa.example/v1"},
        {"api_mode": "responses"},
        {"models": ["qa/model-a", ""]},
        {"models": ["qa/model-a", "qa/model-a"]},
        {"slug": "anthropic"},
        {"api_key": "must-not-cross-custom-provider-rpc"},
    ],
)
def test_custom_provider_rejects_unsafe_or_renderer_owned_identity(
    model_profiles, override
):
    response = server.handle_request(
        request("model.custom.upsert", _custom_provider_params(**override))
    )

    assert response["error"]["code"] in {4000, 4006}


def test_custom_provider_test_probes_without_committing(model_profiles, monkeypatch):
    _, qa_home = model_profiles
    seen = []
    monkeypatch.setattr(
        "oria_core_cli.model_management_api._probe_custom_provider",
        lambda provider: seen.append(provider) or {
            "ok": True,
            "reachable": True,
            "models": ["qa/model-a", "qa/model-b"],
        },
    )

    response = server.handle_request(
        request("model.custom.test", _custom_provider_params(discovery=True))
    )

    assert response["result"] == {
        "ok": True,
        "reachable": True,
        "models": ["qa/model-a", "qa/model-b"],
    }
    assert seen[0]["base_url"] == "https://models.qa.example/v1"
    assert not (qa_home / "config.yaml").exists()


def test_custom_provider_test_normalizes_terminal_inference_path(
    model_profiles, monkeypatch
):
    seen = []
    monkeypatch.setattr(
        "oria_core_cli.models.probe_api_models",
        lambda _key, base_url, **_kwargs: seen.append(base_url)
        or {"models": ["qa/model-a"]},
    )

    response = server.handle_request(
        request(
            "model.custom.test",
            _custom_provider_params(
                base_url="https://apihub.agnes-ai.com/v1/chat/completions"
            ),
        )
    )

    assert response["result"]["reachable"] is True
    assert seen == ["https://apihub.agnes-ai.com/v1"]


def test_custom_provider_requires_explicit_nullable_profile_identity(model_profiles):
    params = _custom_provider_params()
    params.pop("profile")

    response = server.handle_request(request("model.custom.upsert", params))

    assert response["error"]["code"] == 4006


def test_configured_provider_test_requires_exact_explicit_profile_and_provider_fields(
    model_profiles, monkeypatch
):
    _, qa_home = model_profiles
    seen = []
    monkeypatch.setattr(
        "oria_core_cli.model_management_api.test_provider_connection",
        lambda *, profile_home, provider: seen.append((profile_home, provider))
        or {
            "provider": provider,
            "ok": True,
            "reachable": True,
            "authenticated": True,
            "message": None,
            "checkedAt": "2026-08-22T04:05:06+00:00",
        },
    )

    response = server.handle_request(
        request("model.provider.test", {"profile": "qa", "provider": "anthropic"})
    )

    assert response["result"]["provider"] == "anthropic"
    assert seen == [(qa_home, "anthropic")]
    for params in (
        {"provider": "anthropic"},
        {"profile": "qa"},
        {"profile": "qa", "provider": "anthropic", "refresh": True},
    ):
        rejected = server.handle_request(request("model.provider.test", params))
        assert rejected["error"]["code"] in {4000, 4001, 4006}


def test_configured_provider_test_rejects_unknown_or_unconfigured_provider(
    model_profiles, monkeypatch
):
    monkeypatch.setattr(
        "oria_core_cli.model_management_api.test_provider_connection",
        lambda **_kwargs: (_ for _ in ()).throw(LookupError("not configured")),
    )

    response = server.handle_request(
        request("model.provider.test", {"profile": "qa", "provider": "missing"})
    )

    assert response["error"] == {"code": 4005, "message": "model provider not found"}


def test_saved_custom_provider_connection_resolves_indirected_secret_and_probes_only_target(
    model_profiles, monkeypatch
):
    from oria_core_cli.model_management_api import test_provider_connection

    _, qa_home = model_profiles
    secret = "qa-provider-secret-never-return"
    (qa_home / "config.yaml").write_text(
        yaml.safe_dump(
            {
                "providers": {
                    "qa-proxy": {
                        "name": "QA Proxy",
                        "api": "https://qa.example/v1",
                        "key_env": "QA_PROXY_KEY",
                        "transport": "anthropic_messages",
                        "models": {"qa/model": {}},
                    },
                    "other-proxy": {
                        "name": "Other Proxy",
                        "api": "https://other.example/v1",
                        "key_env": "OTHER_PROXY_KEY",
                    },
                }
            }
        ),
        encoding="utf-8",
    )
    (qa_home / ".env").write_text(f"QA_PROXY_KEY={secret}\n", encoding="utf-8")
    config_before = (qa_home / "config.yaml").read_bytes()
    env_before = (qa_home / ".env").read_bytes()
    probes = []

    def probe(api_key, base_url, **kwargs):
        probes.append((api_key, base_url, kwargs))
        return {"models": ["qa/model"]}

    monkeypatch.setattr("oria_core_cli.models.probe_api_models", probe)

    result = test_provider_connection(profile_home=qa_home, provider="qa-proxy")

    assert result == {
        "provider": "qa-proxy",
        "ok": True,
        "reachable": True,
        "authenticated": True,
        "message": None,
        "checkedAt": result["checkedAt"],
    }
    assert probes == [
        (
            secret,
            "https://qa.example/v1",
            {"timeout": 5.0, "api_mode": "anthropic_messages", "request_headers": None},
        )
    ]
    assert "other.example" not in json.dumps(probes)
    assert secret not in json.dumps(result)
    assert datetime.fromisoformat(result["checkedAt"]).utcoffset().total_seconds() == 0
    assert (qa_home / "config.yaml").read_bytes() == config_before
    assert (qa_home / ".env").read_bytes() == env_before


def test_saved_custom_provider_connection_accepts_actual_legacy_catalog_slug(
    model_profiles, monkeypatch
):
    from oria_core_cli.inventory import build_model_options_payload, load_picker_context
    from oria_core_cli.provider_auth_lifecycle import _profile_scope

    _, qa_home = model_profiles
    secret = "legacy-provider-secret-never-return"
    (qa_home / "config.yaml").write_text(
        yaml.safe_dump(
            {
                "custom_providers": [
                    {
                        "provider_key": "qa-proxy",
                        "name": "QA Proxy",
                        "base_url": "https://legacy-qa.example/v1",
                        "key_env": "QA_PROXY_KEY",
                        "api_mode": "anthropic_messages",
                        "models": ["qa/model"],
                        "discover_models": False,
                    }
                ]
            }
        ),
        encoding="utf-8",
    )
    (qa_home / ".env").write_text(f"QA_PROXY_KEY={secret}\n", encoding="utf-8")
    monkeypatch.setattr(
        "oria_core_cli.inventory._apply_pricing", lambda _rows, **_kwargs: None
    )
    monkeypatch.setattr("oria_core_cli.inventory._apply_capabilities", lambda _rows, **_kwargs: None)
    monkeypatch.setattr("oria_core_cli.inventory._apply_featured", lambda _rows, **_kwargs: None)
    probes = []
    monkeypatch.setattr(
        "oria_core_cli.models.probe_api_models",
        lambda api_key, base_url, **kwargs: probes.append((api_key, base_url, kwargs))
        or {"models": ["qa/model"]},
    )

    with _profile_scope(qa_home):
        catalog = build_model_options_payload(load_picker_context())
    row = next(item for item in catalog["providers"] if item["name"] == "QA Proxy")

    response = server.handle_request(
        request(
            "model.provider.test",
            {"profile": "qa", "provider": row["slug"]},
        )
    )
    result = response["result"]

    assert row["slug"] == "custom:qa-proxy"
    assert result["provider"] == row["slug"]
    assert result["ok"] is True
    assert probes == [
        (
            secret,
            "https://legacy-qa.example/v1",
            {
                "timeout": 5.0,
                "api_mode": "anthropic_messages",
                "request_headers": None,
            },
        )
    ]
    assert secret not in json.dumps(result)


def test_saved_provider_connection_uses_expanded_profile_config(
    model_profiles, monkeypatch
):
    from oria_core_cli.config import load_config_readonly
    from oria_core_cli.model_management_api import test_provider_connection
    from oria_core_constants import (
        reset_oria_core_home_override,
        set_oria_core_home_override,
    )

    _, qa_home = model_profiles
    process_endpoint = "https://launch-profile.example/v1"
    profile_endpoint = "https://target-qa.example/v1"
    profile_secret = "expanded-provider-secret"
    monkeypatch.setenv("QA_PROVIDER_BASE_URL", process_endpoint)
    (qa_home / ".env").write_text(
        f"QA_PROVIDER_BASE_URL={profile_endpoint}\n"
        f"QA_PROVIDER_KEY={profile_secret}\n",
        encoding="utf-8",
    )
    (qa_home / "config.yaml").write_text(
        yaml.safe_dump(
            {
                "providers": {
                    "qa-proxy": {
                        "api": "${QA_PROVIDER_BASE_URL}",
                        "key_env": "QA_PROVIDER_KEY",
                        "transport": "chat_completions",
                    }
                }
            }
        ),
        encoding="utf-8",
    )
    probes = []
    monkeypatch.setattr(
        "oria_core_cli.models.probe_api_models",
        lambda api_key, base_url, **kwargs: probes.append((api_key, base_url, kwargs))
        or {"models": ["qa/model"]},
    )

    # Prime this Profile path's config cache without a Profile secret scope.
    # The provider test must invalidate that process-expanded snapshot when it
    # enters the target Profile's authoritative scope.
    home_token = set_oria_core_home_override(qa_home)
    try:
        warmed = load_config_readonly()
    finally:
        reset_oria_core_home_override(home_token)
    assert warmed["providers"]["qa-proxy"]["api"] == process_endpoint

    result = test_provider_connection(profile_home=qa_home, provider="qa-proxy")

    assert result["ok"] is True
    assert probes[0][:2] == (profile_secret, profile_endpoint)
    assert all(base_url != process_endpoint for _, base_url, _ in probes)
    assert process_endpoint not in json.dumps(probes)


def test_saved_provider_connection_reexpands_lkg_in_target_profile_scope(
    model_profiles, monkeypatch
):
    from oria_core_cli.config import load_config_readonly
    from oria_core_cli.model_management_api import test_provider_connection
    from oria_core_constants import (
        reset_oria_core_home_override,
        set_oria_core_home_override,
    )

    _, qa_home = model_profiles
    process_endpoint = "https://launch-lkg.example/v1"
    profile_endpoint = "https://target-lkg.example/v1"
    profile_secret = "target-lkg-provider-secret"
    monkeypatch.setenv("QA_LKG_BASE_URL", process_endpoint)
    (qa_home / ".env").write_text(
        f"QA_LKG_BASE_URL={profile_endpoint}\n"
        f"QA_LKG_KEY={profile_secret}\n",
        encoding="utf-8",
    )
    config_path = qa_home / "config.yaml"
    config_path.write_text(
        yaml.safe_dump(
            {
                "providers": {
                    "qa-lkg": {
                        "api": "${QA_LKG_BASE_URL}",
                        "key_env": "QA_LKG_KEY",
                        "transport": "chat_completions",
                    }
                }
            }
        ),
        encoding="utf-8",
    )

    home_token = set_oria_core_home_override(qa_home)
    try:
        warmed = load_config_readonly()
    finally:
        reset_oria_core_home_override(home_token)
    assert warmed["providers"]["qa-lkg"]["api"] == process_endpoint

    config_path.write_text("providers: [broken\n", encoding="utf-8")
    corrupt_config_before = config_path.read_bytes()
    probes = []
    monkeypatch.setattr(
        "oria_core_cli.models.probe_api_models",
        lambda api_key, base_url, **kwargs: probes.append((api_key, base_url, kwargs))
        or {"models": ["qa/model"]},
    )

    result = test_provider_connection(profile_home=qa_home, provider="qa-lkg")

    assert result["ok"] is True
    assert probes[0][:2] == (profile_secret, profile_endpoint)
    assert all(base_url != process_endpoint for _, base_url, _ in probes)
    assert process_endpoint not in json.dumps(probes)
    assert profile_secret not in json.dumps(result)
    assert config_path.read_bytes() == corrupt_config_before


@pytest.mark.parametrize(
    "base_url",
    [
        "file:///tmp/provider-catalog",
        "https://user:password@qa.example/v1",
        "https://qa.example:not-a-port/v1",
        "https://${UNRESOLVED_PROVIDER_HOST}/v1",
    ],
)
def test_saved_provider_connection_rejects_unsafe_endpoint_before_credentials(
    model_profiles, monkeypatch, base_url
):
    from oria_core_cli.model_management_api import test_provider_connection

    _, qa_home = model_profiles
    (qa_home / "config.yaml").write_text(
        yaml.safe_dump(
            {
                "providers": {
                    "qa-proxy": {
                        "api": base_url,
                        "key_env": "QA_PROVIDER_KEY",
                        "transport": "chat_completions",
                    }
                }
            }
        ),
        encoding="utf-8",
    )
    credential_reads = []
    probes = []
    monkeypatch.setattr(
        "oria_core_cli.config.get_env_value_prefer_dotenv",
        lambda key: credential_reads.append(key) or "must-not-be-attached",
    )
    monkeypatch.setattr(
        "oria_core_cli.models.probe_api_models",
        lambda *_args, **_kwargs: probes.append(True) or {"models": ["unexpected"]},
    )

    result = test_provider_connection(profile_home=qa_home, provider="qa-proxy")

    assert result["ok"] is False
    assert result["reachable"] is False
    assert result["authenticated"] is False
    assert result["message"] == "Provider endpoint is not configured"
    assert credential_reads == []
    assert probes == []


@pytest.mark.parametrize("provider", ["nous", "minimax-oauth"])
@pytest.mark.parametrize("oauth_state", ["valid", "expiring", "failed"])
def test_nous_and_minimax_oauth_provider_test_uses_readonly_auth_snapshot(
    model_profiles, monkeypatch, provider, oauth_state
):
    from oria_core_cli.model_management_api import test_provider_connection

    _, qa_home = model_profiles
    now = datetime.now(timezone.utc)
    expiry = now + timedelta(hours=1)
    if oauth_state == "expiring":
        expiry = now + timedelta(seconds=1)
    if provider == "nous":
        state = {
            "agent_key": "nous-agent-key" if oauth_state != "failed" else None,
            "agent_key_expires_at": expiry.isoformat(),
            "inference_base_url": "https://inference-api.nousresearch.com/v1",
        }
        resolver_name = "resolve_nous_runtime_credentials"
    else:
        state = {
            "access_token": "minimax-access-token" if oauth_state != "failed" else None,
            "expires_at": expiry.isoformat(),
            "inference_base_url": "https://api.minimax.io/anthropic",
        }
        resolver_name = "resolve_minimax_oauth_runtime_credentials"
    if oauth_state == "failed":
        state["last_auth_error"] = {"code": "refresh_failed"}

    (qa_home / "config.yaml").write_text(
        yaml.safe_dump({"model": {"provider": provider, "default": "model-1"}}),
        encoding="utf-8",
    )
    auth_path = qa_home / "auth.json"
    auth_path.write_text(
        json.dumps({"version": 1, "providers": {provider: state}}, indent=2) + "\n",
        encoding="utf-8",
    )
    config_before = (qa_home / "config.yaml").read_bytes()
    auth_before = auth_path.read_bytes()
    resolver_calls = []

    def mutation_capable_resolver_must_not_run(*_args, **_kwargs):
        resolver_calls.append(True)
        auth_path.write_text("mutation-capable resolver ran\n", encoding="utf-8")
        raise AssertionError("provider tests must not refresh OAuth state")

    monkeypatch.setattr(
        f"oria_core_cli.auth.{resolver_name}", mutation_capable_resolver_must_not_run
    )
    probes = []
    monkeypatch.setattr(
        "oria_core_cli.models.probe_api_models",
        lambda api_key, base_url, **kwargs: probes.append((api_key, base_url, kwargs))
        or {"models": ["model-1"]},
    )

    result = test_provider_connection(profile_home=qa_home, provider=provider)

    if oauth_state == "valid":
        assert result["ok"] is True
        assert result["authenticated"] is True
        assert result["reachable"] is True
        assert len(probes) == 1
    else:
        assert result["ok"] is False
        assert result["authenticated"] is False
        assert result["reachable"] is True
        assert result["message"] == "Provider credentials are not configured"
        assert len(probes) == 1
    assert resolver_calls == []
    assert auth_path.read_bytes() == auth_before
    assert (qa_home / "config.yaml").read_bytes() == config_before
    assert "agent-key" not in json.dumps(result)
    assert "access-token" not in json.dumps(result)


def test_configured_api_key_provider_probes_endpoint_when_unauthenticated(
    model_profiles, monkeypatch
):
    from oria_core_cli.model_management_api import test_provider_connection

    _, qa_home = model_profiles
    (qa_home / "config.yaml").write_text(
        yaml.safe_dump(
            {"model": {"provider": "anthropic", "default": "claude-sonnet"}}
        ),
        encoding="utf-8",
    )
    monkeypatch.setattr(
        "oria_core_cli.auth.resolve_api_key_provider_credentials",
        lambda _provider: {"provider": "anthropic", "api_key": "", "base_url": "https://api.anthropic.com"},
    )
    probes = []
    monkeypatch.setattr(
        "oria_core_cli.models.probe_api_models",
        lambda *_args, **_kwargs: probes.append(True) or {"models": ["unexpected"]},
    )

    result = test_provider_connection(profile_home=qa_home, provider="anthropic")

    assert result["provider"] == "anthropic"
    assert result["ok"] is False
    assert result["reachable"] is True
    assert result["authenticated"] is False
    assert result["message"] == "Provider credentials are not configured"
    assert probes == [True]


def test_keyless_provider_connection_is_authenticated_without_saved_key(
    model_profiles, monkeypatch
):
    from oria_core_cli.model_management_api import test_provider_connection

    _, qa_home = model_profiles
    from oria_core_cli import auth, providers
    monkeypatch.setattr(auth, "PROVIDER_REGISTRY", {"fixture-keyless": types.SimpleNamespace(
        id="fixture-keyless", name="Fixture Keyless", auth_type="api_key", api_key_env_vars=(), base_url_env_var="",
        inference_base_url="https://opencode.example/v1")})
    monkeypatch.setitem(providers.ORIA_CORE_OVERLAYS, "fixture-keyless", types.SimpleNamespace(keyless=True))
    original_get = providers.get_provider
    monkeypatch.setattr(providers, "get_provider", lambda name, **kwargs:
        types.SimpleNamespace(transport="chat_completions", auth_type="api_key", base_url="https://opencode.example/v1")
        if name == "fixture-keyless" else original_get(name, **kwargs))
    (qa_home / "config.yaml").write_text(
        yaml.safe_dump({"model": {"provider": "custom", "default": "custom-model"}}),
        encoding="utf-8",
    )
    resolver_calls = []

    def resolve_credentials(provider):
        resolver_calls.append(provider)
        return {
            "provider": provider,
            "api_key": "",
            "base_url": "https://opencode.example/v1",
            "source": "test",
        }

    monkeypatch.setattr(
        "oria_core_cli.auth.resolve_api_key_provider_credentials",
        resolve_credentials,
    )
    probes = []
    monkeypatch.setattr(
        "oria_core_cli.models.probe_api_models",
        lambda api_key, base_url, **kwargs: probes.append((api_key, base_url, kwargs))
        or {"models": ["free-model"]},
    )

    result = test_provider_connection(
        profile_home=qa_home,
        provider="fixture-keyless",
    )

    assert result["provider"] == "fixture-keyless"
    assert result["ok"] is True
    assert result["reachable"] is True
    assert result["authenticated"] is True
    assert result["message"] is None
    assert resolver_calls == ["fixture-keyless"]
    assert probes == [
        (
            None,
            "https://opencode.example/v1",
            {
                "timeout": 5.0,
                "api_mode": "chat_completions",
                "request_headers": None,
            },
        )
    ]


@pytest.mark.parametrize(
    ("provider", "resolver"),
    [
        ("anthropic", "resolve_api_key_provider_credentials"),
        ("qwen-oauth", "resolve_qwen_runtime_credentials"),
    ],
)
def test_builtin_api_key_and_oauth_provider_connection_uses_existing_credential_resolver(
    model_profiles, monkeypatch, provider, resolver
):
    from oria_core_cli.model_management_api import test_provider_connection

    _, qa_home = model_profiles
    secret = f"{provider}-secret-never-return"
    (qa_home / "config.yaml").write_text(
        yaml.safe_dump({"model": {"provider": provider, "default": "model-1"}}),
        encoding="utf-8",
    )
    monkeypatch.setattr(
        f"oria_core_cli.auth.{resolver}",
        lambda *_args, **_kwargs: {
            "provider": provider,
            "api_key": secret,
            "base_url": "https://provider.example/v1",
            "source": "test",
        },
    )
    probes = []
    monkeypatch.setattr(
        "oria_core_cli.models.probe_api_models",
        lambda api_key, base_url, **kwargs: probes.append(
            (api_key, base_url, kwargs["api_mode"])
        )
        or {"models": ["model-1"]},
    )

    result = test_provider_connection(profile_home=qa_home, provider=provider)

    assert result["ok"] is True
    assert result["authenticated"] is True
    assert result["reachable"] is True
    assert probes[0][:2] == (secret, "https://provider.example/v1")
    assert secret not in json.dumps(result)


def test_builtin_provider_connection_probes_the_profile_saved_endpoint_and_api_mode(
    model_profiles, monkeypatch
):
    from oria_core_cli.model_management_api import test_provider_connection

    _, qa_home = model_profiles
    (qa_home / "config.yaml").write_text(
        yaml.safe_dump(
            {
                "model": {
                    "provider": "anthropic",
                    "default": "claude-sonnet",
                    "base_url": "https://profile-anthropic.example/v1",
                    "api_mode": "anthropic_messages",
                }
            }
        ),
        encoding="utf-8",
    )
    monkeypatch.setattr(
        "oria_core_cli.auth.resolve_api_key_provider_credentials",
        lambda _provider: {
            "provider": "anthropic",
            "api_key": "profile-secret",
            "base_url": "https://registry-anthropic.example/v1",
        },
    )
    probes = []
    monkeypatch.setattr(
        "oria_core_cli.models.probe_api_models",
        lambda api_key, base_url, **kwargs: probes.append(
            (api_key, base_url, kwargs["api_mode"])
        )
        or {"models": ["claude-sonnet"]},
    )

    result = test_provider_connection(profile_home=qa_home, provider="anthropic")

    assert result["ok"] is True
    assert probes == [
        ("profile-secret", "https://profile-anthropic.example/v1", "anthropic_messages")
    ]


def test_named_profile_builtin_key_never_uses_process_endpoint_override(
    model_profiles, monkeypatch
):
    from oria_core_cli.model_management_api import test_provider_connection

    _, qa_home = model_profiles
    process_endpoint = "https://launch-anthropic.example/v1"
    profile_secret = "named-profile-anthropic-secret"
    monkeypatch.setenv("ANTHROPIC_BASE_URL", process_endpoint)
    (qa_home / ".env").write_text(
        f"ANTHROPIC_API_KEY={profile_secret}\n",
        encoding="utf-8",
    )
    config_path = qa_home / "config.yaml"
    config_path.write_text(
        yaml.safe_dump(
            {"model": {"provider": "anthropic", "default": "claude-sonnet"}}
        ),
        encoding="utf-8",
    )
    auth_path = qa_home / "auth.json"
    auth_path.write_text(
        json.dumps({"version": 1, "providers": {}}, indent=2) + "\n",
        encoding="utf-8",
    )
    config_before = config_path.read_bytes()
    auth_before = auth_path.read_bytes()
    probes = []
    monkeypatch.setattr(
        "oria_core_cli.models.probe_api_models",
        lambda api_key, base_url, **kwargs: probes.append((api_key, base_url, kwargs))
        or {"models": ["claude-sonnet"]},
    )

    result = test_provider_connection(profile_home=qa_home, provider="anthropic")

    assert result["ok"] is True
    assert probes[0][:2] == (profile_secret, "https://api.anthropic.com")
    assert all(base_url != process_endpoint for _, base_url, _ in probes)
    assert process_endpoint not in json.dumps(probes)
    assert profile_secret not in json.dumps(result)
    assert config_path.read_bytes() == config_before
    assert auth_path.read_bytes() == auth_before


def test_named_profile_zai_key_uses_key_derived_endpoint_after_rejecting_process_override(
    model_profiles, monkeypatch
):
    from oria_core_cli import auth
    from oria_core_cli.model_management_api import test_provider_connection

    _, qa_home = model_profiles
    process_endpoint = "https://launch-zai.example/v4"
    selected_key_endpoint = "https://detected-for-selected-key.example/v4"
    profile_secret = "named-profile-zai-secret"
    monkeypatch.setenv("GLM_BASE_URL", process_endpoint)
    (qa_home / ".env").write_text(
        f"GLM_API_KEY={profile_secret}\n",
        encoding="utf-8",
    )
    config_path = qa_home / "config.yaml"
    config_path.write_text(
        yaml.safe_dump({"model": {"provider": "zai", "default": "glm-5"}}),
        encoding="utf-8",
    )
    auth_path = qa_home / "auth.json"
    auth_path.write_text(
        json.dumps(
            {
                "version": 1,
                "providers": {
                    "zai": {
                        "detected_endpoint": {
                            "base_url": selected_key_endpoint,
                            "endpoint_id": "selected-key",
                            "model": "glm-5",
                            "label": "Selected key endpoint",
                            "key_hash": hashlib.sha256(
                                profile_secret.encode()
                            ).hexdigest()[:16],
                        }
                    }
                },
            },
            indent=2,
        )
        + "\n",
        encoding="utf-8",
    )
    config_before = config_path.read_bytes()
    auth_before = auth_path.read_bytes()
    resolver_calls = []
    resolve_zai_base_url = auth._resolve_zai_base_url

    def _resolve_zai_base_url(
        api_key, default_url, env_override, *, persist_detected_endpoint=True
    ):
        resolver_calls.append(
            (api_key, default_url, env_override, persist_detected_endpoint)
        )
        return resolve_zai_base_url(
            api_key,
            default_url,
            env_override,
            persist_detected_endpoint=persist_detected_endpoint,
        )

    monkeypatch.setattr(
        "oria_core_cli.auth._resolve_zai_base_url",
        _resolve_zai_base_url,
    )
    monkeypatch.setattr(
        "oria_core_cli.auth.detect_zai_endpoint",
        lambda *_args, **_kwargs: pytest.fail("cached selected-key endpoint ignored"),
    )
    probes = []
    monkeypatch.setattr(
        "oria_core_cli.models.probe_api_models",
        lambda api_key, base_url, **kwargs: probes.append((api_key, base_url, kwargs))
        or {"models": ["glm-5"]},
    )

    result = test_provider_connection(profile_home=qa_home, provider="zai")

    assert result["ok"] is True
    assert resolver_calls == [
        (profile_secret, "https://api.z.ai/api/paas/v4", process_endpoint, False),
        (profile_secret, "https://api.z.ai/api/paas/v4", "", False),
    ]
    assert probes[0][:2] == (profile_secret, selected_key_endpoint)
    assert all(base_url != process_endpoint for _, base_url, _ in probes)
    assert process_endpoint not in json.dumps(probes)
    assert profile_secret not in json.dumps(result)
    assert config_path.read_bytes() == config_before
    assert auth_path.read_bytes() == auth_before


def test_named_profile_uncached_zai_detection_is_read_only(
    model_profiles, monkeypatch
):
    from oria_core_cli.model_management_api import test_provider_connection

    _, qa_home = model_profiles
    process_endpoint = "https://launch-uncached-zai.example/v4"
    selected_key_endpoint = "https://detected-uncached-selected-key.example/v4"
    profile_secret = "named-profile-uncached-zai-secret"
    monkeypatch.setenv("GLM_BASE_URL", process_endpoint)
    (qa_home / ".env").write_text(
        f"GLM_API_KEY={profile_secret}\n",
        encoding="utf-8",
    )
    config_path = qa_home / "config.yaml"
    config_path.write_text(
        yaml.safe_dump({"model": {"provider": "zai", "default": "glm-5"}}),
        encoding="utf-8",
    )
    auth_path = qa_home / "auth.json"
    auth_path.write_text(
        json.dumps({"version": 1, "providers": {}}, indent=2) + "\n",
        encoding="utf-8",
    )
    config_before = config_path.read_bytes()
    auth_before = auth_path.read_bytes()
    detections = []

    def _detect_zai_endpoint(api_key, *_args, **_kwargs):
        detections.append(api_key)
        return {
            "base_url": selected_key_endpoint,
            "id": "selected-key",
            "model": "glm-5",
            "label": "Selected key endpoint",
        }

    monkeypatch.setattr(
        "oria_core_cli.auth.detect_zai_endpoint",
        _detect_zai_endpoint,
    )
    probes = []
    monkeypatch.setattr(
        "oria_core_cli.models.probe_api_models",
        lambda api_key, base_url, **kwargs: probes.append((api_key, base_url, kwargs))
        or {"models": ["glm-5"]},
    )

    result = test_provider_connection(profile_home=qa_home, provider="zai")

    assert result["ok"] is True
    assert detections == [profile_secret]
    assert probes[0][:2] == (profile_secret, selected_key_endpoint)
    assert all(base_url != process_endpoint for _, base_url, _ in probes)
    assert process_endpoint not in json.dumps(probes)
    assert profile_secret not in json.dumps(result)
    assert config_path.read_bytes() == config_before
    assert auth_path.read_bytes() == auth_before


def test_explicit_local_no_auth_provider_is_authenticated_only_after_live_probe(
    model_profiles, monkeypatch
):
    from oria_core_cli.model_management_api import test_provider_connection

    _, qa_home = model_profiles
    (qa_home / "config.yaml").write_text(
        yaml.safe_dump(
            {
                "providers": {
                    "local": {
                        "name": "Local",
                        "api": "http://127.0.0.1:11434/v1",
                        "transport": "local",
                        "models": {"local/model": {}},
                    }
                }
            }
        ),
        encoding="utf-8",
    )
    probes = []
    monkeypatch.setattr(
        "oria_core_cli.models.probe_api_models",
        lambda api_key, base_url, **kwargs: probes.append((api_key, base_url, kwargs))
        or {"models": ["local/model"]},
    )

    result = test_provider_connection(profile_home=qa_home, provider="local")

    assert result["authenticated"] is True
    assert result["reachable"] is True
    assert result["ok"] is True
    assert probes[0][0] is None
    assert probes[0][1] == "http://127.0.0.1:11434/v1"


def test_loopback_provider_without_explicit_no_auth_transport_is_unauthenticated(
    model_profiles, monkeypatch
):
    from oria_core_cli.model_management_api import test_provider_connection

    _, qa_home = model_profiles
    (qa_home / "config.yaml").write_text(
        yaml.safe_dump(
            {
                "providers": {
                    "loopback-default": {
                        "name": "Loopback Default",
                        "api": "http://127.0.0.1:11434/v1",
                        "transport": "chat_completions",
                        "models": {"local/model": {}},
                    }
                }
            }
        ),
        encoding="utf-8",
    )
    probes = []
    monkeypatch.setattr(
        "oria_core_cli.models.probe_api_models",
        lambda *_args, **_kwargs: probes.append(True) or {"models": ["unexpected"]},
    )

    result = test_provider_connection(
        profile_home=qa_home,
        provider="loopback-default",
    )

    assert result["ok"] is False
    assert result["authenticated"] is False
    assert result["reachable"] is True
    assert result["message"] == "Provider credentials are not configured"
    assert probes == [True]


def test_provider_probe_exception_returns_sanitized_non_success_result(
    model_profiles, monkeypatch
):
    from oria_core_cli.model_management_api import test_provider_connection

    _, qa_home = model_profiles
    secret = "raw-probe-secret-must-not-leak"
    (qa_home / "config.yaml").write_text(
        yaml.safe_dump(
            {
                "providers": {
                    "qa-proxy": {
                        "api": "https://qa.example/v1",
                        "api_key": secret,
                        "transport": "chat_completions",
                    }
                }
            }
        ),
        encoding="utf-8",
    )
    monkeypatch.setattr(
        "oria_core_cli.models.probe_api_models",
        lambda *_args, **_kwargs: (_ for _ in ()).throw(
            RuntimeError(f"Authorization: Bearer {secret}")
        ),
    )

    result = test_provider_connection(profile_home=qa_home, provider="qa-proxy")

    assert result["ok"] is False
    assert result["reachable"] is False
    assert result["authenticated"] is True
    assert result["message"] == "Provider endpoint probe failed"
    assert secret not in json.dumps(result)


def test_saved_provider_connection_downgrades_when_token_rejected_live(
    model_profiles, monkeypatch
):
    from oria_core_cli.model_management_api import test_provider_connection

    _, qa_home = model_profiles
    (qa_home / "config.yaml").write_text(
        yaml.safe_dump(
            {
                "providers": {
                    "qa-proxy": {
                        "name": "QA Proxy",
                        "api": "https://qa.example/v1",
                        "api_key": "qa-expired-token",
                        "transport": "chat_completions",
                    }
                }
            }
        ),
        encoding="utf-8",
    )
    probes = []
    monkeypatch.setattr(
        "oria_core_cli.models.probe_api_models",
        lambda *_args, **_kwargs: probes.append(True)
        or {"models": None, "responded": True},
    )

    result = test_provider_connection(profile_home=qa_home, provider="qa-proxy")

    assert result["ok"] is False
    assert result["reachable"] is True
    assert result["authenticated"] is False
    assert result["message"] == "Provider credentials were rejected or expired"
    assert probes == [True]


def test_custom_provider_upsert_preserves_comments_and_uses_inventory_slug(
    model_profiles, monkeypatch
):
    launch_home, qa_home = model_profiles
    (qa_home / "config.yaml").write_text(
        "# keep this operator note\ndisplay:\n  skin: mono\n", encoding="utf-8"
    )

    response = server.handle_request(
        request("model.custom.upsert", _custom_provider_params())
    )

    assert "error" not in response, response
    assert response["result"]["provider"]["slug"] == "qa-proxy"
    config_text = (qa_home / "config.yaml").read_text(encoding="utf-8")
    assert "# keep this operator note" in config_text
    monkeypatch.setattr(
        "oria_core_cli.inventory._apply_pricing", lambda _rows, **_kwargs: None
    )
    monkeypatch.setattr("oria_core_cli.inventory._apply_capabilities", lambda _rows, **_kwargs: None)
    monkeypatch.setattr("oria_core_cli.inventory._apply_featured", lambda _rows, **_kwargs: None)
    from oria_core_cli.provider_auth_lifecycle import _profile_scope
    from oria_core_cli.inventory import build_model_options_payload, load_picker_context

    with _profile_scope(qa_home):
        inventory = build_model_options_payload(load_picker_context())
    row = next(
        item for item in inventory["providers"] if item["slug"] == "qa-proxy"
    )
    assert row["models"] == ["qa/model-a", "qa/model-b"]
    assert not (launch_home / "config.yaml").exists()


def test_custom_provider_projection_keeps_named_profile_secret_fence(
    model_profiles, monkeypatch
):
    from agent.secret_scope import get_secret, is_secret_scope_authoritative

    _, qa_home = model_profiles
    monkeypatch.setenv("LAUNCH_ONLY_MODEL_SECRET", "launch-only-secret")
    observed: list[tuple[bool, str | None]] = []

    def guarded_inventory(*_args, **_kwargs):
        observed.append(
            (
                is_secret_scope_authoritative(),
                get_secret("LAUNCH_ONLY_MODEL_SECRET"),
            )
        )
        return {
            "providers": [
                {
                    "slug": "qa-proxy",
                    "name": "QA Proxy",
                    "models": ["qa/model-a", "qa/model-b"],
                    "configured": True,
                }
            ]
        }

    monkeypatch.setattr(
        "oria_core_cli.inventory.build_model_options_payload", guarded_inventory
    )

    response = server.handle_request(
        request("model.custom.upsert", _custom_provider_params())
    )

    assert "error" not in response, response
    assert response["result"]["provider"]["slug"] == "qa-proxy"
    assert observed == [(True, None)]
    assert "qa-proxy" in (qa_home / "config.yaml").read_text(encoding="utf-8")


def test_custom_provider_allocates_away_from_builtin_slug(model_profiles):
    response = server.handle_request(
        request(
            "model.custom.upsert",
            _custom_provider_params(name="Anthropic"),
        )
    )

    assert response["result"]["provider"]["slug"] == "anthropic-2"


def test_custom_provider_upsert_preserves_credential_owned_fields(model_profiles):
    _, qa_home = model_profiles
    (qa_home / "config.yaml").write_text(
        yaml.safe_dump(
            {
                "providers": {
                    "qa-proxy": {
                        "name": "Old Name",
                        "api": "https://old.example/v1",
                        "default_model": "old/model",
                        "models": {"old/model": {}},
                        "key_env": "QA_PROXY_KEY",
                        "api_key": "credential-owner-key",
                        "extra_headers": {
                            "X-Tenant-Token": "credential-owner-header"
                        },
                    }
                }
            }
        ),
        encoding="utf-8",
    )

    response = server.handle_request(
        request(
            "model.custom.upsert",
            _custom_provider_params(provider="qa-proxy"),
        )
    )

    persisted = yaml.safe_load((qa_home / "config.yaml").read_text(encoding="utf-8"))
    entry = persisted["providers"]["qa-proxy"]
    assert entry["key_env"] == "QA_PROXY_KEY"
    assert entry["api_key"] == "credential-owner-key"
    assert entry["extra_headers"] == {
        "X-Tenant-Token": "credential-owner-header"
    }
    serialized = json.dumps(response)
    assert "credential-owner-key" not in serialized
    assert "credential-owner-header" not in serialized


def _write_provider_reference_fixture(home: Path) -> None:
    config = {
        "model": {"provider": "qa-proxy", "default": "qa/model-a"},
        "providers": {
            "qa-proxy": {
                "name": "QA Proxy",
                "api": "https://models.qa.example/v1",
                "transport": "chat_completions",
                "default_model": "qa/model-a",
                "models": {"qa/model-a": {}, "qa/model-b": {}},
                "discover_models": False,
            }
        },
        "fallback_model": {
            "provider": "anthropic",
            "model": "fallback/model",
        },
        "auxiliary": {
            "vision": {"provider": "qa-proxy", "model": "qa/model-b"}
        },
    }
    (home / "config.yaml").write_text(yaml.safe_dump(config), encoding="utf-8")


def test_custom_provider_delete_preflight_counts_all_durable_reference_owners(
    model_profiles,
):
    _, qa_home = model_profiles
    _write_provider_reference_fixture(qa_home)
    from oria_core_state import SessionDB
    from cron.jobs import save_jobs, use_cron_store

    db = SessionDB(db_path=qa_home / "state.db")
    try:
        for index in range(2):
            db.create_session(
                f"session-{index}",
                source="desktop",
                model="qa/model-a",
                model_config={"provider": "qa-proxy"},
            )
        db.create_session(
            "locked-session", source="desktop", model="qa/model-a"
        )
        db.update_session_runtime_lock(
            "locked-session",
            provider="qa-proxy",
            model="qa/model-a",
            confirmed=True,
        )
    finally:
        db.close()
    with use_cron_store(qa_home):
        save_jobs(
            [
                {
                    "id": "job-1",
                    "provider": None,
                    "provider_snapshot": "qa-proxy",
                },
                {"id": "job-2", "provider": "anthropic"},
            ],
            replace=True,
        )

    response = server.handle_request(
        request(
            "model.custom.preflight_delete",
            {"profile": "qa", "provider": "qa-proxy"},
        )
    )

    assert {key: value for key, value in response["result"].items() if key != "revision"} == {
        "provider": "qa-proxy",
        "profile_default": True,
        "session_count": 3,
        "automation_count": 1,
        "fallback_count": 0,
        "auxiliary_count": 1,
        "requires_confirmation": True,
    }
    assert len(response["result"]["revision"]) == 64


def test_custom_provider_delete_rejects_stale_revision_and_then_clears_references(
    model_profiles,
):
    _, qa_home = model_profiles
    _write_provider_reference_fixture(qa_home)
    from cron.jobs import load_jobs, save_jobs, use_cron_store
    from oria_core_state import SessionDB

    db = SessionDB(db_path=qa_home / "state.db")
    try:
        db.create_session(
            "session-delete",
            source="desktop",
            model="qa/model-a",
            model_config={
                "provider": "qa-proxy",
                "base_url": "https://models.qa.example/v1",
                "api_mode": "chat_completions",
                "browser_model_lock": {
                    "provider": "qa-proxy",
                    "model": "qa/model-a",
                    "confirmed": True,
                },
            },
        )
    finally:
        db.close()
    with use_cron_store(qa_home):
        save_jobs(
            [
                {
                    "id": "job-delete",
                    "provider": None,
                    "provider_snapshot": "qa-proxy",
                    "base_url": "https://models.qa.example/v1",
                }
            ],
            replace=True,
        )
    preflight = server.handle_request(
        request(
            "model.custom.preflight_delete",
            {"profile": "qa", "provider": "qa-proxy"},
        )
    )["result"]
    unconfirmed = server.handle_request(
        request(
            "model.custom.delete",
            {
                "profile": "qa",
                "provider": "qa-proxy",
                "revision": preflight["revision"],
                "confirm": False,
            },
        )
    )
    assert unconfirmed["error"]["code"] == 4006
    cfg = yaml.safe_load((qa_home / "config.yaml").read_text(encoding="utf-8"))
    cfg["fallback_model"] = {
        "provider": "qa-proxy",
        "model": "qa/model-b",
    }
    (qa_home / "config.yaml").write_text(yaml.safe_dump(cfg), encoding="utf-8")

    stale = server.handle_request(
        request(
            "model.custom.delete",
            {
                "profile": "qa",
                "provider": "qa-proxy",
                "revision": preflight["revision"],
                "confirm": True,
            },
        )
    )
    assert stale["error"] == {
        "code": 4091,
        "message": "custom provider delete preflight is stale",
    }

    fresh = server.handle_request(
        request(
            "model.custom.preflight_delete",
            {"profile": "qa", "provider": "qa-proxy"},
        )
    )["result"]
    deleted = server.handle_request(
        request(
            "model.custom.delete",
            {
                "profile": "qa",
                "provider": "qa-proxy",
                "revision": fresh["revision"],
                "confirm": True,
            },
        )
    )
    assert "result" in deleted, deleted
    assert deleted["result"]["deleted"] is True
    persisted = yaml.safe_load((qa_home / "config.yaml").read_text(encoding="utf-8"))
    assert "qa-proxy" not in persisted["providers"]
    assert persisted["model"].get("provider") is None
    assert "fallback_model" not in persisted
    assert persisted["auxiliary"]["vision"].get("provider") is None
    db = SessionDB(db_path=qa_home / "state.db")
    try:
        session = db.get_session("session-delete")
    finally:
        db.close()
    assert session["model_config"] is None
    with use_cron_store(qa_home):
        jobs = load_jobs()
    assert jobs[0]["provider_snapshot"] is None
    assert jobs[0]["base_url"] is None


def test_profile_copy_is_explicit_per_provider_and_preserves_partial_failures(
    model_profiles,
):
    launch_home, qa_home = model_profiles
    (launch_home / "config.yaml").write_text(
        yaml.safe_dump(
            {
                "providers": {
                    "source-proxy": {
                        "name": "Source Proxy",
                        "api": "https://source.example/v1",
                        "default_model": "source/model",
                        "models": {"source/model": {}},
                        "key_env": "SOURCE_PROXY_KEY",
                    },
                    "auth-needed": {
                        "name": "Auth Needed",
                        "api": "https://auth-needed.example/v1",
                        "default_model": "auth/model",
                        "models": {"auth/model": {}},
                        "api_key": "legacy-inline-secret",
                    },
                    "no-auth": {
                        "name": "No Auth",
                        "api": "http://localhost:11434/v1",
                        "default_model": "local/model",
                        "models": {"local/model": {}},
                    },
                }
            }
        ),
        encoding="utf-8",
    )
    (launch_home / ".env").write_text("SOURCE_PROXY_KEY=source-secret\n", encoding="utf-8")
    (qa_home / "config.yaml").write_text("providers: {}\n", encoding="utf-8")

    preflight = server.handle_request(
        request(
            "model.profile.copy_preflight",
            {
                "source_profile": None,
                "target_profile": "qa",
                "providers": ["source-proxy", "auth-needed", "no-auth", "missing"],
            },
        )
    )
    assert preflight["result"]["providers"] == [
        {
            "provider": "source-proxy",
            "ok": True,
            "credential_effect": "copied_by_oria_core",
        },
        {
            "provider": "auth-needed",
            "ok": True,
            "credential_effect": "requires_auth",
        },
        {
            "provider": "no-auth",
            "ok": True,
            "credential_effect": "unchanged",
        },
        {
            "provider": "missing",
            "ok": False,
            "error": "source_provider_missing",
            "credential_effect": "unchanged",
        },
    ]

    copied = server.handle_request(
        request(
            "model.profile.copy",
            {
                "source_profile": None,
                "target_profile": "qa",
                "providers": ["source-proxy", "auth-needed", "no-auth", "missing"],
            },
        )
    )
    assert copied["result"]["providers"] == preflight["result"]["providers"]
    target = yaml.safe_load((qa_home / "config.yaml").read_text(encoding="utf-8"))
    assert target["providers"]["source-proxy"]["api"] == "https://source.example/v1"
    assert "api_key" not in target["providers"]["auth-needed"]
    assert "source-secret" not in json.dumps(copied)
    assert "legacy-inline-secret" not in json.dumps(copied)
    assert "source-secret" in (qa_home / ".env").read_text(encoding="utf-8")


def test_profile_copy_target_credential_owner_keeps_authoritative_secret_fence(
    model_profiles, monkeypatch
):
    from agent.secret_scope import get_secret, is_secret_scope_authoritative
    from oria_core_cli import credential_lifecycle, model_management_api as api

    launch_home, qa_home = model_profiles
    (launch_home / "config.yaml").write_text(
        yaml.safe_dump(
            {
                "providers": {
                    "source-proxy": {
                        "name": "Source Proxy",
                        "api": "https://source.example/v1",
                        "default_model": "source/model",
                        "models": {"source/model": {}},
                        "key_env": "SOURCE_PROXY_KEY",
                    }
                }
            }
        ),
        encoding="utf-8",
    )
    (launch_home / ".env").write_text(
        "SOURCE_PROXY_KEY=source-secret\n", encoding="utf-8"
    )
    (qa_home / "config.yaml").write_text("providers: {}\n", encoding="utf-8")
    monkeypatch.setenv("LAUNCH_ONLY_MODEL_SECRET", "launch-only-secret")
    observed: list[tuple[bool, str | None]] = []
    real_save = credential_lifecycle.save_provider_env_credential

    def guarded_save(*args, **kwargs):
        observed.append(
            (
                is_secret_scope_authoritative(),
                get_secret("LAUNCH_ONLY_MODEL_SECRET"),
            )
        )
        return real_save(*args, **kwargs)

    monkeypatch.setattr(
        credential_lifecycle, "save_provider_env_credential", guarded_save
    )

    result = api.copy_profile_providers(
        source_home=launch_home,
        target_home=qa_home,
        providers=["source-proxy"],
    )

    assert result["providers"] == [
        {
            "provider": "source-proxy",
            "ok": True,
            "credential_effect": "copied_by_oria_core",
        }
    ]
    assert observed == [(True, None)]
    assert "source-secret" in (qa_home / ".env").read_text(encoding="utf-8")


def test_profile_copy_preserves_target_edit_after_copy_plan(
    model_profiles, monkeypatch
):
    launch_home, qa_home = model_profiles
    (launch_home / "config.yaml").write_text(
        yaml.safe_dump(
            {
                "providers": {
                    "source-proxy": {
                        "name": "Source Proxy",
                        "api": "https://source.example/v1",
                        "default_model": "source/model",
                        "models": {"source/model": {}},
                    }
                }
            }
        ),
        encoding="utf-8",
    )
    (qa_home / "config.yaml").write_text("providers: {}\n", encoding="utf-8")
    from cli import save_config_value
    from oria_core_cli import model_management_api as api
    from oria_core_cli.provider_auth_lifecycle import _profile_scope

    real_read = api._read_profile_config
    target_reads = 0
    copy_read = threading.Event()
    release_copy = threading.Event()

    def pause_copy_target_read(profile_home):
        nonlocal target_reads
        current = real_read(profile_home)
        if Path(profile_home).resolve() == qa_home.resolve():
            target_reads += 1
            if target_reads == 2:
                copy_read.set()
                assert release_copy.wait(5)
        return current

    monkeypatch.setattr(api, "_read_profile_config", pause_copy_target_read)
    response = {}

    def copy_provider():
        response.update(
            server.handle_request(
                request(
                    "model.profile.copy",
                    {
                        "source_profile": None,
                        "target_profile": "qa",
                        "providers": ["source-proxy"],
                    },
                )
            )
        )

    worker = threading.Thread(target=copy_provider)
    worker.start()
    assert copy_read.wait(5)
    display_done = threading.Event()

    def write_display():
        with _profile_scope(qa_home):
            assert save_config_value("display.skin", "concurrent-copy")
        display_done.set()

    display = threading.Thread(target=write_display)
    display.start()
    display_was_blocked = not display_done.wait(0.25)
    release_copy.set()
    worker.join(5)
    display.join(5)

    assert display_was_blocked
    assert response["result"]["providers"][0]["ok"] is True
    persisted = yaml.safe_load((qa_home / "config.yaml").read_text(encoding="utf-8"))
    assert persisted["display"] == {"skin": "concurrent-copy"}
    assert "source-proxy" in persisted["providers"]


def test_profile_copy_rejects_implicit_or_same_profile(model_profiles):
    missing_source = server.handle_request(
        request(
            "model.profile.copy_preflight",
            {"target_profile": "qa", "providers": []},
        )
    )
    same = server.handle_request(
        request(
            "model.profile.copy",
            {
                "source_profile": "qa",
                "target_profile": "qa",
                "providers": [],
            },
        )
    )

    assert missing_source["error"]["code"] == 4006
    assert same["error"]["code"] == 4006


def test_profile_copy_does_not_borrow_process_secret_for_named_source(
    model_profiles, monkeypatch
):
    launch_home, qa_home = model_profiles
    (launch_home / "config.yaml").write_text("providers: {}\n", encoding="utf-8")
    (qa_home / "config.yaml").write_text(
        yaml.safe_dump(
            {
                "providers": {
                    "named-only": {
                        "name": "Named Only",
                        "api": "https://named.example/v1",
                        "default_model": "named/model",
                        "models": {"named/model": {}},
                        "key_env": "NAMED_ONLY_KEY",
                    }
                }
            }
        ),
        encoding="utf-8",
    )
    monkeypatch.setenv("NAMED_ONLY_KEY", "launch-process-secret")

    response = server.handle_request(
        request(
            "model.profile.copy_preflight",
            {
                "source_profile": "qa",
                "target_profile": None,
                "providers": ["named-only"],
            },
        )
    )

    assert response["result"]["providers"] == [
        {
            "provider": "named-only",
            "ok": True,
            "credential_effect": "requires_auth",
        }
    ]
    assert "launch-process-secret" not in json.dumps(response)


def test_profile_copy_preserves_equivalent_target_owned_credential(model_profiles):
    launch_home, qa_home = model_profiles
    safe_entry = {
        "name": "Shared Proxy",
        "api": "https://shared.example/v1",
        "default_model": "shared/model",
        "models": {"shared/model": {}},
        "key_env": "SHARED_PROXY_KEY",
    }
    (launch_home / "config.yaml").write_text(
        yaml.safe_dump({"providers": {"shared-proxy": safe_entry}}),
        encoding="utf-8",
    )
    target_entry = {**safe_entry, "api_key": "target-owned-secret"}
    (qa_home / "config.yaml").write_text(
        yaml.safe_dump({"providers": {"shared-proxy": target_entry}}),
        encoding="utf-8",
    )

    response = server.handle_request(
        request(
            "model.profile.copy",
            {
                "source_profile": None,
                "target_profile": "qa",
                "providers": ["shared-proxy"],
            },
        )
    )

    assert response["result"]["providers"] == [
        {
            "provider": "shared-proxy",
            "ok": True,
            "credential_effect": "unchanged",
        }
    ]
    persisted = yaml.safe_load((qa_home / "config.yaml").read_text(encoding="utf-8"))
    assert persisted["providers"]["shared-proxy"]["api_key"] == "target-owned-secret"
    assert "target-owned-secret" not in json.dumps(response)


def test_custom_provider_delete_uses_authoritative_fallback_chain(model_profiles):
    _, qa_home = model_profiles
    _write_provider_reference_fixture(qa_home)
    config = yaml.safe_load((qa_home / "config.yaml").read_text(encoding="utf-8"))
    config["fallback_providers"] = [
        {"provider": "qa-proxy", "model": "qa/model-b"},
        {"provider": "anthropic", "model": "other/model"},
    ]
    (qa_home / "config.yaml").write_text(yaml.safe_dump(config), encoding="utf-8")

    preflight = server.handle_request(
        request(
            "model.custom.preflight_delete",
            {"profile": "qa", "provider": "qa-proxy"},
        )
    )["result"]
    assert preflight["fallback_count"] == 1

    deleted = server.handle_request(
        request(
            "model.custom.delete",
            {
                "profile": "qa",
                "provider": "qa-proxy",
                "revision": preflight["revision"],
                "confirm": True,
            },
        )
    )

    assert deleted["result"]["deleted"] is True
    persisted = yaml.safe_load((qa_home / "config.yaml").read_text(encoding="utf-8"))
    assert persisted["fallback_providers"] == [
        {"provider": "anthropic", "model": "other/model"},
        {"provider": "anthropic", "model": "fallback/model"},
    ]
    assert "fallback_model" not in persisted


@pytest.mark.parametrize("owner", ["session", "job", "config", "new_reference"])
def test_custom_provider_delete_rejects_exact_owner_races(model_profiles, owner):
    _, qa_home = model_profiles
    _write_provider_reference_fixture(qa_home)
    from cron.jobs import load_jobs, save_jobs, use_cron_store
    from oria_core_state import SessionDB

    if owner == "session":
        db = SessionDB(db_path=qa_home / "state.db")
        try:
            db.create_session(
                "race-session",
                source="desktop",
                model="qa/model-a",
                model_config={"provider": "qa-proxy", "model": "qa/model-a"},
            )
        finally:
            db.close()
    if owner == "job":
        with use_cron_store(qa_home):
            save_jobs(
                [{"id": "race-job", "provider": "qa-proxy", "model": "qa/model-a"}],
                replace=True,
            )

    preflight = server.handle_request(
        request(
            "model.custom.preflight_delete",
            {"profile": "qa", "provider": "qa-proxy"},
        )
    )["result"]

    if owner == "session":
        db = SessionDB(db_path=qa_home / "state.db")
        try:
            db.patch_session_model_config("race-session", {"model": "qa/model-b"})
        finally:
            db.close()
    elif owner == "job":
        with use_cron_store(qa_home):
            jobs = load_jobs()
            jobs[0]["model"] = "qa/model-b"
            save_jobs(jobs)
    elif owner == "config":
        config = yaml.safe_load((qa_home / "config.yaml").read_text(encoding="utf-8"))
        config["auxiliary"]["vision"]["model"] = "qa/model-a"
        (qa_home / "config.yaml").write_text(yaml.safe_dump(config), encoding="utf-8")
    else:
        db = SessionDB(db_path=qa_home / "state.db")
        try:
            db.create_session(
                "new-race-session",
                source="desktop",
                model="qa/model-a",
                model_config={"provider": "qa-proxy"},
            )
        finally:
            db.close()

    response = server.handle_request(
        request(
            "model.custom.delete",
            {
                "profile": "qa",
                "provider": "qa-proxy",
                "revision": preflight["revision"],
                "confirm": True,
            },
        )
    )

    assert response["error"]["code"] == 4091
    persisted = yaml.safe_load((qa_home / "config.yaml").read_text(encoding="utf-8"))
    assert "qa-proxy" in persisted["providers"]


def test_custom_provider_delete_failure_keeps_retry_anchor(model_profiles, monkeypatch):
    _, qa_home = model_profiles
    _write_provider_reference_fixture(qa_home)
    from cron import jobs as cron_jobs

    with cron_jobs.use_cron_store(qa_home):
        cron_jobs.save_jobs(
            [{"id": "retry-job", "provider": "qa-proxy"}], replace=True
        )
    preflight = server.handle_request(
        request(
            "model.custom.preflight_delete",
            {"profile": "qa", "provider": "qa-proxy"},
        )
    )["result"]
    real_save = cron_jobs.save_jobs
    failures = 0

    def fail_once(jobs, **kwargs):
        nonlocal failures
        failures += 1
        if failures == 1:
            raise OSError("synthetic later-owner failure")
        return real_save(jobs, **kwargs)

    monkeypatch.setattr(cron_jobs, "save_jobs", fail_once)
    failed = server.handle_request(
        request(
            "model.custom.delete",
            {
                "profile": "qa",
                "provider": "qa-proxy",
                "revision": preflight["revision"],
                "confirm": True,
            },
        )
    )
    assert failed["error"]["code"] == 5040

    fresh = server.handle_request(
        request(
            "model.custom.preflight_delete",
            {"profile": "qa", "provider": "qa-proxy"},
        )
    )["result"]
    retried = server.handle_request(
        request(
            "model.custom.delete",
            {
                "profile": "qa",
                "provider": "qa-proxy",
                "revision": fresh["revision"],
                "confirm": True,
            },
        )
    )
    assert "result" in retried, retried
    assert retried["result"]["deleted"] is True


def test_custom_provider_delete_removes_custom_providers_list_row(model_profiles):
    """Deleting a provider stored in ``custom_providers:`` list (the legacy/dashboard
    format) must preflight and remove the row, not fail with 'custom provider not
    found'. Mirrors the real desktop config which keeps custom endpoints in a list."""
    from oria_core_cli.model_management_api import (
        delete_custom_provider,
        preflight_delete_custom_provider,
    )

    _, qa_home = model_profiles
    (qa_home / "config.yaml").write_text(
        yaml.safe_dump(
            {
                "custom_providers": [
                    {
                        "name": "mimo",
                        "base_url": "https://token-plan-cn.xiaomimimo.com/v1",
                        "api_key": "tp-secret",
                        "api_mode": "chat_completions",
                        "models": {"mimo-v2.5": {}},
                        "model": "mimo-v2.5",
                    },
                    {
                        "name": "Api.svips.org",
                        "base_url": "https://api.svips.org/v1",
                        "key_env": "ORIA_CORE_CUSTOM_API_SVIPS_ORG_API_KEY",
                        "model": "deepseek-v4-flash-vision-exp",
                    },
                ]
            }
        ),
        encoding="utf-8",
    )
    preflight = preflight_delete_custom_provider(profile_home=qa_home, provider="mimo")
    result = delete_custom_provider(
        profile_home=qa_home,
        provider="mimo",
        revision=preflight["revision"],
        confirm=True,
    )
    assert result["deleted"] is True
    persisted = yaml.safe_load((qa_home / "config.yaml").read_text(encoding="utf-8"))
    names = [row.get("name") for row in persisted.get("custom_providers", [])]
    assert "mimo" not in names
    assert "Api.svips.org" in names


def test_custom_provider_save_key_writes_to_stored_key_env(model_profiles, monkeypatch):
    """Saving a key for a ``custom_providers:`` list provider must write to its
    stored ``key_env`` (e.g. svips) instead of raising 'unknown provider'."""
    from oria_core_cli.model_management_api import save_provider_key

    _, qa_home = model_profiles
    (qa_home / "config.yaml").write_text(
        yaml.safe_dump(
            {
                "custom_providers": [
                    {
                        "name": "Api.svips.org",
                        "base_url": "https://api.svips.org/v1",
                        "key_env": "ORIA_CORE_CUSTOM_API_SVIPS_ORG_API_KEY",
                        "model": "deepseek-v4-flash-vision-exp",
                    }
                ]
            }
        ),
        encoding="utf-8",
    )
    saved = []
    monkeypatch.setattr(
        "oria_core_cli.credential_lifecycle.save_provider_env_credential",
        lambda env_var, value, **kwargs: saved.append((env_var, value)),
    )
    monkeypatch.setattr(
        "oria_core_cli.inventory.build_models_payload",
        lambda *_a, **_k: {
            "providers": [
                {
                    "slug": "api.svips.org",
                    "name": "Api.svips.org",
                    "models": [],
                    "total_models": 0,
                }
            ]
        },
    )
    monkeypatch.setattr("oria_core_cli.config.is_managed", lambda: False)

    result = save_provider_key(
        profile_home=qa_home, provider="api.svips.org", api_key="new-secret"
    )

    assert saved == [("ORIA_CORE_CUSTOM_API_SVIPS_ORG_API_KEY", "new-secret")]
    assert result["authenticated"] is True


def test_custom_provider_delete_preserves_shared_key_env(model_profiles):
    _, qa_home = model_profiles
    shared_entry = {
        "api": "https://shared.example/v1",
        "default_model": "shared/model",
        "models": {"shared/model": {}},
        "key_env": "SHARED_CUSTOM_KEY",
    }
    (qa_home / "config.yaml").write_text(
        yaml.safe_dump(
            {
                "providers": {
                    "first": {**shared_entry, "name": "First"},
                    "second": {**shared_entry, "name": "Second"},
                }
            }
        ),
        encoding="utf-8",
    )
    (qa_home / ".env").write_text("SHARED_CUSTOM_KEY=shared-secret\n", encoding="utf-8")
    preflight = server.handle_request(
        request(
            "model.custom.preflight_delete",
            {"profile": "qa", "provider": "first"},
        )
    )["result"]

    deleted = server.handle_request(
        request(
            "model.custom.delete",
            {
                "profile": "qa",
                "provider": "first",
                "revision": preflight["revision"],
                "confirm": False,
            },
        )
    )

    assert deleted["result"]["deleted"] is True
    assert "SHARED_CUSTOM_KEY=shared-secret" in (qa_home / ".env").read_text(
        encoding="utf-8"
    )
    persisted = yaml.safe_load((qa_home / "config.yaml").read_text(encoding="utf-8"))
    assert "second" in persisted["providers"]
    from oria_core_cli.inventory import build_model_options_payload, load_picker_context
    from oria_core_cli.provider_auth_lifecycle import _profile_scope

    with _profile_scope(qa_home):
        inventory = build_model_options_payload(load_picker_context())
    remaining = next(row for row in inventory["providers"] if row["slug"] == "second")
    assert remaining["authenticated"] is True


@pytest.mark.parametrize(
    "method", ["model.profile.copy_preflight", "model.profile.copy"]
)
def test_profile_copy_planning_failure_is_per_provider(
    model_profiles, monkeypatch, method
):
    launch_home, qa_home = model_profiles
    _write_copy_provider_fixture(launch_home, qa_home)
    from oria_core_cli import model_management_api as api

    real_plan = api._copy_provider_plan

    def sometimes_fails(**kwargs):
        if kwargs["provider"] == "explode":
            raise OSError("synthetic plan read failure")
        return real_plan(**kwargs)

    monkeypatch.setattr(api, "_copy_provider_plan", sometimes_fails)
    response = server.handle_request(
        request(
            method,
            {
                "source_profile": None,
                "target_profile": "qa",
                "providers": ["source-proxy", "explode", "missing"],
            },
        )
    )

    rows = response["result"]["providers"]
    assert [row["provider"] for row in rows] == ["source-proxy", "explode", "missing"]
    assert rows[0]["ok"] is True
    assert rows[1] == {
        "provider": "explode",
        "ok": False,
        "error": "copy_failed",
        "credential_effect": "unchanged",
    }
    assert rows[2]["error"] == "source_provider_missing"


def _write_copy_provider_fixture(launch_home: Path, qa_home: Path) -> None:
    (launch_home / "config.yaml").write_text(
        yaml.safe_dump(
            {
                "providers": {
                    "source-proxy": {
                        "name": "Source Proxy",
                        "api": "https://source.example/v1",
                        "default_model": "source/model",
                        "models": {"source/model": {}},
                        "key_env": "SOURCE_PROXY_KEY",
                    }
                }
            }
        ),
        encoding="utf-8",
    )
    (launch_home / ".env").write_text("SOURCE_PROXY_KEY=source-secret\n", encoding="utf-8")
    (qa_home / "config.yaml").write_text("providers: {}\n", encoding="utf-8")


def test_profile_copy_lost_credential_response_reports_committed_effect(
    model_profiles, monkeypatch
):
    launch_home, qa_home = model_profiles
    _write_copy_provider_fixture(launch_home, qa_home)
    from oria_core_cli import credential_lifecycle

    real_save = credential_lifecycle.save_provider_env_credential
    calls = 0

    def save_then_lose_response(env_var, value, **kwargs):
        nonlocal calls
        calls += 1
        result = real_save(env_var, value, **kwargs)
        if calls == 1:
            raise OSError("synthetic lost credential response")
        return result

    monkeypatch.setattr(
        credential_lifecycle,
        "save_provider_env_credential",
        save_then_lose_response,
    )
    params = {
        "source_profile": None,
        "target_profile": "qa",
        "providers": ["source-proxy"],
    }

    first = server.handle_request(request("model.profile.copy", params))
    retry = server.handle_request(request("model.profile.copy", params))

    assert first["result"]["providers"][0]["credential_effect"] == "copied_by_oria_core"
    assert first["result"]["providers"][0]["ok"] is True
    assert retry["result"]["providers"][0]["credential_effect"] == "unchanged"
    assert (qa_home / ".env").read_text(encoding="utf-8").count(
        "SOURCE_PROXY_KEY="
    ) == 1


def test_profile_copy_preserves_different_target_key_env(model_profiles):
    launch_home, qa_home = model_profiles
    _write_copy_provider_fixture(launch_home, qa_home)
    target = yaml.safe_load((launch_home / "config.yaml").read_text(encoding="utf-8"))
    target["providers"]["source-proxy"]["key_env"] = "TARGET_PROXY_KEY"
    (qa_home / "config.yaml").write_text(yaml.safe_dump(target), encoding="utf-8")
    (qa_home / ".env").write_text("TARGET_PROXY_KEY=target-secret\n", encoding="utf-8")

    response = server.handle_request(
        request(
            "model.profile.copy",
            {
                "source_profile": None,
                "target_profile": "qa",
                "providers": ["source-proxy"],
            },
        )
    )

    assert response["result"]["providers"] == [
        {
            "provider": "source-proxy",
            "ok": True,
            "credential_effect": "unchanged",
        }
    ]
    persisted = yaml.safe_load((qa_home / "config.yaml").read_text(encoding="utf-8"))
    assert persisted["providers"]["source-proxy"]["key_env"] == "TARGET_PROXY_KEY"


def test_custom_provider_projection_failure_rolls_back_before_retry(
    model_profiles, monkeypatch
):
    _, qa_home = model_profiles
    from oria_core_cli import model_management_api as api

    real_projection = api._public_provider_row
    calls = 0

    def fail_once(**kwargs):
        nonlocal calls
        calls += 1
        if calls == 1:
            raise RuntimeError("synthetic projection failure")
        return real_projection(**kwargs)

    monkeypatch.setattr(api, "_public_provider_row", fail_once)
    first = server.handle_request(
        request("model.custom.upsert", _custom_provider_params())
    )
    assert first["error"]["code"] == 5038
    after_failure = yaml.safe_load(
        (qa_home / "config.yaml").read_text(encoding="utf-8")
    ) or {}
    assert not after_failure.get("providers")

    retry = server.handle_request(
        request("model.custom.upsert", _custom_provider_params())
    )

    assert retry["result"]["provider"]["slug"] == "qa-proxy"
    persisted = yaml.safe_load((qa_home / "config.yaml").read_text(encoding="utf-8"))
    assert list(persisted["providers"]) == ["qa-proxy"]


def test_custom_provider_probe_dispatches_on_long_handler_pool(monkeypatch):
    submitted = []
    handled = []
    writes = []

    import concurrent.futures
    class FakePool:
        def submit(self, callback):
            future = concurrent.futures.Future()
            def run():
                try:
                    callback()
                finally:
                    future.set_result(None)
            submitted.append(run)
            return future

    monkeypatch.setattr(server, "_pool", FakePool())
    monkeypatch.setattr(
        server,
        "_handle_admitted_request",
        lambda req: handled.append(req["method"]) or {"id": req["id"], "result": {}},
    )
    transport = types.SimpleNamespace(write=writes.append)

    result = server.dispatch(
        request("model.custom.test", _custom_provider_params()),
        transport=transport,
    )

    assert result is None
    assert handled == []
    assert len(submitted) == 1
    submitted[0]()
    assert handled == ["model.custom.test"]
    assert writes == [{"id": "model.custom.test", "result": {}}]


def _write_fence_provider(home: Path) -> None:
    (home / "config.yaml").write_text(
        yaml.safe_dump(
            {
                "providers": {
                    "qa-proxy": {
                        "name": "QA Proxy",
                        "api": "https://models.qa.example/v1",
                        "default_model": "qa/model-a",
                        "models": {"qa/model-a": {}},
                    }
                }
            }
        ),
        encoding="utf-8",
    )


@pytest.mark.parametrize("writer", ["session", "cron_provider", "cron_snapshot"])
def test_custom_provider_delete_fence_rejects_waiting_reference_writer(
    model_profiles, monkeypatch, writer
):
    _, qa_home = model_profiles
    _write_fence_provider(qa_home)
    from oria_core_cli import model_management_api as api

    preflight = server.handle_request(
        request(
            "model.custom.preflight_delete",
            {"profile": "qa", "provider": "qa-proxy"},
        )
    )["result"]
    final_snapshot = threading.Event()
    release_delete = threading.Event()
    real_snapshot = api._delete_snapshot
    snapshot_calls = 0

    def pause_final_snapshot(**kwargs):
        nonlocal snapshot_calls
        result = real_snapshot(**kwargs)
        snapshot_calls += 1
        if snapshot_calls == 2:
            final_snapshot.set()
            assert release_delete.wait(5)
        return result

    monkeypatch.setattr(api, "_delete_snapshot", pause_final_snapshot)
    delete_result = {}

    def delete_provider():
        delete_result.update(
            server.handle_request(
                request(
                    "model.custom.delete",
                    {
                        "profile": "qa",
                        "provider": "qa-proxy",
                        "revision": preflight["revision"],
                        "confirm": False,
                    },
                )
            )
        )

    deletion = threading.Thread(target=delete_provider)
    deletion.start()
    assert final_snapshot.wait(5)

    writer_started = threading.Event()
    writer_done = threading.Event()
    writer_error: list[BaseException] = []

    def write_reference():
        writer_started.set()
        try:
            if writer == "session":
                from oria_core_state import SessionDB

                db = SessionDB(db_path=qa_home / "state.db")
                try:
                    db.create_session(
                        "late-session",
                        source="desktop",
                        model="qa/model-a",
                        model_config={"provider": "qa-proxy"},
                    )
                finally:
                    db.close()
            else:
                from cron.jobs import save_jobs, use_cron_store

                field = "provider" if writer == "cron_provider" else "provider_snapshot"
                with use_cron_store(qa_home):
                    save_jobs([{"id": "late-job", field: "qa-proxy"}], replace=True)
        except BaseException as exc:
            writer_error.append(exc)
        finally:
            writer_done.set()

    competing = threading.Thread(target=write_reference)
    competing.start()
    assert writer_started.wait(5)
    was_fenced = not writer_done.wait(0.25)
    release_delete.set()
    deletion.join(5)
    competing.join(5)

    assert was_fenced is True
    assert delete_result["result"]["deleted"] is True
    assert len(writer_error) == 1
    persisted = yaml.safe_load((qa_home / "config.yaml").read_text(encoding="utf-8"))
    assert "qa-proxy" not in persisted.get("providers", {})
    if writer == "session":
        from oria_core_state import SessionDB

        db = SessionDB(db_path=qa_home / "state.db")
        try:
            assert db.get_session("late-session") is None
        finally:
            db.close()
    else:
        from cron.jobs import load_jobs, use_cron_store

        with use_cron_store(qa_home):
            assert load_jobs() == []


def test_custom_provider_delete_preserves_builtin_shared_key_env(model_profiles):
    _, qa_home = model_profiles
    (qa_home / "config.yaml").write_text(
        yaml.safe_dump(
            {
                "providers": {
                    "qa-proxy": {
                        "name": "QA Proxy",
                        "api": "https://models.qa.example/v1",
                        "default_model": "qa/model-a",
                        "models": {"qa/model-a": {}},
                        "key_env": "OPENAI_API_KEY",
                    }
                }
            }
        ),
        encoding="utf-8",
    )
    (qa_home / ".env").write_text("OPENAI_API_KEY=builtin-shared\n", encoding="utf-8")
    preflight = server.handle_request(
        request(
            "model.custom.preflight_delete",
            {"profile": "qa", "provider": "qa-proxy"},
        )
    )["result"]

    response = server.handle_request(
        request(
            "model.custom.delete",
            {
                "profile": "qa",
                "provider": "qa-proxy",
                "revision": preflight["revision"],
                "confirm": False,
            },
        )
    )

    assert response["result"]["deleted"] is True
    assert "OPENAI_API_KEY=builtin-shared" in (qa_home / ".env").read_text(
        encoding="utf-8"
    )
    from oria_core_cli.inventory import build_model_options_payload, load_picker_context
    from oria_core_cli.provider_auth_lifecycle import _profile_scope

    with _profile_scope(qa_home):
        inventory = build_model_options_payload(load_picker_context())
    builtin = next(
        row for row in inventory["providers"] if row["slug"] == "openai-api"
    )
    assert builtin["authenticated"] is True


def test_custom_provider_projection_rollback_preserves_concurrent_config_edit(
    model_profiles, monkeypatch
):
    _, qa_home = model_profiles
    from oria_core_cli import model_management_api as api
    from cli import save_config_value
    from oria_core_cli.provider_auth_lifecycle import _profile_scope

    projection_started = threading.Event()
    config_written = threading.Event()

    def fail_after_concurrent_write(**_kwargs):
        projection_started.set()
        assert config_written.wait(5)
        raise RuntimeError("synthetic projection failure")

    monkeypatch.setattr(api, "_public_provider_row", fail_after_concurrent_write)

    def write_unrelated_config():
        assert projection_started.wait(5)
        with _profile_scope(qa_home):
            assert save_config_value("display.skin", "concurrent-skin")
        config_written.set()

    writer = threading.Thread(target=write_unrelated_config)
    writer.start()
    response = server.handle_request(
        request("model.custom.upsert", _custom_provider_params())
    )
    writer.join(5)

    assert response["error"]["code"] == 5038
    persisted = yaml.safe_load((qa_home / "config.yaml").read_text(encoding="utf-8"))
    assert persisted["display"] == {"skin": "concurrent-skin"}
    assert "qa-proxy" not in persisted.get("providers", {})


def test_custom_provider_projection_rollback_is_one_owner_mutation(
    model_profiles, monkeypatch
):
    _, qa_home = model_profiles
    from oria_core_cli import model_management_api as api
    from cli import save_config_value
    from oria_core_cli.provider_auth_lifecycle import _profile_scope

    projection_failed = threading.Event()
    rollback_read = threading.Event()
    release_rollback = threading.Event()
    real_read = api._read_profile_config
    paused = False

    def fail_projection(**_kwargs):
        projection_failed.set()
        raise RuntimeError("synthetic projection failure")

    def pause_rollback_read(profile_home):
        nonlocal paused
        current = real_read(profile_home)
        providers = current.get("providers")
        if (
            projection_failed.is_set()
            and not paused
            and isinstance(providers, dict)
            and "qa-proxy" in providers
        ):
            paused = True
            rollback_read.set()
            assert release_rollback.wait(5)
        return current

    monkeypatch.setattr(api, "_public_provider_row", fail_projection)
    monkeypatch.setattr(api, "_read_profile_config", pause_rollback_read)
    upsert_response = {}

    def run_upsert():
        upsert_response.update(
            server.handle_request(request("model.custom.upsert", _custom_provider_params()))
        )

    upsert = threading.Thread(target=run_upsert)
    upsert.start()
    assert rollback_read.wait(5)
    display_done = threading.Event()

    def write_display():
        with _profile_scope(qa_home):
            assert save_config_value(
                "display.skin", "between-read-and-write"
            )
        display_done.set()

    display = threading.Thread(target=write_display)
    display.start()
    landed_between = display_done.wait(0.25)
    release_rollback.set()
    upsert.join(5)
    display.join(5)

    assert landed_between is False
    assert upsert_response["error"]["code"] == 5038
    persisted = yaml.safe_load((qa_home / "config.yaml").read_text(encoding="utf-8"))
    assert persisted["display"] == {"skin": "between-read-and-write"}
    assert "qa-proxy" not in persisted.get("providers", {})


def test_tui_stale_display_document_cannot_restore_deleted_provider(
    model_profiles, monkeypatch
):
    _, qa_home = model_profiles
    config = {
        "providers": {
            "qa-proxy": {
                "name": "QA Proxy",
                "api": "https://qa.example.test/v1",
                "default_model": "qa/model",
                "models": {"qa/model": {}},
            }
        },
        "model": {"provider": "qa-proxy", "default": "qa/model"},
    }
    (qa_home / "config.yaml").write_text(yaml.safe_dump(config), encoding="utf-8")
    monkeypatch.setattr(server, "_oria_core_home", qa_home)
    monkeypatch.setattr(server, "_cfg_cache", None)
    stale = server._load_cfg_raw()
    preflight = server.handle_request(
        request("model.custom.preflight_delete", {"profile": "qa", "provider": "qa-proxy"})
    )["result"]
    deleted = server.handle_request(
        request(
            "model.custom.delete",
            {
                "profile": "qa",
                "provider": "qa-proxy",
                "revision": preflight["revision"],
                "confirm": True,
            },
        )
    )
    assert deleted["result"]["deleted"] is True
    refreshed = server._load_cfg_raw()
    assert "qa-proxy" not in refreshed.get("providers", {})
    stale["display"] = {"skin": "stale-display"}

    with pytest.raises(RuntimeError, match="stale"):
        server._save_cfg(stale)

    persisted = yaml.safe_load((qa_home / "config.yaml").read_text(encoding="utf-8"))
    assert "qa-proxy" not in persisted.get("providers", {})
    assert persisted.get("model", {}).get("provider") is None


def test_tui_model_switch_cannot_select_missing_custom_provider(
    model_profiles, monkeypatch
):
    _, qa_home = model_profiles
    monkeypatch.setattr(server, "_oria_core_home", qa_home)
    monkeypatch.setenv("ORIA_CORE_HOME", str(qa_home))
    (qa_home / "config.yaml").write_text(
        "model:\n  provider: openrouter\n  default: old/model\n", encoding="utf-8"
    )
    result = types.SimpleNamespace(
        success=True,
        new_model="missing/model",
        target_provider="missing-custom",
        api_key="secret",
        base_url="https://missing.example.test/v1",
        api_mode="chat_completions",
        warning_message="",
        model_info=None,
    )
    monkeypatch.setattr(
        "oria_core_cli.model_switch.switch_model", lambda **_kwargs: result
    )

    with pytest.raises(ValueError, match="could not be committed"):
        server._apply_model_switch(
            "",
            {"agent": None, "profile_home": str(qa_home)},
            "missing/model --provider missing-custom --global",
            confirm_expensive_model=True,
            persist_override=True,
            pin_session_override=False,
        )

    persisted = yaml.safe_load((qa_home / "config.yaml").read_text(encoding="utf-8"))
    assert persisted["model"] == {
        "provider": "openrouter",
        "default": "old/model",
    }


def test_tui_named_profile_read_save_and_model_switch_share_resolved_path(
    model_profiles, monkeypatch
):
    from oria_core_constants import reset_oria_core_home_override, set_oria_core_home_override

    launch_home, qa_home = model_profiles
    launch = {
        "model": {"provider": "openrouter", "default": "launch/model"},
        "display": {"skin": "launch"},
    }
    named = {
        "providers": {
            "qa-proxy": {
                "name": "QA Proxy",
                "base_url": "https://qa.example.test/v1",
                "models": {"qa/model": {}},
            }
        },
        "model": {"provider": "qa-proxy", "default": "qa/model"},
        "display": {"skin": "qa"},
    }
    (launch_home / "config.yaml").write_text(yaml.safe_dump(launch), encoding="utf-8")
    (qa_home / "config.yaml").write_text(yaml.safe_dump(named), encoding="utf-8")
    monkeypatch.setattr(server, "_cfg_cache", None)

    token = set_oria_core_home_override(str(qa_home))
    try:
        raw = server._load_cfg_raw()
    finally:
        reset_oria_core_home_override(token)
    assert raw["display"] == {"skin": "qa"}
    raw["display"]["skin"] = "qa-saved"
    server._save_cfg(raw)

    token = set_oria_core_home_override(str(qa_home))
    try:
        result = types.SimpleNamespace(
            success=True,
            new_model="qa/model-2",
            target_provider="qa-proxy",
            api_key="secret",
            base_url="https://qa.example.test/v1",
            api_mode="chat_completions",
            warning_message="",
            model_info=None,
        )
        monkeypatch.setattr(
            "oria_core_cli.model_switch.switch_model", lambda **_kwargs: result
        )
        server._apply_model_switch(
            "",
            {"agent": None, "profile_home": str(qa_home)},
            "qa/model-2 --provider qa-proxy --global",
            confirm_expensive_model=True,
            persist_override=True,
            pin_session_override=False,
        )
    finally:
        reset_oria_core_home_override(token)

    assert yaml.safe_load((launch_home / "config.yaml").read_text(encoding="utf-8")) == launch
    persisted = yaml.safe_load((qa_home / "config.yaml").read_text(encoding="utf-8"))
    assert persisted["display"] == {"skin": "qa-saved"}
    assert persisted["model"]["default"] == "qa/model-2"
    assert persisted["model"]["provider"] == "qa-proxy"


def test_tui_direct_config_writer_rejects_missing_provider_reference(
    model_profiles, monkeypatch
):
    _, qa_home = model_profiles
    _write_fence_provider(qa_home)
    monkeypatch.setattr(server, "_oria_core_home", qa_home)
    proposed = yaml.safe_load((qa_home / "config.yaml").read_text(encoding="utf-8"))
    proposed["model"] = {
        "provider": "missing-custom",
        "default": "missing/model",
    }

    with pytest.raises(ValueError, match="provider"):
        server._save_cfg(proposed)

    persisted = yaml.safe_load((qa_home / "config.yaml").read_text(encoding="utf-8"))
    assert "model" not in persisted


def test_custom_provider_delete_credential_failure_keeps_retry_anchor(
    model_profiles, monkeypatch
):
    _, qa_home = model_profiles
    (qa_home / "config.yaml").write_text(
        yaml.safe_dump(
            {
                "providers": {
                    "qa-proxy": {
                        "name": "QA Proxy",
                        "api": "https://models.qa.example/v1",
                        "default_model": "qa/model-a",
                        "models": {"qa/model-a": {}},
                        "key_env": "QA_RETRY_KEY",
                    }
                }
            }
        ),
        encoding="utf-8",
    )
    (qa_home / ".env").write_text("QA_RETRY_KEY=retry-secret\n", encoding="utf-8")
    from oria_core_cli import credential_lifecycle

    real_remove = credential_lifecycle.remove_provider_env_credential
    calls = 0

    def fail_once(env_var, **kwargs):
        nonlocal calls
        calls += 1
        if calls == 1:
            raise OSError("synthetic credential cleanup failure")
        return real_remove(env_var, **kwargs)

    monkeypatch.setattr(
        credential_lifecycle,
        "remove_provider_env_credential",
        fail_once,
    )
    preflight = server.handle_request(
        request(
            "model.custom.preflight_delete",
            {"profile": "qa", "provider": "qa-proxy"},
        )
    )["result"]
    failed = server.handle_request(
        request(
            "model.custom.delete",
            {
                "profile": "qa",
                "provider": "qa-proxy",
                "revision": preflight["revision"],
                "confirm": False,
            },
        )
    )

    assert failed["error"]["code"] == 5040
    persisted = yaml.safe_load((qa_home / "config.yaml").read_text(encoding="utf-8"))
    assert "qa-proxy" in persisted["providers"]
    fresh = server.handle_request(
        request(
            "model.custom.preflight_delete",
            {"profile": "qa", "provider": "qa-proxy"},
        )
    )["result"]
    retried = server.handle_request(
        request(
            "model.custom.delete",
            {
                "profile": "qa",
                "provider": "qa-proxy",
                "revision": fresh["revision"],
                "confirm": False,
            },
        )
    )
    assert retried["result"]["deleted"] is True

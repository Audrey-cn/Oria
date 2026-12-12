from __future__ import annotations

"""Shared Profile provider-reference fence contracts."""


from pathlib import Path
import threading

import pytest
import oria_core_yaml as yaml


def _provider_entry(name: str) -> dict[str, object]:
    return {
        "name": name,
        "api": f"https://{name.lower()}.example/v1",
        "default_model": f"{name.lower()}/model",
        "models": {f"{name.lower()}/model": {}},
    }


@pytest.fixture
def provider_profiles(tmp_path: Path, monkeypatch):
    main_home = tmp_path / "main"
    named_home = tmp_path / "profiles" / "qa"
    main_home.mkdir(parents=True)
    named_home.mkdir(parents=True)
    monkeypatch.setenv("ORIA_CORE_HOME", str(main_home))
    return main_home, named_home


@pytest.mark.parametrize(
    "reference",
    [
        {"model": {"provider": "missing-custom", "default": "missing/model"}},
        {
            "fallback_providers": [
                {"provider": "missing-custom", "model": "missing/model"}
            ]
        },
        {
            "auxiliary": {
                "vision": {"provider": "missing-custom", "model": "missing/model"}
            }
        },
    ],
    ids=["default", "fallback", "auxiliary"],
)
def test_provider_reference_config_writers_reject_missing_provider(
    provider_profiles, reference
):
    _, named_home = provider_profiles
    from oria_core_cli.config import save_config
    from oria_core_cli.provider_auth_lifecycle import _profile_scope

    with _profile_scope(named_home):
        with pytest.raises(ValueError, match="provider"):
            save_config(reference, strip_defaults=False)


def test_provider_reference_profiles_never_authorize_each_other(provider_profiles):
    main_home, named_home = provider_profiles
    from oria_core_cli.config import save_config
    from oria_core_cli.provider_auth_lifecycle import _profile_scope

    (main_home / "config.yaml").write_text(
        yaml.safe_dump({"providers": {"main-only": _provider_entry("Main")}}),
        encoding="utf-8",
    )

    with _profile_scope(named_home):
        with pytest.raises(ValueError, match="provider"):
            save_config(
                {"model": {"provider": "main-only", "default": "main/model"}},
                strip_defaults=False,
            )

    assert not (named_home / "config.yaml").exists()


def test_provider_reference_config_writer_accepts_builtin_and_local_custom(
    provider_profiles,
):
    _, named_home = provider_profiles
    from oria_core_cli.config import save_config
    from oria_core_cli.provider_auth_lifecycle import _profile_scope
    from oria_core_provider_reference import provider_reference_state

    config = {
        "providers": {"qa-proxy": _provider_entry("QA")},
        "model": {"provider": "qa-proxy", "default": "qa/model"},
        "fallback_providers": [
            {"provider": "anthropic", "model": "claude-test"}
        ],
    }
    with _profile_scope(named_home):
        save_config(
            config,
            strip_defaults=False,
            provider_baseline=provider_reference_state({}),
        )

    persisted = yaml.safe_load(
        (named_home / "config.yaml").read_text(encoding="utf-8")
    )
    assert persisted["model"]["provider"] == "qa-proxy"
    assert persisted["fallback_providers"][0]["provider"] == "anthropic"


def test_provider_reference_config_writer_rejects_stale_document_after_wait(
    provider_profiles,
):
    _, named_home = provider_profiles
    from oria_core_cli.config import read_user_config_raw, save_config
    from oria_core_cli.provider_auth_lifecycle import _profile_scope
    from oria_core_provider_reference import provider_reference_fence

    initial = {"providers": {"qa-proxy": _provider_entry("QA")}}
    (named_home / "config.yaml").write_text(
        yaml.safe_dump(initial), encoding="utf-8"
    )
    proposed = {
        **initial,
        "model": {"provider": "qa-proxy", "default": "qa/model"},
    }
    writer_started = threading.Event()
    writer_done = threading.Event()
    writer_error: list[BaseException] = []

    def write_provider_reference():
        writer_started.set()
        try:
            with _profile_scope(named_home):
                save_config(proposed, strip_defaults=False)
        except BaseException as exc:
            writer_error.append(exc)
        finally:
            writer_done.set()

    with provider_reference_fence(named_home):
        writer = threading.Thread(target=write_provider_reference)
        writer.start()
        assert writer_started.wait(5)
        assert not writer_done.wait(0.25)
        with _profile_scope(named_home):
            current = read_user_config_raw(named_home / "config.yaml")
            current["display"] = {"skin": "concurrent-skin"}
            save_config(current, strip_defaults=False)

    writer.join(5)
    assert len(writer_error) == 1
    persisted = yaml.safe_load(
        (named_home / "config.yaml").read_text(encoding="utf-8")
    )
    assert persisted["display"] == {"skin": "concurrent-skin"}
    assert "model" not in persisted


def test_custom_provider_definition_writer_uses_provider_fence(provider_profiles):
    _, named_home = provider_profiles
    from oria_core_cli.config import save_config
    from oria_core_cli.provider_auth_lifecycle import _profile_scope
    from oria_core_provider_reference import (
        provider_reference_fence,
        provider_reference_state,
    )

    writer_started = threading.Event()
    writer_done = threading.Event()

    def write_provider_definition():
        writer_started.set()
        with _profile_scope(named_home):
                save_config(
                    {"providers": {"qa-proxy": _provider_entry("QA")}},
                    strip_defaults=False,
                    provider_baseline=provider_reference_state({}),
                )
        writer_done.set()

    with provider_reference_fence(named_home):
        writer = threading.Thread(target=write_provider_definition)
        writer.start()
        assert writer_started.wait(5)
        assert not writer_done.wait(0.25)

    writer.join(5)
    assert writer_done.is_set()


def test_config_unset_provider_reference_uses_provider_fence(provider_profiles):
    _, named_home = provider_profiles
    from oria_core_cli.config import unset_config_value
    from oria_core_cli.provider_auth_lifecycle import _profile_scope
    from oria_core_provider_reference import provider_reference_fence

    config = {
        "providers": {"qa-proxy": _provider_entry("QA")},
        "model": {"provider": "qa-proxy", "default": "qa/model"},
    }
    (named_home / "config.yaml").write_text(
        yaml.safe_dump(config), encoding="utf-8"
    )
    writer_started = threading.Event()
    writer_done = threading.Event()

    def unset_provider_reference():
        writer_started.set()
        with _profile_scope(named_home):
            unset_config_value("model.provider")
        writer_done.set()

    with provider_reference_fence(named_home):
        writer = threading.Thread(target=unset_provider_reference)
        writer.start()
        assert writer_started.wait(5)
        assert not writer_done.wait(0.25)

    writer.join(5)
    assert writer_done.is_set()


def test_session_runtime_lock_rejects_missing_provider(provider_profiles):
    _, named_home = provider_profiles
    from oria_core_state import SessionDB

    db = SessionDB(db_path=named_home / "state.db")
    try:
        db.create_session("session-1", source="desktop", model="test/model")
        with pytest.raises(ValueError, match="provider"):
            db.update_session_runtime_lock(
                "session-1",
                provider="missing-custom",
                model="missing/model",
                confirmed=True,
            )
    finally:
        db.close()


def test_central_config_writer_rejects_provider_state_changed_since_baseline(
    provider_profiles,
):
    _, named_home = provider_profiles
    from oria_core_cli.config import save_config
    from oria_core_cli.provider_auth_lifecycle import _profile_scope
    from oria_core_provider_reference import provider_reference_state

    stale = {
        "providers": {"qa-proxy": _provider_entry("QA")},
        "model": {"provider": "qa-proxy", "default": "qa/model"},
    }
    (named_home / "config.yaml").write_text(
        yaml.safe_dump(stale), encoding="utf-8"
    )
    baseline = provider_reference_state(stale)
    (named_home / "config.yaml").write_text("providers: {}\n", encoding="utf-8")
    stale["display"] = {"skin": "stale-central"}

    with _profile_scope(named_home):
        with pytest.raises(RuntimeError, match="stale"):
            save_config(
                stale,
                strip_defaults=False,
                provider_baseline=baseline,
            )

    persisted = yaml.safe_load(
        (named_home / "config.yaml").read_text(encoding="utf-8")
    )
    assert persisted == {"providers": {}}


def test_central_config_writer_requires_baseline_for_provider_addition(
    provider_profiles,
):
    _, named_home = provider_profiles
    from oria_core_cli.config import save_config
    from oria_core_cli.provider_auth_lifecycle import _profile_scope

    stale = {
        "providers": {"qa-proxy": _provider_entry("QA")},
        "model": {"provider": "qa-proxy", "default": "qa/model"},
        "display": {"skin": "stale-central"},
    }
    (named_home / "config.yaml").write_text("providers: {}\n", encoding="utf-8")

    with _profile_scope(named_home):
        with pytest.raises(RuntimeError, match="baseline"):
            save_config(stale, strip_defaults=False)

    persisted = yaml.safe_load(
        (named_home / "config.yaml").read_text(encoding="utf-8")
    )
    assert persisted == {"providers": {}}


def test_baseline_writer_holds_fence_until_full_document_write(provider_profiles):
    _, named_home = provider_profiles
    from oria_core_provider_reference import (
        provider_config_write_guard,
        provider_reference_fence,
        provider_reference_state,
    )

    initial = {
        "providers": {"qa-proxy": _provider_entry("QA")},
        "display": {"skin": "old"},
    }
    proposed = {
        **initial,
        "display": {"skin": "new"},
    }
    shared = {"config": initial}
    writer_owner = threading.RLock()
    deleting_owner = threading.RLock()  # a different process has its own lock
    writer_entered = threading.Event()
    release_writer = threading.Event()
    delete_done = threading.Event()

    def write_stale_document():
        with provider_config_write_guard(
            named_home,
            proposed,
            owner_lock=writer_owner,
            read_current=lambda: shared["config"],
            baseline=provider_reference_state(initial),
        ):
            writer_entered.set()
            assert release_writer.wait(5)
            shared["config"] = proposed

    def delete_provider():
        assert writer_entered.wait(5)
        with provider_reference_fence(named_home):
            with deleting_owner:
                shared["config"] = {"providers": {}}
        delete_done.set()

    writer = threading.Thread(target=write_stale_document)
    deleter = threading.Thread(target=delete_provider)
    writer.start()
    assert writer_entered.wait(5)
    deleter.start()
    delete_was_blocked = not delete_done.wait(0.25)
    release_writer.set()
    writer.join(5)
    deleter.join(5)

    assert delete_was_blocked
    assert delete_done.is_set()
    assert shared["config"] == {"providers": {}}

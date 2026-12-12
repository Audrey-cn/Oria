"""Atomic persistence contracts for both CLI global model-switch paths."""

from __future__ import annotations

import pytest
import oria_core_yaml as yaml

from oria_core_cli.model_switch import ModelSwitchResult


class _StubCLI:
    agent = None
    model = "old-model"
    provider = "openrouter"
    requested_provider = "openrouter"
    api_key = "sk-old"
    base_url = "https://openrouter.ai/api/v1"
    api_mode = "chat_completions"
    _explicit_api_key = ""
    _explicit_base_url = ""
    conversation_history = []
    _pending_model_switch_note = ""
    _pending_one_turn_model_restore = None

    def _confirm_expensive_model_switch(self, _result) -> bool:
        return True

    def _open_model_picker(self, *_args, **_kwargs):
        raise AssertionError("picker should not open")


def _result() -> ModelSwitchResult:
    return ModelSwitchResult(
        success=True,
        new_model="new-model",
        target_provider="missing-custom",
        provider_changed=True,
        api_key="sk-new",
        base_url="https://new.example.test/v1",
        api_mode="anthropic_messages",
        warning_message="",
        provider_label="Missing custom",
        resolved_via_alias=False,
        capabilities=None,
        model_info=None,
        is_global=True,
    )


def _invoke(entrypoint, monkeypatch, cli_obj, result):
    import cli as cli_mod

    if entrypoint == "typed":
        monkeypatch.setattr("oria_core_cli.model_switch.switch_model", lambda **_kw: result)
        monkeypatch.setattr(
            "oria_core_cli.inventory.load_picker_context",
            lambda: (_ for _ in ()).throw(RuntimeError("no picker context")),
        )
        cli_mod.OriaCoreCLI._handle_model_switch(cli_obj, "/model new-model --global")
    else:
        cli_mod.OriaCoreCLI._apply_model_switch_result(cli_obj, result, True)


@pytest.mark.parametrize("entrypoint", ["typed", "picker"])
def test_cli_global_switch_commits_route_once(entrypoint, monkeypatch, tmp_path):
    import cli as cli_mod

    monkeypatch.setenv("ORIA_CORE_HOME", str(tmp_path))
    initial = {
        "providers": {
            "missing-custom": {
                "name": "Missing custom",
                "api": "https://new.example.test/v1",
                "transport": "anthropic_messages",
                "default_model": "new-model",
                "models": {"new-model": {}},
            }
        },
        "model": {
            "default": "old-model",
            "provider": "openrouter",
            "base_url": "https://openrouter.ai/api/v1",
            "api_mode": "chat_completions",
        },
    }
    (tmp_path / "config.yaml").write_text(
        yaml.safe_dump(initial), encoding="utf-8"
    )
    printed: list[str] = []
    monkeypatch.setattr(cli_mod, "_cprint", lambda value="", **_kw: printed.append(str(value)))
    legacy_writes: list[tuple] = []
    monkeypatch.setattr(
        cli_mod,
        "save_config_value",
        lambda *args: legacy_writes.append(args),
    )
    mutations: list[dict] = []

    def fake_mutate(_home, callback, **_kwargs):
        config = yaml.safe_load(
            (tmp_path / "config.yaml").read_text(encoding="utf-8")
        )
        callback(config)
        mutations.append(config)

    monkeypatch.setattr(
        "oria_core_provider_reference.mutate_profile_config", fake_mutate
    )

    _invoke(entrypoint, monkeypatch, _StubCLI(), _result())

    assert legacy_writes == []
    assert len(mutations) == 1
    assert mutations[0]["model"] == {
        "default": "new-model",
        "provider": "missing-custom",
        "base_url": "https://new.example.test/v1",
        "api_mode": "anthropic_messages",
    }
    assert any("Model switched" in line for line in printed)


@pytest.mark.parametrize("entrypoint", ["typed", "picker"])
def test_cli_global_switch_rejection_is_a_noop_without_success(
    entrypoint, monkeypatch, tmp_path
):
    import cli as cli_mod

    monkeypatch.setenv("ORIA_CORE_HOME", str(tmp_path))
    original = {
        "model": {
            "default": "old-model",
            "provider": "openrouter",
            "base_url": "https://openrouter.ai/api/v1",
            "api_mode": "chat_completions",
        },
        "display": {"skin": "preserve-me"},
    }
    (tmp_path / "config.yaml").write_text(yaml.safe_dump(original), encoding="utf-8")
    printed: list[str] = []
    monkeypatch.setattr(cli_mod, "_cprint", lambda value="", **_kw: printed.append(str(value)))
    cli_obj = _StubCLI()

    _invoke(entrypoint, monkeypatch, cli_obj, _result())

    persisted = yaml.safe_load((tmp_path / "config.yaml").read_text(encoding="utf-8"))
    assert persisted == original
    assert cli_obj.model == "old-model"
    assert cli_obj.provider == "openrouter"
    assert cli_obj.base_url == "https://openrouter.ai/api/v1"
    assert not any("Model switched" in line or "Saved to config" in line for line in printed)
    assert any("failed" in line.lower() for line in printed)

from __future__ import annotations


"""Regression tests for gateway runtime config env-var expansion."""


import json

import pytest

import gateway.run as gateway_run
from agent import secret_scope as ss


def _write_config(home, body: str) -> None:
    (home / "config.yaml").write_text(body, encoding="utf-8")


@pytest.fixture
def gateway_home(monkeypatch, tmp_path):
    monkeypatch.setattr(gateway_run, "_oria_core_home", tmp_path)
    monkeypatch.delenv("ORIA_CORE_PREFILL_MESSAGES_FILE", raising=False)
    monkeypatch.delenv("ORIA_CORE_EPHEMERAL_SYSTEM_PROMPT", raising=False)
    monkeypatch.delenv("ORIA_CORE_GATEWAY_BUSY_INPUT_MODE", raising=False)
    monkeypatch.delenv("ORIA_CORE_RESTART_DRAIN_TIMEOUT", raising=False)
    monkeypatch.delenv("ORIA_CORE_BACKGROUND_NOTIFICATIONS", raising=False)
    return tmp_path


def test_load_prefill_messages_prefers_top_level_over_legacy(monkeypatch, gateway_home):
    top_level = [{"role": "system", "content": "top-level"}]
    legacy = [{"role": "system", "content": "legacy"}]
    (gateway_home / "top.json").write_text(json.dumps(top_level), encoding="utf-8")
    (gateway_home / "legacy.json").write_text(json.dumps(legacy), encoding="utf-8")
    _write_config(
        gateway_home,
        "prefill_messages_file: top.json\n"
        "agent:\n"
        "  prefill_messages_file: legacy.json\n",
    )

    assert gateway_run.GatewayRunner._load_prefill_messages() == top_level


def test_unscoped_multiplex_runtime_config_expands_process_env(
    monkeypatch, gateway_home
):
    payload = [{"role": "system", "content": "multiplex startup"}]
    (gateway_home / "multiplex.json").write_text(
        json.dumps(payload), encoding="utf-8"
    )
    _write_config(
        gateway_home,
        "prefill_messages_file: ${GATEWAY_PREFILL_CONFIG_PATH}\n",
    )
    monkeypatch.setenv("GATEWAY_PREFILL_CONFIG_PATH", "multiplex.json")
    ss.set_multiplex_active(True)
    try:
        assert ss.current_secret_scope() is None
        assert gateway_run.GatewayRunner._load_prefill_messages() == payload
    finally:
        ss.set_multiplex_active(False)


def test_single_profile_runtime_config_keeps_process_env_behavior(
    monkeypatch, gateway_home
):
    payload = [{"role": "system", "content": "single profile"}]
    (gateway_home / "single.json").write_text(json.dumps(payload), encoding="utf-8")
    _write_config(
        gateway_home,
        "prefill_messages_file: ${GATEWAY_PREFILL_CONFIG_PATH}\n",
    )
    monkeypatch.setenv("GATEWAY_PREFILL_CONFIG_PATH", "single.json")
    ss.set_multiplex_active(False)

    assert ss.current_secret_scope() is None
    assert gateway_run.GatewayRunner._load_prefill_messages() == payload

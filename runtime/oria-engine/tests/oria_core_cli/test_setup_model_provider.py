from __future__ import annotations


from oria_core_cli.nous_subscription import NousFeatureState, NousSubscriptionFeatures

from oria_core_provider_reference import mutate_profile_config

from oria_core_cli.config import get_config_path, load_config, save_config, save_env_value

"""Regression tests for interactive setup provider/model persistence.

Since setup_model_provider delegates to select_provider_and_model()
from oria_core_cli.main, these tests mock the delegation point and verify
that the setup wizard correctly syncs config from disk after the call.
"""


from oria_core_cli.config import load_config, save_config
from oria_core_cli.setup import _print_setup_summary, setup_model_provider


def _clear_provider_env(monkeypatch):
    for key in (
        "ORIA_CORE_INFERENCE_PROVIDER",
        "OPENAI_BASE_URL",
        "OPENAI_API_KEY",
        "OPENROUTER_API_KEY",
        "GITHUB_TOKEN",
        "GH_TOKEN",
        "GLM_API_KEY",
        "KIMI_API_KEY",
        "MINIMAX_API_KEY",
        "MINIMAX_CN_API_KEY",
        "ANTHROPIC_TOKEN",
        "ANTHROPIC_API_KEY",
    ):
        monkeypatch.delenv(key, raising=False)


def _write_aux_config(task="compression", provider="gemini", model_name="gemini-2.5-flash"):
    """Simulate the aux picker writing a task override to disk."""
    def _write(cfg):
        aux = cfg.setdefault("auxiliary", {})
        entry = aux.setdefault(task, {})
        entry["provider"] = provider
        entry["model"] = model_name

    mutate_profile_config(get_config_path().parent, _write)


def test_setup_model_provider_preserves_auxiliary_choices_written_by_picker(tmp_path, monkeypatch):
    """Aux choices made inside oria-core setup must survive the wizard's final save."""
    monkeypatch.setenv("ORIA_CORE_HOME", str(tmp_path))
    _clear_provider_env(monkeypatch)

    config = load_config()
    assert config["auxiliary"]["compression"]["provider"] == "auto"

    def fake_select():
        _write_aux_config("compression", "gemini", "gemini-2.5-flash")

    monkeypatch.setattr("oria_core_cli.main.select_provider_and_model", fake_select)

    setup_model_provider(config, quick=True)
    save_config(config)  # mirrors run_setup_wizard(section="model") final save

    reloaded = load_config()
    compression = reloaded["auxiliary"]["compression"]
    assert compression["provider"] == "gemini"
    assert compression["model"] == "gemini-2.5-flash"


def test_setup_summary_local_browser_unavailable_without_chromium(
    tmp_path, monkeypatch, capsys
):
    """End-to-end: browser-harness present but no Chromium in local mode must
    render as unavailable with an install hint — not a false 'available'.

    Unlike the mocked-feature tests above, this drives the real
    ``get_nous_subscription_features`` so the surface stays aligned with the
    launcher's Chromium selection (``oria_core_cli.browser_runtime.chromium_executable``).
    """
    monkeypatch.setenv("ORIA_CORE_HOME", str(tmp_path))
    _clear_provider_env(monkeypatch)

    cfg = load_config()
    browser_cfg = cfg.get("browser")
    if not isinstance(browser_cfg, dict):
        browser_cfg = {}
        cfg["browser"] = browser_cfg
    browser_cfg["cloud_provider"] = "local"
    save_config(cfg)

    # Only stub the readiness probes; the feature resolver itself is real.
    monkeypatch.setattr("oria_core_cli.nous_subscription._has_browser_harness", lambda: True)
    monkeypatch.setattr(
        "oria_core_cli.nous_subscription.get_nous_portal_account_info",
        lambda *a, **k: None,
    )
    monkeypatch.setattr("oria_core_cli.browser_runtime.chromium_executable", lambda **_kw: None)
    monkeypatch.setattr(
        "agent.auxiliary_client.get_available_vision_backends", list
    )

    _print_setup_summary(load_config(), tmp_path)
    output = capsys.readouterr().out

    assert "Browser Automation (Local browser)" not in output
    assert "oria-core pm install chromium" in output


def _write_model_config(provider, base_url="", model_name="test-model"):
    """Simulate what a _model_flow_* function writes to disk."""
    def _write(cfg):
        m = cfg.get("model")
        if not isinstance(m, dict):
            m = {"default": m} if m else {}
            cfg["model"] = m
        m["provider"] = provider
        if base_url:
            m["base_url"] = base_url
        else:
            m.pop("base_url", None)
        if model_name:
            m["default"] = model_name
        m.pop("api_mode", None)

    mutate_profile_config(get_config_path().parent, _write)

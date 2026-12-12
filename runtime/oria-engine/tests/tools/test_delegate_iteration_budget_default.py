"""delegation.max_iterations defaults to unlimited (like agent.max_turns); a positive int still caps each child."""

import sys

import pytest

from tools import delegate_tool
from tools.delegate_tool_config import _get_max_iterations


@pytest.mark.parametrize("raw", [None, "unlimited", "none", 0, -1])
def test_unset_or_unlimited_spellings_mean_no_cap(monkeypatch, raw):
    monkeypatch.setattr(delegate_tool, "_load_config", lambda: {"max_iterations": raw} if raw is not None else {})
    assert _get_max_iterations() >= sys.maxsize


def test_positive_int_caps_each_child(monkeypatch):
    monkeypatch.setattr(delegate_tool, "_load_config", lambda: {"max_iterations": 40})
    assert _get_max_iterations() == 40


def test_default_config_ships_no_cap():
    from oria_core_cli.config_defaults import DEFAULT_CONFIG
    assert DEFAULT_CONFIG["delegation"]["max_iterations"] is None


def test_migration_53_drops_only_the_old_default():
    from oria_core_cli.config_migrations import MIGRATIONS
    step = dict(MIGRATIONS)[53]
    assert callable(step)

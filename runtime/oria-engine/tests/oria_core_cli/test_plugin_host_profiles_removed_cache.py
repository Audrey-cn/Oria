"""v0.23.5: a provider extraction cache must not recreate removed profile homes."""

import shutil
from pathlib import Path

import pytest

from oria_core_cli import plugin_host_profiles as profiles


@pytest.fixture
def profile_home(tmp_path, monkeypatch):
    home = tmp_path / ".oria-core" / "profiles" / "worker"
    home.mkdir(parents=True)
    (home / "config.yaml").write_text("{}\n")
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    monkeypatch.setenv("ORIA_CORE_HOME", str(home))
    return home


@pytest.mark.parametrize("action", ["remove", "rename", "tombstone"])
def test_extraction_does_not_recreate_a_profile_removed_during_import(profile_home, monkeypatch, action):
    from oria_core_constants import mark_named_profile_deleted

    plugin = profile_home / "plugins" / "provider"
    plugin.mkdir(parents=True)
    (plugin / "__init__.py").write_text("# provider\n")
    payload = {"profiles": []}

    def extract(*args):
        if action == "remove":
            shutil.rmtree(profile_home)
        elif action == "rename":
            profile_home.rename(profile_home.with_name("renamed"))
        else:
            mark_named_profile_deleted(profile_home)
        return payload

    monkeypatch.setattr(profiles, "_extract", extract)
    assert profiles._cached_extraction(plugin, "provider") == payload
    assert not (profile_home / "cache").exists()
    if action != "tombstone":
        assert not profile_home.exists()


def test_live_profile_still_caches_extraction(profile_home, monkeypatch):
    plugin = profile_home / "plugins" / "provider"
    plugin.mkdir(parents=True)
    (plugin / "__init__.py").write_text("# provider\n")
    calls = []

    def extract(*args):
        calls.append(args)
        return {"profiles": []}

    monkeypatch.setattr(profiles, "_extract", extract)
    assert profiles._cached_extraction(plugin, "provider") == {"profiles": []}
    assert profiles._cached_extraction(plugin, "provider") == {"profiles": []}
    assert len(calls) == 1

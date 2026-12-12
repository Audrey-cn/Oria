"""Profile extraction must not write bytecode into the vendored runtime."""

import subprocess
import sys
from pathlib import Path

import pytest

from oria_core_cli import plugin_host_profiles


@pytest.mark.parametrize("contract", ["argv", "env"])
def test_profile_extraction_forbids_bytecode(tmp_path, monkeypatch, contract):
    home = tmp_path / "hermes-home"
    home.mkdir()
    monkeypatch.setenv("ORIA_CORE_HOME", str(home))
    monkeypatch.setenv("PYTHONDONTWRITEBYTECODE", "0")
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    captured = {}

    def capture_run(argv, **kwargs):
        captured.update(argv=argv, env=kwargs["env"])
        return subprocess.CompletedProcess(argv, 0, stdout=b'{"profiles": []}', stderr=b"")

    monkeypatch.setattr(plugin_host_profiles.subprocess, "run", capture_run)

    assert plugin_host_profiles._extract(tmp_path / "plugin", "_bytecode_probe") == {"profiles": []}

    argv = captured["argv"]
    assert "-I" not in argv
    options = argv[argv.index(sys.executable) + 1:argv.index("-m")]
    assert "-P" in options
    assert captured["env"]["PYTHONPATH"] == str(Path(plugin_host_profiles.__file__).resolve().parents[1])
    if contract == "argv":
        assert "-B" in options
    else:
        assert captured["env"].get("PYTHONDONTWRITEBYTECODE") == "1"

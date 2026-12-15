"""Desktop WhatsApp first-use pairing with an offline fixture child."""

import hashlib
import json
from pathlib import Path
import sys
import time

import pytest

from tui_gateway import messaging_onboarding as login, whatsapp_onboarding as wa

KEY = "c" * 32
BRIDGE = """
import os, json, sys, time
from pathlib import Path
assert sys.argv[1:4] == ["--pair-only", "--pair-json", "--session"]
session = Path(sys.argv[4])
assert session.parent == Path(os.environ["HOME"]) == Path(os.environ["ORIA_CORE_HOME"])
assert "ROOT_PRIVATE" not in os.environ and "NODE_OPTIONS" not in os.environ
assert os.environ["WHATSAPP_MODE"] == "self-chat"
Path(__file__).with_name("scratch").write_text(str(session.parent))
def emit(**item):
    print(json.dumps(item),flush=True)
emit(event="qr",qr="2@abcdefghi,abc,123,def")
time.sleep(0.2)
emit(event="qr",qr="2@abcdefghj,abc,123,def")
time.sleep(0.25)
jid = "15555550001:4@s.whatsapp.net"
emit(event="connected",user={"id":jid})
time.sleep(0.2)
(session / "creds.json").write_text(json.dumps({"me":{"id":jid},"noiseKey":"mock","signedIdentityKey":"mock"}))
(session / "pre-key-1.json").write_text("{}")
"""


@pytest.fixture
def home(tmp_path, monkeypatch):
    root = tmp_path / "core"
    profile = root / "profiles/work"
    profile.mkdir(parents=True)
    (profile / ".env").write_text("OTHER=value\n")
    (profile / "config.yaml").write_text("{}\n")
    monkeypatch.setenv("ORIA_CORE_HOME", str(root))
    monkeypatch.setenv("ORIA_CORE_GATEWAY_LOCK_DIR", str(tmp_path / "locks"))
    monkeypatch.setenv("ROOT_PRIVATE", "launch-secret")
    monkeypatch.setenv("NODE_OPTIONS", "untrusted")
    bridge = tmp_path / "bridge.py"
    bridge.write_text(BRIDGE)
    monkeypatch.setattr(wa, "bridge_command", lambda: (sys.executable, bridge))
    yield profile
    for item in list(login._sessions.values()):
        login._forget(item)


def call(action):
    return login.onboarding("work", "whatsapp", KEY, action)


def wait(status, *, suffix=""):
    deadline = time.monotonic() + 6
    while time.monotonic() < deadline:
        result = call("status")
        if result["status"] == status and result.get("url", "").endswith(suffix):
            return result
        assert result["status"] in ("starting", "waiting", "scanned")
        time.sleep(0.015)
    pytest.fail("Unexpected pairing state")


def test_fresh_pair_and_save_only_after_verification(home, tmp_path):
    assert call("start")["status"] == "starting"
    wait("waiting", suffix="i,abc,123,def")
    wait("waiting", suffix="j,abc,123,def")
    wait("scanned")
    with pytest.raises(ValueError):
        call("apply")
    result = wait("ready")
    assert result["identity"] == "15555550001"
    assert "mock" not in json.dumps(result)
    assert not Path((tmp_path / "scratch").read_text()).exists()
    assert not (home / wa._SESSION).exists()
    assert (home / ".env").read_text() == "OTHER=value\n"
    assert call("apply")["status"] == "saved"
    assert call("apply")["status"] == "expired"
    assert (home / wa._SESSION / "creds.json").is_file()
    assert (home / wa._SESSION / "pre-key-1.json").is_file()
    env = (home / ".env").read_text()
    for setting in (
        "MODE=self-chat",
        "ALLOWED_USERS=15555550001",
        "ENABLED=true",
        "DM_POLICY=allowlist",
    ):
        assert "WHATSAPP_" + setting in env
    assert not (tmp_path / "core/.env").exists()
    with pytest.raises(ValueError):
        call("start")


@pytest.mark.parametrize(
    "reason", ["existing", "link", "managed", "save-failure", "changed", "busy"]
)
def test_recheck_and_rollback(home, tmp_path, monkeypatch, reason):
    call("start")
    wait("ready")
    if reason == "existing":
        (home / wa._SESSION).mkdir(parents=True)
        (home / wa._SESSION / "creds.json").write_text("original")
    elif reason == "link":
        (home / "platforms").symlink_to(tmp_path, target_is_directory=True)
    elif reason == "busy":
        from gateway import status

        monkeypatch.setattr(status, "acquire_scoped_lock", lambda *a, **k: (False, {}))
    elif reason == "changed":
        (home / ".env").write_text("WHATSAPP_MODE=bot\n")
    elif reason == "managed":
        monkeypatch.setattr(wa.config, "env_write_refusal", lambda *args: "managed")
    else:

        def fail(*args):
            raise ValueError("Could not update restart marker")

        monkeypatch.setattr(wa.messaging, "_mark_restart_required", fail)
    before = (home / ".env").read_bytes()
    with pytest.raises((ValueError, PermissionError, RuntimeError)):
        call("apply")
    assert not login._sessions
    assert (home / ".env").read_bytes() == before
    assert (home / "config.yaml").read_text() == "{}\n"
    if reason == "existing":
        assert (home / wa._SESSION / "creds.json").read_text() == "original"
    else:
        assert not (home / wa._SESSION).exists()


@pytest.mark.parametrize("action", ["cancel", "expire"])
def test_cancel_pending(home, tmp_path, action):
    call("start")
    wait("waiting")
    if action == "expire":
        login._sessions[KEY].until = 0
    else:
        call("cancel")
    assert call("apply")["status"] == "expired"
    scratch = Path((tmp_path / "scratch").read_text())
    deadline = time.monotonic() + 3
    while scratch.exists() and time.monotonic() < deadline:
        time.sleep(0.02)
    assert not scratch.exists()
    assert not (home / wa._SESSION).exists()


def test_missing_bridge(home, monkeypatch):
    def missing():
        raise wa.MissingBridge

    monkeypatch.setattr(wa, "bridge_command", missing)
    assert call("start")["status"] == "bridge_missing"
    assert not login._sessions


@pytest.mark.parametrize("failure", ["mismatch", "exit", "untrusted-qr", "symlink"])
def test_reject_invalid_device(home, tmp_path, failure):
    script = BRIDGE.replace("time.sleep(0.2)", "").replace("time.sleep(0.25)", "")
    if failure == "mismatch":
        script = script.replace('{"me":{"id":jid}', '{"me":{"id":"other"}')
    elif failure == "exit":
        script += "sys.exit(2)\n"
    elif failure == "untrusted-qr":
        script = script.replace("2@abcdefghi,abc,123,def", "https://invalid.example")
    else:
        script += "(session / 'bad.json').symlink_to(__file__)\n"
    (tmp_path / "bridge.py").write_text(script)
    call("start")
    assert wait("failed")["status"] == "failed"
    assert not (home / wa._SESSION).exists()
    assert (home / ".env").read_text() == "OTHER=value\n"


def test_bridge_requires_managed_node_and_prepared_dependencies(monkeypatch, tmp_path):
    from pm import current_target, get_package, paths

    monkeypatch.setattr(wa, "packaged_bridge_node", lambda: None)
    bridge = tmp_path.resolve() / "bridge"
    modules = bridge / "node_modules"
    modules.mkdir(parents=True)
    monkeypatch.setattr(wa, "_BRIDGE", bridge)
    monkeypatch.setattr(wa, "find_spec", lambda name: name == "aiohttp")
    monkeypatch.setattr(wa, "spawn_owned", lambda *a, **kw: pytest.fail("spawned"))
    monkeypatch.setattr(wa, "check_paths", lambda *a: pytest.fail("profile read"))
    for file in (
        "bridge.js",
        "bridge_helpers.js",
        "allowlist.js",
        "outbound_ids.js",
        "owner_message_gate.js",
        "package.json",
    ):
        (bridge / file).write_text("{}")
    for package in (
        "@whiskeysockets/baileys",
        "@hapi/boom",
        "express",
        "pino",
        "qrcode-terminal",
    ):
        (modules / package).mkdir(parents=True)
        (modules / package / "package.json").write_text("{}")
    stamp = modules / ".hermes-pkg-hash"
    stamp.write_text(hashlib.sha256(b"{}").hexdigest()[:16])

    root = tmp_path / "runtime"
    root.mkdir()
    monkeypatch.setenv("ORIA_CORE_RUNTIME_DIR", str(root))
    target = current_target()
    lock = root / "lock.json"
    monkeypatch.setattr(paths, "lockfile_path", lambda: lock)
    pin = {"version": "26", "artifacts": {target: {"sha256": "a" * 64}}}
    lock.write_text(json.dumps({"schema": 1, "packages": {"node": pin}}))
    facts = root / "facts.json"
    facts.write_text("malformed")
    with pytest.raises(wa.MissingBridge):
        wa.bridge_command()
    assert not facts.with_suffix(".corrupt").exists()
    node = get_package("node").binary(root / "node", target)
    node.parent.mkdir(parents=True)
    node.touch()
    fact = {"version": "26", "entry": "node", "target": target, "artifacts": ["a" * 64]}
    facts.write_text(json.dumps({"schema": 1, "packages": {"node": fact}}))
    if sys.platform != "win32":
        node.chmod(0o644)
        with pytest.raises(wa.MissingBridge):
            wa.bridge_command()
        assert node.stat().st_mode & 0o111 == 0
    node.chmod(0o755)
    assert wa.bridge_command() == (str(node), bridge / "bridge.js")
    stamp.write_text("outdated")
    with pytest.raises(wa.MissingBridge):
        wa.bridge_command()


def test_never_borrows_launch_secrets_for_another_profile(home, monkeypatch):
    monkeypatch.setenv("WHATSAPP_MODE", "bot")
    with pytest.raises(ValueError):
        login.onboarding("default", "whatsapp", KEY, "start")
    call("start")
    wait("ready")
    call("cancel")
    assert not (home / wa._SESSION).exists()
    assert (home / ".env").read_text() == "OTHER=value\n"


def test_refuses_profile_substitution(home):
    call("start")
    wait("ready")
    home.rename(home.with_name("original"))
    home.mkdir()
    (home / "config.yaml").write_text("{}\n")
    with pytest.raises(ValueError):
        call("apply")
    assert not (home / wa._SESSION).exists()
    assert not (home / ".env").exists()


def test_rolls_back_when_key_copy_fails(home, monkeypatch):
    call("start")
    wait("ready")
    original = Path.open

    def simulate_disk_full(path, *args, **kwargs):
        if path.name == "creds.json":
            raise OSError("no space")
        return original(path, *args, **kwargs)

    monkeypatch.setattr(Path, "open", simulate_disk_full)
    with pytest.raises(OSError):
        call("apply")
    assert not (home / wa._SESSION).exists()
    assert (home / ".env").read_text() == "OTHER=value\n"
    assert (home / "config.yaml").read_text() == "{}\n"
    assert not wa.messaging._restart_marker_path(home).exists()


def test_packaged_node_uses_isolated_electron_env(home, tmp_path, monkeypatch):
    monkeypatch.setattr(wa, "packaged_bridge_node", lambda: sys.executable)
    script = BRIDGE.replace(
        "import os, json, sys, time",
        """import os, json, sys, time
assert os.environ.get('ELECTRON_RUN_AS_NODE') == '1'""",
    )
    (tmp_path / "bridge.py").write_text(script)
    call("start")
    wait("ready")
    call("cancel")
    assert not (home / wa._SESSION).exists()

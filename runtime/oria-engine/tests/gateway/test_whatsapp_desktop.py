"""Only the desktop bundle may launch the verified bridge under Electron."""

import hashlib
import sys

import pytest

from gateway.platforms import whatsapp_common as common
from plugins.platforms.whatsapp import adapter


@pytest.fixture
def bundle(tmp_path, monkeypatch):
    install = tmp_path.resolve()
    runtime = install / "Resources" / "oria-engine"
    core = runtime / "core"
    bridge = core / "scripts" / "whatsapp-bridge"
    modules = bridge / "node_modules"
    modules.mkdir(parents=True)
    binary = install / {"win32": "Oria.exe", "darwin": "MacOS/Oria"}.get(sys.platform, "oria")
    binary.parent.mkdir(exist_ok=True)
    binary.touch(mode=0o755)
    (runtime / "source-artifact.json").write_text("{}")
    (bridge / "package.json").write_bytes(b"test")
    (modules / ".hermes-pkg-hash").write_text(hashlib.sha256(b"test").hexdigest()[:16])
    monkeypatch.setattr(common, "__file__", str(core / "gateway/platforms/whatsapp_common.py"))
    monkeypatch.setattr(adapter, "__file__", str(core / "plugins/platforms/whatsapp/adapter.py"))
    monkeypatch.setattr(sys, "executable", str(runtime / "python/bin/oria"))
    return bridge, binary


def test_bundled_node_does_not_consult_path_or_mirror_the_bridge(bundle, monkeypatch):
    bridge, binary = bundle
    monkeypatch.setattr(adapter, "find_node_executable", lambda *_: pytest.fail("PM invoked"))
    assert common.packaged_bridge_node() == str(binary)
    assert common.resolve_whatsapp_bridge_dir() == bridge
    assert adapter.check_whatsapp_requirements()
    (bridge / "package.json").write_text("changed")
    assert common.packaged_bridge_node() is None


def test_unbundled_interpreter_never_uses_adjacent_executable(bundle, monkeypatch):
    _, binary = bundle
    monkeypatch.setattr(sys, "executable", str(binary.parent / "python"))
    assert common.packaged_bridge_node() is None


@pytest.mark.asyncio
async def test_bundled_launch_has_private_node_mode_and_no_host_options(bundle, monkeypatch):
    from unittest.mock import AsyncMock, MagicMock

    bridge, binary = bundle
    instance = MagicMock()
    instance._runtime_status_platform_key = ""
    instance._bridge_script = str(bridge / "bridge.js")
    instance._session_path = bridge.parent / "test-session"
    instance._bridge_probe_timed_out = False
    instance._foreign_bridge_session = False
    instance._reuse_running_bridge = AsyncMock(return_value=False)
    instance._wait_for_bridge = AsyncMock(return_value=False)
    instance._bridge_env.return_value = {"NODE_PATH": "outside", "Node_options": "outside"}
    monkeypatch.setattr(adapter, "find_node_executable", lambda *_: pytest.fail("PM invoked"))
    monkeypatch.setattr(adapter, "_kill_stale_bridge_by_pidfile", lambda *_: None)
    monkeypatch.setattr(adapter, "_kill_port_process", lambda *_: None)
    instance._wait_bridge_port_free = AsyncMock(return_value=True)

    class Captured(BaseException):
        pass

    def capture(cmd, log, env):
        log.close()
        assert cmd[:2] == [str(binary), str(bridge / "bridge.js")]
        assert env == {"ELECTRON_RUN_AS_NODE": "1"}
        raise Captured

    monkeypatch.setattr(adapter, "_spawn_bridge_process", capture)
    with pytest.raises(Captured):
        await adapter.WhatsAppAdapter.connect(instance)

import json
import sys
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "runtime/oria-engine"))
from tools import oria_settings
from tools.registry import registry
from toolsets import TOOLSETS


def test_registered_tools_use_current_private_descriptor(tmp_path, monkeypatch):
    descriptor = tmp_path / "settings-bridge.json"
    monkeypatch.setenv("ORIA_SETTINGS_BRIDGE_FILE", str(descriptor))
    assert not oria_settings._available()
    with patch.object(oria_settings.http.client, "HTTPConnection") as connect:
        response = connect.return_value.getresponse.return_value
        response.status = 200
        for port, tool, args, reply in [
            (41601, "oria_settings_get", {}, {"ok": True, "settings": {"theme": "dark"}}),
            (41602, "oria_settings_set", {"patch": {"runMode": "free"}},
             {"ok": False, "requires_confirmation": True, "error": "Use an oria-proposal card"}),
        ]:
            token = ("%064x" % port)
            descriptor.write_text(json.dumps({"port": port, "token": token}))
            assert tool in TOOLSETS["desktop_ui"]["tools"]
            assert registry.get_entry(tool).check_fn()
            response.read.return_value = json.dumps(reply).encode()
            assert json.loads(registry.dispatch(tool, args)) == reply
            connect.assert_called_with("127.0.0.1", port, timeout=5)
            method, path, body, headers = connect.return_value.request.call_args.args
            assert (method, path, json.loads(body)) == ("POST", "/" + tool, args)
            assert headers["Authorization"] == "Bearer " + token


def test_invalid_descriptor_fails_closed(tmp_path, monkeypatch):
    descriptor = tmp_path / "settings-bridge.json"
    descriptor.write_text(json.dumps({"port": 90000, "token": "secret-value"}))
    monkeypatch.setenv("ORIA_SETTINGS_BRIDGE_FILE", str(descriptor))
    with patch.object(oria_settings.http.client, "HTTPConnection") as connect:
        result = registry.dispatch("oria_settings_get", {})
        assert "unavailable" in json.loads(result)["error"]
        assert "secret-value" not in result
        connect.assert_not_called()

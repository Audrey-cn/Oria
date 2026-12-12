"""Desktop preferences on the local Oria instance. Re-read the private
descriptor for each call because the gateway can outlive the Electron process.
"""
import http.client
import json
import os
import re
from pathlib import Path

from tools.registry import registry, tool_error


def _available():
    name = os.environ.get("ORIA_SETTINGS_BRIDGE_FILE")
    return bool(name and Path(name).is_file())


def _call(tool, args):
    connection = None
    try:
        descriptor = json.loads(Path(os.environ["ORIA_SETTINGS_BRIDGE_FILE"]).read_text("utf-8"))
        port, token = descriptor["port"], descriptor["token"]
        if type(port) is not int or not 0 < port < 65536 or not re.fullmatch(r"[0-9a-f]{64}", token):
            raise ValueError("Invalid descriptor")
        # A fixed loopback host, no environment proxy and no redirects.
        connection = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
        connection.request("POST", "/" + tool, json.dumps(args).encode(),
                           {"Authorization": "Bearer " + token, "Content-Type": "application/json"})
        response = connection.getresponse()
        if response.status == 200:
            return json.dumps(json.loads(response.read(16384)), ensure_ascii=False)
    except (OSError, KeyError, ValueError, TypeError, http.client.HTTPException):
        pass
    finally:
        if connection is not None:
            connection.close()
    return tool_error("Oria desktop settings are unavailable. Open the desktop app and retry.")


def _choices(*values):
    return {"type": "string", "enum": list(values)}


_patch_properties = {
    "theme": _choices("auto", "light", "dark"),
    "appearanceAccentPreset": _choices("graphite", "ocean", "teal", "amber", "violet"),
    "accentColor": _choices("monochrome", "blue", "amber", "emerald", "violet"),
    "textContrast": _choices("soft", "high"),
    "language": _choices("zh", "en"),
    "threadDetailLevel": _choices("compact", "normal", "full"),
    "windowCloseBehavior": _choices("keep_daemon", "quit_with_window"),
    "fontSize": {"type": "integer", "minimum": 10, "maximum": 20, "description": "Editor font size in pixels."},
    **{name: {"type": "boolean"} for name in (
        "inAppNotifications", "systemNotifications", "showLineNumbers", "fontSmoothing",
        "reduceMotion", "showProjectsInSidebar", "showChatGroupTitleInSidebar",
    )},
}


for _name, _description, _properties in [
    ("oria_settings_get", "Read safe desktop preferences and read-only capability flags.", {}),
    ("oria_settings_set", "Change desktop preferences using their names from oria_settings_get. "
     "Restricted settings require an oria-proposal card.", {
         "patch": {"type": "object", "properties": _patch_properties, "additionalProperties": False}}),
]:
    registry.register(
        name=_name, toolset="desktop_ui", check_fn=_available,
        schema={"name": _name, "description": _description,
                "parameters": {"type": "object", "properties": _properties,
                               "required": list(_properties), "additionalProperties": False}},
        handler=lambda args, _tool=_name, **kw: _call(_tool, args),
    )

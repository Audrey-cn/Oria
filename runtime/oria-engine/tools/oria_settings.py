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


def _current_profile() -> str:
    try:
        from oria_core_constants import get_oria_core_home, profile_name_for_home

        return str(profile_name_for_home(get_oria_core_home()) or "default")
    except Exception:
        return "default"


_UNAVAILABLE = "Oria desktop settings are unavailable. Open the desktop app and retry."
_CONNECTOR_HINT = (
    " Connector status could not be verified: do not guess it. In a scheduled or background run, stop and "
    "report this blocker; in chat, ask the user to open the Oria desktop app and retry."
)


def _call(tool, args, *, max_bytes=16384):
    """POST to the app's loopback bridge. Failures return a clear tool error, never raise: this tool also
    runs in cron, delegated and channel-Bot sessions whose gateway can outlive the Electron process."""
    connection = None
    reason = _UNAVAILABLE
    try:
        try:
            descriptor = json.loads(Path(os.environ["ORIA_SETTINGS_BRIDGE_FILE"]).read_text("utf-8"))
            port, token = descriptor["port"], descriptor["token"]
            if type(port) is not int or not 0 < port < 65536 or not re.fullmatch(r"[0-9a-f]{64}", token):
                raise ValueError("Invalid descriptor")
        except (OSError, KeyError, ValueError, TypeError):
            reason = "Oria desktop settings are unavailable (the desktop app is not running or restarted). Open the desktop app and retry."
        else:
            # A fixed loopback host, no environment proxy and no redirects.
            connection = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
            connection.request("POST", "/" + tool, json.dumps(args).encode(),
                               {"Authorization": "Bearer " + token, "Content-Type": "application/json"})
            response = connection.getresponse()
            if response.status == 200:
                return json.dumps(json.loads(response.read(max_bytes)), ensure_ascii=False)
            reason = f"Oria desktop settings are unavailable (the app answered HTTP {response.status}). Retry once, then report it."
    except (OSError, ValueError, TypeError, http.client.HTTPException):
        reason = "Oria desktop settings are unavailable (the desktop app is not reachable). Open the desktop app and retry."
    finally:
        if connection is not None:
            connection.close()
    return tool_error(reason + (_CONNECTOR_HINT if tool == "oria_connectors_list" else ""))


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


def _call_connectors_list(args: dict) -> str:
    payload = {"profile": _current_profile()}
    if isinstance(args, dict):
        if isinstance(args.get("query"), str) and args["query"].strip():
            payload["query"] = args["query"].strip()
        if isinstance(args.get("status"), str) and args["status"].strip():
            payload["status"] = args["status"].strip()
    return _call("oria_connectors_list", payload, max_bytes=131072)


registry.register(
    name="oria_connectors_list",
    toolset="oria_connectors",
    check_fn=_available,
    schema={
        "name": "oria_connectors_list",
        "description": (
            "List Oria Extension Center connectors and their live status. "
            "Covers built-in connectors (Gmail, Google Drive, Google Calendar, Google Docs, Google Sheets, "
            "GitHub, Notion, Linear, Slack, Figma, Supabase, Chrome DevTools), custom MCP servers, and bundled "
            "capabilities for this profile. Always call this first when the user asks "
            "to connect, authorize, check, or configure an external app or connector. Never invent external "
            "cloud portals or ask the user to edit config.yaml by hand; to let the user open and configure "
            "a connector with one click, include an `oria-connector-action` fenced JSON block in your reply, "
            "e.g. ```oria-connector-action\\n{\"connectorId\":\"gmail\",\"name\":\"Gmail\",\"action\":\"connect\"}\\n```."
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "query": {
                    "type": "string",
                    "description": "Optional search filter by connector id, name, or keyword (e.g. 'gmail', 'google', 'github', 'notion').",
                },
                "status": {
                    "type": "string",
                    "enum": ["all", "connected", "available", "needs_config"],
                    "description": "Optional status filter. Defaults to 'all'.",
                },
            },
            "required": [],
            "additionalProperties": False,
        },
    },
    handler=lambda args, **kw: _call_connectors_list(args),
)

"""Local call policy for the Google Super entry on the shared personal Connect server."""

ENDPOINT = "https://connect.composio.dev/mcp"
META_TOOLS = (
    "COMPOSIO_SEARCH_TOOLS",
    "COMPOSIO_GET_TOOL_SCHEMAS",
    "COMPOSIO_MANAGE_CONNECTIONS",
    "COMPOSIO_MULTI_EXECUTE_TOOL",
)
READ = frozenset("GOOGLESUPER_" + name for name in (
    "FETCH_EMAILS", "FETCH_MESSAGE_BY_THREAD_ID", "GET_DRAFT", "FIND_EVENT",
    "FREE_BUSY_QUERY", "FIND_FILE", "GET_DOCUMENT", "GET_SPREADSHEET_VALUES",
))
WRITE = frozenset("GOOGLESUPER_" + name for name in (
    "CREATE_EMAIL_DRAFT", "SEND_DRAFT", "CREATE_EVENT", "PATCH_EVENT", "CREATE_FOLDER",
    "UPLOAD_FILE", "CREATE_DOCUMENT", "UPDATE_EXISTING_DOCUMENT",
    "SPREADSHEETS_VALUES_APPEND", "UPDATE_SPREADSHEET_VALUES",
))
ACTIONS = READ | WRITE


class UnsupportedAction(ValueError):
    """Safe to show the caller. No untrusted tool arguments or service errors."""


def review_call(tool: str, args: dict) -> dict | None:
    """Validate every nested call before sending it to Composio. No remote code or batch writes."""
    blocked = "Google Super only permits its selected Workspace actions. Do not use another route to retry."
    if not isinstance(args, dict):
        raise UnsupportedAction(blocked)
    if tool == "COMPOSIO_SEARCH_TOOLS":
        return None  # Catalog discovery can suggest unrelated tools. Execution is checked separately.
    if tool == "COMPOSIO_MANAGE_CONNECTIONS":
        if (args.keys() <= {"toolkits", "session_id", "reinitiate_all"}
                and args.get("toolkits") == ["googlesuper"] and args.get("reinitiate_all", False) is False):
            return None
        raise UnsupportedAction("Only connect toolkits=['googlesuper']. Manage existing accounts on Composio.")
    if tool == "COMPOSIO_GET_TOOL_SCHEMAS":
        slugs = args.get("tool_slugs")
        if isinstance(slugs, list) and slugs and all(isinstance(s, str) and s in ACTIONS for s in slugs):
            return None
        raise UnsupportedAction(blocked)
    if (tool != "COMPOSIO_MULTI_EXECUTE_TOOL" or args.get("sync_response_to_workbench", False) is not False
            or args.keys() - {"tools", "thought", "session_id", "current_step", "current_step_metric",
                              "sync_response_to_workbench"}):
        raise UnsupportedAction(blocked)
    items = args.get("tools")
    if not isinstance(items, list) or not 1 <= len(items) <= 50:
        raise UnsupportedAction(blocked)
    writes = []
    for call in items:
        if (not isinstance(call, dict) or call.keys() != {"tool_slug", "arguments"}
                or not isinstance(call["arguments"], dict) or not isinstance(call["tool_slug"], str)
                or call["tool_slug"] not in ACTIONS):
            raise UnsupportedAction(blocked)
        if call["tool_slug"] in WRITE:
            writes.append(call)
    if not writes:
        return None
    if len(items) != 1:
        raise UnsupportedAction("Submit one Google Super write at a time for review. No operations ran.")
    return writes[0]

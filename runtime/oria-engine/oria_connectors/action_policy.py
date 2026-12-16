"""One-call approval policy for Oria catalog routes. Browser sign-in is never a grant."""
from __future__ import annotations

import re
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

from oria_connectors import google_super

# Storefront-only and alternative account routes. A same-named custom server does
# not inherit a catalog tool's permissions or a claim that it is read-only.
_WORKSPACE = {"gmail": "gmail", "google-drive": "drive", "google-calendar": "calendar",
              "google-docs": "docs", "google-sheets": "sheets"}
_WORKSPACE_READS = {
    "gmail": {"search_threads", "get_thread", "get_message", "list_labels", "list_drafts", "get_draft"},
    "google-drive": {"search_files", "list_recent_files", "read_file_content", "get_file_metadata",
                     "get_file_permissions", "list_file_revisions", "list_shared_drives", "get_shared_drive_metadata"},
    "google-calendar": {"list_calendars", "list_events", "get_event", "search_events", "suggest_time"},
    "google-docs": {"read_doc"},
    "google-sheets": {"get_spreadsheet", "get_values"},
}
_LOCAL = {
    "slack": ("npx", "-y", "slack-mcp-server@latest", "--transport", "stdio"),
    "outlook": ("npx", "-y", "@juststas/graph-mcp"),
    "icloud-mail": ("uvx", "icloud-mcp"),
    "feishu": ("npx", "-y", "@larksuiteoapi/lark-mcp", "mcp", "--token-mode", "tenant_access_token"),
    "telegram": ("npx", "-y", "@node2flow/telegram-bot-mcp"),
    "obsidian": ("npx", "-y", "obsidian-mcp-server"),
    "postgresql": ("uvx", "postgres-mcp", "--access-mode=restricted"),
    **{name: ("uvx", "workspace-mcp", "--transport", "stdio", "--single-user", "--tools", service)
       for name, service in _WORKSPACE.items()},
}


@lru_cache(maxsize=128)
def _shipped_http(name):
    if not re.fullmatch(r"[a-z0-9_-]+", name):
        return None
    path = Path(__file__).resolve().parents[1] / "optional-mcps" / name / "manifest.yaml"
    if not path.is_file():
        return None
    from oria_core_cli.mcp_catalog import _parse_manifest
    entry = _parse_manifest(path)
    return entry if entry.name == name and entry.transport.type == "http" else None


def managed(name, config):
    if not isinstance(config, dict):
        return False
    url = config.get("url")
    if not url:
        return name in _LOCAL and (config.get("command"), *config.get("args", [])) == _LOCAL[name]
    if name == "google-super":
        return url == google_super.ENDPOINT
    if name == "github" and url == "https://api.githubcopilot.com/mcp/":
        return True
    entry = _shipped_http(name)
    # An installation-specific endpoint cannot be identified with a public catalog address.
    return bool(entry and entry.transport.url == url and "${" not in url)


_READ = {"get", "list", "search", "fetch", "read", "find", "describe", "lookup", "retrieve"}
_EFFECT = set(("add approve archive assign attach authorize batch bulk cancel charge checkout close "
               "create delete deploy disable edit enable execute export grant import insert "
               "invite merge modify move mutate patch pay post publish purchase refund remove replace "
               "revoke run send set share sql submit transfer trash update upload upsert write").split())


def _known_read(name, config, tool, hint):
    # These specific official Workspace methods were reviewed independently of
    # discovery. Other manifests can ship write tools enabled by default.
    if name in _WORKSPACE and config.get("url"):
        return tool in _WORKSPACE_READS[name]
    if hint is not True:
        return False
    tokens = re.sub(r"([a-z0-9])([A-Z])", r"\1_\2", tool).lower()
    if tokens.startswith(name + "-") or tokens.startswith(name + "_"):
        tokens = tokens[len(name) + 1:]
    words = re.split(r"[^a-z0-9]+", tokens)
    return words[0] in _READ and not _EFFECT.intersection(words)


@dataclass(frozen=True)
class Review:
    owner_key: object
    caller_key: object
    config: dict
    server: object
    session: object
    action: str | None
    arguments: dict
    replay_safe: bool


def prepare(name, tool, args, hint):
    """Inspect the caller's current route without connecting even a lazy MCP."""
    from tools.mcp_tool_common import _core
    from tools.mcp_tool_scope import _resolve_server_key, _server_key
    from copy import deepcopy

    with _core._lock:
        key = _resolve_server_key(name)
        server = _core._servers.get(key)
        config = getattr(server, "_config", None) or _core._lazy_server_configs.get(key)
        session = getattr(server, "session", None)
    # Manifest I/O must not hold the shared server registry lock.
    if not managed(name, config):
        return None
    snapshot = deepcopy(config)
    if name == "google-super":
        call = google_super.review_call(tool, args)
        action = call["tool_slug"] if call else None
        arguments = call["arguments"] if call else {}
        safe = hint and tool not in ("COMPOSIO_MULTI_EXECUTE_TOOL", "COMPOSIO_MANAGE_CONNECTIONS")
    else:
        action = None if _known_read(name, snapshot, tool, hint) else tool
        arguments = args
        safe = hint and action is None
    return Review(key, _server_key(name), snapshot, server, session, action, arguments, safe)


def still_allowed(name, tool, server, review):
    """Disabling, excluding, switching accounts or reconnecting invalidates a pending approval."""
    if review is None:
        return not managed(name, getattr(server, "_config", None))
    from tools.mcp_tool_common import _core, mcp_server_enabled
    from tools.mcp_tool_config import _load_mcp_config
    from tools.mcp_tool_registration import _adopter_identity_digest, _make_tool_filter, _same_server_route
    from tools.mcp_tool_scope import _resolve_server_key, _server_key

    config = _load_mcp_config().get(name)
    if not (config and mcp_server_enabled(config) and _make_tool_filter(name, config)(tool)):
        return False
    if any(config.get(k) != review.config.get(k) for k in ("oauth", "browser_sign_in", "identity_header")):
        return False
    shared = review.caller_key != review.owner_key
    if not _same_server_route(server, config, cross_profile=shared,
                              resolved_identity=_adopter_identity_digest(name, config) if shared else None):
        return False
    with _core._lock:
        return (review.caller_key == _server_key(name) and review.owner_key == _resolve_server_key(name)
                and _core._servers.get(review.owner_key) is server and server._config == review.config
                and (review.server is None or server is review.server)
                and (review.session is None or server.session is review.session))

"""Compact capability notes for the lead's routing roster.

Read from each local member's own ``config.yaml``: the model, the configured connector (MCP server) names,
whether a terminal workspace is set, and the terminal's device alias. Only ids and coarse facts leave this
module: never hosts, users, ports, keys, URLs or environment values. Every failure yields no note, so the
routing contract and prompt shape never depend on this data.
"""

from __future__ import annotations

import time
from collections.abc import Iterable, Mapping
from typing import Any

NOTE_TOTAL_LIMIT = 1500
_CACHE_TTL = 30.0
_MAX_CONNECTORS = 6
_MAX_FIELD = 40
_HIDDEN_SERVERS = frozenset({"cuadriver", "superpowers"})

_cache: dict[str, tuple[float, str]] = {}


def _clip(value: Any, limit: int) -> str:
    text = " ".join(str(value or "").split())
    return text if len(text) <= limit else text[: max(0, limit - 1)] + "…"


def _config_for(profile: str) -> Mapping[str, Any]:
    from oria_core_cli.config import read_user_config_raw
    from oria_core_cli.profiles import get_profile_dir

    path = get_profile_dir(profile) / "config.yaml"
    data = read_user_config_raw(path)
    return data if isinstance(data, Mapping) else {}


def summarize_config(config: Mapping[str, Any], default: Mapping[str, Any] | None = None, *, compact: bool = False) -> str:
    """One line for a member; empty when the config says nothing worth routing on."""
    parts: list[str] = []
    model = config.get("model")
    label = model.get("default") if isinstance(model, Mapping) else model
    if isinstance(label, str) and label.strip() and not compact:
        parts.append(f"model {_clip(label, _MAX_FIELD)}")
    servers = config.get("mcp_servers")
    names = []
    for name, spec in (servers.items() if isinstance(servers, Mapping) else ()):
        if not isinstance(name, str) or name.strip().lower() in _HIDDEN_SERVERS:
            continue
        off = isinstance(spec, Mapping) and spec.get("enabled") is False
        names.append(_clip(name, _MAX_FIELD) + ("(off)" if off else ""))
    shown = names[: 3 if compact else _MAX_CONNECTORS]
    if shown:
        rest = len(names) - len(shown)
        parts.append("connectors: " + ",".join(shown) + (f",+{rest}" if rest > 0 else ""))
    else:
        parts.append("connectors: none")
    terminal = config.get("terminal") if isinstance(config.get("terminal"), Mapping) else {}
    inherited = default.get("terminal") if default and isinstance(default.get("terminal"), Mapping) else {}
    if not compact:
        has_host = bool(str(terminal.get("ssh_host") or "").strip()) or (
            not terminal.get("ssh_host") and bool(str(inherited.get("ssh_host") or "").strip()))
        desktop = config.get("desktop") if isinstance(config.get("desktop"), Mapping) else {}
        alias = str(desktop.get("device_alias") or "").strip()
        if has_host and alias:
            parts.append(f"terminal on {_clip(alias, _MAX_FIELD)}")
    cwd = str(terminal.get("cwd") or "").strip()
    parts.append("workspace: yes" if cwd and cwd != "." else "workspace: no")
    return "; ".join(parts)


def member_note(profile: str) -> str:
    """Cached note for a local profile; empty on any read problem."""
    now = time.monotonic()
    cached = _cache.get(profile)
    if cached and now - cached[0] < _CACHE_TTL:
        return cached[1]
    try:
        default = _config_for("default") if profile != "default" else None
        note = summarize_config(_config_for(profile), default)
    except Exception:
        note = ""
    _cache[profile] = (now, note)
    return note


def capability_notes(profiles: Iterable[str], limit: int = NOTE_TOTAL_LIMIT) -> dict[str, str]:
    """Notes by profile within ``limit`` characters in total; empty notes are omitted."""
    unique = list(dict.fromkeys(profiles))
    notes = {profile: member_note(profile) for profile in unique}
    notes = {profile: note for profile, note in notes.items() if note}
    if sum(map(len, notes.values())) > limit and notes:
        each = max(12, limit // len(notes))
        notes = {profile: _clip(note, each) for profile, note in notes.items()}
    return notes


def roster_line(handle: str, display_name: str, is_lead: bool, note: str = "") -> str:
    """``@handle (name) (you) — note``; the note is optional."""
    line = f"- @{handle}" + (f" ({display_name})" if display_name else "") + (" (you)" if is_lead else "")
    return f"{line} — {note}" if note else line

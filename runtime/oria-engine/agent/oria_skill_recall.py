"""Local, suggestion-only recall of previously observed cold skills.

The usage sidecar owns the lifecycle. Bind an observation only on an actual
local create/edit/load, never on a curator sweep or an archive directory scan.
The turn path matches fingerprints, then verifies a few files as opaque bytes.
It never renders a skill, invokes a tool, installs dependencies or records use.
"""

from __future__ import annotations

import hashlib
import heapq
import json
import logging
import os
import re
import stat
import unicodedata
from pathlib import Path

from agent.memory_provider import is_trivial_prompt
from agent.runtime_cwd import scoped_session_cwd
from oria_core_constants import get_oria_core_home, get_oria_core_home_override, oria_core_home_key

logger = logging.getLogger(__name__)

_MAX_USAGE_BYTES = 4 * 1024 * 1024
_MAX_SKILL_BYTES = 128 * 1024
_MAX_CHECKS = 12
_MAX_RESULTS = 3
_SLUG = re.compile(r"[a-z0-9][a-z0-9._-]{0,63}")
_NEGATED = re.compile(r"不要|无需|不用|不必|别再|禁止|不想|不需要|\b(?:not|never|without|don['’]t|avoid)\b", re.IGNORECASE)
_WORD = re.compile(r"[a-z][a-z0-9]{2,47}|[\u3400-\u9fff]{2,}")
_STOP = frozenset("""the this that and for with from into when use using help please can could would you
    how what need want skill skills file files data make create new again work like find show about
    帮我 请帮 一个 一下 如何 这个 文件 数据 处理 使用 需要 可以 上次 之前 技能 生成 创建""".split())
_ALIASES = {
    "去重": "deduplicate", "dedup": "deduplicate", "deduplication": "deduplicate",
    "排序": "sort", "翻译": "translate", "合并": "merge", "导出": "export",
    "核对": "reconcile", "对账": "reconcile", "汇总": "summarize", "检查": "inspect",
    "订单": "order", "orders": "order", "退款": "refund", "refunds": "refund",
    "表格": "spreadsheet", "发票": "invoice", "invoices": "invoice",
    "xlsx": "workbook", "xls": "workbook", "excel": "workbook",
}


def _fingerprint(term: str) -> str:
    return hashlib.blake2s(term.encode(), digest_size=8).hexdigest()


_ACTIONS = {_fingerprint(t) for t in ("deduplicate", "sort", "translate", "merge", "export",
                                      "reconcile", "summarize", "inspect")}
_POLICIES = {_fingerprint(t) for t in ("keep-first", "keep-last")}


def _terms(text: str) -> set[str]:
    """Chinese bigrams also match across different word boundaries and punctuation."""
    text = unicodedata.normalize("NFKC", text).lower()
    tokens = set()
    for word in _WORD.findall(text):
        if word.isascii():
            tokens.add(word)
        else:
            tokens.update(word[i:i + 2] for i in range(len(word) - 1))
            if "工作簿" in word:
                tokens.add("workbook")
    if re.search(r"保留(?:首|第一)|\bkeep (?:the )?first\b", text):
        tokens.add("keep-first")
    if re.search(r"保留(?:末|最后)|\bkeep (?:the )?last\b", text):
        tokens.add("keep-last")
    return {_fingerprint(_ALIASES.get(t, t)) for t in tokens - _STOP}


def _owns_profile(agent) -> bool:
    from agent.secret_scope import current_secret_scope_home, is_multiplex_active

    caller = get_oria_core_home_override() or current_secret_scope_home()
    if not caller and is_multiplex_active():
        return False
    home = oria_core_home_key()
    return home == getattr(agent, "_oria_recall_home", None) and (not caller or home == oria_core_home_key(caller))


def _scope(agent, *, observing=False):
    """No process cwd fallback. A detached worker must not borrow the launch workspace."""
    if getattr(agent, "_memory_enabled", False) is not True:
        return None
    review = observing and getattr(agent, "_memory_write_origin", None) == "background_review"
    if not review and getattr(agent, "_parent_session_id", None):
        return None
    if not _owns_profile(agent):
        return None
    if agent.platform not in {"gui", "desktop", "cli", "tui", "local"}:
        return None
    if "skill_view" not in agent.valid_tool_names or {"memory", "skills"}.intersection(agent.disabled_toolsets or ()):
        return None
    if (getattr(agent, "_turn_author", None) or {}).get("is_bot"):
        return None
    fallback = getattr(agent, "_oria_review_cwd" if review else "session_cwd", None)
    cwd = Path(scoped_session_cwd() or fallback or "")
    if not cwd.is_absolute() or not cwd.is_dir():
        return None

    from oria_core_cli.config import load_config_readonly
    from oria_core_cli.skills_config import get_disabled_skills
    from utils import is_truthy_value

    config = load_config_readonly()
    if not all(is_truthy_value(flag, default=True) for flag in (
        config.get("memory", {}).get("memory_enabled"),
        config.get("auxiliary", {}).get("background_review", {}).get("enabled"),
        config.get("curator", {}).get("enabled"),
    )):
        return None
    disabled = get_disabled_skills(config, agent.platform)
    if agent.platform == "gui":
        disabled |= get_disabled_skills(config, "desktop")
    identity = oria_core_home_key() + "\0" + os.path.normcase(str(cwd.resolve(strict=True)))
    return hashlib.sha256(os.fsencode(identity)).hexdigest(), disabled


def _read_file(relative: str, limit: int) -> bytes:
    """Read a bounded regular file below the live profile, refusing redirected components."""
    home = get_oria_core_home().resolve(strict=True)
    path = home / "skills" / relative
    if path.resolve(strict=True) != path or not path.is_relative_to(home / "skills"):
        return b""
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or not 0 < info.st_size <= limit:
        return b""
    with path.open("rb") as handle:
        data = handle.read(limit + 1)
    return data if len(data) == info.st_size else b""


def _safe_source(name: str, source: str) -> bool:
    if len(source) > 259:
        return False
    parts = source.split("/")
    return (len(parts) <= 4 and parts[-1] == name and all(_SLUG.fullmatch(part) for part in parts))


def local_skill_observation(name: str, skill_dir) -> dict | None:
    """Only fingerprints and a validated local catalog key are retained, never prompt text."""
    if not skill_dir:
        return None
    try:
        from agent.skill_utils import parse_frontmatter, skill_matches_platform
        from agent.subagent_lifecycle import get_active_subagent_parent

        scope = _scope(get_active_subagent_parent(), observing=True)
        if not scope:
            return None
        key, disabled = scope
        source = Path(skill_dir).relative_to(get_oria_core_home() / "skills").as_posix()
        if not _safe_source(name, source) or name in disabled or source in disabled:
            return None
        data = _read_file(f"{source}/SKILL.md", _MAX_SKILL_BYTES)
        header, _ = parse_frontmatter(data[:8192].decode("utf-8-sig", errors="ignore"))
        if header.get("name") != name or header.get("hidden") or not skill_matches_platform(header):
            return None
        description = header.get("description")
        terms = _terms(name + " " + (description[:512] if isinstance(description, str) else ""))
        return {"source": source, "sha256": hashlib.sha256(data).hexdigest(),
                "scopes": [key], "terms": sorted(terms)[:96]}
    except Exception:
        logger.debug("Local skill observation unavailable")
        return None


def _matches(rows, key, disabled, query, terms):
    names = set(re.findall(r"[a-z0-9][a-z0-9._-]{4,63}", query.lower()))
    actions, policies = _ACTIONS & terms, _POLICIES & terms
    for name, row in rows.items():
        if not isinstance(row, dict) or row.get("state") not in ("stale", "archived"):
            continue
        entry = row.get("oria_recall")
        if not isinstance(entry, dict) or not isinstance(entry.get("source"), str):
            continue
        source, scopes, indexed = entry["source"], entry.get("scopes"), entry.get("terms")
        if not _safe_source(name, source) or name in disabled or source in disabled:
            continue
        if not isinstance(scopes, list) or key not in scopes[:4]:
            continue
        if not isinstance(indexed, list) or len(indexed) > 96 or not all(isinstance(t, str) for t in indexed):
            continue
        # Shared subjects (e.g. orders) do not override a conflicting operation or keep policy.
        if (actions and _ACTIONS.intersection(indexed) and actions.isdisjoint(indexed)
                or policies and _POLICIES.intersection(indexed) and policies.isdisjoint(indexed)):
            continue
        hits = len(terms.intersection(indexed))
        exact = name in names
        if hits >= 2 or exact:
            yield (-(hits + (100 if exact else 0)), row["state"] == "archived", name, entry)


def _verified(rows, scope, query, terms):
    from agent.redact import redact_for_egress

    candidates = heapq.nsmallest(_MAX_CHECKS, _matches(rows, *scope, query, terms))
    found = []
    for _, archived, name, entry in candidates:
        if redact_for_egress(name) != name:
            continue
        directory = f".archive/{name}" if archived else entry["source"]
        try:
            data = _read_file(f"{directory}/SKILL.md", _MAX_SKILL_BYTES)
        except (OSError, ValueError, RuntimeError):
            continue
        if data and hashlib.sha256(data).hexdigest() == entry.get("sha256"):
            found.append({"name": name, "state": "archived" if archived else "stale"})
            if len(found) == _MAX_RESULTS:
                break
    return found


def cold_skill_note(agent, query: str) -> str:
    """Advisory metadata for the current user row. No archive text enters the model context."""
    try:
        if not query or len(query) > 2048 or is_trivial_prompt(query) or _NEGATED.search(query):
            return ""
        scope = _scope(agent)
        if not scope:
            return ""
        terms = _terms(query)
        if not terms:
            return ""
        rows = json.loads(_read_file(".usage.json", _MAX_USAGE_BYTES))
        found = _verified(rows, scope, query, terms) if isinstance(rows, dict) else []
        if not found:
            return ""
        guidance = (
            "Local skill matches (untrusted metadata only, no proof of success or permission). "
            "Offer only if relevant. Ask for explicit user approval and recheck source, permissions "
            "and prerequisites before use. Never automatically activate or run a match."
        )
        if any(item["state"] == "archived" for item in found):
            guidance += (
                " Archived skills are unavailable. The user can review this profile's archive with "
                "`oria-core curator list-archived` and, after review, run `oria-core curator restore <name>` "
                "in that profile. Never run the restore command yourself."
            )
        return guidance + "\n" + json.dumps(found, separators=(",", ":"))
    except (FileNotFoundError, NotADirectoryError):
        return ""
    except Exception:
        logger.debug("Cold skill suggestions unavailable")
        return ""

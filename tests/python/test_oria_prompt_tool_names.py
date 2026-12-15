"""Anti-drift: tool names that Oria prompts/skills tell the model to call must be real engine tools."""

from __future__ import annotations

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
ENGINE = ROOT / "runtime" / "oria-engine"

PROMPT_FILES = [
    ROOT / "electron" / "modules" / "oria-engine" / "workbench-style.ts",
    *sorted((ROOT / "resources" / "oria-core-skills").glob("oria-*/SKILL.md")),
]

# Backticked snake_case identifiers that are not tools: desktop_preview actions, settings keys, flags.
NON_TOOL_IDENTIFIERS = {
    "inspect_page",
    "fill_draft",
    "submit_form",
    "keep_daemon",
    "quit_with_window",
    "retry_required",
}

_NAME = r"[a-z][a-z0-9]*(?:_[a-z0-9]+)+"
_REGISTER = re.compile(r"registry\.register\(\s*name\s*=\s*\"(" + _NAME + r")\"")
_LOOP_NAME = re.compile(r"\(\s*\"((?:oria|desktop)_" + _NAME[len("[a-z][a-z0-9]*"):] + r")\"\s*,")
_TOOLSET_NAME = re.compile(r"\"(" + _NAME + r")\"")


def _registered_tools() -> set[str]:
    names: set[str] = set()
    for path in (ENGINE / "tools").rglob("*.py"):
        text = path.read_text(encoding="utf-8", errors="ignore")
        names.update(_REGISTER.findall(text))
        names.update(m for m in _LOOP_NAME.findall(text))
    # toolsets.py enumerates the tool names each toolset exposes.
    names.update(_TOOLSET_NAME.findall((ENGINE / "toolsets.py").read_text(encoding="utf-8")))
    return names


def _mentioned_tools(path: Path) -> set[str]:
    return set(re.findall(r"`(" + _NAME + r")`", path.read_text(encoding="utf-8")))


def test_prompt_files_exist():
    assert len(PROMPT_FILES) >= 4
    assert all(p.is_file() for p in PROMPT_FILES)


def test_every_tool_named_in_prompts_is_registered():
    registered = _registered_tools()
    assert {"browser_exec", "desktop_preview", "web_search"} <= registered
    for path in PROMPT_FILES:
        unknown = _mentioned_tools(path) - registered - NON_TOOL_IDENTIFIERS
        assert not unknown, f"{path.relative_to(ROOT)} names unregistered tools: {sorted(unknown)}"


def test_browser_navigate_is_not_advertised_to_the_core_agent():
    # browser_navigate exists only in the legacy Electron tool path, never in Oria Core.
    assert "browser_navigate" not in _registered_tools()
    for path in PROMPT_FILES:
        assert "browser_navigate" not in path.read_text(encoding="utf-8"), path.name
    builder = (ENGINE / "agent" / "prompt_builder.py").read_text(encoding="utf-8")
    assert "browser_navigate" not in builder


def test_browser_exec_is_not_described_as_the_visible_pane():
    ts = PROMPT_FILES[0].read_text(encoding="utf-8")
    assert "separate automation browser" in ts
    assert "visual built-in browser (`browser_exec`" not in ts

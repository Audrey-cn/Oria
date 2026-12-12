"""Exercise both standalone session.create routes with the real profile skill loader."""
from types import SimpleNamespace

import pytest

from agent.prompt_builder import PLATFORM_HINTS
from oria_core_constants import get_oria_core_home
from oria_core_state import SessionDB
from tui_gateway import server
from tui_gateway.contracts import METHODS
from tui_gateway.contracts.registry import validate_params


@pytest.mark.parametrize("workspace", [{}, {"workspace_kind": "projectless"}], ids=["upstream", "desktop"])
def test_session_create_preloads_only_its_own_skills(monkeypatch, tmp_path, workspace):
    home = get_oria_core_home()
    for name, body in [("always", "Launcher instruction."), ("selected", "This session only.")]:
        directory = home / "skills" / name
        directory.mkdir(parents=True)
        (directory / "SKILL.md").write_text(f"---\nname: {name}\ndescription: Test skill\n---\n{body}\n")
    monkeypatch.setenv("ORIA_CORE_TUI_SKILLS", "always")
    monkeypatch.setenv("NEW_CC_PROJECTLESS_ROOT", str(tmp_path.resolve() / "outputs"))
    monkeypatch.setattr(server, "_oria_core_home", home)
    db = SessionDB(db_path=home / "state.db")
    monkeypatch.setattr(server, "_get_db", lambda: db)
    monkeypatch.setattr(server, "_sessions", {})
    monkeypatch.setattr(server, "_schedule_agent_build", lambda sid: None)
    monkeypatch.setattr(server, "_schedule_session_cap_enforcement", lambda: None)
    monkeypatch.setattr(server, "_resolve_agent_model_runtime", lambda *_: ("test-model", {}))
    monkeypatch.setattr("run_agent.AIAgent", lambda **kwargs: SimpleNamespace(**kwargs))

    def create(**extra):
        params, err = validate_params(METHODS["session.create"], {"source": "desktop", **workspace, **extra})
        assert err is None
        reply = server._methods["session.create"](1, params)
        assert "result" in reply, reply
        return reply["result"]["session_id"]

    selected = create(skills=["selected", "always", "selected"])
    regular = create()

    def prompt(sid):
        session = server._sessions[sid]
        return server._make_agent(sid, session["session_key"], platform_override="desktop").ephemeral_system_prompt

    try:
        standard_prompt = prompt(regular)
        assert "This session only." not in standard_prompt
        assert "Launcher instruction." in standard_prompt
        loaded_prompt = prompt(selected)
        for instruction in ("This session only.", "Launcher instruction."):
            assert loaded_prompt.count(instruction) == 1

        session = server._sessions[selected]
        assert server._ensure_session_db_row(session)
        del server._sessions[selected]
        resumed = server._methods["session.resume"](2, {"session_id": session["session_key"]})
        assert "result" in resumed, resumed
        assert prompt(resumed["result"]["session_id"]) == loaded_prompt
    finally:
        db.close()


def test_desktop_body_map_points_to_the_progressive_manuals():
    hint = PLATFORM_HINTS["desktop"]
    for expected in ("Oria", "光屿", "Workbench", "Bot", "GFM", "Mermaid", "KaTeX", "::preview",
                     "skill_view", "oria-ui-cards", "oria-settings-and-surface", "oria-workflow-guide"):
        assert expected in hint
    assert "MEDIA:" not in hint
    assert "data-hermes-send" not in hint


@pytest.mark.parametrize("workspace", [{}, {"workspace_kind": "projectless"}])
@pytest.mark.parametrize("skills", ["selected", [None], ["   "]])
def test_create_rejects_malformed_skills_before_build(workspace, skills):
    reply = server._methods["session.create"](1, {**workspace, "skills": skills})
    assert "skills" in reply["error"]["message"]

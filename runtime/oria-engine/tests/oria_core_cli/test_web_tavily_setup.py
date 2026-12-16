"""The search settings matrix follows Tavily's opt-in policy in the target profile."""

import pytest

pytest.importorskip("fastapi")
from starlette.testclient import TestClient


@pytest.mark.parametrize(("web", "has_key", "status"), [
    ({}, False, "ready"),
    ({"keyless_fallback": False}, False, "needs_keys"),
    ({"provider_tier": {"tavily": "paid"}}, False, "needs_keys"),
    ({"keyless_fallback": False, "provider_tier": {"tavily": "free"}}, False, "ready"),
    ({"keyless_fallback": False}, True, "ready"),
])
def test_tavily_can_be_pinned_without_a_key_only_when_allowed(tmp_path, monkeypatch, web, has_key, status):
    from pathlib import Path

    import oria_core_yaml as yaml
    from oria_core_cli.web_server import _SESSION_HEADER_NAME, _SESSION_TOKEN, app

    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    home = tmp_path / ".oria-core"
    work = home / "profiles" / "work"
    work.mkdir(parents=True)
    monkeypatch.setenv("ORIA_CORE_HOME", str(home))
    (home / "config.yaml").write_text("web:\n  keyless_fallback: false\n", encoding="utf-8")
    (work / "config.yaml").write_text(yaml.safe_dump({"web": web}), encoding="utf-8")
    if has_key:
        (work / ".env").write_text("TAVILY_API_KEY=fixture-only\n", encoding="utf-8")
    client = TestClient(app, headers={_SESSION_HEADER_NAME: _SESSION_TOKEN})
    response = client.get("/api/tools/toolsets/web/config?profile=work")
    assert response.status_code == 200, response.text
    data = response.json()
    tavily = next(p for p in data["providers"] if p.get("web_backend") == "tavily")
    assert set(tavily["capabilities"]) == {"search", "extract"}
    assert tavily["env_vars"][0]["is_set"] is has_key
    assert "fixture-only" not in response.text
    assert tavily["status"] == status
    if not has_key and status == "ready":
        assert not data["search_pinned"] and not data["extract_pinned"]
        pin = client.put("/api/tools/toolsets/web/provider?profile=work",
                         json={"provider": tavily["name"], "capability": "search"})
        assert pin.status_code == 200, pin.text
        active = client.get("/api/tools/toolsets/web/config?profile=work").json()
        assert active["active_search_backend"] == "tavily"
        assert active["search_pinned"] and not active["extract_pinned"]
        assert not (work / ".env").exists()

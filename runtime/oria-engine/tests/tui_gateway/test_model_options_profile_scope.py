from pathlib import Path

from tui_gateway import server


def test_model_options_binds_requested_profile_home(monkeypatch, tmp_path):
    profile_home = tmp_path / "profiles" / "fred-work"
    profile_home.mkdir(parents=True)
    seen = {}

    monkeypatch.setattr(
        server,
        "_profile_home",
        lambda name: profile_home if name == "fred-work" else None,
    )
    monkeypatch.setattr("oria_core_cli.profiles.profile_exists", lambda name: name == "fred-work")
    monkeypatch.setattr(server, "_model_picker_context", lambda agent: object())

    def build_payload(ctx, **kwargs):
        from oria_core_constants import get_oria_core_home

        seen["home"] = Path(get_oria_core_home())
        return {"providers": []}

    monkeypatch.setattr("oria_core_cli.inventory.build_model_options_payload", build_payload)

    response = server._methods["model.options"](1, {"profile": "fred-work"})

    # Explicit profile requests retain the NewCC profile identity in their response.
    assert response["result"] == {"providers": [], "profile": "fred-work"}
    assert seen["home"] == profile_home
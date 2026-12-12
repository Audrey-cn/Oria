"""Legacy New CC provider identities are repaired by Hermes authority."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
import oria_core_yaml as yaml

from oria_core_state import SessionDB
from tui_gateway import server
from tui_gateway import methods_model_management


LEGACY_PROVIDER = "openai-compatible-1784802071250"
MODEL = "mimo-v2.5"
MIMO_URL = "https://api.mimo.example/v1"


def _request(method: str, params: dict[str, object]) -> dict[str, object]:
    return {"id": method, "method": method, "params": params}


def _provider(*, api: str, models: tuple[str, ...] = (MODEL,)) -> dict[str, object]:
    return {
        "api": api,
        "transport": "chat_completions",
        "models": {model: {} for model in models},
    }


def _write_config(home: Path, providers: dict[str, object]) -> None:
    home.mkdir(parents=True, exist_ok=True)
    (home / "config.yaml").write_text(
        yaml.safe_dump({"providers": providers}),
        encoding="utf-8",
    )


def _create_legacy_session(
    db: SessionDB,
    session_id: str,
    *,
    base_url: str | None,
) -> None:
    db.create_session(session_id, source="desktop", model=MODEL)
    legacy_config = {"provider": LEGACY_PROVIDER, "model": MODEL}
    if base_url is not None:
        legacy_config["base_url"] = base_url

    # This fixture deliberately reproduces a row written before Hermes owned
    # provider validation. Current SessionDB writers correctly reject this
    # private New CC identity, so install the historical bytes at SQL level.
    def _install(conn) -> None:
        conn.execute(
            "UPDATE sessions SET model_config = ? WHERE id = ?",
            (json.dumps(legacy_config), session_id),
        )

    db._execute_write(_install)


def _stored_config(db: SessionDB, session_id: str) -> dict[str, object]:
    raw = db.get_session(session_id)["model_config"]
    return json.loads(raw)


@pytest.fixture
def launch_gateway(monkeypatch, tmp_path):
    home = tmp_path / "launch"
    home.mkdir()
    db = SessionDB(home / "state.db")
    monkeypatch.setenv("ORIA_CORE_HOME", str(home))
    monkeypatch.setattr(server, "_oria_core_home", home)
    monkeypatch.setattr(server, "_get_db", lambda: db)
    monkeypatch.setattr(server, "_current_profile_name", lambda: "default")
    monkeypatch.setattr(server, "_profile_home", lambda _profile: None)
    yield home, db
    db.close()


def test_exact_base_url_uniquely_repairs_and_persists(launch_gateway):
    home, db = launch_gateway
    _write_config(
        home,
        {
            "mimo": _provider(api=MIMO_URL),
            "other": _provider(api="https://other.example/v1"),
        },
    )
    _create_legacy_session(db, "legacy-url", base_url=MIMO_URL)

    response = server.handle_request(_request("session.list", {"profile": None}))

    assert "error" not in response
    assert _stored_config(db, "legacy-url") == {
        "provider": "mimo",
        "model": MODEL,
        "base_url": MIMO_URL,
    }


def test_equivalent_base_url_route_spellings_repair(launch_gateway):
    home, db = launch_gateway
    _write_config(
        home,
        {"mimo": _provider(api="HTTPS://API.MIMO.EXAMPLE:443/v1/")},
    )
    _create_legacy_session(db, "legacy-normalized-url", base_url=MIMO_URL)

    response = server.handle_request(_request("session.list", {"profile": None}))

    assert "error" not in response
    assert _stored_config(db, "legacy-normalized-url")["provider"] == "mimo"


def test_camel_case_base_url_alias_is_normalized_before_resolution(launch_gateway):
    home, db = launch_gateway
    _write_config(
        home,
        {
            "mimo": {
                "baseUrl": MIMO_URL,
                "transport": "chat_completions",
                "models": {MODEL: {}},
            }
        },
    )
    _create_legacy_session(db, "legacy-base-url-alias", base_url=MIMO_URL)

    response = server.handle_request(_request("session.list", {"profile": None}))

    assert "error" not in response
    assert _stored_config(db, "legacy-base-url-alias")["provider"] == "mimo"


def test_model_id_rows_are_normalized_before_resolution(launch_gateway):
    home, db = launch_gateway
    _write_config(
        home,
        {
            "mimo": {
                "api": MIMO_URL,
                "transport": "chat_completions",
                "models": [{"id": MODEL}],
            }
        },
    )
    _create_legacy_session(db, "legacy-model-row", base_url=None)

    response = server.handle_request(_request("session.list", {"profile": None}))

    assert "error" not in response
    assert _stored_config(db, "legacy-model-row")["provider"] == "mimo"


def test_exact_model_unique_without_base_url_repairs_and_persists(launch_gateway):
    home, db = launch_gateway
    _write_config(
        home,
        {
            "mimo": _provider(api=MIMO_URL),
            "other": _provider(
                api="https://other.example/v1", models=("other-model",)
            ),
        },
    )
    _create_legacy_session(db, "legacy-model", base_url=None)

    response = server.handle_request(_request("session.list", {"profile": None}))

    assert "error" not in response
    assert _stored_config(db, "legacy-model")["provider"] == "mimo"


def test_two_exact_model_candidates_are_ambiguous_without_mutation(launch_gateway):
    home, db = launch_gateway
    _write_config(
        home,
        {
            "mimo": _provider(api=MIMO_URL),
            "mirror": _provider(api="https://mirror.example/v1"),
        },
    )
    _create_legacy_session(db, "legacy-ambiguous", base_url=None)
    before = db.get_session("legacy-ambiguous")["model_config"]

    response = server.handle_request(_request("session.list", {"profile": None}))

    session = response["result"]["sessions"][0]
    assert session["provider_identity"] == {
        "status": "provider_identity_ambiguous",
        "stored_provider": LEGACY_PROVIDER,
        "model": MODEL,
        "candidates": ["mimo", "mirror"],
    }
    assert db.get_session("legacy-ambiguous")["model_config"] == before


def test_no_candidate_reports_missing_without_mutation(launch_gateway):
    home, db = launch_gateway
    _write_config(
        home,
        {"other": _provider(api="https://other.example/v1", models=("other",))},
    )
    _create_legacy_session(db, "legacy-missing", base_url=None)
    before = db.get_session("legacy-missing")["model_config"]

    response = server.handle_request(_request("session.list", {"profile": None}))

    session = response["result"]["sessions"][0]
    assert session["provider_identity"] == {
        "status": "provider_identity_missing",
        "stored_provider": LEGACY_PROVIDER,
        "model": MODEL,
        "candidates": [],
    }
    assert db.get_session("legacy-missing")["model_config"] == before


def test_nullable_profile_mismatch_cannot_supply_a_repair_candidate():
    assert hasattr(methods_model_management, "resolve_legacy_provider_identity")
    resolution = methods_model_management.resolve_legacy_provider_identity(
        profile=None,
        stored_provider=LEGACY_PROVIDER,
        stored_model=MODEL,
        stored_base_url=MIMO_URL,
        configured_catalog={
            "profile": "qa",
            "providers": {"mimo": _provider(api=MIMO_URL)},
        },
    )

    assert resolution.status == "missing"
    assert resolution.provider is None
    assert resolution.candidates == ()


def test_named_profile_does_not_borrow_launch_catalog(monkeypatch, tmp_path):
    launch_home = tmp_path / "launch"
    qa_home = tmp_path / "profiles" / "qa"
    _write_config(launch_home, {"mimo": _provider(api=MIMO_URL)})
    _write_config(
        qa_home,
        {"other": _provider(api="https://other.example/v1", models=("other",))},
    )
    qa_db = SessionDB(qa_home / "state.db")
    _create_legacy_session(qa_db, "qa-legacy", base_url=MIMO_URL)
    before = qa_db.get_session("qa-legacy")["model_config"]
    qa_db.close()

    monkeypatch.setenv("ORIA_CORE_HOME", str(launch_home))
    monkeypatch.setattr(server, "_oria_core_home", launch_home)
    monkeypatch.setattr(
        server, "_profile_home", lambda profile: qa_home if profile == "qa" else None
    )

    response = server.handle_request(_request("session.list", {"profile": "qa"}))

    session = response["result"]["sessions"][0]
    assert session["provider_identity"]["status"] == "provider_identity_missing"
    reopened = SessionDB(qa_home / "state.db")
    try:
        assert reopened.get_session("qa-legacy")["model_config"] == before
    finally:
        reopened.close()


def test_successful_repair_survives_a_gateway_db_restart(launch_gateway, monkeypatch):
    home, first_db = launch_gateway
    _write_config(home, {"mimo": _provider(api=MIMO_URL)})
    _create_legacy_session(first_db, "legacy-restart", base_url=MIMO_URL)

    first = server.handle_request(_request("session.list", {"profile": None}))
    assert "error" not in first
    first_db.close()

    restarted_db = SessionDB(home / "state.db")
    monkeypatch.setattr(server, "_get_db", lambda: restarted_db)
    try:
        second = server.handle_request(_request("session.list", {"profile": None}))
        assert "error" not in second
        assert _stored_config(restarted_db, "legacy-restart")["provider"] == "mimo"
        assert "provider_identity" not in second["result"]["sessions"][0]
    finally:
        restarted_db.close()


def test_ambiguous_user_choice_repairs_through_explicit_rpc(launch_gateway):
    home, db = launch_gateway
    _write_config(
        home,
        {
            "mimo": _provider(api=MIMO_URL),
            "mirror": _provider(api="https://mirror.example/v1"),
        },
    )
    _create_legacy_session(db, "legacy-choice", base_url=None)

    response = server.handle_request(
        _request(
            "model.session.repair",
            {"profile": None, "session_id": "legacy-choice", "provider": "mimo"},
        )
    )

    assert response["result"] == {
        "status": "repaired",
        "profile": None,
        "session_id": "legacy-choice",
        "provider": "mimo",
        "model": MODEL,
    }
    assert _stored_config(db, "legacy-choice")["provider"] == "mimo"


def test_wrong_or_stale_ambiguous_choice_is_rejected(launch_gateway):
    home, db = launch_gateway
    _write_config(
        home,
        {
            "mimo": _provider(api=MIMO_URL),
            "mirror": _provider(api="https://mirror.example/v1"),
        },
    )
    _create_legacy_session(db, "legacy-choice", base_url=None)

    wrong = server.handle_request(
        _request(
            "model.session.repair",
            {"profile": None, "session_id": "legacy-choice", "provider": "other"},
        )
    )
    assert wrong["error"]["message"] == "provider_identity_invalid_choice"
    assert _stored_config(db, "legacy-choice")["provider"] == LEGACY_PROVIDER

    db.patch_session_model_config(
        "legacy-choice", {"provider": "mimo", "model": "new-model"}
    )
    stale = server.handle_request(
        _request(
            "model.session.repair",
            {"profile": None, "session_id": "legacy-choice", "provider": "mirror"},
        )
    )
    assert stale["error"]["message"] == "provider_identity_stale"
    assert _stored_config(db, "legacy-choice") == {
        "provider": "mimo",
        "model": "new-model",
    }


def test_concurrent_model_switch_wins_over_repair_cas(launch_gateway, monkeypatch):
    home, db = launch_gateway
    _write_config(
        home,
        {
            "mimo": _provider(api=MIMO_URL),
            "mirror": _provider(api="https://mirror.example/v1"),
        },
    )
    _create_legacy_session(db, "legacy-race", base_url=None)
    owner_write = db._execute_provider_reference_write
    raced = False

    def race_then_write(fn, model_config, **kwargs):
        nonlocal raced
        if not raced:
            raced = True
            switched = json.dumps({"provider": "mimo", "model": "new-model"})

            def _switch(conn) -> None:
                conn.execute(
                    "UPDATE sessions SET model = ?, model_config = ? WHERE id = ?",
                    ("new-model", switched, "legacy-race"),
                )

            db._execute_write(_switch)
        return owner_write(fn, model_config, **kwargs)

    monkeypatch.setattr(db, "_execute_provider_reference_write", race_then_write)

    response = server.handle_request(
        _request(
            "model.session.repair",
            {"profile": None, "session_id": "legacy-race", "provider": "mirror"},
        )
    )

    assert response["error"]["message"] == "provider_identity_stale"
    assert db.get_session("legacy-race")["model"] == "new-model"
    assert _stored_config(db, "legacy-race") == {
        "provider": "mimo",
        "model": "new-model",
    }


def test_provider_catalog_change_before_fence_rejects_stale_unique_candidate(
    launch_gateway, monkeypatch
):
    home, db = launch_gateway
    _write_config(home, {"mimo": _provider(api=MIMO_URL)})
    _create_legacy_session(db, "legacy-provider-race", base_url=None)
    owner_write = db._execute_provider_reference_write

    def change_catalog_then_write(fn, model_config, **kwargs):
        from oria_core_provider_reference import mutate_profile_config

        def _change_catalog(config) -> None:
            config["providers"]["mimo"]["models"] = {
                "replacement-model": {}
            }

        mutate_profile_config(home, _change_catalog)
        return owner_write(fn, model_config, **kwargs)

    monkeypatch.setattr(
        db,
        "_execute_provider_reference_write",
        change_catalog_then_write,
    )

    response = server.handle_request(_request("session.list", {"profile": None}))

    session = response["result"]["sessions"][0]
    assert session["provider_identity"]["status"] == "provider_identity_stale"
    assert _stored_config(db, "legacy-provider-race")["provider"] == LEGACY_PROVIDER

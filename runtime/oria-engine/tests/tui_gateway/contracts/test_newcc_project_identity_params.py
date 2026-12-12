"""Regression for R9N-D02: NewCC project refs reach the projects.* handlers intact.

The projects.resolve / projects.rename / projects.remove handlers require the
identity fields id/path/is_auto (methods_projects._require_identity_fields) and
the NewCC client sends exactly the projectParams() shape derived from
upsertProjectPath's result ({id, path, profile, is_auto}, plus name for
rename). The contract overlays must accept those fields: Params is
extra="forbid", so an undeclared key answers "Extra inputs are not permitted"
(4000) before the handler ever runs.
"""

from __future__ import annotations

from tui_gateway.contracts import METHODS
from tui_gateway.contracts.registry import validate_params


def _client_ref() -> dict:
    # The exact payload the NewCC service sends for projects.resolve and
    # projects.remove (electron/modules/hermes-runtime/service-parsers.ts
    # projectParams(upsertProjectPath result)).
    return {"id": "p_repo", "path": "/repo", "profile": "work", "is_auto": False}


def test_projects_resolve_accepts_the_newcc_ref_shape():
    params, error = validate_params(METHODS["projects.resolve"], _client_ref())
    assert error is None
    assert params is not None
    assert params["id"] == "p_repo"
    assert params["path"] == "/repo"
    assert params["is_auto"] is False
    assert params["profile"] == "work"


def test_projects_rename_accepts_the_newcc_ref_shape_plus_name():
    params, error = validate_params(METHODS["projects.rename"], {**_client_ref(), "name": "Repo"})
    assert error is None
    assert params is not None
    assert params["name"] == "Repo"


def test_projects_remove_accepts_the_newcc_ref_shape():
    params, error = validate_params(METHODS["projects.remove"], _client_ref())
    assert error is None
    assert params is not None
    assert params["is_auto"] is False


def test_project_identity_params_stay_closed():
    for method in ("projects.resolve", "projects.rename", "projects.remove"):
        _, error = validate_params(METHODS[method], {**_client_ref(), "evil": True})
        assert error is not None and "evil" in error

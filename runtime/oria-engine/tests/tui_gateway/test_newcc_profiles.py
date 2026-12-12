from __future__ import annotations

"""Gateway contracts for New CC-owned Profile lifecycle extensions."""


import stat
from pathlib import Path

import pytest

import tui_gateway.server as server


def _gateway_rpc(method: str, params: dict) -> dict:
    response = server.handle_request({"id": "profiles", "method": method, "params": params})
    response.setdefault("error", None)
    return response


@pytest.fixture
def gateway_rpc():
    return _gateway_rpc


@pytest.fixture
def isolated_profiles(tmp_path, monkeypatch):
    default = tmp_path / ".oria-core"
    default.mkdir()
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    monkeypatch.setenv("ORIA_CORE_HOME", str(default))
    return type("Profiles", (), {"default": default})()


def test_profiles_catalog_projects_authoritative_metadata(gateway_rpc, isolated_profiles):
    result = gateway_rpc("newcc.profiles.catalog", {})

    assert result["error"] is None
    assert result["result"]["profiles"] == [
        {
            "name": "default",
            "path": str(isolated_profiles.default),
            "is_default": True,
            "gateway_running": False,
            "model": None,
            "provider": None,
            "skill_count": 0,
            "description": "",
            "description_auto": False,
        }
    ]


def test_profile_rename_and_delete_reject_default_profile(gateway_rpc):
    assert gateway_rpc("newcc.profiles.rename", {"profile": "default", "new_name": "renamed"})["error"]["code"] == 4006
    assert gateway_rpc("newcc.profiles.delete", {"profile": "default"})["error"]["code"] == 4006


def test_profile_rename_returns_the_complete_committed_profile_receipt(
    gateway_rpc, isolated_profiles
):
    assert gateway_rpc(
        "profiles.create", {"name": "work", "clone_from": None}
    )["error"] is None
    catalog = gateway_rpc("newcc.profiles.catalog", {})
    assert catalog["error"] is None
    source = next(
        profile
        for profile in catalog["result"]["profiles"]
        if profile["name"] == "work"
    )

    renamed = gateway_rpc(
        "newcc.profiles.rename", {"profile": "work", "new_name": "research"}
    )

    assert renamed["error"] is None
    assert renamed["result"] == {
        "profile": {
            **source,
            "name": "research",
            "path": str(isolated_profiles.default / "profiles" / "research"),
        }
    }


def test_profile_rename_receipt_does_not_read_catalog_after_commit(
    gateway_rpc, isolated_profiles, monkeypatch
):
    assert gateway_rpc(
        "profiles.create", {"name": "work", "clone_from": None}
    )["error"] is None
    from oria_core_cli import profiles

    original_list = profiles.list_profiles
    successor = isolated_profiles.default / "profiles" / "research"

    def catalog_available_only_before_commit():
        if successor.exists():
            raise RuntimeError("catalog offline after committed rename")
        return original_list()

    monkeypatch.setattr(profiles, "list_profiles", catalog_available_only_before_commit)

    renamed = gateway_rpc(
        "newcc.profiles.rename", {"profile": "work", "new_name": "research"}
    )

    assert renamed["error"] is None
    assert renamed["result"]["profile"]["name"] == "research"
    assert renamed["result"]["profile"]["path"] == str(successor)


def test_profile_soul_set_replaces_contents_atomically_and_preserves_mode(gateway_rpc, isolated_profiles):
    soul = isolated_profiles.default / "SOUL.md"
    soul.write_text("old soul", encoding="utf-8")
    soul.chmod(0o640)

    updated = gateway_rpc("newcc.profiles.soul.set", {"profile": "default", "content": "new soul"})

    assert updated["error"] is None
    assert updated["result"] == {"profile": "default", "content": "new soul"}
    assert soul.read_text(encoding="utf-8") == "new soul"
    assert stat.S_IMODE(soul.stat().st_mode) == 0o640
    assert gateway_rpc("newcc.profiles.soul.get", {"profile": "default"})["result"] == {
        "profile": "default",
        "content": "new soul",
        "exists": True,
    }


def test_profile_soul_set_creates_missing_soul_with_0644(gateway_rpc, isolated_profiles):
    """A brand-new SOUL.md gets the explicit create_mode instead of inheriting
    the process umask (mkstemp's temp is 0600; without create_mode the new
    file would stay 0600, and a naive open() would follow umask)."""
    import os

    soul = isolated_profiles.default / "SOUL.md"
    assert not soul.exists()

    old_umask = os.umask(0o000)
    try:
        created = gateway_rpc("newcc.profiles.soul.set", {"profile": "default", "content": "fresh"})
    finally:
        os.umask(old_umask)

    assert created["error"] is None
    assert stat.S_IMODE(soul.stat().st_mode) == 0o644


def test_profile_soul_get_distinguishes_missing_from_existing_empty(gateway_rpc, isolated_profiles):
    soul = isolated_profiles.default / "SOUL.md"

    assert gateway_rpc("newcc.profiles.soul.get", {"profile": "default"})["result"] == {
        "profile": "default",
        "content": "",
        "exists": False,
    }

    soul.write_text("", encoding="utf-8")

    assert gateway_rpc("newcc.profiles.soul.get", {"profile": "default"})["result"] == {
        "profile": "default",
        "content": "",
        "exists": True,
    }


def test_profile_export_returns_archive_path_and_import_rejects_collision(gateway_rpc, isolated_profiles, tmp_path):
    assert gateway_rpc("profiles.create", {"name": "work", "clone_from": None})["error"] is None
    archive = tmp_path / "work-export"

    exported = gateway_rpc("newcc.profiles.export", {"profile": "work", "output_path": str(archive)})

    assert exported["error"] is None
    assert exported["result"] == {"path": f"{archive}.tar.gz"}
    imported = gateway_rpc("newcc.profiles.import", {"archive_path": f"{archive}.tar.gz", "name": "imported"})
    assert imported["error"] is None
    assert imported["result"]["profile"]["name"] == "imported"
    assert gateway_rpc("newcc.profiles.import", {"archive_path": f"{archive}.tar.gz", "name": "imported"})["error"]["code"] == 4006


def test_profile_active_set_acknowledges_canonical_default(gateway_rpc):
    response = gateway_rpc("newcc.profiles.active.set", {"profile": "Default"})

    assert response["error"] is None
    assert response["result"] == {"active": "default"}


@pytest.mark.parametrize(
    ("method", "params"),
    [
        ("newcc.profiles.rename", {"profile": "ghost", "new_name": "renamed"}),
        ("newcc.profiles.delete", {"profile": "ghost"}),
        ("newcc.profiles.soul.get", {"profile": "ghost"}),
        ("newcc.profiles.soul.set", {"profile": "ghost", "content": "soul"}),
        ("newcc.profiles.export", {"profile": "ghost", "output_path": "/tmp/ghost"}),
        ("newcc.profiles.active.set", {"profile": "ghost"}),
    ],
)
def test_profile_methods_reject_missing_profile_with_error_receipt(gateway_rpc, method, params):
    """Every lifecycle path names the unknown Profile in an error receipt and
    never fabricates a success result."""
    response = gateway_rpc(method, params)

    assert response.get("result") is None
    assert response["error"]["code"] == 4006
    assert response["error"]["message"]


def test_profile_rename_rejects_existing_target_and_invalid_names(gateway_rpc, isolated_profiles):
    assert gateway_rpc("profiles.create", {"name": "work", "clone_from": None})["error"] is None
    assert gateway_rpc("profiles.create", {"name": "research", "clone_from": None})["error"] is None

    # Renaming onto an existing Profile name must fail closed.
    assert gateway_rpc(
        "newcc.profiles.rename", {"profile": "work", "new_name": "research"}
    )["error"]["code"] == 4006

    # Invalid successor names are rejected before touching the filesystem.
    invalid = gateway_rpc(
        "newcc.profiles.rename", {"profile": "work", "new_name": "../escape"}
    )["error"]
    assert invalid["code"] == 4006
    assert (isolated_profiles.default / "profiles" / "work").exists()

    # The source Profile remains intact and still addressable.
    assert gateway_rpc("newcc.profiles.rename", {"profile": "work", "new_name": "writer"})["error"] is None


@pytest.mark.parametrize(
    ("method", "params"),
    [
        ("newcc.profiles.catalog", {"extra": True}),
        ("newcc.profiles.rename", {"profile": "work", "new_name": "renamed", "extra": True}),
        ("newcc.profiles.delete", {"profile": "work", "extra": True}),
        ("newcc.profiles.soul.get", {"profile": "default", "extra": True}),
        ("newcc.profiles.soul.set", {"profile": "default", "content": "soul", "extra": True}),
        ("newcc.profiles.export", {"profile": "work", "output_path": "/tmp/work", "extra": True}),
        ("newcc.profiles.import", {"archive_path": "/tmp/work.tar.gz", "name": None, "extra": True}),
        ("newcc.profiles.active.get", {"extra": True}),
        ("newcc.profiles.active.set", {"profile": "default", "extra": True}),
    ],
)
def test_profile_methods_reject_unknown_or_missing_parameters(gateway_rpc, method, params):
    # The upstream wire validator owns unknown fields; absent profile authority
    # is rejected earlier with its domain code. Both paths refuse the mutation.
    expected = 4006 if params.get("profile") == "work" else 4000
    assert gateway_rpc(method, params)["error"]["code"] == expected

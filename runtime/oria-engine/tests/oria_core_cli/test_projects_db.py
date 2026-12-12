from __future__ import annotations


"""Tests for the per-profile Projects store (oria_core_cli/projects_db)."""


import os
import sqlite3

import pytest

from oria_core_cli import projects_db as pdb


@pytest.fixture
def conn(tmp_path):
    c = pdb.connect(db_path=tmp_path / "projects.db")
    try:
        yield c
    finally:
        c.close()






def test_discovery_policy_change_clears_only_discovered_rows(conn):
    project_id = pdb.create_project(conn, name="Explicit", folders=["/www/explicit"])
    pdb.record_discovered_repos(
        conn, [("/www/scanned", "scanned")], policy_key="policy-a"
    )

    assert pdb.reconcile_discovered_repos_policy(conn, "policy-b") is True
    assert pdb.list_discovered_repos(conn) == []
    assert pdb.get_project(conn, project_id) is not None
    assert pdb.get_discovery_policy_key(conn) == "policy-b"






def test_create_get_list(conn):
    pid = pdb.create_project(conn, name="Oria Core", folders=["/tmp/hermes"])
    proj = pdb.get_project(conn, pid)

    assert proj is not None
    assert proj.slug == "oria-core"
    assert proj.name == "Oria Core"
    # First folder becomes primary.
    assert proj.primary_path == os.path.abspath("/tmp/hermes")
    assert [f.path for f in proj.folders] == [os.path.abspath("/tmp/hermes")]
    assert proj.folders[0].is_primary is True

    # Lookup by slug too.
    assert pdb.get_project(conn, "oria-core").id == pid
    assert len(pdb.list_projects(conn)) == 1


def test_hidden_project_paths_persist_and_normalize(tmp_path):
    db_path = tmp_path / "projects.db"
    repo = tmp_path / "repo"
    repo.mkdir()
    with pdb.connect_closing(db_path) as conn:
        pdb.remove_project_from_list(conn, path=str(repo / "."))
        pdb.remove_project_from_list(conn, path=str(repo))
    with pdb.connect_closing(db_path) as conn:
        assert pdb.list_hidden_project_paths(conn) == [str(repo)]


def test_hidden_project_paths_resolve_existing_real_paths(tmp_path):
    db_path = tmp_path / "projects.db"
    repo = tmp_path / "repo"
    alias = tmp_path / "repo-alias"
    repo.mkdir()
    alias.symlink_to(repo, target_is_directory=True)

    with pdb.connect_closing(db_path) as conn:
        pdb.remove_project_from_list(conn, path=str(alias))
        pdb.remove_project_from_list(conn, path=str(repo))

    with pdb.connect_closing(db_path) as conn:
        assert pdb.list_hidden_project_paths(conn) == [str(alias)]


def test_hidden_project_paths_schema_upgrades_legacy_database(tmp_path):
    db_path = tmp_path / "projects.db"
    with sqlite3.connect(db_path) as legacy_conn:
        legacy_conn.executescript(
            """
            CREATE TABLE projects (
                id TEXT PRIMARY KEY,
                slug TEXT NOT NULL UNIQUE,
                name TEXT NOT NULL,
                description TEXT,
                created_at INTEGER NOT NULL,
                archived INTEGER NOT NULL DEFAULT 0
            );
            """
        )

    with pdb.connect_closing(db_path) as conn:
        assert pdb.list_hidden_project_paths(conn) == []


def test_promote_auto_project_is_atomic_and_path_unique(tmp_path):
    repo = tmp_path / "repo"
    repo.mkdir()
    with pdb.connect_closing(tmp_path / "projects.db") as conn:
        pdb.remove_project_from_list(conn, path=str(repo))
        promoted = pdb.promote_auto_project(conn, path=str(repo), name="Renamed")
        again = pdb.upsert_project_path(conn, path=str(repo), name="Ignored")

        assert promoted.id == again.id
        assert pdb.get_project(conn, promoted.id).name == "Renamed"
        assert pdb.list_hidden_project_paths(conn) == []
        assert len(pdb.list_projects(conn)) == 1


def test_upsert_project_path_restores_archived_project_and_clears_discovery(conn):
    project_id = pdb.create_project(conn, name="Archived", folders=["/www/repo"])
    pdb.archive_project(conn, project_id)
    pdb.record_discovered_repos(conn, [("/www/repo", "repo")])

    project = pdb.upsert_project_path(conn, path="/www/repo", name="Restored")

    assert project.id == project_id
    assert project.archived is False
    assert project.name == "Archived"
    assert pdb.list_discovered_repos(conn) == []


def test_remove_project_from_list_archives_and_hides_all_folders(conn):
    project_id = pdb.create_project(
        conn,
        name="Explicit",
        folders=["/www/one", "/www/two"],
    )

    pdb.remove_project_from_list(conn, project_id=project_id)

    project = pdb.get_project(conn, project_id)
    assert project is not None
    assert project.archived is True
    assert [folder.path for folder in project.folders] == ["/www/one", "/www/two"]
    assert pdb.list_hidden_project_paths(conn) == ["/www/one", "/www/two"]












def test_project_for_path_skips_archived(conn):
    pid = pdb.create_project(conn, name="P", folders=["/www/app"])
    pdb.archive_project(conn, pid)

    assert pdb.project_for_path(conn, "/www/app/src") is None
    # Archived hidden from the default list but visible with include_archived.
    assert pdb.list_projects(conn) == []
    assert len(pdb.list_projects(conn, include_archived=True)) == 1

    pdb.restore_project(conn, pid)
    assert pdb.project_for_path(conn, "/www/app/src").id == pid


def test_create_dedups_by_primary_path(conn):
    pid = pdb.create_project(conn, name="GeoTrace", folders=["/www/geotrace"])

    # Same folder again (any name): refused, existing project named in error.
    with pytest.raises(ValueError, match="already belongs to project 'geotrace'"):
        pdb.create_project(conn, name="GeoTrace", folders=["/www/geotrace"])
    with pytest.raises(ValueError, match="already belongs"):
        pdb.create_project(conn, name="Other Name", primary_path="/www/geotrace")

    # Trailing-separator spelling of the same folder is still a duplicate.
    with pytest.raises(ValueError, match="already belongs"):
        pdb.create_project(conn, name="GeoTrace", primary_path="/www/geotrace/")

    # Deliberate duplicates stay possible.
    dup = pdb.create_project(
        conn, name="GeoTrace", folders=["/www/geotrace"], allow_duplicate_path=True
    )
    assert dup != pid
    assert len(pdb.list_projects(conn)) == 2


def test_create_dedup_ignores_archived_and_other_paths(conn):
    pid = pdb.create_project(conn, name="App", folders=["/www/app"])
    pdb.archive_project(conn, pid)

    # Archived project no longer blocks the path.
    fresh = pdb.create_project(conn, name="App", folders=["/www/app"])
    assert fresh != pid

    # Different folder is never a collision; folder-less projects don't match.
    pdb.create_project(conn, name="Elsewhere", folders=["/www/other"])
    pdb.create_project(conn, name="No Folder")


def test_find_by_primary_path(conn):
    pid = pdb.create_project(conn, name="App", folders=["/www/app"])

    assert pdb.find_by_primary_path(conn, "/www/app").id == pid
    assert pdb.find_by_primary_path(conn, "/www/app/").id == pid
    assert pdb.find_by_primary_path(conn, "/www/nope") is None
    assert pdb.find_by_primary_path(conn, "") is None






def test_per_profile_isolation(tmp_path):
    # Two distinct DB paths stand in for two profiles' ORIA_CORE_HOME.
    a = pdb.connect(db_path=tmp_path / "a" / "projects.db")
    b = pdb.connect(db_path=tmp_path / "b" / "projects.db")
    try:
        pdb.create_project(a, name="Only In A", folders=["/a"])
        pdb.record_discovered_repos(a, [("/a/scanned", "scanned")])

        assert [p.slug for p in pdb.list_projects(a)] == ["only-in-a"]
        assert pdb.list_projects(b) == []
        assert [row["root"] for row in pdb.list_discovered_repos(a)] == [
            os.path.abspath("/a/scanned")
        ]
        assert pdb.list_discovered_repos(b) == []
    finally:
        a.close()
        b.close()

from __future__ import annotations


"""Regression tests for the TUI gateway's ``session.list`` handler.

History:
- The original implementation hardcoded an allow-list of known gateway
  sources (``tui, cli, telegram, discord, slack, ...``). New or unlisted
  sources (``acp``, ``webhook``, user-defined ``ORIA_CORE_SESSION_SOURCE``
  values, newly-added platforms) were silently dropped from the resume
  picker — users reported "lots of sessions are missing from browse
  but exist in .oria-core/sessions."
- The handler now deny-lists only the internal/noisy source ``tool``
  (sub-agent runs) and surfaces every other source to the picker.
- The default ``limit`` raised from 20 to 200 so longer-running users
  can scroll through their history without hitting an artificial cap.
"""


from tui_gateway import server


class _StubDB:
    def __init__(self, rows):
        self.rows = rows
        self.calls: list[dict] = []

    def list_sessions_rich(self, **kwargs):
        self.calls.append(kwargs)
        return list(self.rows)


def _call(limit: int | None = None, archived: str | None = None):
    params: dict = {}
    if limit is not None:
        params["limit"] = limit
    if archived is not None:
        params["archived"] = archived
    return server.handle_request({
        "id": "1",
        "method": "session.list",
        "params": params,
    })


def test_session_list_surfaces_all_user_facing_sources(monkeypatch):
    """acp / webhook / custom sources should all appear; only ``tool`` is hidden."""
    rows = [
        {"id": "tui-1", "source": "tui", "started_at": 9},
        {"id": "tool-1", "source": "tool", "started_at": 8},
        {"id": "tg-1", "source": "telegram", "started_at": 7},
        {"id": "acp-1", "source": "acp", "started_at": 6},
        {"id": "cli-1", "source": "cli", "started_at": 5},
        {"id": "webhook-1", "source": "webhook", "started_at": 4},
        {"id": "custom-1", "source": "my-custom-source", "started_at": 3},
    ]
    db = _StubDB(rows)
    monkeypatch.setattr(server, "_get_db", lambda: db)

    resp = _call(limit=10)
    ids = [s["id"] for s in resp["result"]["sessions"]]

    # Every human-facing source — including previously-hidden acp, webhook,
    # and custom sources — must surface in the picker now.
    assert "tg-1" in ids
    assert "tui-1" in ids
    assert "cli-1" in ids
    assert "acp-1" in ids, "acp sessions were being hidden by the old allow-list"
    assert "webhook-1" in ids, "webhook sessions were being hidden by the old allow-list"
    assert "custom-1" in ids, "custom ORIA_CORE_SESSION_SOURCE values were being hidden"

    # Only internal sub-agent runs stay hidden.
    assert "tool-1" not in ids


def test_session_list_exposes_authoritative_workspace_kind_and_public_cwd(monkeypatch):
    db = _StubDB(
        [
            {
                "id": "project-1",
                "source": "desktop",
                "started_at": 2,
                "cwd": "/repo/project",
                "workspace_kind": "project",
                "project_id": "p_project",
            },
            {
                "id": "projectless-1",
                "source": "desktop",
                "started_at": 1,
                "cwd": "/Users/example/Documents/Oria/2026-08-21/chat-x/work",
                "workspace_kind": "projectless",
                "project_id": None,
            },
        ]
    )
    monkeypatch.setattr(server, "_get_db", lambda: db)

    sessions = _call(limit=10)["result"]["sessions"]

    assert sessions[0]["workspace_kind"] == "project"
    assert sessions[0]["cwd"] == "/repo/project"
    assert sessions[0]["project_id"] == "p_project"
    assert sessions[1]["workspace_kind"] == "projectless"
    assert sessions[1]["cwd"] is None
    assert sessions[1]["project_id"] is None


def test_session_list_rejects_malformed_explicit_workspace_row(monkeypatch):
    """Stored explicit scope is authoritative; it may not degrade to cwd guessing."""
    db = _StubDB(
        [
            {
                "id": "broken-projectless",
                "source": "desktop",
                "started_at": 1,
                "cwd": "/repo/project",
                "workspace_kind": "projectless",
                "project_id": "p_impossible",
            }
        ]
    )
    monkeypatch.setattr(server, "_get_db", lambda: db)

    response = _call(limit=10)

    assert response["error"]["code"] == 5006


def test_session_list_forwards_archive_filter_and_surfaces_flag(monkeypatch):
    db = _StubDB(
        [
            {
                "id": "archived-1",
                "source": "desktop",
                "started_at": 9,
                "archived": 1,
                "workspace_kind": "projectless",
                "project_id": None,
            }
        ]
    )
    monkeypatch.setattr(server, "_get_db", lambda: db)

    resp = _call(limit=10, archived="only")

    assert resp["result"]["sessions"] == [
        {
            "id": "archived-1",
            "stored_session_id": "archived-1",
            "parent_session_id": None,
            "profile": "default",
            "title": "",
            "preview": "",
            "started_at": 9,
            "message_count": 0,
            "source": "desktop",
            "archived": True,
            "pinned": False,
            "workspace_kind": "projectless",
            "project_id": None,
            "cwd": None,
        }
    ]
    assert db.calls == [
        {
            "source": None,
            "limit": 200,
            "order_by_last_active": True,
            "compact_rows": True,
            "include_archived": False,
            "archived_only": True,
        }
    ]


def test_session_list_rejects_invalid_archive_filter(monkeypatch):
    db = _StubDB([])
    monkeypatch.setattr(server, "_get_db", lambda: db)

    resp = _call(archived="trash")

    assert resp["error"]["code"] == 4006
    assert db.calls == []

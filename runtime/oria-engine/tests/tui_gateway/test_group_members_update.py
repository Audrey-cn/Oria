"""Version-fenced member edits persist the roster and its routing together."""

from __future__ import annotations

import asyncio
from concurrent.futures import ThreadPoolExecutor
import os
from pathlib import Path
import subprocess
import sys
import textwrap
import threading
from types import SimpleNamespace

import pytest

from gateway import hosted_rooms as rooms
from gateway.hosted_room_context import room_context, set_room_context
from oria_core_state_runtime import RuntimeStoreError


@pytest.fixture
def room(tmp_path, monkeypatch):
    home = tmp_path / "hermes"
    home.mkdir()
    monkeypatch.setenv("ORIA_CORE_HOME", str(home))
    (home / "config.yaml").write_text("{}\n", encoding="utf-8")
    for name in ("ops", "reviewer"):
        profile = home / "profiles" / name
        profile.mkdir(parents=True)
        (profile / "config.yaml").write_text("{}\n", encoding="utf-8")
    db_path = home / "state.db"
    state = rooms.create_room(
        db_path, room_id="room", name="Room", authority_gateway_id=rooms.local_authority_gateway_id(),
        members=[{"member_id": "owner", "profile": "default", "handle": "owner"},
                 {"member_id": "operator", "profile": "ops", "handle": "operator"}],
    )
    return db_path, state


def update(room, **params):
    from gateway.session_group_controls import update_group_members

    db_path, state = room
    return update_group_members(
        db_path, {"room_id": "room", "expected_version": state["revision"], **params},
        local_profiles=("default", "ops", "reviewer"),
    )["room"]


def snapshot(db_path):
    return (rooms.room_state(db_path, room_id="room"),
            room_context(db_path, room_id="room"), rooms.read_events(db_path, room_id="room"))


def test_registered_rpc_updates_members_and_persists_revision(room, monkeypatch):
    import tui_gateway.server as server

    handler = server._methods.get("groups.members.update")
    assert callable(handler), "groups.members.update must reach the actual RPC table"
    db_path, state = room
    monkeypatch.setattr(rooms, 'default_db_path', lambda: db_path)
    result = handler(1, {"room_id": "room", "expected_version": state["revision"],
                         "add_members": ["reviewer", "reviewer", "default"], "remove_members": ["ops"]})
    assert "error" not in result, result
    saved = result["result"]["room"]
    assert [member["profile"] for member in saved["members"]] == ["default", "reviewer"]
    assert saved["revision"] == state["revision"] + 1
    assert rooms.room_state(db_path, room_id="room")["members"] == saved["members"]


def test_removal_wins_when_profile_is_also_added(room):
    saved = update(room, add_members=['ops', 'reviewer'], remove_members=['ops'])
    assert [member['profile'] for member in saved['members']] == ['default', 'reviewer']


def test_profile_target_alias_cannot_duplicate_an_existing_custom_member(room):
    from gateway.session_group_controls import update_group_members

    before = snapshot(room[0])
    with pytest.raises(RuntimeStoreError) as raised:
        update_group_members(room[0], {'room_id': 'room', 'add_members': ['OPS']},
                             local_profiles=('default', 'ops', 'OPS'))
    assert raised.value.reason == 'invalid_params'
    assert snapshot(room[0]) == before


def test_omitted_expected_version_updates_current_room(room):
    from gateway.session_group_controls import update_group_members

    saved = update_group_members(room[0], {'room_id': 'room', 'add_members': ['reviewer']},
                                 local_profiles=('default', 'ops', 'reviewer'))['room']
    assert saved['revision'] == room[1]['revision'] + 1
    assert [member['profile'] for member in saved['members']] == ['default', 'ops', 'reviewer']


def test_zero_expected_version_is_a_stale_conflict(room):
    before = snapshot(room[0])
    with pytest.raises(RuntimeStoreError) as raised:
        update(room, expected_version=0)
    assert raised.value.reason == 'version_conflict'
    assert snapshot(room[0]) == before


def test_rpc_preserves_stale_conflict_and_optional_profile(room, monkeypatch):
    import tui_gateway.server as server

    monkeypatch.setattr(rooms, 'default_db_path', lambda: room[0])
    monkeypatch.setattr(server, '_current_profile_name', lambda: 'default')
    before = snapshot(room[0])
    result = server._methods['groups.members.update'](1, {
        'profile': 'default', 'room_id': 'room', 'expected_version': 0, 'remove_members': ['ops']})
    assert result['error']['data']['reason'] == 'version_conflict'
    assert result['error']['data']['revision'] == room[1]['revision']
    assert snapshot(room[0]) == before


def test_concurrent_updates_share_one_revision_fence(room):
    barrier = threading.Barrier(2)

    def edit(add):
        barrier.wait(timeout=5)
        try:
            return update(room, add_members=add)
        except RuntimeStoreError as exc:
            return exc.reason

    with ThreadPoolExecutor(max_workers=2) as pool:
        outcomes = list(pool.map(edit, (['reviewer'], [])))
    assert sum(isinstance(result, dict) for result in outcomes) == 1
    assert outcomes.count('version_conflict') == 1
    state, _, log = snapshot(room[0])
    assert state['revision'] == room[1]['revision'] + 1
    assert len(log['events']) == 1


@pytest.mark.parametrize('status', ['queued', 'running', 'stopping', 'indeterminate', 'deferred'])
def test_active_tasks_refuse_roster_changes_without_persisting(room, status):
    from gateway import hosted_room_driver as tasks

    identity = tasks.TaskIdentity('room', 'task', 'thread', 'turn')
    tasks.admit_task(room[0], identity, payload={
        'target_profile': 'default', 'target_member_id': 'owner', 'source_event_seq': 1, 'prompt': 'frozen'},
        clock=lambda: 1.0)
    with rooms._transaction(room[0], immediate=True) as conn:
        conn.execute('UPDATE hosted_room_driver_tasks SET status=? WHERE room_id=?', (status, 'room'))
    before = snapshot(room[0])
    with pytest.raises(RuntimeStoreError) as raised:
        update(room, add_members=['reviewer'])
    assert raised.value.reason == 'runtime_coordination_required'
    assert snapshot(room[0]) == before
    assert tasks.get_task(room[0], identity)['status'] == status


@pytest.mark.parametrize("params", [
    {"room_id": None}, {"room_id": ""}, {"room_id": 1},
    {"expected_version": None}, {"expected_version": True}, {"expected_version": 1.5},
    {"expected_version": "1"}, {"expected_version": -1},
    {"add_members": "reviewer"}, {"add_members": [1]}, {"add_members": ["missing"]},
    {"remove_members": None}, {"remove_members": [False]}, {"lead": 3},
    {"unexpected": True},
])
def test_rejects_invalid_input_without_mutation(room, params):
    before = snapshot(room[0])
    with pytest.raises(RuntimeStoreError) as raised:
        update(room, **params)
    assert raised.value.reason == "invalid_params"
    assert snapshot(room[0]) == before


def test_stale_version_does_not_change_members_routing_or_log(room):
    update(room, add_members=["reviewer"])
    before = snapshot(room[0])
    with pytest.raises(RuntimeStoreError) as raised:
        update(room, remove_members=["default"], lead="reviewer")
    assert raised.value.reason == "version_conflict"
    assert raised.value.revision == before[0]["revision"]
    assert snapshot(room[0]) == before


def test_empty_final_group_is_rejected_atomically(room):
    before = snapshot(room[0])
    with pytest.raises(RuntimeStoreError) as raised:
        update(room, remove_members=["default", "ops"])
    assert raised.value.reason == "invalid_params"
    assert snapshot(room[0]) == before


def lead_room(room):
    db_path, _ = room
    set_room_context(db_path, room_id="room", event_id="lead", purpose="Purpose", notes="Notes",
                     routing="lead", lead_member_id="owner")
    return db_path, rooms.room_state(db_path, room_id="room")


def test_removed_lead_promotes_first_remaining_member(room):
    room = lead_room(room)
    saved = update(room, remove_members=["default"])
    assert [member["profile"] for member in saved["members"]] == ["ops"]
    assert room_context(room[0], room_id="room") == {
        "purpose": "Purpose", "notes": "Notes", "routing": "lead", "lead_member_id": "operator"}
    assert saved["revision"] == room[1]["revision"] + 1


def test_explicit_lead_replaces_removed_lead_with_new_member(room):
    room = lead_room(room)
    update(room, add_members=["reviewer"], remove_members=["default"], lead="reviewer")
    assert room_context(room[0], room_id="room")["lead_member_id"] == "reviewer"


@pytest.mark.parametrize("lead", [None, "missing", "default"])
def test_lead_routing_rejects_null_or_nonmember_after_removal(room, lead):
    room = lead_room(room)
    before = snapshot(room[0])
    with pytest.raises(RuntimeStoreError) as raised:
        update(room, remove_members=["default"], lead=lead)
    assert raised.value.reason == "invalid_params"
    assert snapshot(room[0]) == before


def test_everyone_routing_accepts_null_and_keeps_no_lead(room):
    saved = update(room, remove_members=["default"], lead=None)
    assert saved["members"][0]["profile"] == "ops"
    assert room_context(room[0], room_id="room")["lead_member_id"] == ""


def test_native_dispatch_requires_control_and_rejects_stale_versions(room):
    from gateway.session_controls import AuthorityConnection
    from oria_core_state import SessionDB

    async def probe():
        with SessionDB(room[0]) as db:
            authority = SimpleNamespace(profile_id=str(Path(room[0]).parent), instance_id="test", db=db,
                                        events={}, sessions={})
            denied = AuthorityConnection(authority, object(), {"user_id": "reader", "capabilities": ["session:read"]})
            request = {"id": 1, "method": "groups.members.update", "params": {
                "room_id": "room", "expected_version": room[1]["revision"], "remove_members": ["ops"]}}
            result = await denied.dispatch(request)
            assert result["error"]["message"] == "permission_denied"
            owner = AuthorityConnection(authority, object(), {"user_id": "reader"})
            result = await owner.dispatch(request)
            assert "result" in result, result
            stale = await owner.dispatch(request)
            assert stale["error"]["data"]["reason"] == "version_conflict"
            assert stale["error"]["data"]["revision"] == room[1]["revision"] + 1

    asyncio.run(probe())


def test_native_first_call_in_a_cold_process_has_a_wire_contract(room):
    script = textwrap.dedent('''
        import asyncio
        from pathlib import Path
        import sys
        from types import SimpleNamespace
        from gateway.session_controls import AuthorityConnection
        from oria_core_state import SessionDB
        assert 'gateway.session_group_controls' not in sys.modules
        async def probe():
            with SessionDB(Path(sys.argv[1])) as db:
                authority = SimpleNamespace(profile_id=str(Path(sys.argv[1]).parent),
                    instance_id='cold', db=db, events={}, sessions={})
                connection = AuthorityConnection(authority, object(), {'user_id': 'reader'})
                result = await connection.dispatch({'id': 1, 'method': 'groups.members.update',
                    'params': {'room_id': 'room', 'expected_version': 1}})
                assert 'result' in result, result
                assert result['result']['room']['revision'] == 2
        asyncio.run(probe())
    ''')
    env = dict(os.environ, ORIA_CORE_HOME=str(Path(room[0]).parent))
    result = subprocess.run([sys.executable, '-c', script, str(room[0])],
                            capture_output=True, text=True, env=env, timeout=30)
    assert result.returncode == 0, result.stdout + result.stderr

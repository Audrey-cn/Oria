"""Desktop permission mode changes persist the shared route's YOLO switch, including OFF."""
import asyncio
import subprocess
import sys
from types import SimpleNamespace

import pytest
import pytest_asyncio

from gateway.session import AsyncSessionStore, SessionStore
from gateway.config import GatewayConfig
from gateway.session_authority import initialize_session_authority
from gateway.session_controls import AuthorityConnection
from tests.gateway.test_session_edit_policy import _runner
from tools.approval import clear_session, is_session_yolo_enabled


@pytest_asyncio.fixture
async def mode_session(tmp_path, monkeypatch):
    from gateway import run
    monkeypatch.setattr(run, '_load_gateway_config', lambda *a: {})
    store = SessionStore(tmp_path / 'sessions', GatewayConfig())
    runner = _runner(store)
    runner.async_session_store = AsyncSessionStore(store)
    authority = await initialize_session_authority(runner, profile_id='owned', instance_id='first')
    connection = AuthorityConnection(authority, object(), {'user_id': 'human', 'native_bootstrap': True})
    actor = connection.actor
    created = await connection.dispatch({'id': 'create', 'method': 'session.create', 'params': {
        'request_id': 'mode', 'source': 'gui', 'cwd': str(tmp_path), 'model': 'frozen', 'toolsets': []}})
    assert 'result' in created, created
    sid = created['result']['session_id']
    route = authority.sessions[sid].route
    try:
        yield SimpleNamespace(connection=connection, store=store, sid=sid, route=route)
    finally:
        clear_session(route)
        connection.actor = actor
        await connection.close()
        store.close_all_db_handles()


async def _rpc(session, method, **params):
    return await session.connection.dispatch({'id': method, 'method': method,
                                              'params': {'session_id': session.sid, **params}})


@pytest.mark.asyncio
@pytest.mark.parametrize('mode, policy, enabled', [
    ('default', 'strict', False),
    ('accept_edits', 'balanced', False),
    ('dont_ask', 'trusted', True),
    ('dont_ask', 'full-auto', True),
])
async def test_mode_change_yolo_bypass_survives_a_fresh_owner_process(mode_session, mode, policy, enabled):
    session = mode_session
    # Start on the opposite edge using the existing persisted /yolo API.
    seeded = await _rpc(session, 'config.set', key='yolo', value='0' if enabled else '1')
    assert 'result' in seeded, seeded
    changed = await _rpc(session, 'session.mode.set', mode_id=mode, execution_policy=policy)
    assert changed['result']['current_mode_id'] == mode, changed
    assert changed['result']['execution_policy'] == policy
    assert is_session_yolo_enabled(session.route) is enabled

    probe = '''
import sys
from pathlib import Path
from types import SimpleNamespace
from gateway.config import GatewayConfig
from gateway.session import SessionStore
from gateway.session_managed_worker import _session_yolo
store = SessionStore(Path(sys.argv[1]), GatewayConfig())
try:
    # A frozen --yolo launch must not override an explicitly persisted OFF.
    enabled = _session_yolo(SimpleNamespace(runner=SimpleNamespace(session_store=store)),
                            sys.argv[2], SimpleNamespace(yolo=True))
    print('ENABLED', enabled)
finally:
    store.close_all_db_handles()
'''
    restarted = await asyncio.to_thread(
        subprocess.run, [sys.executable, '-c', probe, str(session.store.sessions_dir), session.route],
        capture_output=True, text=True, timeout=30, check=False)
    assert restarted.returncode == 0, restarted.stdout + restarted.stderr
    assert restarted.stdout.strip() == ('ENABLED True' if enabled else 'ENABLED False'), restarted.stdout


@pytest.mark.asyncio
@pytest.mark.parametrize('refusal', ['native_owner', 'capability', 'mode', 'policy', 'draining', 'read_only'])
async def test_refused_mode_change_does_not_revoke_the_route(mode_session, refusal):
    session = mode_session
    seeded = await _rpc(session, 'config.set', key='yolo', value='1')
    assert 'result' in seeded, seeded
    connection = session.connection
    params = {'mode_id': 'default', 'execution_policy': 'strict'}
    reason = 'permission_denied'
    if refusal == 'native_owner':
        connection.native_owner = False
    elif refusal == 'capability':
        from dataclasses import replace
        connection.actor = replace(connection.actor, capabilities=frozenset({'session:read'}))
    elif refusal == 'mode':
        params['mode_id'], reason = 'unknown', 'invalid_params'
    elif refusal == 'policy':
        params['execution_policy'], reason = 'trusted', 'invalid_params'
    elif refusal == 'draining':
        connection.authority.runner._draining, reason = True, 'runtime_draining'
    else:
        connection.authority.sessions[session.sid].source, reason = None, 'session_read_only'
    refused = await _rpc(session, 'session.mode.set', **params)
    assert refused['error']['data']['reason'] == reason, refused
    assert session.store.lookup_by_session_key(session.route).yolo is True
    assert is_session_yolo_enabled(session.route) is True


@pytest.mark.asyncio
async def test_failed_mode_revoke_persistence_still_revokes_the_live_bypass(mode_session, monkeypatch, caplog):
    session = mode_session
    seeded = await _rpc(session, 'config.set', key='yolo', value='1')
    assert 'result' in seeded, seeded

    def unavailable(*_args):
        raise OSError('routing store unavailable')
    monkeypatch.setattr(session.store, 'set_session_yolo', unavailable)
    with caplog.at_level('WARNING', logger='tools.approval_yolo'):
        revoked = await _rpc(session, 'session.mode.set', mode_id='default')
    assert revoked['result']['current_mode_id'] == 'default', revoked
    assert is_session_yolo_enabled(session.route) is False
    # The shared API logs the failed restore write and keeps the live revoke authoritative.
    assert 'failed to persist session yolo=False' in caplog.text
    assert (await _rpc(session, 'session.mode.get'))['result']['current_mode_id'] == 'default'


@pytest.mark.asyncio
async def test_bot_permission_lease_ends_at_turn_completion_without_persisting_yolo(mode_session):
    session = mode_session
    changed = await _rpc(
        session, 'session.mode.set', mode_id='default', execution_policy='strict',
        bot_permission_lease={'mode': 'until-task-end'}, bot_submission_id='bot-turn')
    assert changed['result']['execution_policy'] == 'strict', changed
    assert changed['result']['current_mode_id'] == 'default'
    assert session.store.lookup_by_session_key(session.route).yolo is False
    assert not is_session_yolo_enabled(session.route)

    authority = session.connection.authority
    live = authority.sessions[session.sid]
    authority._stamp_claim(SimpleNamespace(session_id=session.sid), live,
                           {'admission_id': 'unrelated', 'generation': 1, 'request_id': 'earlier'})
    assert (await _rpc(session, 'session.mode.get'))['result']['execution_policy'] == 'strict'
    live.event_stream.publish(session.sid, {})
    authority._stamp_claim(SimpleNamespace(session_id=session.sid), live,
                           {'admission_id': 'bot-turn-admission', 'generation': 2, 'request_id': 'bot-turn'})
    assert (await _rpc(session, 'session.mode.get'))['result']['execution_policy'] == 'full-auto'
    live.event_stream.publish(session.sid, {}, execution={'admission_id': 'unrelated'})
    assert (await _rpc(session, 'session.mode.get'))['result']['execution_policy'] == 'full-auto'
    live.event_stream.publish(session.sid, {})
    current = await _rpc(session, 'session.mode.get')
    assert current['result']['execution_policy'] == 'strict'
    assert current['result']['current_mode_id'] == 'default'


@pytest.mark.asyncio
async def test_expired_bot_permission_lease_uses_the_base_policy_at_the_next_tool(mode_session, monkeypatch):
    import time
    from tools.approval import get_session_execution_policy

    session = mode_session
    now = time.time()
    authority = session.connection.authority
    live = authority.sessions[session.sid]
    authority._stamp_claim(SimpleNamespace(session_id=session.sid), live,
                           {'admission_id': 'bot-turn-admission', 'generation': 1, 'request_id': 'bot-turn'})
    changed = await _rpc(
        session, 'session.mode.set', mode_id='accept_edits', execution_policy='balanced',
        bot_permission_lease={'mode': 'ttl', 'expires_at': int((now + 60) * 1000)},
        bot_submission_id='bot-turn')
    assert changed['result']['execution_policy'] == 'full-auto', changed

    # Simulate resume from sleep before the activation loop's timer gets CPU time.
    monkeypatch.setattr(time, 'time', lambda: now + 61)
    assert get_session_execution_policy(session.route) == 'balanced'
    current = await _rpc(session, 'session.mode.get')
    assert current['result']['current_mode_id'] == 'accept_edits'

@pytest.mark.parametrize('command, approved', [
    ('npm test', True),
    ('git log --grep push', True),
    ('sudo make install', False),
    ('rm notes.txt', False),
    ('git -c color.ui=auto push origin topic', False),
    ('npm publish', False),
])
def test_workspace_policy_prompts_for_operator_boundaries(monkeypatch, command, approved):
    from tools import approval, approval_context
    monkeypatch.setattr(approval_context, '_get_approval_config',
                        lambda: {'execution_policy': 'balanced'})
    monkeypatch.setattr(approval, '_run_approval_gate',
                        lambda **_: {'approved': False, 'message': 'approval required'})
    assert approval.check_all_command_guards(command, 'local')['approved'] is approved

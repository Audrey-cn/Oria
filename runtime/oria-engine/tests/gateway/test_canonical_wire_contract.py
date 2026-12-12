"""The canonical dispatcher speaks only the declared wire contract (``tui_gateway/contracts``)."""
from types import SimpleNamespace

import pytest

from gateway.session_authority import LiveSession, SessionAuthority
from gateway.session_controls import AuthorityConnection
from gateway.session_group_controls import GROUP_METHODS
from oria_core_state import SessionDB
from oria_core_state_runtime import begin_runtime_epoch
from tui_gateway.contracts.registry import CANONICAL_METHODS, METHODS


@pytest.fixture
def owner(tmp_path):
    with SessionDB(db_path=tmp_path / 'state.db') as db:
        db.create_session('s', source='test')
        epoch = begin_runtime_epoch(db, instance_id='current')
        authority = SessionAuthority(SimpleNamespace(_draining=False), profile_id='owned',
                                     instance_id='current', db=db, epoch=epoch)
        authority.sessions['s'] = LiveSession(None, 'route')
        yield AuthorityConnection(authority, object(), {'user_id': 'owner'}), db


def test_every_canonical_verb_has_a_declared_contract(owner):
    """Each name the authority answers is a ``METHODS`` (shared with the sidecar) or
    ``CANONICAL_METHODS`` declaration, so it is rendered into the generated TypeScript and
    OpenRPC; and no canonical declaration outlives its handler."""
    connection, _ = owner
    served = set(connection.handlers()) | set(GROUP_METHODS) | {'profiles.list'}
    assert sorted(served - set(METHODS) - set(CANONICAL_METHODS)) == []
    assert sorted(set(CANONICAL_METHODS) - served) == []


@pytest.mark.asyncio
async def test_declared_params_gate_canonical_verbs_before_their_handlers(owner):
    """An unknown or missing key is ``4001 invalid_params`` naming the field, including verbs
    whose handlers only ``.get`` their keys; a well-formed call is unaffected."""
    connection, db = owner
    revision = db.get_session('s')['runtime_revision']
    mutate = {'session_id': 's', 'request_id': 'r1', 'expected_revision': revision,
              'operation': 'rename', 'payload': {'title': 'Declared'}}
    try:
        for method, params, field in (
                ('prompt.receipt', {'session_id': 's', 'admission_id': 'a', 'bogus': 1}, 'bogus'),
                ('prompt.cancel', {'session_id': 's'}, 'admission_id'),
                ('prompt.resume_queue', {}, 'session_id'),
                ('prompt.resume_queue', {'session_id': 's', 'admission_id': 'a'}, 'admission_id'),
                ('session.mutate', {**mutate, 'expected_revison': revision}, 'expected_revison')):
            response = await connection.dispatch({'id': 1, 'method': method, 'params': params})
            assert response['error']['code'] == 4001, (method, response)
            assert response['error']['data']['reason'] == 'invalid_params'
            assert field in response['error']['data']['fields'], (method, response)
        applied = await connection.dispatch({'id': 2, 'method': 'session.mutate', 'params': mutate})
        CANONICAL_METHODS['session.mutate'].result.model_validate(applied['result'])
        assert db.get_session('s')['title'] == 'Declared'
    finally:
        await connection.close()


@pytest.mark.asyncio
async def test_input_receipt_recovers_the_same_committed_admission_after_disconnect(owner, monkeypatch):
    from oria_core_state_runtime import claim_session_input, list_session_admissions, settle_session_input
    connection, db = owner
    authority = connection.authority
    monkeypatch.setattr(authority, '_schedule', lambda *_: None)
    actor = {'user_id': 'owner', 'native_bootstrap': True}
    original = AuthorityConnection(authority, object(), actor)
    original.subscriptions['s'] = 'subscription'
    current = AuthorityConnection(authority, object(), actor)
    foreign = AuthorityConnection(authority, object(), {**actor, 'user_id': 'other'})
    denied = AuthorityConnection(authority, object(), {**actor, 'capabilities': ['session:read']})
    digest = 'a' * 64
    query = {'session_id': 's', 'input_id': 'input', 'oria_input_digest': digest}

    async def receipt(peer, **params):
        return await peer.dispatch({'id': 3, 'method': 'prompt.receipt', 'params': params})

    try:
        assert original.receipt_scope() == current.receipt_scope() != foreign.receipt_scope()
        assert len(original.receipt_scope()) == 64
        first = await original.dispatch({'id': 1, 'method': 'prompt.submit',
                                         'params': dict(query, text='one sensitive input')})
        assert 'result' in first, first
        original.subscriptions.clear()
        await original.close()  # the new connection has no subscription and never got the ACK
        admission_id = first['result']['admission_id']
        replay = await receipt(current, **query)
        assert replay['result'] == {**first['result'], 'input_id': 'input'}
        assert 'sensitive' not in repr(replay)
        assert (await receipt(foreign, **query))['error']['message'] == 'input_not_admitted'
        assert (await receipt(denied, **query))['error']['message'] == 'permission_denied'
        assert (await receipt(current, **dict(query, oria_input_digest='b' * 64)))['error']['message'] == 'admission_conflict'
        assert (await receipt(current, **dict(query, session_id='other')))['error']['message'] == 'not_found'
        assert (await receipt(current, **dict(query, profile='other')))['error']['message'] == 'profile_mismatch'
        assert len(list_session_admissions(db, session_id='s', pending_only=False)) == 1
        claim = claim_session_input(db, epoch=authority.epoch, session_id='s')
        assert (await receipt(current, **query))['result']['status'] == 'started'
        settle_session_input(db, epoch=authority.epoch, admission_id=admission_id,
                             generation=claim['generation'], outcome='completed')
        final = (await receipt(current, **query))['result']
        assert final['status'] == 'terminal' and final['outcome'] == 'completed'
        legacy = (await receipt(current, session_id='s', admission_id=admission_id))['result']
        assert final == {**legacy, 'input_id': 'input'}
    finally:
        original.subscriptions.clear()
        for peer in (connection, original, current, foreign, denied):
            await peer.close()


@pytest.mark.asyncio
async def test_input_receipt_requires_one_well_formed_identifier(owner):
    connection, _ = owner
    try:
        for fields in ({}, {'admission_id': 'x', 'input_id': 'y'}, {'input_id': ' '},
                       {'input_id': 5}, {'admission_id': None}, {'input_id': 'a' * 1025},
                       {'input_id': 'unseen', 'oria_input_digest': 'bad'}, {'input_id': 'x', 'include_result': 1},
                       {'admission_id': 'x', 'oria_input_digest': 'a' * 64}):
            result = await connection.dispatch({'id': 1, 'method': 'prompt.receipt',
                                                'params': {'session_id': 's', **fields}})
            assert result['error']['message'] == 'invalid_params'
    finally:
        await connection.close()


@pytest.mark.asyncio
async def test_native_ready_negotiates_receipt_scope_without_exposing_grant_or_subject(owner, monkeypatch):
    import json
    from tui_gateway import server, ws

    connection, _ = owner
    monkeypatch.setattr(server, '_WS_ORPHAN_REAP_GRACE_S', 0)
    monkeypatch.setattr(server, 'resolve_skin', lambda: {})

    class Socket:
        scope = {'hermes.session_authority': connection.authority}

        async def accept(self, **kwargs):
            pass

        async def send_text(self, line):
            self.frames.extend(json.loads(part) for part in line.splitlines() if part.strip())

        async def receive_text(self):
            raise ws._WebSocketDisconnect()

        async def close(self):
            pass

    try:
        for native, capabilities, eligible in ((True, ['session:submit'], True),
                                               (False, ['session:submit'], False),
                                               (True, ['session:read'], False)):
            socket = Socket()
            socket.frames = []
            await ws.handle_ws(socket, auth_identity={'user_id': 'private-user', 'native_bootstrap': native,
                                                       'capabilities': capabilities})
            wire = socket.frames[0]['params']['payload']['wire']
            assert 'session.events.since' in wire['features']
            assert ('prompt.receipt.by_input' in wire['features']) is eligible
            assert (len(wire.get('receipt_scope', '')) == 64) is eligible
            assert 'private-user' not in repr(wire)
    finally:
        await connection.close()

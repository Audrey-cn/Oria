"""A composer still rendering the prior turn can enqueue after the owner went idle."""
import asyncio

import pytest

from gateway.session_controls import AuthorityConnection
from tests.gateway.test_surface_admission import _authority


@pytest.mark.asyncio
@pytest.mark.parametrize('dispatch_when_idle,paused,should_dispatch', [
    (True, False, True),
    (False, False, False),
    (True, True, False),
])
async def test_dispatch_when_idle_preserves_manual_and_paused_queue(
    tmp_path, monkeypatch, dispatch_when_idle, paused, should_dispatch,
):
    answered = asyncio.Event()
    seen = []

    async def answer(event):
        seen.append(event.text)
        answered.set()
        return 'ok'

    owner = await _authority(tmp_path, monkeypatch, answer)
    connection = AuthorityConnection(owner, object(), {'user_id': 'owner'})

    async def rpc(method, **params):
        reply = await connection.dispatch({
            'id': 1, 'method': method, 'params': {'session_id': 's', **params},
        })
        assert 'result' in reply, reply
        return reply['result']

    try:
        await rpc('session.resume')
        revision = 0
        if paused:
            result = await rpc('session.queue.pause', expected_revision=revision)
            revision = result['queue']['revision']
        params = {'dispatch_when_idle': True} if dispatch_when_idle else {}
        result = await rpc('session.queue.enqueue', expected_revision=revision,
                           idempotency_key='one', text='next message', **params)
        assert result['queue']['items'][0]['status'] == 'queued'
        if should_dispatch:
            await asyncio.wait_for(answered.wait(), 5)
            await owner.sessions['s'].task
            assert seen == ['next message']
            assert owner.db.read_turn_queue_snapshot('s')['items'] == []
        else:
            wake = owner._desktop_queue_tasks.get('s')
            if wake is not None:
                await wake
            assert not seen
            assert owner.db.read_turn_queue_snapshot('s')['items'][0]['status'] == 'queued'
    finally:
        await connection.close()

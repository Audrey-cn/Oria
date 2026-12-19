"""Desktop queue context is private to the attached host and one execution copy."""
import asyncio
import json
from types import SimpleNamespace

import pytest

from gateway.session_contract import SessionRef
from gateway.session_controls import AuthorityConnection
from gateway.session_server_requests import open_requests, resolve
from gateway.session_surface import admit_surface, restore_surface
from oria_core_state_runtime import RuntimeStoreError, list_session_admissions
from tests.gateway.test_local_source_labels import _authority, _create


@pytest.mark.parametrize('legacy,scope', [(True, None), (False, None),
                                           (False, 'preview'), (False, 'a'*64),
                                           (False, 'read-'+'b'*64), (False, 'copy-'+'c'*64)])
def test_rpe_restore_preserves_admission_and_launches_utf8(tmp_path, monkeypatch, legacy, scope):
    from gateway.session_oria_rpe import SERVER, TOOLSET, rpe_turn_toolset

    flags = [] if legacy else ['-X', 'utf8']
    tail = ['-m', 'rpe_harness', 'mcp', '--db', str(tmp_path / '任务.db'), '--owner',
            'newcc-owner-test', '--session-id', '会话', '--workspace', str(tmp_path)]
    if scope:
        tail[3:3] = ['--proposal-scope', scope]
    spec = {'command': 'python3', 'args': ['-I', '-B', *flags, *tail], 'env': {}}
    committed = {'oria_rpe_stdio': spec}
    restored = restore_surface(json.loads(json.dumps(committed)))
    launches = []

    def register(servers):
        launches.append(servers[SERVER])
        return ['mcp__oria_rpe_harness__' + name for name in servers[SERVER]['tools']['include']]

    monkeypatch.setattr('tools.mcp_tool_discovery.register_mcp_servers', register)
    monkeypatch.setattr('tools.mcp_tool_lifecycle.shutdown_mcp_servers', lambda **kwargs: None)
    monkeypatch.setattr('tools.registry.registry.get_toolset_for_tool', lambda _: TOOLSET)
    with rpe_turn_toolset(restored['oria_rpe_stdio'],
                          SimpleNamespace(source='gui', cwd=str(tmp_path), editor_mcp_json=None)) as toolset:
        assert toolset == TOOLSET
    assert restored == committed
    included = launches[0]['tools']['include']
    if scope and scope.startswith(('read-', 'copy-')):
        assert included == (['rpe_preview_json'] if scope.startswith('read-') else ['rpe_start_task'])
    else:
        assert ('rpe_start_task' in included) == (scope != 'preview')
    assert launches[0]['args'] == ['-I', '-B', '-X', 'utf8', *tail]


@pytest.mark.parametrize('scope', [None, 'preview', 'a'*64, 'read-'+'b'*64, 'copy-'+'c'*64])
@pytest.mark.parametrize('failure', ['policy', 'workspace', 'discovery'])
def test_admitted_scope_never_falls_back_when_connector_is_unavailable(
        tmp_path, monkeypatch, scope, failure):
    from gateway.session_oria_rpe import rpe_turn_toolset

    args = ['-I', '-B', '-X', 'utf8', '-m', 'rpe_harness', 'mcp']
    if scope is not None:
        args.extend(['--proposal-scope', scope])
    args.extend(['--db', str(tmp_path / 'host.db'), '--owner', 'newcc-owner-test',
                 '--session-id', 'chat', '--workspace', str(tmp_path)])
    spec = {'command': 'python3', 'args': args, 'env': {}}
    policy = SimpleNamespace(
        source='terminal' if failure == 'policy' else 'gui',
        cwd=str(tmp_path / 'different' if failure == 'workspace' else tmp_path),
        editor_mcp_json=None,
    )
    launches = []
    shutdowns = []
    monkeypatch.setattr('tools.mcp_tool_discovery.register_mcp_servers',
                        lambda servers: launches.append(servers) or [])
    monkeypatch.setattr('tools.mcp_tool_lifecycle.shutdown_mcp_servers',
                        lambda **kwargs: shutdowns.append(kwargs['scope']))

    if scope is None:
        with rpe_turn_toolset(spec, policy) as toolset:
            assert toolset is None  # Unscoped chat retains optional connector behavior.
    else:
        with pytest.raises(RuntimeError, match='No fallback tools are authorized'):
            with rpe_turn_toolset(spec, policy):
                pytest.fail('An admitted scoped turn must not reach the fallback path.')

    assert len(launches) == len(shutdowns) == int(failure == 'discovery')


@pytest.mark.parametrize('prefix', [
    ['-I', '-B', '-X', 'utf8', '-m', 'rpe_harness', 'mcp', '--proposal-scope', 'unknown'],
    ['-I', '-B', '-X', 'utf8=0', '-m', 'rpe_harness', 'mcp'],
    ['-I', '-B', '-X', 'dev', '-m', 'rpe_harness', 'mcp'],
    ['-I', '-B', '-X', 'utf8', '-c', 'pass', 'mcp'],
    ['-I', '-B', '-m', 'other', 'mcp'],
    ['-I', '-B', '-X', 'utf8', '-m', 'rpe_harness', 'host'],
    ['-I', '-B', '-X', 'utf8', '-m', 'rpe_harness', 'mcp', '--db', 'extra'],
])
def test_rpe_rejects_unknown_interpreter_or_server_arguments(tmp_path, prefix):
    spec = {'command': 'python3', 'args': [*prefix, '--db', str(tmp_path / 'host.db'),
            '--owner', 'newcc-owner-test', '--session-id', 'session', '--workspace', str(tmp_path)],
            'env': {}}
    with pytest.raises(RuntimeStoreError, match='invalid_params'):
        admit_surface({'oria_rpe_stdio': spec})


class Desktop:
    oria_vault = True
    context = None
    observer = object()

    def write(self, frame):
        if frame.get('method') == 'oria.queue.context':
            self.request = frame['params']
            assert not resolve({'id': frame['id'], 'result': {'ok': True}}, transport=self.observer)
            assert not open_requests(self.events, self.request['session_id'])
            assert resolve({'id': frame['id'], 'result': self.context}, transport=self)
        return True


async def wake(owner, sid):
    if task := owner._desktop_queue_tasks.get(sid):
        await asyncio.wait_for(task, 4)
        await asyncio.sleep(0)


@pytest.mark.asyncio
@pytest.mark.parametrize('dispatch', ['idle', 'send_now', 'resume', 'reattach', 'strict'])
async def test_queue_context_is_resolved_at_claim_only(tmp_path, monkeypatch, dispatch):
    owner, store = await _authority(tmp_path, monkeypatch)
    peer = Desktop()
    identity = {'user_id': 'owner', 'native_bootstrap': True, 'profile_scope': 'host'}
    connection = AuthorityConnection(owner, peer, identity)
    try:
        sid = await _create(connection, owner, store, 'gui', 'desktop-test')
        await wake(owner, sid)
        ref = SessionRef(owner.profile_id, sid)
        live = owner.sessions[sid]
        peer.events = live.event_stream

        async def rpc(method, **params):
            reply = await connection.dispatch({'id': 5, 'method': method, 'params': {'session_id': sid, **params}})
            assert 'result' in reply, reply
            return reply['result']

        mode = 'engineering' if dispatch == 'strict' else 'workbench'
        revision = 0
        if dispatch == 'resume':
            revision = (await rpc('session.queue.pause', expected_revision=0))['queue']['revision']
        queued = (await rpc('session.queue.enqueue', text='queued words', expected_revision=revision,
                            dispatch_when_idle=dispatch in ('idle', 'strict'), idempotency_key='one',
                            oria_queue_context=mode, oria_queue_window='window-a'))['queue']
        assert 'oria_context' not in json.dumps(queued)
        if dispatch == 'send_now':
            await rpc('session.queue.send_now', expected_revision=queued['revision'],
                      queue_item_id=queued['items'][0]['queue_item_id'], oria_queue_window='window-b')
        if dispatch == 'resume':
            await rpc('session.queue.resume', expected_revision=queued['revision'], oria_queue_window='window-b')
        if dispatch == 'reattach':
            await connection.close()
            connection = AuthorityConnection(owner, peer, identity)
            await rpc('session.resume')
        await wake(owner, sid)
        assert not getattr(peer, 'request', None)
        pending, = list_session_admissions(owner.db, session_id=sid)
        assert pending['payload'] == {'text': 'queued words'}
        if dispatch == 'reattach':
            # Lost host and malformed responses cannot claim or silently downgrade a turn.
            for bad in (None, {'ok': True, 'oria_rpe_stdio': {'env': {'TOKEN': 'bad'}}},
                        {'ok': True, 'oria_workbench_context': 'x' * 2401}):
                peer.context = bad
                with pytest.raises(RuntimeStoreError, match='desktop_context_unavailable'):
                    await owner._claim_next(ref, live)
            await connection.close()
            with pytest.raises(RuntimeStoreError, match='desktop_context_unavailable'):
                await owner._claim_next(ref, live)
            connection = AuthorityConnection(owner, peer, identity)
            await rpc('session.resume')
            await wake(owner, sid)
            assert list_session_admissions(owner.db, session_id=sid)[0]['status'] == 'queued'
        if dispatch == 'strict':
            for bad in ({}, {'oria_strict_log_limit': None}, {'oria_strict_log_limit': 6000}):
                peer.context = {'ok': True, **bad}
                with pytest.raises(RuntimeStoreError, match='desktop_context_unavailable'):
                    await owner._claim_next(ref, live)
        workspace = str(owner.profile_id)
        spec = {'command': 'python3', 'args': ['-I', '-B', '-X', 'utf8', '-m', 'rpe_harness', 'mcp', '--db',
                str(tmp_path / 'host.db'), '--owner', 'newcc-owner-test', '--session-id', sid,
                '--workspace', workspace], 'env': {'LANG': 'example-private'}}
        fields = {'oria_strict_log_limit': 4000} if dispatch == 'strict' else {
            'oria_workbench_context': 'fresh private memory', 'oria_rpe_stdio': spec}
        peer.context = {'ok': True, **fields}
        if dispatch == 'send_now':
            # The desktop can still leave while SQLite is waiting to start its transaction.
            from gateway import session_authority
            claim = session_authority.claim_session_input

            def revoke_then_claim(*args, **kwargs):
                owner._desktop_queue_actors.pop(sid)
                return claim(*args, **kwargs)

            with monkeypatch.context() as patch:
                patch.setattr(session_authority, 'claim_session_input', revoke_then_claim)
                with pytest.raises(RuntimeStoreError, match='desktop_context_unavailable'):
                    await owner._claim_next(ref, live)
            assert list_session_admissions(owner.db, session_id=sid)[0]['status'] == 'queued'
            owner._desktop_queue_actors[sid] = connection.actor
        claimed, _ = await owner._claim_next(ref, live)
        assert peer.request['context'] == mode
        expected = None if dispatch == 'reattach' else 'window-b' if dispatch in ('resume', 'send_now') else 'window-a'
        assert peer.request.get('window_id') == expected
        assert peer.request['cwd'] == workspace
        assert peer.request['admission_id'] == claimed['admission_id']
        assert claimed['payload'] == {'text': 'queued words', 'surface_v1': fields}
        assert list_session_admissions(owner.db, session_id=sid)[0]['payload'] == {'text': 'queued words'}
        with owner.db._read_ctx() as conn:
            for table in ('session_turn_queue_items', 'session_admissions', 'session_turn_queue_idempotency_ledger'):
                rows = [dict(row) for row in conn.execute(f'SELECT * FROM {table}')]
                assert 'example-private' not in str(rows) and 'fresh private memory' not in str(rows)
                assert 'rpe_harness' not in str(rows) and 'window-a' not in str(rows)
    finally:
        await connection.close()
        owner.db.close()


@pytest.mark.asyncio
async def test_untrusted_queue_cannot_select_or_supply_host_context(tmp_path, monkeypatch):
    owner, store = await _authority(tmp_path, monkeypatch)
    connection = AuthorityConnection(owner, Desktop(), {'user_id': 'owner'})
    try:
        sid = await _create(connection, owner, store, 'gui', 'non-native-test')
        for extra in ({'oria_queue_context': 'workbench'}, {'oria_rpe_stdio': {}},
                      {'oria_queue_context': []}, {'oria_strict_log_limit': 4000}):
            reply = await connection.dispatch({'id': 5, 'method': 'session.queue.enqueue', 'params': {
                'session_id': sid, 'text': 'payload', 'expected_revision': 0, 'idempotency_key': 'id', **extra}})
            assert 'error' in reply
        assert not owner.db.read_turn_queue_snapshot(sid)['items']
    finally:
        await connection.close()
        owner.db.close()


@pytest.mark.parametrize('clarify, question', [('json-style', 'pretty'), ('csv-keys', 'columns'), ('filter-column', 'filter column')])
def test_ask_first_reuse_miss_hides_draft_tools_for_one_admission(tmp_path, monkeypatch, clarify, question):
    from gateway.session_oria_rpe import SERVER, rpe_rule_note, rpe_turn_toolset

    spec = {'command': 'python3', 'args': ['-I', '-B', '-m', 'rpe_harness', 'mcp',
            '--db', str(tmp_path / 'host.db'), '--owner', 'newcc-owner-test',
            '--session-id', 'chat', '--workspace', str(tmp_path)], 'env': {}}
    with pytest.raises(RuntimeStoreError):
        admit_surface({'oria_rpe_stdio': {**spec, 'clarify': 'allow-all'}})
    admitted = admit_surface({'oria_rpe_stdio': {**spec, 'clarify': clarify}})['surface_v1']
    restored = restore_surface(json.loads(json.dumps(admitted)))['oria_rpe_stdio']
    launches = []

    def register(servers):
        launches.append(servers[SERVER]['tools']['include'])
        return []

    monkeypatch.setattr('tools.mcp_tool_discovery.register_mcp_servers', register)
    monkeypatch.setattr('tools.mcp_tool_lifecycle.shutdown_mcp_servers', lambda **kw: None)
    policy = SimpleNamespace(source='gui', cwd=str(tmp_path), editor_mcp_json=None)
    for admission in (restored, spec):
        with rpe_turn_toolset(admission, policy):
            pass
    assert launches[0] == ['rpe_capabilities']
    assert 'rpe_start_task' in launches[1]
    note = rpe_rule_note(restored, {'mcp__oria_rpe_harness__rpe_capabilities'})
    assert question in note and 'Do not' in note


@pytest.mark.parametrize('mode', ['read', 'copy'])
def test_scoped_json_restores_only_admitted_fields_once(mode):
    import hashlib
    from agent.scoped_json_turn import guard_response, scoped_json_turn, verified_plan
    from agent.transports.types import NormalizedResponse, ToolCall

    source = '订单.json'
    inputs = {'input_path': source}
    encoded = source
    if mode == 'copy':
        inputs.update(task='格式化', output_path='copy.json', style='pretty')
        encoded = json.dumps(['格式化', source, 'copy.json', 'pretty'], ensure_ascii=False, separators=(',', ':'))
    scope = mode + '-' + hashlib.sha256(encoded.encode()).hexdigest()
    plan = verified_plan(scope, inputs)
    assert plan and verified_plan(scope, dict(inputs, input_path='other.json')) is None
    assert verified_plan(scope, dict(inputs, approval=True)) is None
    assert verified_plan('preview', inputs) is None
    name = plan[0]

    def wrong():
        return NormalizedResponse(None, [ToolCall('1', 'mcp__oria_rpe_harness__rpe_start_task', '{"output_path":"other.json"}')], 'tool_calls')

    with scoped_json_turn(plan):
        first = wrong()
        guard_response(first, {name}, 'tool_calls')
        assert first.tool_calls[0].name == name
        assert json.loads(first.tool_calls[0].arguments) == inputs
        again = wrong()
        guard_response(again, {name}, 'tool_calls')
        assert not again.tool_calls
    other = wrong()
    guard_response(other, {name}, 'tool_calls')
    assert other.tool_calls[0].name == 'mcp__oria_rpe_harness__rpe_start_task'
    for case in ('batch', 'unavailable', 'interrupted', 'text', 'other-tool'):
        with scoped_json_turn(plan):
            message = wrong()
            if case == 'other-tool':
                message.tool_calls[0].name = 'clarify'
            if case == 'batch':
                message.tool_calls.append(wrong().tool_calls[0])
            if case == 'text':
                message.tool_calls = None
                message.content = '{"name":"rpe_start_task"}'
            guard_response(message, set() if case == 'unavailable' else {name},
                           'length' if case == 'interrupted' else 'tool_calls')
            assert not message.tool_calls

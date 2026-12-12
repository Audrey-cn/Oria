"""A physical tool operation is fenced by its own admission and step, across dispatches."""
import asyncio
from contextlib import closing, nullcontext
import json
import os
from pathlib import Path
import subprocess
import sys
import threading
from types import SimpleNamespace

import pytest

from agent.tool_executor import _run_agent_tool_execution_middleware
from gateway.session_authority import LiveSession
from gateway.session_contract import SessionRef
from gateway.session_ingress import _admission_scope
from oria_core_state import SessionDB
from oria_core_state_runtime import (
    RuntimeStoreError,
    admit_session_input,
    begin_runtime_epoch,
    claim_session_input,
    recover_session_inputs,
)


def _claim(owner, text='publish once'):
    owner.db.create_session('chat', source='cli')
    owner.sessions['chat'] = live = LiveSession(None, 'route')
    admit_session_input(owner.db, epoch=owner.epoch, principal_id='human', session_id='chat',
                        request_id='send', payload={'text': text})
    row = claim_session_input(owner.db, epoch=owner.epoch, session_id='chat')
    owner._stamp_claim(SessionRef(owner.profile_id, 'chat'), live, row)
    return row


def _dispatch(owner, target, *, step='step-1', value='first', tool='publish_record', execute=None, args=None,
              gate=None):
    agent = SimpleNamespace(
        session_id='chat', _session_db=owner.db, quiet_mode=True, _interrupt_requested=False,
        _tool_guardrails=SimpleNamespace(before_call=lambda *_: SimpleNamespace(allows_execution=True)),
        _checkpoint_mgr=SimpleNamespace(enabled=False), _touch_activity=lambda *_: None,
        tool_progress_callback=None, tool_start_callback=None,
    )

    def publish(args):
        with target.open('a', encoding='utf-8') as output:
            output.write(args['value'] + '\n')
        return '{"success":true}'

    return _run_agent_tool_execution_middleware(
        agent, function_name=tool, function_args=args or {'value': value}, effective_task_id='chat',
        tool_call_id=step, execute=execute or publish, authorization_gate=gate,
    ).result


@pytest.mark.parametrize('reopen', [False, True])
def test_recovery_plan_skips_settled_history(tmp_path, monkeypatch, reopen):
    from oria_core_state_tool_effects import recover_effects

    state = tmp_path / 'state.db'
    if reopen:
        # Simulate the previous schema, including its current schema version.
        with closing(SessionDB(state)) as old:
            old._execute_write(lambda conn: conn.execute('DROP INDEX IF EXISTS session_admissions_unknown'))
            old._execute_write(lambda conn: conn.execute('DROP INDEX IF EXISTS session_tool_effects_proof'))
    with closing(SessionDB(state)) as db:
        epoch = begin_runtime_epoch(db, instance_id='restart')
        with db._read_ctx() as conn, monkeypatch.context() as patch:
            # Trace the actual recovery SELECT on a pinned reader from the pool.
            patch.setattr(db, '_read_ctx', lambda: nullcontext(conn))
            for aid in (None, 'one-worker'):
                statements = []
                conn.set_trace_callback(statements.append)
                try:
                    recover_effects(db, epoch, aid)
                finally:
                    conn.set_trace_callback(None)
                query, = [sql for sql in statements if 'session_tool_effects' in sql]
                plan = [row[3] for row in conn.execute('EXPLAIN QUERY PLAN ' + query)]
                assert any('SEARCH other USING INDEX session_tool_effects_proof' in line for line in plan), plan
                assert any('SEARCH e ' in line and 'admission_id=?' in line for line in plan), plan
                key = 'status=?' if aid is None else 'admission_id=?'
                assert any('SEARCH a ' in line and key in line for line in plan), plan


@pytest.mark.asyncio
async def test_duplicate_step_never_dispatches_twice_but_independent_step_can(owner, tmp_path):
    row = _claim(owner)
    target = tmp_path / 'out'
    async with _admission_scope(owner, None, row, None, {}):
        await asyncio.to_thread(_dispatch, owner, target)
        await asyncio.to_thread(_dispatch, owner, target)
        await asyncio.to_thread(_dispatch, owner, target, step='step-2')
    assert target.read_text().splitlines() == ['first', 'first']


@pytest.mark.asyncio
async def test_identical_calls_in_one_concurrent_batch_are_independent_but_reissue_is_fenced(owner, tmp_path):
    from agent.tool_executor import _ConcurrentToolAuthorizationGate
    row = _claim(owner)
    gate = _ConcurrentToolAuthorizationGate()
    target = tmp_path / 'out'
    launched = threading.Barrier(3, timeout=10)
    release = threading.Event()

    def publish(args):
        launched.wait()
        assert release.wait(10)
        with target.open('a') as output:
            output.write(args['value'] + '\n')
        return 'ok'

    async with _admission_scope(owner, None, row, None, {}):
        tasks = [asyncio.create_task(asyncio.to_thread(_dispatch, owner, target, step=step, gate=gate,
                                                       execute=publish)) for step in ('first', 'second')]
        try:
            await asyncio.to_thread(launched.wait)
            refused = await asyncio.to_thread(_dispatch, owner, target, step='retry',
                                              gate=_ConcurrentToolAuthorizationGate())
            assert json.loads(refused)['error'] == 'tool_result_unknown'
        finally:
            release.set()
            await asyncio.gather(*tasks)
    assert target.read_text().splitlines() == ['first', 'first']


@pytest.mark.asyncio
async def test_duplicate_in_flight_and_late_reply_after_takeover(owner, tmp_path):
    row = _claim(owner)
    target, independent = tmp_path / 'out', tmp_path / 'other'
    dispatched, release = threading.Event(), threading.Event()

    def delayed(args):
        target.write_text(args['value'])
        dispatched.set()
        assert release.wait(10)
        return 'ok'

    async with _admission_scope(owner, None, row, None, {}):
        task = asyncio.create_task(asyncio.to_thread(_dispatch, owner, target, execute=delayed))
        try:
            assert await asyncio.to_thread(dispatched.wait, 10)
            duplicate = await asyncio.to_thread(_dispatch, owner, target)
            assert json.loads(duplicate)['error'] == 'tool_step_already_claimed'
            await asyncio.to_thread(_dispatch, owner, independent, tool='other_operation', step='other')
            recover_session_inputs(owner.db, epoch=begin_runtime_epoch(owner.db, instance_id='replacement'))
        finally:
            release.set()
            late = await task
    assert json.loads(late)['error'] == 'tool_result_unknown'
    assert target.read_text() == 'first' and independent.read_text() == 'first\n'
    effects = owner.db._read_all('SELECT * FROM session_tool_effects ORDER BY rowid')
    assert [r['status'] for r in effects] == ['unknown', 'recorded']
    assert effects[0]['result_digest'] is None and effects[0]['idempotency_key'] != effects[1]['idempotency_key']


@pytest.mark.asyncio
@pytest.mark.platforms('posix')
@pytest.mark.parametrize(('acknowledged', 'alias'), [(False, False), (True, False), (False, True)])
async def test_one_append_cannot_prove_two_concurrent_steps(owner, tmp_path, acknowledged, alias):
    from agent.tool_effects import arm_terminal, terminal_reply
    from agent.tool_executor import _ConcurrentToolAuthorizationGate
    row = _claim(owner)
    gate = _ConcurrentToolAuthorizationGate()
    target = tmp_path / 'out'
    other = target
    if alias:
        target.touch()
        other = tmp_path / 'alias'
        other.hardlink_to(target)
    armed = threading.Barrier(2, timeout=10)

    class Lost(BaseException):
        pass

    def attempt(step):
        command = f"printf '%s\\n' 'once' >> '{target if step == 'writes' else other}'"

        def execute(args):
            arm_terminal('local', args['command'], foreground=True)
            armed.wait()
            if step == 'writes':
                target.write_bytes(b'once\n')
                if acknowledged:
                    terminal_reply('local', {'returncode': 0})
                    return 'ok'
            raise Lost()

        try:
            return _dispatch(owner, target, step=step, gate=gate, tool='terminal',
                             execute=execute, args={'command': command})
        except Lost:
            return 'lost'

    async with _admission_scope(owner, None, row, None, {}):
        results = await asyncio.gather(*(asyncio.to_thread(attempt, step) for step in ('writes', 'lost')))
    assert results == ['ok' if acknowledged else 'lost', 'lost']
    for n in range(2):
        recover_session_inputs(owner.db, epoch=begin_runtime_epoch(owner.db, instance_id=f'restart-{n}'))
    effects = owner.db._read_all('SELECT status, notified FROM session_tool_effects ORDER BY status')
    expected = ['unknown', 'verified'] if acknowledged else ['unknown', 'unknown']
    assert [tuple(r) for r in effects] == [(status, 1) for status in expected]
    assert target.read_bytes() == b'once\n'


@pytest.mark.asyncio
async def test_middleware_continuation_in_fresh_thread_cannot_lose_admission(owner, tmp_path, monkeypatch):
    from concurrent.futures import ThreadPoolExecutor

    def middleware(name, args, execute, **kwargs):
        with ThreadPoolExecutor(max_workers=1) as pool:
            return pool.submit(execute, args).result(timeout=10)

    monkeypatch.setattr('oria_core_cli.middleware.run_tool_execution_middleware', middleware)
    row = _claim(owner)
    target = tmp_path / 'out'
    async with _admission_scope(owner, None, row, None, {}):
        await asyncio.to_thread(_dispatch, owner, target)
        await asyncio.to_thread(_dispatch, owner, target)
        begin_runtime_epoch(owner.db, instance_id='restart')
        await asyncio.to_thread(_dispatch, owner, target, step='fresh-id')
    assert target.read_text().splitlines() == ['first']


@pytest.mark.asyncio
async def test_replaced_owner_cannot_dispatch_even_if_live_stamp_is_unchanged(owner, tmp_path):
    row = _claim(owner)
    target = tmp_path / 'out'
    async with _admission_scope(owner, None, row, None, {}):
        epoch = begin_runtime_epoch(owner.db, instance_id='restart')
        recover_session_inputs(owner.db, epoch=epoch)
        await asyncio.to_thread(_dispatch, owner, target)
    assert not target.exists()


@pytest.mark.asyncio
async def test_collision_read_only_and_new_admission(owner, tmp_path):
    from oria_core_state_runtime import settle_session_input
    row = _claim(owner)
    target = tmp_path / 'out'
    async with _admission_scope(owner, None, row, None, {}):
        await asyncio.to_thread(_dispatch, owner, target)
        denied = await asyncio.to_thread(_dispatch, owner, target, value='different')
        assert json.loads(denied)['error'] == 'tool_step_conflict'
        read = lambda _: target.read_text()
        for _ in range(2):
            assert await asyncio.to_thread(_dispatch, owner, target, tool='read_file', execute=read) == 'first\n'
    assert owner.db._read_one('SELECT count(*) FROM session_tool_effects')[0] == 1
    settle_session_input(owner.db, epoch=owner.epoch, admission_id=row['admission_id'],
                         generation=row['generation'], outcome='completed')
    admit_session_input(owner.db, epoch=owner.epoch, principal_id='human', session_id='chat',
                        request_id='new-send', payload={'text': 'publish once'})
    again = claim_session_input(owner.db, epoch=owner.epoch, session_id='chat')
    owner._stamp_claim(SessionRef(owner.profile_id, 'chat'), owner.sessions['chat'], again)
    async with _admission_scope(owner, None, again, None, {}):
        await asyncio.to_thread(_dispatch, owner, target)
    assert target.read_text().splitlines() == ['first', 'first']
    receipts = owner.db._read_all('SELECT * FROM session_tool_effects')
    assert len({r['idempotency_key'] for r in receipts}) == 2
    assert all(r['status'] == 'recorded' and len(r['result_digest']) == 64 for r in receipts)
    assert not any('first' in str(dict(r)) or 'success' in str(dict(r)) for r in receipts)


def _terminal(owner, target, env, *, extra='', step='step-1', backend='local', timeout=5):
    from tools.terminal_tool import _run_foreground
    command = "printf '%s\\n' 'ONCE_ONLY' >> '" + str(target) + "'" + extra
    plan = SimpleNamespace(env_type=backend, effective_task_id='chat', effective_timeout=timeout,
                           cwd=str(target.parent), host_cwd=None)

    def run(args):
        return _run_foreground(args['command'], env, plan, task_id='chat', session_id='chat',
                               session_key='chat', workdir=None, approval_note=None,
                               clear_interrupt=False, metered=False)
    return _dispatch(owner, target, step=step, tool='terminal', execute=run, args={'command': command})


def _crash(home, extra):
    """In a disposable process, terminate directly after the real local shell returns."""
    from gateway.session_authority import SessionAuthority
    from tools.environments.local import LocalEnvironment
    home = Path(home)
    db = SessionDB(home / 'state.db')
    owner = SessionAuthority(SimpleNamespace(), profile_id=str(home), instance_id='old', db=db,
                             epoch=begin_runtime_epoch(db, instance_id='old'))
    row = _claim(owner, text='只追加一行')
    target = home / 'receipt.txt'
    local = LocalEnvironment(cwd=str(home), persistent=False)

    def execute(*args, **kwargs):
        result = local.execute(*args, **kwargs)
        assert result['returncode'] == 0, result
        assert target.read_bytes() == b'prefix\nONCE_ONLY\n'
        os._exit(86)

    async def run():
        async with _admission_scope(owner, None, row, None, {}):
            await asyncio.to_thread(_terminal, owner, target, SimpleNamespace(execute=execute), extra=extra)
    asyncio.run(run())
    raise AssertionError('the terminal did not reach physical execution')


@pytest.mark.platforms('linux', 'macos')
@pytest.mark.parametrize('fault', ['match', 'wrong_prefix', 'duplicate', 'missing', 'link', 'opaque'])
def test_crash_after_local_append_before_receipt(tmp_path, fault):
    target = tmp_path / 'receipt.txt'
    target.write_bytes(b'prefix\n')
    child = subprocess.run(
        [sys.executable, '-c', 'import sys; from tests.gateway.test_tool_effect_receipts import _crash; '
         '_crash(*sys.argv[1:])', str(tmp_path), ' && true' if fault == 'opaque' else ''],
        cwd=Path(__file__).resolve().parents[2], capture_output=True, timeout=30,
        env={**os.environ, 'HOME': str(tmp_path), 'ORIA_CORE_HOME': str(tmp_path)})
    assert child.returncode == 86, (child.stdout, child.stderr)
    if fault == 'wrong_prefix':
        target.write_bytes(b'RELACE\nONCE_ONLY\n')
    elif fault == 'duplicate':
        target.write_bytes(target.read_bytes() + b'ONCE_ONLY\n')
    elif fault == 'missing':
        target.unlink()
    elif fault == 'link':
        original = target.rename(tmp_path / 'original')
        target.symlink_to(original)
    with closing(SessionDB(tmp_path / 'state.db')) as db:
        before = db._read_one('SELECT * FROM session_tool_effects')
        assert before['status'] == 'pending' and before['armed'] and before['result_digest'] is None
        assert 'ONCE_ONLY' not in str(dict(before)) and 'printf' not in str(dict(before))
        for n in range(2):
            epoch = begin_runtime_epoch(db, instance_id='recovery-' + str(n))
            recover_session_inputs(db, epoch=epoch)
        effect = db._read_one('SELECT * FROM session_tool_effects')
        assert effect['status'] == ('verified' if fault == 'match' else 'unknown')
        assert db._read_one('SELECT status FROM session_admissions')[0] == 'unknown'
        from gateway.session_controls import display_projection
        history = display_projection(db.get_messages_as_conversation('chat'), str(tmp_path))
        assert len(history) == 1
        text = history[0]['text']
        assert ('已核实文件追加结果' if fault == 'match' else '执行结果待确认') in text
        assert 'ONCE_ONLY' not in text
        assert 'receipt.txt' in text
        if fault == 'match':
            assert target.read_bytes() == b'prefix\nONCE_ONLY\n'
        with pytest.raises(RuntimeStoreError, match='unknown_execution'):
            claim_session_input(db, epoch=epoch, session_id='chat')


@pytest.mark.asyncio
async def test_lost_terminal_reply_is_not_blindly_retried(owner, tmp_path):
    from gateway.session_results import admission_result, finish_result
    from gateway.session_settlement_recovery import completion_payload
    row = _claim(owner)
    target, seen = tmp_path / 'out', []

    def lost(*args, **kwargs):
        seen.append(1)
        raise OSError('transport closed after submission')

    async with _admission_scope(owner, None, row, None, {}):
        result = await asyncio.to_thread(_terminal, owner, target, SimpleNamespace(execute=lost), extra=' && true')
    assert len(seen) == 1 and json.loads(result)['error'] == 'tool_result_unknown'
    captured = {'result': {'final_response': 'done', 'completed': True, 'local_viewer': True}}
    for _ in range(2):
        settled, response = finish_result(owner.db, epoch=owner.epoch, row=row, response='done',
                                          outcome='completed', result=captured)
        assert settled['outcome'] == 'interrupted'
        saved = admission_result(owner.db, row['admission_id'])['result']
        assert saved['interrupted'] and not saved['completed']
        complete = completion_payload(row, settled, response, captured)
        assert complete['status'] == 'interrupted'
        assert complete['text'] == complete['warning'] == saved['warning'] == saved['final_response'] == response
    assert 'Execution result unconfirmed' in response
    assert [m['content'] for m in owner.db.get_messages_as_conversation('chat')] == [response]


@pytest.mark.asyncio
async def test_new_epoch_during_approval_refuses_physical_launch(owner, tmp_path):
    row = _claim(owner)
    target = tmp_path / 'out'

    def approved(_):
        from agent.tool_effects import arm_terminal
        begin_runtime_epoch(owner.db, instance_id='new')
        arm_terminal('local', 'printf safe', foreground=True)
        target.touch()

    async with _admission_scope(owner, None, row, None, {}):
        with pytest.raises(RuntimeStoreError, match='stale_epoch'):
            await asyncio.to_thread(_dispatch, owner, target, tool='terminal', execute=approved)
    assert not target.exists()


def test_managed_worker_receipts_are_bound_to_its_assignment_and_survive_loss(owner, tmp_path):
    from agent.runtime_session_store import RuntimeSessionStore
    from agent.tool_effects import arm_terminal, worker_effects
    from gateway.session_worker_reservation import reserve_admission_worker, lose_admission_worker
    from oria_core_state_runtime import mutate_worker_execution
    from tests.gateway.test_managed_worker_fencing import hello
    row = _claim(owner)
    target = tmp_path / 'out'
    with subprocess.Popen([sys.executable, '-c', 'import sys; sys.stdin.read()'], stdin=subprocess.PIPE) as child:
        try:
            reservation = reserve_admission_worker(owner, admission_id=row['admission_id'], process=child,
                                                   principal_id='human', hello=hello(child))
        finally:
            child.stdin.close()
    scope = {k: reservation[k] for k in ('epoch', 'session_id', 'generation', 'execution_id')}

    def rpc(method, **params):
        assert method == 'worker.persist'
        return mutate_worker_execution(owner.db, **params)

    class Lost(BaseException):
        pass

    def lose(_):
        arm_terminal('ssh', 'printf safe', foreground=True)
        raise Lost()

    with closing(RuntimeSessionStore(rpc, scope, tmp_path / 'outbox')) as store, worker_effects(store):
        _dispatch(owner, target)
        _dispatch(owner, target)
        with pytest.raises(Lost):
            _dispatch(owner, target, step='two', execute=lose, tool='terminal')
        assert target.read_text() == 'first\n'
        lose_admission_worker(owner, row, reservation)
        assert [r[0] for r in owner.db._read_all('SELECT status FROM session_tool_effects ORDER BY rowid')] == [
            'recorded', 'unknown']
        assert 'terminal / ssh' in owner.db.get_messages_as_conversation('chat')[-1]['content']
        with pytest.raises(RuntimeStoreError, match='stale_generation'):
            mutate_worker_execution(owner.db, **scope, sequence=store.journal['next_sequence'],
                                    operation='tool.intent', payload={})


@pytest.mark.asyncio
async def test_connector_retry_uses_the_receipted_key(owner, tmp_path):
    from tests.tools.test_connectors_gateway_client import (
        FakeResponse, FakeTransport, PLAN_CALLS, make_client, planned, single_result,
    )
    transport = FakeTransport(FakeResponse(502, {}), FakeResponse(200, single_result('gmail', 'GMAIL_SEND_EMAIL', 'ok')))
    row = _claim(owner)

    def connector(_):
        return json.dumps(make_client(transport).execute(planned(PLAN_CALLS[:1])))

    async with _admission_scope(owner, None, row, None, {}):
        await asyncio.to_thread(_dispatch, owner, tmp_path / 'out', execute=connector)
    key = owner.db._read_one('SELECT idempotency_key FROM session_tool_effects')[0]
    assert [r['headers']['x-idempotency-key'] for r in transport.requests] == [key, key]
    assert owner.db._read_one('SELECT status FROM session_tool_effects')[0] == 'recorded'


@pytest.mark.asyncio
async def test_connector_rechecks_generation_after_authentication_before_retry(owner, tmp_path):
    from tests.tools.test_connectors_gateway_client import FakeResponse, FakeTransport, PLAN_CALLS, make_client, planned
    transport = FakeTransport(FakeResponse(502, {}))
    client = make_client(transport)
    row = _claim(owner)

    def auth(url):
        if transport.requests:
            begin_runtime_epoch(owner.db, instance_id='replacement')
        return {'Authorization': 'test'}

    client._header_provider = auth
    async with _admission_scope(owner, None, row, None, {}):
        with pytest.raises(RuntimeStoreError, match='stale_epoch'):
            await asyncio.to_thread(_dispatch, owner, tmp_path / 'out', tool=PLAN_CALLS[0]['name'],
                                    execute=lambda _: client.execute(planned(PLAN_CALLS[:1])))
    assert len(transport.requests) == 1
    receipt = owner.db._read_one('SELECT * FROM session_tool_effects')
    assert receipt['status'] == 'pending' and receipt['target_device'] == 'connector'


@pytest.mark.asyncio
async def test_unknown_background_launch_is_not_reissued(owner, tmp_path, monkeypatch):
    from tools import terminal_tool_background as background
    row = _claim(owner)
    seen = []

    def launch(*args, **kwargs):
        seen.append(kwargs['command'])
        raise OSError('lost launch response')

    monkeypatch.setattr(background, '_spawn', launch)

    def run(args):
        return background.spawn_background_process(
            command=args['command'], env=SimpleNamespace(), env_type='local', effective_task_id='chat',
            task_id='chat', session_key='chat', workdir=None, cwd=str(tmp_path), effective_pty=False,
            notify_on_complete=False, watch_patterns=None, approval_note=None, pty_disabled_reason=None)

    async with _admission_scope(owner, None, row, None, {}):
        for step in ('first', 'again'):
            result = await asyncio.to_thread(_dispatch, owner, tmp_path / 'out', tool='terminal', step=step,
                                             execute=run, args={'command': 'background operation'})
            assert json.loads(result)['error'] == 'tool_result_unknown'
    assert seen == ['background operation']


@pytest.mark.asyncio
@pytest.mark.platforms('linux', 'macos')
async def test_restarted_after_tools_returned_but_before_model_reply(owner, tmp_path):
    from tools.environments.local import LocalEnvironment
    row = _claim(owner, text='只追加一行')
    target = tmp_path / 'receipt.txt'
    env = LocalEnvironment(cwd=str(tmp_path), persistent=False)
    try:
        async with _admission_scope(owner, None, row, None, {}):
            await asyncio.to_thread(_terminal, owner, target, env)
            await asyncio.to_thread(_dispatch, owner, tmp_path / 'other', step='step-2')
    finally:
        env.cleanup()
    for n in range(2):
        epoch = begin_runtime_epoch(owner.db, instance_id=f'after-reply-{n}')
        recover_session_inputs(owner.db, epoch=epoch)
    receipts = owner.db._read_all('SELECT status, notified FROM session_tool_effects ORDER BY rowid')
    assert [tuple(r) for r in receipts] == [('verified', 1), ('recorded', 1)]
    assert owner.db._read_one('SELECT status FROM session_admissions')[0] == 'unknown'
    from gateway.session_controls import display_projection
    history = display_projection(owner.db.get_messages_as_conversation('chat'), str(tmp_path))
    assert len(history) == 1
    text = history[0]['text']
    assert text.count('已核实文件追加结果') == 1 and 'receipt.txt' in text
    assert text.count('已收到工具回执') == 1 and '未独立核实执行效果' in text
    assert target.read_bytes() == b'ONCE_ONLY\n'


@pytest.mark.asyncio
@pytest.mark.platforms('linux', 'macos')
async def test_real_timeout_after_append_blocks_reissue_with_new_call_id(owner, tmp_path):
    from tools.environments.local import LocalEnvironment
    row = _claim(owner)
    target = tmp_path / 'out'
    env = LocalEnvironment(cwd=str(tmp_path), persistent=False)
    try:
        async with _admission_scope(owner, None, row, None, {}):
            for step in ('first', 'retry'):
                result = await asyncio.to_thread(_terminal, owner, target, env, step=step, timeout=1, extra=' && sleep 4')
                assert json.loads(result)['error'] == 'tool_result_unknown'
    finally:
        env.cleanup()
    assert target.read_bytes() == b'ONCE_ONLY\n'
    assert [r[0] for r in owner.db._read_all('SELECT status FROM session_tool_effects')] == ['unknown']


@pytest.mark.asyncio
@pytest.mark.parametrize(('backend', 'raw', 'expected'), [
    ('ssh', {'returncode': 255}, 'unknown'),
    ('local', {'returncode': 130, 'hermes_interrupted': True}, 'unknown'),
    ('local', {'returncode': 124}, 'recorded'),
])
async def test_terminal_transmission_loss_and_explicit_exit(owner, tmp_path, backend, raw, expected):
    row = _claim(owner)
    env = SimpleNamespace(execute=lambda *a, **kw: {'output': '', **raw})
    async with _admission_scope(owner, None, row, None, {}):
        await asyncio.to_thread(_terminal, owner, tmp_path / 'out', env, extra=' && true', backend=backend)
    assert owner.db._read_one('SELECT status FROM session_tool_effects')[0] == expected


@pytest.mark.asyncio
@pytest.mark.platforms('linux', 'macos')
@pytest.mark.parametrize(('mode', 'expected'), [
    ('no-snapshot', 'recorded'), ('implicit-nonzero', 'recorded'), ('bad-after', 'unknown'),
])
async def test_only_successful_proven_append_is_verified(owner, tmp_path, mode, expected):
    row = _claim(owner)
    target = tmp_path / 'out'
    if mode == 'no-snapshot':
        target.symlink_to(tmp_path / 'other')

    def execute(*args, **kwargs):
        target.write_bytes(b'wrong\n' if mode == 'bad-after' else b'ONCE_ONLY\n')
        return {'output': '', 'returncode': 1 if mode == 'implicit-nonzero' else 0}

    async with _admission_scope(owner, None, row, None, {}):
        await asyncio.to_thread(_terminal, owner, target, SimpleNamespace(execute=execute))
    assert owner.db._read_one('SELECT status FROM session_tool_effects')[0] == expected


@pytest.mark.asyncio
@pytest.mark.platforms('posix')
async def test_recovery_does_not_turn_a_failed_append_into_success_after_another_write(owner, tmp_path):
    row = _claim(owner)
    target = tmp_path / 'out'
    failed = SimpleNamespace(execute=lambda *args, **kwargs: {'output': '', 'returncode': 1})
    async with _admission_scope(owner, None, row, None, {}):
        result = await asyncio.to_thread(_terminal, owner, target, failed)
        assert json.loads(result)['error'] == 'tool_result_unknown'
        await asyncio.to_thread(_dispatch, owner, target, step='another-tool', value='ONCE_ONLY')
    recover_session_inputs(owner.db, epoch=begin_runtime_epoch(owner.db, instance_id='new'))
    assert target.read_bytes() == b'ONCE_ONLY\n'
    assert owner.db._read_one("SELECT status FROM session_tool_effects WHERE tool_name='terminal'")[0] == 'unknown'


@pytest.mark.platforms('posix')
@pytest.mark.parametrize('suffix', ["2>> '{target}'", "'2' >> '{target}/'"])
def test_no_append_proof_for_descriptor_redirection_or_directory_operand(tmp_path, suffix):
    from agent.tool_effects import _append_proof
    target = tmp_path / 'out'
    command = "printf '%s\\n' " + suffix.format(target=target)
    _, proof = _append_proof(command)
    subprocess.run(['/bin/sh', '-c', command], capture_output=True, timeout=5)
    assert not target.exists() or not target.read_bytes()
    assert proof is None


@pytest.mark.platforms('posix')
def test_snapshot_rejects_extra_write_between_descriptor_and_path_checks(tmp_path, monkeypatch):
    from agent.tool_effects import _append_proof, verify_append
    target = tmp_path / 'out'
    _, proof = _append_proof(f"printf '%s\\n' 'once' >> '{target}'")
    target.write_bytes(b'once\n')
    real_fstat = os.fstat
    calls = 0

    def fstat(fd):
        nonlocal calls
        info = real_fstat(fd)
        if os.path.samestat(info, target.stat()):
            calls += 1
            if calls == 2:
                with target.open('ab') as output:
                    output.write(b'once\n')
        return info

    monkeypatch.setattr(os, 'fstat', fstat)
    assert not verify_append(str(target), proof)
    assert target.read_bytes() == b'once\nonce\n'


@pytest.mark.asyncio
@pytest.mark.parametrize(('mode', 'attempts'), [
    ('lost', 2), ('malformed', 1), ('502', 2), ('typed', 2), ('legacy', 2),
    ('legacy-empty', 1), ('legacy-timeout', 1),
])
async def test_connector_dispatch_lost_response_blocks_reissue(owner, tmp_path, monkeypatch, mode, attempts):
    from tests.tools.test_connectors_gateway_client import FakeResponse, FakeTransport, PLAN_CALLS, make_client
    from tools.connectors.dispatch import dispatch_connector_call
    from tools.connectors.gateway import bridge, client
    responses = {
        'lost': OSError('reply lost'),
        'malformed': FakeResponse(200, {'notResult': 'broken'}),
        '502': FakeResponse(502, {}),
        'typed': FakeResponse(502, {'code': 'PROVIDER_ERROR', 'message': 'unknown'}),
        'legacy': OSError('reply lost'),
        'legacy-empty': FakeResponse(200, {'results': []}),
        'legacy-timeout': FakeResponse(200, {'results': [{'error': {'code': 'PROVIDER_TIMEOUT', 'message': 'lost'}}]}),
    }
    legacy = {'https://tool-gateway.test'} if mode.startswith('legacy') else set()
    monkeypatch.setattr(client, '_LEGACY_EXECUTE_ORIGINS', legacy)
    transport = FakeTransport(*([responses[mode]] * attempts))
    monkeypatch.setattr(bridge, 'connectors_available', lambda: True)
    monkeypatch.setattr(bridge, 'stage_inputs', lambda client, plan, **kwargs: plan)
    monkeypatch.setattr(bridge, '_default_client_factory', lambda *_: make_client(transport))
    row = _claim(owner)
    name = PLAN_CALLS[0]['name']
    async with _admission_scope(owner, None, row, None, {}):
        for step in ('first', 'again'):
            result = await asyncio.to_thread(_dispatch, owner, tmp_path / 'out', tool=name, step=step,
                                            args=PLAN_CALLS[0]['arguments'],
                                            execute=lambda args: dispatch_connector_call(name, args, step))
            assert json.loads(result)['error'] == 'tool_result_unknown'
    assert len(transport.requests) == attempts
    assert len({r['headers']['x-idempotency-key'] for r in transport.requests}) == 1
    assert [r[0] for r in owner.db._read_all('SELECT status FROM session_tool_effects')] == ['unknown']


@pytest.mark.asyncio
@pytest.mark.parametrize('mode', ['rejected', 'miss', 'legacy'])
async def test_connector_confirmed_rejection_or_compatible_fallback_is_not_ambiguous(owner, tmp_path, monkeypatch, mode):
    from tests.tools.test_connectors_gateway_client import FakeResponse, FakeTransport, PLAN_CALLS, make_client, single_result
    from tools.connectors.dispatch import dispatch_connector_call
    from tools.connectors.gateway import bridge, client
    replies = {
        'rejected': [FakeResponse(422, {'code': 'INVALID_ARGUMENTS', 'message': 'invalid recipient'})],
        'miss': [FakeResponse(404, {'code': 'TOOL_NOT_FOUND', 'message': 'try literal'}),
                 FakeResponse(200, single_result('gmail', 'SEND_EMAIL', 'ok'))],
        'legacy': [FakeResponse(400, {'issues': [{'path': ['tools']}]}),
                   FakeResponse(200, {'results': [{'data': 'ok'}]})],
    }[mode]
    transport = FakeTransport(*replies)
    monkeypatch.setattr(client, '_LEGACY_EXECUTE_ORIGINS', set())
    monkeypatch.setattr(bridge, 'connectors_available', lambda: True)
    monkeypatch.setattr(bridge, 'stage_inputs', lambda client, plan, **kwargs: plan)
    monkeypatch.setattr(bridge, '_default_client_factory', lambda *_: make_client(transport))
    row = _claim(owner)
    name = PLAN_CALLS[0]['name']
    async with _admission_scope(owner, None, row, None, {}):
        result = await asyncio.to_thread(_dispatch, owner, tmp_path / 'out', tool=name,
                                         args=PLAN_CALLS[0]['arguments'],
                                         execute=lambda args: dispatch_connector_call(name, args, 'step-1'))
    assert len(transport.requests) == len(replies)
    assert 'tool_result_unknown' not in result
    assert owner.db._read_one('SELECT status FROM session_tool_effects')[0] == 'recorded'

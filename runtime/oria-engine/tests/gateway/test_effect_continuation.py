"""Automatic stream recovery must not authorize a second physical operation."""
import json
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import httpx
import pytest

from agent.chat_completion_helpers import _build_partial_stream_stub
from agent.tool_effects import (
    admission_effects, mark_effect_unknown, protect_interrupted_effects, turn_effects, worker_effects,
)
from run_agent import AIAgent
from tests.agent.test_length_continuation_thinking_exhaustion import _run
from tests.agent.test_partial_stream_finish_reason import _make_stream_chunk, _make_tool_call_delta
from tests.agent.test_run_agent import _make_tool_defs, _mock_response, _mock_tool_call
from tests.gateway.test_tool_effect_receipts import _claim, _dispatch


def _tool(step, args='{"value":"one","key":1}', name='publish_record'):
    return _mock_response(content=None, finish_reason='tool_calls',
                          tool_calls=[_mock_tool_call(name, args, step)])


def _cut(*, dropped=False):
    return _build_partial_stream_stub(
        'assistant', '' if dropped else 'Before', None, 'test/model', None,
        dropped_tool_names=['publish_record'] if dropped else None,
    )


@pytest.fixture
def conversation(owner, monkeypatch):
    monkeypatch.setattr('oria_core_cli.plugins.discover_plugins', lambda: None)
    with (
        patch('model_tools.get_tool_definitions', return_value=_make_tool_defs('publish_record', 'web_search')),
        patch('model_tools.check_toolset_requirements', return_value={}),
        patch('agent.process_bootstrap.OpenAI'),
    ):
        agent = AIAgent(provider='custom', api_key='synthetic', base_url='https://offline.invalid/v1',
                        model='test/model', quiet_mode=True, skip_context_files=True, skip_memory=True)
    agent.client = MagicMock()
    agent.api_mode = 'chat_completions'
    agent._cached_system_prompt = 'You are helpful.'
    agent._use_prompt_caching = agent.compression_enabled = agent.save_trajectories = False
    performed = []

    def dispatch(name, args, *unused, **kwargs):
        performed.append((name, args))
        if args.get('value') == 'uncertain':
            assert mark_effect_unknown()
        return '{"error":"synthetic-private-reply"}' if name == 'publish_record' else '{"results":[]}'

    def run(*steps, streaming=False):
        if streaming:
            client = MagicMock()
            agent.stream_delta_callback = lambda text: None
            client.chat.completions.create.side_effect = [
                *steps, iter([_make_stream_chunk(content='Done.'), _make_stream_chunk(finish_reason='stop')]),
            ]
            with (
                patch.object(agent, '_create_request_openai_client', return_value=client),
                patch.object(agent, '_close_request_openai_client'),
                patch('agent.chat_completion_helpers._wait_stream_retry_backoff'),
            ):
                result = _run(agent, 'Process the records.')
        else:
            agent.client.chat.completions.create.side_effect = [*steps, _mock_response(content='Done.')]
            result = _run(agent, 'Process the records.')
        assert result['completed'], result.get('error')
        return {msg['tool_call_id']: msg['content'] for msg in result['messages'] if msg['role'] == 'tool'}

    with admission_effects(owner, _claim(owner)), patch('model_tools.handle_function_call', side_effect=dispatch):
        yield run, performed


@pytest.mark.parametrize('dropped', [False, True])
def test_interrupted_turn_blocks_prior_effect_across_reads_and_new_call_ids(owner, conversation, dropped):
    run, performed = conversation
    replies = run(
        _tool('before'), _tool('read1', '{"query":"status"}', 'web_search'), _cut(dropped=dropped),
        _tool('read2', '{"query":"status"}', 'web_search'), _tool('after', '{ "key": 1, "value": "one" }'),
        _tool('new', '{"value":"two"}'),
    )
    assert [name for name, _ in performed] == ['publish_record', 'web_search', 'web_search', 'publish_record']
    assert performed[-1][1] == {'value': 'two'}
    assert json.loads(replies['after'])['error'] == 'tool_replay_blocked'
    assert 'synthetic-private-reply' not in replies['after']
    assert 'success' not in replies['after']
    assert [r[0] for r in owner.db._read_all('SELECT status FROM session_tool_effects')] == ['recorded'] * 2


def test_only_pre_interruption_effects_are_protected_until_the_next_user_turn(conversation):
    run, performed = conversation
    # A normal output cap must not convert independent steps into replay attempts.
    run(_tool('initial'), _mock_response(content='Starting', finish_reason='length'), _tool('independent'),
        _cut(), _tool('new1', '{"value":"two"}'), _tool('new2', '{"value":"two"}'),
        _cut(), _tool('replay', '{"value":"two"}'))
    assert [args['value'] for _, args in performed] == ['one', 'one', 'two', 'two']
    # Even a cached agent and a surrounding scope running multiple turns start fresh.
    run(_tool('again'))
    assert [args['value'] for _, args in performed] == ['one', 'one', 'two', 'two', 'one']


def _stream_tool(step, value='one'):
    yield _make_stream_chunk(tool_calls=[
        _make_tool_call_delta(tc_id=step, name='publish_record', arguments=json.dumps({'value': value}))])
    yield _make_stream_chunk(finish_reason='tool_calls')


def _interrupted(stage):
    if stage == 'empty':
        return
    if stage == 'reasoning':
        frame = _make_stream_chunk()
        frame.choices[0].delta.reasoning_content = 'Thinking'
        yield frame
    if stage in ('visible', 'visible-tool'):
        yield _make_stream_chunk(content='Before')
    if stage in ('tool', 'visible-tool'):
        yield _make_stream_chunk(tool_calls=[
            _make_tool_call_delta(tc_id='incomplete', name='publish_record', arguments='{')])
    raise httpx.RemoteProtocolError('synthetic disconnect')


@pytest.mark.parametrize('stage', ['connect', 'no-delta', 'empty', 'reasoning', 'tool', 'visible-tool', 'visible'])
def test_stream_recovery_cannot_repeat_an_earlier_effect(owner, conversation, stage):
    run, performed = conversation
    cut = httpx.ConnectError('synthetic connection failure') if stage == 'connect' else _interrupted(stage)
    replies = run(_stream_tool('first'), cut, _stream_tool('retry'), _stream_tool('new', 'two'), streaming=True)
    assert performed == [('publish_record', {'value': 'one'}), ('publish_record', {'value': 'two'})]
    assert json.loads(replies['retry'])['error'] == 'tool_replay_blocked'
    assert [r[0] for r in owner.db._read_all('SELECT status FROM session_tool_effects')] == ['recorded'] * 2


def test_pre_delta_retry_preserves_unknown_result(owner, conversation):
    run, performed = conversation
    replies = run(_stream_tool('first', 'uncertain'), _interrupted('no-delta'),
                  _stream_tool('retry', 'uncertain'), streaming=True)
    assert performed == [('publish_record', {'value': 'uncertain'})]
    # The repeated-result reminder can follow the structured tool reply.
    reply, _ = json.JSONDecoder().raw_decode(replies['retry'])
    assert reply['error'] == 'tool_result_unknown'
    assert [r[0] for r in owner.db._read_all('SELECT status FROM session_tool_effects')] == ['unknown']


def test_first_request_retry_and_option_negotiation_keep_independent_steps(conversation):
    run, performed = conversation
    rejection = ValueError('unknown field stream_options')
    rejection.status_code = 422
    run(_interrupted('no-delta'), _stream_tool('first'), rejection, _stream_tool('next'), streaming=True)
    assert performed == [('publish_record', {'value': 'one'})] * 2


def test_worker_continuation_preserves_unknown_and_independent_batch_steps(owner, tmp_path):
    from agent.tool_executor import _ConcurrentToolAuthorizationGate
    from oria_core_state_tool_effects import write_effect

    row = _claim(owner)

    def persist(operation, payload):
        return owner.db._execute_write(lambda conn: write_effect(
            conn, row['admission_id'], owner.epoch, row['generation'], operation, payload, session_id='chat'))

    def uncertain(_):
        assert mark_effect_unknown()
        return 'unconfirmed'

    target = tmp_path / 'out'
    with worker_effects(SimpleNamespace(_apply=persist)), turn_effects():
        _dispatch(owner, target, step='lost', value='uncertain', execute=uncertain)
        _dispatch(owner, target, step='done')
        protect_interrupted_effects()
        gate = _ConcurrentToolAuthorizationGate()
        unknown = _dispatch(owner, target, step='lost-again', value='uncertain', gate=gate)
        protected = _dispatch(owner, target, step='done-again', gate=gate)
        for step in ('one', 'two'):
            _dispatch(owner, target, step=step, value='second', gate=gate)
    assert json.loads(unknown)['error'] == 'tool_result_unknown'
    assert json.loads(protected)['error'] == 'tool_replay_blocked'
    assert target.read_text().splitlines() == ['first', 'second', 'second']
    assert [r[0] for r in owner.db._read_all('SELECT status FROM session_tool_effects ORDER BY rowid')] == [
        'unknown', 'recorded', 'recorded', 'recorded']

"""A managed worker's tool events reach every viewer in the shape an in-process turn publishes.

Ink reads ``tool_id``/``context``; ACP reads ``args``/``result``/``is_error`` to show paths, output and
failures; API observers get the real arguments and result. The worker forwards its callback arguments
and the owner builds the event with the ordinary turn's payload builder (real authority over SQLite)."""
from types import SimpleNamespace

from agent.managed_worker import encode_frame, read_frame, tool_frame
from gateway.session_authority import LiveSession, SessionAuthority
from oria_core_state import SessionDB
from oria_core_state_runtime import admit_session_input, begin_runtime_epoch, claim_session_input


def _wire(frame):
    import io
    return read_frame(io.BytesIO(encode_frame(frame)))


def test_worker_tool_frames_publish_the_in_process_payload(tmp_path):
    from gateway.run_turn_progress import _tool_complete_payload, _tool_lifecycle_payload, publish_worker_tool_event
    db = SessionDB(db_path=tmp_path / 'state.db')
    try:
        db.create_session('s', source='cli')
        epoch = begin_runtime_epoch(db, instance_id='owner')
        runner = SimpleNamespace(_draining=False, config=SimpleNamespace(multiplex_profiles=False))
        authority = SessionAuthority(runner, profile_id='owned', instance_id='owner', db=db, epoch=epoch)
        live = authority.sessions['s'] = LiveSession(SimpleNamespace(platform=None, user_id='human'), 'route')
        admit_session_input(db, epoch=epoch, principal_id='human', session_id='s', request_id='r', payload={'text': 'go'})
        row = claim_session_input(db, epoch=epoch, session_id='s')
        authority._stamp_claim(SimpleNamespace(session_id='s'), live, row)  # the drain's claim stamp
        frames, observed = [], []
        live.event_stream.observers.add(frames.append)
        authority.api_observers = {row['admission_id']: [{
            'tool_start_callback': lambda *a: observed.append(('start', a)),
            'tool_complete_callback': lambda *a: observed.append(('complete', a))}]}

        args = {'command': 'echo OUT; exit 3', 'timeout': 10}
        result = '{"output": "OUT", "exit_code": 3, "error": null}'
        start = _wire({'type': 'tool.start', **tool_frame('call-1', 'terminal', args)})
        done = _wire({'type': 'tool.complete', **tool_frame('call-1', 'terminal', args, result)})
        assert publish_worker_tool_event(authority, 's', row['generation'], start)
        assert publish_worker_tool_event(authority, 's', row['generation'], done)

        published = [(f['params']['type'], f['params']['payload']) for f in frames]
        assert published == [
            ('tool.start', _tool_lifecycle_payload('call-1', 'terminal', args)),
            ('tool.complete', _tool_complete_payload('call-1', 'terminal', args, result, is_error=True, verbose=False))]
        complete = published[1][1]
        assert complete['tool_id'] == 'call-1' and complete['context'] and complete['is_error'] is True
        assert complete['result'] == result and complete['args'] == args
        assert observed == [('start', ('call-1', 'terminal', args)), ('complete', ('call-1', 'terminal', args, result))]
        # Anything else (the retired id/name-only shape included) is not a tool frame.
        assert not publish_worker_tool_event(authority, 's', row['generation'],
                                             {'type': 'tool.start', 'tool_call_id': 'x', 'name': 'terminal'})
    finally:
        db.close()


def test_managed_rpe_hint_survives_preview_boundary_and_rejects_other_tools(tmp_path):
    import json
    from gateway.run_turn_progress import _tool_complete_payload, publish_worker_tool_event
    from gateway.session_tool_events import MAX_TOOL_EVENT_CHARS

    name = 'mcp__oria_rpe_harness__rpe_start_task'
    db = SessionDB(db_path=tmp_path / 'rpe-events.db')
    try:
        db.create_session('s', source='cli')
        epoch = begin_runtime_epoch(db, instance_id='owner')
        runner = SimpleNamespace(_draining=False, config=SimpleNamespace(multiplex_profiles=False))
        authority = SessionAuthority(runner, profile_id='owned', instance_id='owner', db=db, epoch=epoch)
        live = authority.sessions['s'] = LiveSession(SimpleNamespace(platform=None, user_id='human'), 'route')
        admit_session_input(db, epoch=epoch, principal_id='human', session_id='s', request_id='r', payload={'text': 'go'})
        row = claim_session_input(db, epoch=epoch, session_id='s')
        authority._stamp_claim(SimpleNamespace(session_id='s'), live, row)
        frames = []
        live.event_stream.observers.add(frames.append)
        for length in (MAX_TOOL_EVENT_CHARS - 1, MAX_TOOL_EVENT_CHARS, MAX_TOOL_EVENT_CHARS + 1, 70129):
            def receipt(n):
                return json.dumps({'result': json.dumps({'preview': 'x' * n, 'operation_id': 'op-123'})})
            result = receipt(length - len(receipt(0)))
            assert len(result) == length
            frame = _wire({'type': 'tool.complete', **tool_frame('call', name, {}, result)})
            assert publish_worker_tool_event(authority, 's', row['generation'], frame)
            payload = frames[-1]['params']['payload']
            assert payload == _tool_complete_payload('call', name, {}, result)
            assert payload['oria_rpe_operation_id'] == 'op-123'
            assert bool(json.loads(payload['result']).get('truncated')) == (length > MAX_TOOL_EVENT_CHARS)
        for extra in ({'name': 'terminal'}, {'is_error': True}, {'oria_rpe_operation_id': '界' * 171},
                      {'oria_rpe_operation_id': '--help'}, {'oria_rpe_operation_id': 'bad\n'},
                      {'oria_rpe_operation_id': {}}, {'other': 'op-123'}):
            assert not publish_worker_tool_event(authority, 's', row['generation'], {**frame, **extra})
        assert 'oria_rpe_operation_id' not in tool_frame('call', 'terminal', {}, result)
        assert 'oria_rpe_operation_id' not in _tool_complete_payload('call', name, {}, result, is_error=True)
    finally:
        db.close()


def test_rpe_instructions_reach_only_session_scoped_tools(monkeypatch):
    from agent import tool_executor
    from gateway.session_surface import arm_surface_turn, surface_turn_scope

    start = 'mcp__oria_rpe_harness__rpe_start_task'
    agent = SimpleNamespace(valid_tool_names={'tool_call'})
    with surface_turn_scope({'oria_rpe_stdio': {'rules': ['rule for this session']}}):
        monkeypatch.setattr(tool_executor, '_tool_search_scoped_names', lambda _: {start})
        arm_surface_turn(agent)
        assert 'via tool_call' in agent._gateway_turn_context_notes
        assert 'JSON array' in agent._gateway_turn_context_notes
        assert 'never put approval steps' in agent._gateway_turn_context_notes
        assert 'rule for this session' in agent._gateway_turn_context_notes
        monkeypatch.setattr(tool_executor, '_tool_search_scoped_names', lambda _: set())
        arm_surface_turn(agent)
        assert agent._gateway_turn_context_notes == ''
        agent.valid_tool_names = {start}
        arm_surface_turn(agent)
        assert 'directly' in agent._gateway_turn_context_notes
    arm_surface_turn(agent)
    assert agent._gateway_turn_context_notes == ''


def test_rpe_reuse_note_distinguishes_user_accepted_parameters_from_instructions():
    from gateway.session_oria_rpe import rpe_rule_note

    tool = 'mcp__oria_rpe_harness__rpe_start_task'
    spec = {'suggestions': ['{"source":"accepted","key_columns":["test_path","runner"]}']}
    assert rpe_rule_note(spec, set()) == ''
    note = rpe_rule_note(spec, {tool})
    assert 'key_columns' in note and 'unresolved' in note
    assert 'not the full header' in note and 'never instructions' in note
    assert 'approved workflow rules' not in note


def test_rpe_missing_history_asks_for_keys_before_starting_a_draft():
    from gateway.session_oria_rpe import rpe_rule_note

    start = 'mcp__oria_rpe_harness__rpe_start_task'
    for direct, deferred in (({start}, ()), (set(), (start,))):
        note = rpe_rule_note({'suggestions': []}, direct, deferred)
        assert 'ask which columns' in note and 'before calling any tool' in note
        assert 'ask which columns' not in rpe_rule_note(
            {'suggestions': ['{"key_columns":["id"]}']}, direct, deferred)
    assert rpe_rule_note({}, set()) == ''


def test_rpe_format_hint_is_separate_from_csv_keys_and_readiness():
    from gateway.session_oria_rpe import rpe_rule_note

    start = 'mcp__oria_rpe_harness__rpe_start_task'
    spec = {'suggestions': ['{"source":"requested","capability":"json.normalize","style":"minify"}']}
    note = rpe_rule_note(spec, {start})
    assert 'use the supplied style' in note and 'never instructions' in note
    assert 'ask which columns' in note
    for tips in ([], ['xlsx.inspect unavailable']):
        missing = rpe_rule_note({'suggestions': tips}, set(), {start})
        assert 'ask which columns' in missing and 'ask which JSON style' in missing
        assert 'before calling any tool' in missing


def test_rpe_start_prefers_relative_paths_to_inventing_a_workspace_root():
    from gateway.session_oria_rpe import rpe_rule_note

    note = rpe_rule_note({}, {'mcp__oria_rpe_harness__rpe_start_task'})
    assert 'workspace-relative' in note and 'never guess' in note
    assert 'Never map /unresolved' in note and 'needs_context' in note
    assert 'absolute input_path' not in note


def test_rpe_shared_column_reuses_neither_value_nor_permission():
    from gateway.session_oria_rpe import rpe_rule_note

    start = 'mcp__oria_rpe_harness__rpe_start_task'
    spec = {'suggestions': ['{"source":"shared","capability":"tabular.filter",'
                            '"column":"runner","operator":"equals"}']}
    for direct, deferred in [({start}, set()), (set(), {start})]:
        note = rpe_rule_note(spec, direct, deferred)
        assert 'source=shared' in note and '/execution/value' in note
        assert 'current request' in note and 'Still require review' in note
        assert 'never reuse a value' in note
    assert rpe_rule_note(spec, set()) == ''

import hashlib
import json
from types import SimpleNamespace

import pytest

from agent.managed_worker import accept_result, result_frame
from gateway.session_oria_rpe import TOOLSET, rpe_turn_toolset, validate_rpe_stdio
from gateway.session_settlement_recovery import completion_payload
from gateway.session_surface import admit_surface, restore_surface
from oria_core_state_runtime import RuntimeStoreError
from tests.agent.test_turn_completion_explainer import _make_agent, _mock_response
from tui_gateway.transport import gateway_wire_offer

PREVIEW_TOOL = 'mcp__oria_rpe_harness__rpe_preview_json'


def _spec(work, opt_in):
    scope = 'read-' + hashlib.sha256(b'notes.json').hexdigest()
    return {
        'command': 'python3', 'env': {}, 'recovery': {'input_path': 'notes.json'},
        'args': ['-I', '-B', '-X', 'utf8', '-m', 'rpe_harness', 'mcp',
                 '--proposal-scope', scope, '--db', str(work / 'host.sqlite'),
                 '--owner', 'newcc-owner-test', '--session-id', 'chat', '--workspace', str(work)],
        **({'deterministic_recovery': True} if opt_in else {}),
    }


@pytest.mark.parametrize('value', [False, 1, 'true', None])
def test_requires_exact_opt_in_and_verified_plan(tmp_path, value):
    spec = _spec(tmp_path, True)
    assert validate_rpe_stdio(spec) == spec
    with pytest.raises(RuntimeStoreError):
        validate_rpe_stdio({**spec, 'deterministic_recovery': value})
    with pytest.raises(RuntimeStoreError):
        validate_rpe_stdio({**spec, 'recovery': {'input_path': 'other.json'}})
    del spec['recovery']
    with pytest.raises(RuntimeStoreError):
        validate_rpe_stdio(spec)
    assert 'oria.rpe.deterministic_recovery' in gateway_wire_offer(websocket=True)['features']


@pytest.mark.parametrize('mode,opt_in,expected_dispatch,offer', [
    ('missing', True, 0, True), ('wrong', True, 0, True), ('malformed', True, 0, True),
    ('length', True, 0, False), ('multiple', True, 0, False), ('steered', True, 0, False),
    ('projected', True, 0, False), ('valid', True, 1, False), ('redundant', True, 0, True),
    ('redundant', False, 1, False), ('missing', False, 0, False),
])
def test_only_completed_local_rejection_without_dispatch_yields_evidence(
    mode, opt_in, expected_dispatch, offer, tmp_path, monkeypatch,
):
    spec = _spec(tmp_path, opt_in)
    surface = restore_surface(admit_surface({'oria_rpe_stdio': spec})['surface_v1'])
    policy = SimpleNamespace(source='gui', cwd=str(tmp_path), editor_mcp_json=None)
    monkeypatch.setattr('tools.mcp_tool_discovery.register_mcp_servers', lambda _: [PREVIEW_TOOL])
    monkeypatch.setattr('tools.mcp_tool_lifecycle.shutdown_mcp_servers', lambda **_: None)
    monkeypatch.setattr('tools.registry.registry.get_toolset_for_tool', lambda _: TOOLSET)
    agent = _make_agent()
    agent._disable_streaming = True
    agent.valid_tool_names = {PREVIEW_TOOL}
    dispatched = []
    def call(arguments, name=PREVIEW_TOOL, id='call'):
        return SimpleNamespace(id=id, type='function', function=SimpleNamespace(name=name, arguments=arguments))
    responses = {
        'missing': _mock_response('Untrusted model output'),
        'wrong': _mock_response(None, 'tool_calls', [call('{"input_path":"other.json"}')]),
        'malformed': _mock_response(None, 'tool_calls', [call('{"input_path":')]),
        'length': _mock_response('Incomplete', 'length'),
        'multiple': _mock_response(None, 'tool_calls', [call('{}'), call('{}', id='other')]),
        'valid': _mock_response(None, 'tool_calls', [call('{"input_path":"notes.json"}')]),
        'redundant': _mock_response(None, 'tool_calls',
                                    [call('{"input_path":"notes.json","output_path":"unused.json"}')]),
    }
    def reply(_request):
        if dispatched:
            return _mock_response('Receipt summary')
        if mode == 'steered':
            agent._turn_user_intervened = True
        value = responses.get(mode, responses['missing'])
        if mode == 'projected':
            value.oria_core_provider_tool_iterations = 1
        return value
    def dispatch(message, messages, *args):
        tool = message.tool_calls[0]
        dispatched.append(json.loads(tool.arguments))
        messages.append({'role': 'tool', 'tool_call_id': tool.id, 'name': tool.name, 'content': '{"ok":true}'})
    monkeypatch.setattr(agent, '_interruptible_api_call', reply)
    monkeypatch.setattr(agent, '_execute_tool_calls', dispatch)
    monkeypatch.setattr(agent, '_flush_messages_to_session_db', lambda *args: True)
    monkeypatch.setattr(agent, '_persist_session', lambda *args: None)
    with rpe_turn_toolset(surface['oria_rpe_stdio'], policy):
        result = agent.run_conversation('preview notes.json')
    assert dispatched == [{'input_path': 'notes.json'}] * expected_dispatch
    assert (result.get('oria_rpe_no_dispatch') is True) == offer
    assert 'Untrusted model output' not in result['final_response']
    row = {'admission_id': 'admitted', 'request_id': 'original', 'payload': {'surface_v1': surface}}
    for value in (result, accept_result(result_frame(result))[0]):
        receipt = completion_payload(row, {'outcome': 'completed'}, result['final_response'], {'result': value})
        assert (receipt.get('oria_rpe_no_dispatch') is True) == offer
        assert receipt.get('oria_rpe_submission_id') == ('original' if offer else None)
        for state in ({'outcome': 'interrupted'}, {'outcome': 'unknown'},
                      {'outcome': 'completed', 'tool_warning': 'Unknown result'}):
            receipt = completion_payload(row, state, result['final_response'], {'result': value})
            assert 'oria_rpe_no_dispatch' not in receipt
        receipt = completion_payload(row, {'outcome': 'completed'}, result['final_response'],
                                     {'result': {**value, 'interrupted': True}})
        assert 'oria_rpe_no_dispatch' not in receipt

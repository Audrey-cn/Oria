"""Desktop event answers cross a real process boundary to the owning registry."""
import json
import multiprocessing
import os
import threading
import types

import pytest

from tui_gateway import server
from tui_gateway.compute_host import ComputeHost


class _PipeOutput:
    def __init__(self, pipe):
        self.pipe = pipe
        self.lock = threading.Lock()

    def write(self, line):
        if line.strip():
            with self.lock:
                self.pipe.send(json.loads(line))

    def flush(self):
        pass


def _child(pipe):
    os.environ['ORIA_CORE_COMPUTE_HOST_CHILD'] = '1'
    server._sessions = {sid: {'session_key': sid + '-key', 'profile_home': sid + '-home',
                             'agent': object(), 'history_lock': threading.Lock()}
                        for sid in ('owner', 'foreign')}
    server._pending = {}
    server._pending_prompt_payloads = {}
    server._answers = {}
    server._batch_clarify = {}
    host = ComputeHost(stdout=_PipeOutput(pipe), heartbeat_secs=0)
    server._emit = lambda event, sid, payload: host._reply('rpc', sid, None, message={
        'jsonrpc': '2.0', 'method': 'event', 'params': {
            'type': event, 'session_id': sid, 'payload': payload}})
    from tools import approval
    approval._gateway_queues = {}
    approval.register_gateway_resolution_notify('owner-key', lambda data: server._emit('approval.resolved', 'owner', data))
    workers = []
    try:
        while True:
            command = pipe.recv()
            if command['type'] == 'start':
                def wait(command=command):
                    if command.get('approval'):
                        from tools.approval_gateway_wait import _await_gateway_decision
                        result = _await_gateway_decision('owner-key', lambda data: server._emit('approval.request', 'owner', data),
                                                         {'command': 'dummy test command', 'description': 'dummy'})
                    else:
                        result = server._block(command['event'], 'owner', {'prompt': 'dummy'},
                                               timeout=command.get('timeout'), batch_qids=command.get('batch'))
                    host._reply('test.result', 'owner', None, value=result)
                worker = threading.Thread(target=wait)
                workers.append(worker)
                worker.start()
            elif command['type'] == 'cancel':
                server._clear_pending('owner')
                approval.interrupt_gateway_approvals('owner-key')
            elif command['type'] == 'shutdown':
                break
            else:
                host.handle_frame(command)
    finally:
        server._clear_pending()
        approval.interrupt_gateway_approvals('owner-key')
        for worker in workers:
            worker.join(5)
        host.close()
        pipe.close()


@pytest.fixture
def relay(monkeypatch, tmp_path):
    # The spawned relay uses relative profile homes. Never create its test
    # databases in the packaged engine source or the user's working directory.
    monkeypatch.chdir(tmp_path)
    context = multiprocessing.get_context('fork')
    parent, child = context.Pipe()
    process = context.Process(target=_child, args=(child,))
    process.start()
    child.close()
    backlog = []
    monkeypatch.setattr(server, '_sessions', {sid: {'session_key': sid + '-key', 'profile_home': sid + '-home',
                                                  'history_lock': threading.Lock(), '_compute_host_active': True}
                                             for sid in ('owner', 'foreign')})
    monkeypatch.setattr(server, 'write_json', lambda message: True)

    def receive(kind):
        for index, frame in enumerate(backlog):
            if frame['type'] == kind:
                return backlog.pop(index)
        while parent.poll(30):
            frame = parent.recv()
            if frame['type'] == 'rpc':
                server._relay_compute_host_rpc(frame['message'])
            if frame['type'] == kind:
                return frame
            backlog.append(frame)
        raise AssertionError(f'child did not return {kind}')

    def respond(sid, params):
        parent.send({'type': 'respond', 'sid': sid, 'request_id': 'reply', 'params': params})
        # Errors are also surfaced, rather than waiting for an ack that cannot arrive.
        while parent.poll(30):
            frame = parent.recv()
            if frame['type'] == 'rpc':
                server._relay_compute_host_rpc(frame['message'])
            elif frame['type'] in {'respond.ack', 'respond.error'}:
                return frame
            else:
                backlog.append(frame)
        raise AssertionError('child did not acknowledge response')

    monkeypatch.setattr(server, '_get_compute_host_supervisor', lambda: types.SimpleNamespace(respond=respond))
    try:
        yield types.SimpleNamespace(send=parent.send, receive=receive, respond=respond, pid=process.pid)
    finally:
        parent.send({'type': 'shutdown'})
        process.join(10)
        if process.is_alive():
            process.terminate()
            process.join(5)
        parent.close()
        assert process.exitcode == 0


@pytest.mark.platforms('linux')
@pytest.mark.parametrize(('method', 'key'), [('clarify', 'answer'), ('secret', 'value'), ('sudo', 'password'),
                                          ('terminal.read', 'text'), ('preview.read', 'text'), ('preview.act', 'text'), ('window.read', 'text')])
def test_legacy_answer_reaches_child_and_late_answer_expires(relay, method, key):
    assert relay.pid != os.getpid()
    relay.send({'type': 'start', 'event': method + '.request'})
    request = relay.receive('rpc')['message']['params']['payload']['request_id']
    assert request not in server._pending
    response = server._methods[method + '.respond']('rpc', {'request_id': request, key: 'dummy answer'})
    assert response['result']['status'] == 'ok'
    assert relay.receive('test.result')['value'] == 'dummy answer'
    assert server._methods[method + '.respond']('late', {'request_id': request, key: 'late'})['result']['status'] == 'expired'


def test_wrong_owner_profile_and_endpoint_cannot_resolve_child(relay):
    relay.send({'type': 'start', 'event': 'secret.request'})
    request = relay.receive('rpc')['message']['params']['payload']['request_id']
    assert server._methods['secret.respond']('wrong', {'session_id': 'foreign', 'request_id': request, 'value': 'dummy'})['result']['status'] == 'expired'
    assert server._methods['sudo.respond']('wrong', {'request_id': request, 'password': 'dummy'})['result']['status'] == 'expired'
    legacy = {'event': 'secret.request', 'key': 'value', 'params': {'request_id': request, 'value': 'dummy'}}
    assert relay.respond('foreign', {'legacy': legacy, 'profile_home': 'foreign-home'})['response']['result']['status'] == 'expired'
    assert relay.respond('owner', {'legacy': legacy, 'profile_home': 'foreign-home'})['type'] == 'respond.error'
    assert server._methods['secret.respond']('right', {'request_id': request, 'value': 'dummy'})['result']['status'] == 'ok'
    assert relay.receive('test.result')['value'] == 'dummy'


def test_reconnect_batch_snapshot_and_cancel_release_child(relay):
    relay.send({'type': 'start', 'event': 'clarify.request', 'batch': ['a', 'b']})
    request = relay.receive('rpc')['message']['params']['payload']['request_id']
    assert server._pending_clarify_request_payload('owner')['request_id'] == request
    assert server._methods['clarify.respond']('lock', {'request_id': request, 'question_id': 'a', 'answer': 'dummy'})['result']['remaining'] == ['b']
    assert server._pending_clarify_request_payload('owner')['answers'] == {'a': 'dummy'}
    server._clear_pending('owner')
    assert not server._sessions['owner'].get('_compute_host_legacy_requests')
    assert relay.receive('test.result')['value'] == ''
    assert server._methods['clarify.respond']('late', {'request_id': request, 'answer': 'late'})['result']['status'] == 'expired'


def test_timeout_removes_parent_mirror(relay):
    relay.send({'type': 'start', 'event': 'secret.request', 'timeout': 0})
    request = relay.receive('rpc')['message']['params']['payload']['request_id']
    relay.receive('test.result')
    assert request not in server._sessions['owner'].get('_compute_host_legacy_requests', {})
    assert server._methods['secret.respond']('late', {'request_id': request, 'value': 'late'})['result']['status'] == 'expired'


def test_approval_id_resolves_child_queue_and_reconnect_snapshot(relay):
    relay.send({'type': 'start', 'approval': True})
    payload = relay.receive('rpc')['message']['params']['payload']
    assert server._pending_approval_request_payload('owner-key')['approval_id'] == payload['approval_id']
    assert server._methods['approval.respond']('wrong', {'session_id': 'foreign', 'approval_id': payload['approval_id'], 'choice': 'once'})['result']['resolved'] == 0
    response = server._methods['approval.respond']('approve', {'session_id': 'owner', 'approval_id': payload['approval_id'], 'choice': 'once'})
    assert response['result']['resolved'] == 1
    assert relay.receive('test.result')['value']['choice'] == 'once'


def test_read_response_endpoint_is_bound_to_request_kind(relay):
    relay.send({'type': 'start', 'event': 'terminal.read.request'})
    request = relay.receive('rpc')['message']['params']['payload']['request_id']
    assert server._methods['preview.read.respond']('wrong', {'request_id': request, 'text': 'dummy'})['result']['status'] == 'expired'
    assert server._methods['terminal.read.respond']('right', {'request_id': request, 'text': 'dummy'})['result']['status'] == 'ok'
    assert relay.receive('test.result')['value'] == 'dummy'


def test_unknown_child_request_does_not_resolve_wait(relay):
    relay.send({'type': 'start', 'event': 'clarify.request'})
    request = relay.receive('rpc')['message']['params']['payload']['request_id']
    unknown = {'event': 'clarify.request', 'key': 'answer', 'params': {'request_id': 'missing', 'answer': 'dummy'}}
    assert relay.respond('owner', {'legacy': unknown, 'profile_home': 'owner-home'})['response']['result']['status'] == 'expired'
    assert server._methods['clarify.respond']('right', {'request_id': request, 'answer': 'dummy'})['result']['status'] == 'ok'
    assert relay.receive('test.result')['value'] == 'dummy'


def test_cancel_releases_child_approval_wait(relay):
    relay.send({'type': 'start', 'approval': True})
    relay.receive('rpc')
    server._clear_pending('owner')
    result = relay.receive('test.result')['value']
    assert result['resolved'] is False and result['choice'] is None
    assert not server._sessions['owner'].get('_compute_host_legacy_requests')


def test_desktop_source_alone_retains_modern_requests(monkeypatch):
    monkeypatch.setattr(server, '_managed_worktree_secret', '')
    monkeypatch.setitem(server._sessions, 'modern-desktop', {'source': 'desktop'})
    assert server._uses_newcc_prompt_events('modern-desktop') is False

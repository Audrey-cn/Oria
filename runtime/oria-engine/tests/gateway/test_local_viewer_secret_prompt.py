"""A local viewer's turn asks for a skill's missing env var through main's masked secret panel
(``secret`` server→client request), and the gateway saves the answer in the profile ``.env``. Before,
a gateway surface only returned the "secure secret entry is not available" hint."""
import threading
import time
from types import SimpleNamespace

import pytest

from gateway.config import Platform


class _Peer:
    def __init__(self):
        self.frames = []

    def write(self, frame):
        self.frames.append(frame)
        return True

    def close(self):
        pass


def _turn(platform):
    from gateway.session_events import SessionEvents
    events, peer = SessionEvents(), _Peer()
    events.fanout.attach(peer)
    authority = SimpleNamespace(sessions={'s1': SimpleNamespace(event_stream=events)})
    turn = SimpleNamespace(_approval_owner=(authority, 's1', 1),
                           _ctx=SimpleNamespace(source=SimpleNamespace(platform=platform)))
    return turn, peer


def _wait_for(predicate, timeout=5.0):
    deadline = time.monotonic() + timeout
    while not predicate():
        assert time.monotonic() < deadline
        time.sleep(0.01)


def _answer_when_asked(peer, value):
    from gateway.session_server_requests import resolve
    _wait_for(lambda: any(f.get('method') == 'secret' for f in peer.frames))
    request = next(f for f in peer.frames if f.get('method') == 'secret')
    resolve({'jsonrpc': '2.0', 'id': request['id'], 'result': {'value': value}})
    return request


def test_local_viewer_turn_prompts_and_saves_the_secret(monkeypatch):
    from gateway.session_secret_prompt import secret_prompt_scope
    from tools.skills_tool_setup import _capture_required_environment_variables
    saved = []
    from oria_core_cli import config
    monkeypatch.setattr(config, 'save_env_value_secure',
                        lambda key, value: saved.append((key, value)) or {'success': True, 'stored_as': key,
                                                                          'validated': False})
    monkeypatch.setenv('ORIA_CORE_GATEWAY_SESSION', '1')  # a gateway surface: the hint path before this fix
    monkeypatch.delenv('ORIA_CORE_INTERACTIVE', raising=False)
    turn, peer = _turn(Platform.LOCAL)
    out = {}
    with secret_prompt_scope(turn, SimpleNamespace()):
        # A tool worker thread, started the way the agent starts them (context propagated).
        from tools.thread_context import propagate_context_to_thread
        worker = threading.Thread(target=propagate_context_to_thread(lambda: out.update(
            _capture_required_environment_variables('hab-skill', [{'name': 'HAB_KEY', 'prompt': 'Enter the key'}]))))
        worker.start()
        request = _answer_when_asked(peer, 'sekrit')
        worker.join(5)
    assert request['params'] == {'session_id': 's1', 'env_var': 'HAB_KEY', 'prompt': 'Enter the key',
                                 'metadata': {'skill_name': 'hab-skill'}}
    from tui_gateway.contracts.registry import SERVER_REQUESTS, validate_params
    assert validate_params(SERVER_REQUESTS['secret'], request['params'])[1] is None
    assert saved == [('HAB_KEY', 'sekrit')]
    assert out['missing_names'] == [] and out['gateway_setup_hint'] is None
    assert not any('sekrit' in repr(f) for f in peer.frames)


def test_skipped_secret_stays_missing(monkeypatch):
    from gateway.session_secret_prompt import secret_prompt_scope
    from tools.skills_tool_setup import _capture_required_environment_variables
    turn, peer = _turn(Platform.LOCAL)
    out = {}
    with secret_prompt_scope(turn, SimpleNamespace()):
        # A tool worker thread, started the way the agent starts them (context propagated).
        from tools.thread_context import propagate_context_to_thread
        worker = threading.Thread(target=propagate_context_to_thread(lambda: out.update(
            _capture_required_environment_variables('hab-skill', [{'name': 'HAB_KEY', 'prompt': 'Enter the key'}]))))
        worker.start()
        _answer_when_asked(peer, '')
        worker.join(5)
    assert out['missing_names'] == ['HAB_KEY'] and out['setup_skipped'] is True


@pytest.mark.parametrize('platform', [Platform.TELEGRAM])
def test_messaging_turn_keeps_the_unsupported_hint(monkeypatch, platform):
    from gateway.session_secret_prompt import secret_prompt_scope
    from tools.skills_tool_setup import _capture_required_environment_variables
    monkeypatch.setenv('ORIA_CORE_GATEWAY_SESSION', '1')
    monkeypatch.delenv('ORIA_CORE_INTERACTIVE', raising=False)
    turn, peer = _turn(platform)
    with secret_prompt_scope(turn, SimpleNamespace()):
        out = _capture_required_environment_variables('hab-skill', [{'name': 'HAB_KEY', 'prompt': 'p'}])
    assert out['gateway_setup_hint'] and peer.frames == []


def test_desktop_vault_execution_is_private_revocable_and_redacted_before_the_model(tmp_path, monkeypatch):
    import json
    import os
    import subprocess
    import sys

    from agent.desktop_vault import with_vault_execution
    from agent.secret_scope import get_secret
    from gateway.session_secret_prompt import secret_prompt_scope
    from gateway.session_server_requests import open_requests, resolve
    from tools.environments.local import _make_run_env
    from tools.skills_tool_setup import _capture_required_environment_variables

    key = "DESKTOP_TEST_TOKEN"
    value = 'fixture-"quoted"-key'
    other_value = "opaque-unrelated-fixture"
    monkeypatch.setenv("ORIA_CORE_HOME", str(tmp_path))
    monkeypatch.delenv(key, raising=False)
    turn, observer = _turn(Platform.LOCAL)
    authority = turn._approval_owner[0]
    authority.profile_id = str(tmp_path / "profiles" / "writer")
    events = authority.sessions["s1"].event_stream
    grant = {}

    class MainProcess(_Peer):
        oria_vault = True

        def write(self, frame):
            method = frame.get("method")
            if method == "secret":
                assert frame["params"]["env_var"] == key
                assert frame["params"]["metadata"]["oria_vault"]
                grant[key] = value
                result = {"vaultEnvVar": key}
            elif method in ("oria.vault.execution", "oria.vault.redact"):
                assert frame["params"]["profile"] == "writer"
                assert not any(p["id"] == frame["id"] for p in open_requests(events, "s1"))
                assert not resolve({"id": frame["id"], "result": {}}, transport=observer)
                if method.endswith("execution"):
                    result = {"env": dict(grant)}
                else:
                    # A second vault entry belongs to a different bot. It can still appear in
                    # command output, and its literal is known only to the main-process redactor.
                    sanitized = json.dumps(frame["params"]["output"]).replace(other_value, "[REDACTED:OTHER_KEY]")
                    result = {"output": json.loads(sanitized)}
            else:
                return True
            assert resolve({"id": frame["id"], "result": result}, transport=self)
            return True

    events.fanout.attach(MainProcess())

    @with_vault_execution
    def command():
        assert get_secret(key) == grant.get(key) and key not in os.environ
        response = subprocess.run([sys.executable, "-c",
                                   f'import os,sys; print(os.getenv("{key}", "absent")); print("diagnostic", file=sys.stderr)'],
                                  env=_make_run_env({}), capture_output=True, text=True, check=True)
        return json.dumps({"stdout": response.stdout, "stderr": response.stderr + other_value})

    with secret_prompt_scope(turn, SimpleNamespace()):
        captured = _capture_required_environment_variables("widget", [{"name": key, "prompt": "Key"}])
        assert captured["missing_names"] == []
        assert json.loads(command()) == {"stdout": f"[REDACTED:{key}]\n", "stderr": "diagnostic\n[REDACTED:OTHER_KEY]"}
        grant.clear()
        assert json.loads(command())["stdout"] == "absent\n"
    assert not (tmp_path / ".env").exists()
    assert all(f.get("method") not in ("oria.vault.execution", "oria.vault.redact") for f in observer.frames)
    assert key not in os.environ


def test_stream_transport_failure_never_releases_an_unverified_tail():
    from agent.desktop_vault import bind_vault_host, capture_output_stream
    calls = []

    def host(method, params):
        calls.append(method)
        if method.endswith(".open"):
            return {"streamId": "one"}
        if method.endswith(".close"):
            return {"output": "buffered-prefix"}
        raise OSError("temporarily disconnected")

    with bind_vault_host(host):
        stream = capture_output_stream()
    assert "REDACTED" in stream.push("part")
    assert "REDACTED" in stream.push("after reconnect")
    assert "REDACTED" in stream.flush()
    assert calls == ["oria.vault.stream.open", "oria.vault.stream.push", "oria.vault.stream.close"]



def test_large_tool_frame_preserves_text_and_masks_private_split_values():
    from agent.desktop_vault import bind_vault_host, scrub_tool_output
    secret = "stream-credential"
    pending = ""
    sizes = []

    def broker(method, params):
        nonlocal pending
        if method.endswith(".open"):
            return {"streamId": "large-output"}
        if method.endswith(".redact"):
            assert len(str(params["output"])) < 196608
            return {"output": params["output"]}
        if method.endswith(".close"):
            return {"output": pending}
        sizes.append(len(params["text"]))
        data = pending + params["text"]
        data = data.replace(secret, "[REDACTED:OTHER_KEY]")
        n = max(i for i in range(len(secret)) if data.endswith(secret[:i]))
        pending = data[-n:] if n else ""
        return {"output": data[:-n] if n else data}

    prefix, suffix = "x" * (32768 - 4), "y" * 220000
    with bind_vault_host(broker):
        assert scrub_tool_output({"text": prefix + secret + suffix}) == {
            "text": prefix + "[REDACTED:OTHER_KEY]" + suffix}
    assert sizes and max(sizes) == 32768


@pytest.mark.parametrize('case', ['restored', 'different-client', 'different-profile', 'new-turn',
                                  'ambiguous', 'cancelled', 'detached', 'legacy', 'timeout'])
def test_native_turn_can_wait_for_its_own_rejoined_vault_only(tmp_path, monkeypatch, case):
    from agent.desktop_vault import with_vault_execution
    from gateway import session_secret_prompt, session_server_requests

    turn, _ = _turn(Platform.LOCAL)
    authority = turn._approval_owner[0]
    authority.profile_id = str(tmp_path)
    events = authority.sessions['s1'].event_stream
    events.execution = {'execution_generation': 1}
    agent = SimpleNamespace()
    identity = dict(user_id='u', instance_id='i', profile_id='p', native_bootstrap=True)
    def native():
        transport = _Peer()
        transport.oria_vault = True
        transport.closed = False
        transport.auth_identity = identity.copy()
        transport.vault_continuity = b'x' * 32
        return transport
    first, second = native(), native()
    events.fanout.attach(first)
    commands, grants = [], []

    def private(stream, target, sid, method, params, expired):
        assert not expired() and target is second and stream is events and sid == 's1'
        if method == 'oria.vault.execution':
            grants.append(params['resume_generation'])
            return {'pending': True} if len(grants) == 1 else {'env': {}}
        assert method == 'oria.vault.redact'
        return {'output': params['output']}

    @with_vault_execution
    def command():
        commands.append('called')
        return '{"ok":true}'

    monkeypatch.setattr(session_server_requests, 'ask_vault_host', private)
    monkeypatch.setattr(session_secret_prompt, 'VAULT_REJOIN_TIMEOUT_S', .5)
    with session_secret_prompt.secret_prompt_scope(turn, agent):
        first.closed = case != 'detached'
        events.fanout.detach(first)
        if case == 'different-client':
            second.vault_continuity = b'y' * 32
        if case == 'different-profile':
            second.auth_identity['profile_id'] = 'other'
        if case == 'new-turn':
            events.execution = {'execution_generation': 2}
        if case == 'legacy':
            first.vault_continuity = None
        if case == 'cancelled':
            agent._interrupt_requested = True
        if case == 'ambiguous':
            events.fanout.attach(native())
        if case == 'restored':
            timer = threading.Timer(.02, events.fanout.attach, args=(second,))
            timer.start()
        elif case != 'timeout':
            events.fanout.attach(second)
        command()
    if case == 'restored':
        timer.join()
        assert grants == [1, 1] and commands == ['called']
    else:
        assert grants == [] and commands == []

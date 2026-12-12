"""Private tool requests on the dedicated desktop stdio pipe. Never enter the prompt replay registry."""
from __future__ import annotations

import contextlib
from concurrent.futures import Future, TimeoutError
from threading import Event, Lock
from uuid import uuid4


_OUTPUT_METHODS = frozenset({"oria.vault.stream.push", "oria.vault.stream.close"})
_VAULT_METHODS = _OUTPUT_METHODS | {
    "oria.vault.execution", "oria.vault.execution.release", "oria.vault.redact", "oria.vault.stream.open",
}


class StdioVault:
    def __init__(self, token, peer):
        self.token = token
        self.peer = peer
        self._lock = Lock()
        self._waiting = {}

    def ask(self, sid, profile, method, payload):
        if method not in _VAULT_METHODS:
            return None
        return self.request(sid, method, {**payload, "session_id": sid, "profile": profile, "stdio_token": self.token})

    def request(self, sid, method, params):
        rid = f"srq-{uuid4().hex[:12]}"
        result = Future()
        with self._lock:
            self._waiting[rid] = sid, result
        try:
            if not self.peer.write({"jsonrpc": "2.0", "id": rid, "method": method,
                                    "params": params}):
                return None
            return result.result(timeout=15)
        except TimeoutError:
            return None
        finally:
            with self._lock:
                self._waiting.pop(rid, None)

    def resolve(self, peer, frame):
        if peer is not self.peer or not isinstance(frame.get("id"), str):
            return False
        with self._lock:
            entry = self._waiting.pop(frame["id"], None)
            if entry is None:
                return False
            entry[1].set_result(frame.get("result") if "error" not in frame else None)
        return True

    def cancel(self, sid):
        with self._lock:
            for rid, (owner, result) in list(self._waiting.items()):
                if sid is None or sid == owner:
                    del self._waiting[rid]
                    result.set_result(None)


@contextlib.contextmanager
def turn_scope(server, sid, session):
    broker = server._oria_stdio_vault
    if not broker:
        yield
        return
    from agent.desktop_vault import bind_vault_host
    from tools.skills_tool import bind_turn_secret_capture
    profile_home = session.get("profile_home")
    profile = server.profile_name_for_home(profile_home) or server._current_profile_name()

    closed = Event()
    private_turn = session.get("transport") is broker.peer

    def attached():
        return (private_turn and server._oria_stdio_vault is broker and server._sessions.get(sid) is session
                and session.get("transport") is broker.peer and session.get("profile_home") == profile_home)

    def active():
        return not closed.is_set() and attached()

    def host(method, payload):
        if not active():
            return None
        result = broker.ask(sid, profile, method, payload)
        return result if active() else None

    def output_host(method, payload):
        # The lifetime of an already-open stream may exceed the turn that started it.
        if method not in _OUTPUT_METHODS or not attached():
            return None
        result = broker.ask(sid, profile, method, payload)
        return result if attached() else None

    def capture(env_var, prompt, metadata=None):
        answer = None
        if active():
            answer = server._block("secret.request", sid, {
                "env_var": env_var, "prompt": prompt, "metadata": {**(metadata or {}), "oria_vault": True}})
        accepted = active() and answer == {"vaultEnvVar": env_var}
        return {"success": True, "stored_as": env_var, "validated": False, "skipped": not accepted,
                "message": "ok" if accepted else "skipped"}

    permitted = active()
    with bind_vault_host(host if permitted else None, output_host=output_host if permitted else None), \
            bind_turn_secret_capture(capture):
        try:
            yield
        finally:
            closed.set()

"""Exercise the legacy prompt registry and private per-tool stdio request/response path."""
import json
import os

from agent.desktop_vault import with_vault_execution
from agent.secret_scope import get_secret
from tools.skills_tool_setup import _capture_required_environment_variables
from tui_gateway import oria_stdio_vault, server, server_requests


KEY = "ORIA_FIXTURE_TOKEN"
VALUE = "opaque-legacy-vault-fixture"


def test_legacy_vault_prompt_and_execution(monkeypatch, tmp_path):
    session = {"profile_home": str(tmp_path / "profiles" / "desk")}
    sessions = {"owner": session}
    grant = {}
    events = []
    private = []
    read_count = 0

    def dispatch(method, params, peer):
        return server.dispatch({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}, peer)

    class Peer:
        def write(self, frame):
            method = frame["method"]
            assert method in ("oria.vault.execution", "oria.vault.redact")
            params = frame["params"]
            assert params["session_id"] == "owner" and params["profile"] == "desk"
            assert params["stdio_token"] == "private-test-pipe"
            assert not server_requests.open_requests("owner")
            private.append(method)
            answer = {"env": dict(grant)} if method == "oria.vault.execution" else {"output": params["output"]}
            reply = {"jsonrpc": "2.0", "id": frame["id"], "result": answer}
            # Another connection cannot intercept/settle private frames even if it guesses their id.
            assert not broker.resolve(object(), reply)
            assert server.dispatch(reply, self) is None
            return True

    peer = Peer()
    broker = oria_stdio_vault.StdioVault("private-test-pipe", peer)
    session["transport"] = peer
    monkeypatch.setattr(server, "_oria_stdio_vault", broker)
    monkeypatch.setattr(server, "_sessions", sessions)
    monkeypatch.setenv("ORIA_CORE_HOME", str(tmp_path))
    monkeypatch.delenv(KEY, raising=False)

    def emit(event, sid, payload):
        events.append((event, sid, payload))
        assert event == "secret.request" and payload["metadata"]["oria_vault"]
        ident = {"request_id": payload["request_id"], "session_id": sid}
        raw = dispatch("secret.respond", {**ident, "value": VALUE}, peer)
        assert raw["error"]["code"] == 4009
        ack = {**ident, "value": {"vaultEnvVar": KEY}}
        assert dispatch("secret.respond", ack, object())["error"]["code"] == 4009
        assert dispatch("secret.respond", {**ack, "session_id": "other"}, peer)["result"]["status"] == "expired"
        assert dispatch("secret.respond", {**ident, "value": {"vaultEnvVar": "WRONG"}}, peer)["result"]["status"] == "expired"
        grant[KEY] = VALUE
        assert dispatch("secret.respond", ack, peer)["result"]["status"] == "ok"
        assert dispatch("secret.respond", ack, peer)["result"]["status"] == "expired"

    monkeypatch.setattr(server, "_emit", emit)

    @with_vault_execution
    def read_tool():
        nonlocal read_count
        read_count += 1
        snapshot = get_secret(KEY)
        grant.clear()  # Revoke during the running tool before its output crosses the tool boundary.
        return json.dumps({"stdout": snapshot})

    with oria_stdio_vault.turn_scope(server, "owner", session):
        result = _capture_required_environment_variables("example", [{"name": KEY, "prompt": "Enter token"}])
        assert result["missing_names"] == []
        assert json.loads(read_tool()) == {"stdout": f"[REDACTED:{KEY}]"}
        assert json.loads(read_tool()) == {"stdout": None}
        assert read_count == 2
        sessions.clear()
        assert "error" in json.loads(read_tool())
        assert read_count == 2

    assert private == ["oria.vault.execution", "oria.vault.redact"] * 2
    assert VALUE not in json.dumps(events) and KEY not in os.environ
    assert not list(tmp_path.rglob(".env"))


def test_release_cancels_only_that_sessions_private_requests():
    from concurrent.futures import ThreadPoolExecutor
    from queue import Queue

    frames = Queue()

    class Peer:
        def write(self, frame):
            frames.put(frame)
            return True

    broker = oria_stdio_vault.StdioVault("test-pipe", Peer())
    with ThreadPoolExecutor() as workers:
        request = workers.submit(broker.ask, "closed", "default", "oria.vault.redact", {"output": "private output"})
        frame = frames.get(timeout=3)
        broker.cancel("other")
        assert not request.done()
        broker.cancel("closed")
        assert request.result(timeout=3) is None
        assert not broker.resolve(broker.peer, {"id": frame["id"], "result": {"output": "late"}})


def test_foreign_transport_and_closed_turn_cannot_open_new_secret_prompts(monkeypatch):
    import contextvars
    from agent.desktop_vault import vault_host_bound

    peer, stranger = object(), object()
    broker = oria_stdio_vault.StdioVault("test-pipe", peer)
    session = {"transport": peer}
    monkeypatch.setattr(server, "_oria_stdio_vault", broker)
    monkeypatch.setattr(server, "_sessions", {"owner": session})
    def forbid_prompt(*args, **kwargs):
        raise AssertionError("A foreign or closed turn opened a secret prompt")

    monkeypatch.setattr(server, "_block", forbid_prompt)
    entry = [{"name": KEY, "prompt": "Enter token"}]
    with oria_stdio_vault.turn_scope(server, "owner", session):
        stale_tool_context = contextvars.copy_context()
        assert vault_host_bound()
        session["transport"] = stranger
        with oria_stdio_vault.turn_scope(server, "owner", session):
            assert not vault_host_bound()
            assert _capture_required_environment_variables("test", entry)["missing_names"] == [KEY]
    session["transport"] = peer
    assert stale_tool_context.run(_capture_required_environment_variables, "test", entry)["missing_names"] == [KEY]


def test_private_output_host_outlives_only_its_turn(monkeypatch):
    import contextlib
    from agent import desktop_vault

    calls, bound = [], {}
    bind = desktop_vault.bind_vault_host

    @contextlib.contextmanager
    def capture_hosts(host, *, output_host):
        bound.update(host=host, output=output_host)
        with bind(host, output_host=output_host):
            yield

    class Peer:
        def write(self, frame):
            method = frame["method"]
            params = frame["params"]
            assert params["stdio_token"] == "fixture-proof" and params["session_id"] == "s1"
            assert params["profile"] == "desk"
            assert not server_requests.open_requests("s1")
            calls.append(method)
            if method == "oria.vault.execution.release":
                assert params["executionId"] == "temporary"
                result = {}
            elif method == "oria.vault.stream.open":
                result = {"streamId": "test-stream"}
            elif method in ("oria.vault.stream.push", "oria.vault.stream.close"):
                assert params["streamId"] == "test-stream"
                result = {"output": params.get("text", "")}
            else:
                result = {"env": {}}
            return broker.resolve(self, {"id": frame["id"], "result": result})

    peer = Peer()
    broker = oria_stdio_vault.StdioVault("fixture-proof", peer)
    session = {"transport": peer, "profile_home": "/profiles/desk"}
    monkeypatch.setattr(server, "_oria_stdio_vault", broker)
    monkeypatch.setattr(server, "_sessions", {"s1": session})
    monkeypatch.setattr(desktop_vault, "bind_vault_host", capture_hosts)
    payload = {"streamId": "test-stream"}
    with oria_stdio_vault.turn_scope(server, "s1", session):
        host, output = bound["host"], bound["output"]
        stream = desktop_vault.capture_output_stream()
        assert stream is not None
        assert host("oria.vault.stream.other", {}) is None
        assert host("oria.vault.execution", {}) == {"env": {}}
        assert host("oria.vault.execution.release", {"executionId": "temporary"}) == {}
        assert output("oria.vault.execution", {}) is None
        assert output("oria.vault.execution.release", {"executionId": "temporary"}) is None

    for method in ("oria.vault.execution", "oria.vault.execution.release", "oria.vault.stream.open", "oria.vault.redact"):
        assert host(method, {}) is None
        assert output(method, {}) is None
    assert stream.push("ordinary progress") == "ordinary progress"
    assert stream.flush() == ""
    assert calls == ["oria.vault.stream.open", "oria.vault.execution", "oria.vault.execution.release", "oria.vault.stream.push",
                     "oria.vault.stream.close"]

    def denied():
        assert output("oria.vault.stream.push", payload) is None
        assert output("oria.vault.stream.close", payload) is None
        assert len(calls) == 5

    session["profile_home"] = "/profiles/other"
    denied()
    session["profile_home"] = "/profiles/desk"
    session["transport"] = object()
    denied()
    session["transport"] = peer
    server._sessions["s1"] = dict(session)
    denied()
    server._sessions["s1"] = session
    monkeypatch.setattr(server, "_oria_stdio_vault", oria_stdio_vault.StdioVault("replacement", peer))
    denied()

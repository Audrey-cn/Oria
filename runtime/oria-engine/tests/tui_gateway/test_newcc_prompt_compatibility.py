"""The desktop's event prompt protocol coexists with upstream server requests."""
from tui_gateway import server


def test_desktop_secret_event_resolves_through_legacy_rpc(monkeypatch):
    sid = "newcc-secret-compat"
    monkeypatch.setitem(server._sessions, sid, {"source": "desktop", "workspace_kind": "projectless"})
    emitted = []

    def emit(event, owner, payload=None):
        emitted.append((event, owner))
        reply = server._methods["secret.respond"]("reply", {
            "request_id": payload["request_id"], "value": "fixture-value",
        })
        assert reply["result"]["status"] == "ok"

    monkeypatch.setattr(server, "_emit", emit)
    assert server._ask("secret", sid, {"env_var": "FIXTURE_KEY", "prompt": "Enter key"}, timeout=0) == "fixture-value"
    assert emitted == [("secret.request", sid)]
    assert not server._pending


def test_desktop_clarify_batch_keeps_locked_answers(monkeypatch):
    sid = "newcc-clarify-compat"
    monkeypatch.setitem(server._sessions, sid, {"source": "desktop", "_newcc_legacy_prompt_events": True})

    def emit(event, owner, payload=None):
        assert event == "clarify.request" and owner == sid
        reply = server._methods["clarify.respond"]("reply", {
            "request_id": payload["request_id"], "question_id": "q1", "answer": "yes",
        })
        assert reply["result"] == {"status": "ok", "remaining": []}

    monkeypatch.setattr(server, "_emit", emit)
    answer = server._clarify_block(sid, [{"qid": "q1", "question": "Proceed?", "choices": ["yes", "no"], "multi_select": False}])
    assert answer == {"answers": {"q1": "yes"}, "outcome": "submitted"}


def test_modern_client_uses_upstream_server_request(monkeypatch):
    sid = "modern-request-compat"
    monkeypatch.setitem(server._sessions, sid, {"source": "tui"})
    monkeypatch.setattr(server, "_newcc_upstream_ask", lambda *args, **kwargs: "modern-value")
    assert server._ask("secret", sid, {}) == "modern-value"

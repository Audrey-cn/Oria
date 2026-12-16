"""Compatibility bridge for NewCC desktop event/request RPCs.

Modern Hermes clients retain the upstream peer-to-peer server request path.
"""
from __future__ import annotations
import json
import threading
import uuid
_pending = {}
_pending_prompt_payloads = {}
_answers = {}
_batch_clarify = {}
_prompt_lock = threading.Lock()
# These are runtime emission tables, also used by the wire completeness audit.
PROMPT_REQUEST_EVENTS = {
    "clarify": "clarify.request", "sudo": "sudo.request", "secret": "secret.request",
    "terminal.read": "terminal.read.request", "preview.read": "preview.read.request",
    "window.read": "window.read.request", "preview.act": "preview.act.request",
}
PROMPT_EXPIRE_EVENTS = {
    "clarify.request": "clarify.expire", "sudo.request": "sudo.expire",
    "secret.request": "secret.expire", "terminal.read.request": "terminal.read.expire",
    "preview.read.request": "preview.read.expire", "window.read.request": "window.read.expire",
    "preview.act.request": "preview.act.expire",
}


def _pending_clarify_request_payload(sid: str) -> dict | None:
    """Read the clarify prompt still blocking a session, if there is one.

    Clarify prompts share `_block()`'s pending registry, so a reconnecting
    client whose transport was detached when `clarify.request` was emitted
    would otherwise never see the question — the agent thread stays parked on
    the Event until timeout. Same replay contract as `pending_approval`: a
    read-only snapshot, the registry stays authoritative and `clarify.respond`
    with the embedded request_id resolves it.
    """
    with _prompt_lock:
        for rid, (owner_sid, _ev) in _pending.items():
            if owner_sid != sid:
                continue
            event, prompt_payload = _pending_prompt_payloads.get(rid, ("", {}))
            if event == "clarify.request":
                snapshot = dict(prompt_payload)
                # Batch clarify: replay the answers locked so far, so a
                # reconnecting client restores its per-question ✓ state
                # instead of presenting every question as unanswered.
                batch = _batch_clarify.get(rid)
                if batch is not None and batch["answers"]:
                    snapshot["answers"] = dict(batch["answers"])
                return snapshot
    session = _sessions.get(sid) or {}
    with _history_lock(session):
        for item in session.get("_compute_host_legacy_requests", {}).values():
            if item["event"] == "clarify.request":
                return dict(item["payload"])
    return None


def _pending_approval_request_payload(session_key: str) -> dict | None:
    """Read the oldest unresolved approval in a session, if there is one."""
    try:
        from tools.approval import get_pending_gateway_approval

        approval = get_pending_gateway_approval(session_key)
    except Exception:
        logger.debug("failed to read pending approval for %s", session_key, exc_info=True)
        return None
    if approval:
        return _approval_request_payload(approval)
    for session in list(_sessions.values()):
        if session.get("session_key") == session_key:
            with _history_lock(session):
                for item in session.get("_compute_host_legacy_requests", {}).values():
                    if item["event"] == "approval.request":
                        return dict(item["payload"])
    return None


def _block(
    event: str,
    sid: str,
    payload: dict,
    timeout: float | None = 300,
    batch_qids: list[str] | None = None,
) -> str:
    rid = uuid.uuid4().hex if event == "preview.act.request" else uuid.uuid4().hex[:8]
    ev = threading.Event()
    with _prompt_lock:
        _pending[rid] = (sid, ev)
        payload["request_id"] = rid
        _pending_prompt_payloads[rid] = (event, dict(payload))
        if batch_qids:
            # Multi-question clarify: per-question answers accumulate here
            # (update-in-place until every qid is locked). Locked answers
            # survive a timeout — see the batch read-out below.
            _batch_clarify[rid] = {"qids": list(batch_qids), "answers": {}}
    answered = False
    answer = ""
    answer_present = False
    batch_answers: dict | None = None
    try:
        delivered = _emit(event, sid, payload)
        # Natural Event semantics: None → wait forever (clarify configured with
        # clarify_timeout <= 0, released only by a real answer or
        # session.interrupt), 0 → return immediately, > 0 → bounded wait.
        if delivered is not False or event != "preview.act.request":
            answered = ev.wait(timeout)
    finally:
        with _prompt_lock:
            _pending.pop(rid, None)
            _pending_prompt_payloads.pop(rid, None)
            answer_present = rid in _answers
            answer = _answers.pop(rid, "")
            batch_state = _batch_clarify.pop(rid, None)
            if batch_state is not None:
                batch_answers = dict(batch_state["answers"])

    if batch_qids is not None:
        # Cancel-all (respond with no question_id) resolves via _answers with
        # an empty string — that stays a plain cancel, not a partial result.
        if answer_present:
            return answer
        result: dict[str, object] = {"answers": batch_answers or {}}
        if not answered:
            # Deadline hit: keep whatever was locked, tell the tool the rest
            # are absences (not skips), and still fire the expire
            # notification so live cards tear down.
            result["timed_out"] = True
            _emit(
                PROMPT_EXPIRE_EVENTS.get(event, f"{event.removesuffix('.request')}.expire"),
                sid,
                {"request_id": rid},
            )
        return json.dumps(result, ensure_ascii=False)

    # Emit an `.expire` notification on timeout for every blocking request type
    # whose `*.respond` handler tolerates a late reply (allow_expired=True).
    # All four blocking bridges — secret, sudo, clarify, terminal.read — share
    # the same lifecycle: the tool gives up on timeout and returns empty, but a
    # slow renderer (or a reconnect that dropped tool.complete) can still answer
    # afterward. Without this the late `*.respond` would hit the generic 4009
    # "no pending request" error and clients would surface a raw JSON-RPC string.
    if event == "preview.act.request" and not answer:
        # Stop releases the waiter with an empty answer. Withdraw the native
        # approval in that case as well as on timeout or a dropped connection.
        _emit(PROMPT_EXPIRE_EVENTS[event], sid, {"request_id": rid})
    elif not answered and not answer_present and event in {
        "secret.request",
        "sudo.request",
        "clarify.request",
        "terminal.read.request",
        "preview.read.request",
        "window.read.request",
        "mcp.setup.request",
        "tour.request",
    }:
        _emit(
            PROMPT_EXPIRE_EVENTS.get(event, f"{event.removesuffix('.request')}.expire"),
            sid,
            {"request_id": rid},
        )
    return answer


def _respond(rid, params, key, *, allow_expired=False, prompt_event=None):
    if prompt_event == "secret.request" and _oria_stdio_vault:
        # The legacy RPC already carries a JSON value. Only a skip or a matching
        # vault acknowledgement may settle on the authenticated desktop pipe.
        supplied = params.get(key)
        if (current_transport() is not _oria_stdio_vault.peer or not params.get("session_id")
                or (supplied not in ("", None) and not isinstance(supplied, dict))):
            return _err(rid, 4009, "vault acknowledgement required")
        if isinstance(supplied, dict):
            # A grant can settle only the local wait bound to this pipe, never a mirrored prompt.
            with _prompt_lock:
                entry = _pending.get(params.get("request_id"))
                event, payload = _pending_prompt_payloads.get(params.get("request_id"), ("", {}))
                if (not entry or entry[0] != params["session_id"] or entry[1].is_set()
                        or (_sessions.get(entry[0]) or {}).get("transport") is not _oria_stdio_vault.peer
                        or event != "secret.request" or (payload.get("metadata") or {}).get("oria_vault") is not True
                        or supplied != {"vaultEnvVar": payload.get("env_var")}):
                    return _ok(rid, {"status": "expired"})
                _answers[params["request_id"]] = supplied
                entry[1].set()
            return _ok(rid, {"status": "ok"})
    relayed = _relay_compute_host_legacy_response(rid, params, key, prompt_event=prompt_event)
    if relayed is not None:
        return relayed
    r = params.get("request_id", "")
    question_id = str(params.get("question_id") or "")
    with _prompt_lock:
        entry = _pending.get(r)
        if not entry:
            if allow_expired and r:
                return _ok(rid, {"status": "expired"})
            return _err(rid, 4009, f"no pending {key} request")
        owner_sid, ev = entry
        if prompt_event == "preview.act.request" and ev.is_set():
            return _ok(rid, {"status": "expired"})
        if _oria_stdio_vault and prompt_event == "secret.request" and ev.is_set():
            return _ok(rid, {"status": "expired"})
        if prompt_event and _pending_prompt_payloads.get(r, ("", {}))[0] != prompt_event:
            return _ok(rid, {"status": "expired"})
        if params.get("session_id") and params["session_id"] != owner_sid:
            return _ok(rid, {"status": "expired"})
        batch = _batch_clarify.get(r)
        if batch is not None and question_id:
            # Per-question lock (multi-question clarify). Update-in-place is
            # deliberate: a locked answer stays editable until the batch
            # completes, and completion is exactly "every qid locked" — the
            # final lock is the Confirm-and-continue click.
            if question_id not in batch["qids"]:
                return _err(rid, 4002, f"unknown question_id {question_id!r}")
            batch["answers"][question_id] = params.get(key, "")
            remaining = [
                qid for qid in batch["qids"] if qid not in batch["answers"]
            ]
            if not remaining:
                ev.set()
            return _ok(rid, {"status": "ok", "remaining": remaining})
        _answers[r] = params.get(key, "")
        ev.set()
    return _ok(rid, {"status": "ok"})


def _uses_newcc_prompt_events(sid):
    session = _sessions.get(sid) or {}
    return bool(_managed_worktree_secret or session.get("_newcc_legacy_prompt_events") or session.get("workspace_kind") is not None)


def _preview_action_request(sid, payload):
    """Oria's legacy desktop waits for explicit approval, never the automatic probe ladder."""
    from gateway.session_context import get_session_env
    from tools.desktop_ui import is_oria_desktop_host
    if not is_oria_desktop_host():
        return _newcc_upstream_preview_action_request(sid, payload)
    from tools.preview_tool import ASSISTED_TIMEOUT_S, valid_assisted_action
    session = _sessions.get(sid)
    if (not session or not session.get("_oria_interactive_preview") or not session.get("running")
            or session.get("_closing") or session.get("_turn_cancel_requested")
            or _session_source(session) != "desktop" or get_session_env("ORIA_CORE_UI_SESSION_ID") != sid
            or not valid_assisted_action(payload)
            or (session.get("transport") is not _stdio_transport and not session.get("_compute_host_child_turn"))):
        return ""
    return _block("preview.act.request", sid, dict(payload), timeout=ASSISTED_TIMEOUT_S)


def _ask(method, sid, params, timeout=300):
    if _uses_newcc_prompt_events(sid):
        return _block(PROMPT_REQUEST_EVENTS.get(method, method + ".request"), sid, dict(params), timeout=timeout)
    return _newcc_upstream_ask(method, sid, params, timeout=timeout)


def _clarify_block(sid, questions):
    if not _uses_newcc_prompt_events(sid):
        return _newcc_upstream_clarify_block(sid, questions)
    wire = [{"qid": entry["qid"], "question": entry["question"], "choices": entry["choices"],
             "multi_select": bool(entry["multi_select"])} for entry in questions]
    raw = _block("clarify.request", sid, {"questions": wire}, timeout=_clarify_timeout_seconds(),
                 batch_qids=[entry["qid"] for entry in questions])
    try:
        result = json.loads(raw)
    except (TypeError, ValueError):
        result = None
    if isinstance(result, dict) and isinstance(result.get("answers"), dict):
        return {"answers": result["answers"], "outcome": "timed_out" if result.get("timed_out") else "submitted"}
    if len(questions) == 1 and raw:
        return {"answers": {questions[0]["qid"]: raw}, "outcome": "submitted"}
    return {"answers": {}, "outcome": "cancelled"}


def _clear_pending(sid=None):
    if _oria_stdio_vault:
        _oria_stdio_vault.cancel(sid)
    _cancel_compute_host_legacy_requests(sid)
    _newcc_upstream_clear_pending(sid)
    with _prompt_lock:
        for request_id, (owner_sid, waiter) in list(_pending.items()):
            if sid is None or sid == owner_sid:
                _answers[request_id] = ""
                waiter.set()


def _live_session_payload(sid, session, **kwargs):
    payload = _newcc_upstream_live_session_payload(sid, session, **kwargs)
    if not _uses_newcc_prompt_events(sid):
        return payload
    if approval := _pending_approval_request_payload(str(session.get("session_key") or "")):
        payload["pending_approval"] = approval
    if clarify := _pending_clarify_request_payload(sid):
        payload["pending_clarify"] = clarify
    return payload

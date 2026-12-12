"""#119001: an API error that ends the turn AFTER partial output was delivered must
retain that output instead of ending the turn error-only, and must not persist the
dangling continuation trail.

Repro: attempt 1 streams text then dies mid-stream (partial-stub path appends a
``_length_continuation_fragment`` + nudge to ``messages``); the continuation
attempt then fails before the stream starts. ``build_api_request`` resets
``_current_streamed_assistant_text`` per attempt. The typed per-turn parts still
identify network cuts even when compaction loses the original user index.
Both terminal builders are driven through
``settle_unrecovered_error`` so the ``current_turn_user_idx`` threading is real.
"""
from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import httpx
import pytest

from agent.error_classifier import classify_api_error
from agent.turn_api_error import _settle_network_continuation, settle_unrecovered_error
from tests.agent.test_partial_stream_finish_reason import _make_stream_chunk, loop_agent


class _Agent:
    log_prefix = ""
    verbose = False
    verbose_logging = False
    provider = "openrouter"
    model = "m"
    base_url = "https://openrouter.ai/api/v1"
    _current_streamed_assistant_text = ""
    _fallback_index = 0

    @staticmethod
    def _strip_think_blocks(text):
        return text

    def _summarize_api_error(self, error):
        return str(error)

    def _has_pending_fallback(self):
        return False

    def _try_activate_fallback(self, **_kw):
        return False

    def _try_recover_primary_transport(self, *_a, **_kw):
        return False

    def __getattr__(self, name):
        return lambda *args, **kwargs: None


class _Http(Exception):
    def __init__(self, status_code, message):
        super().__init__(message)
        self.status_code = status_code


PARTIAL = "Here is the first half of the report, already shown to the user."


def _messages_with_fragment():
    return [
        {"role": "user", "content": "earlier turn"},
        {"role": "assistant", "content": "stale", "_length_continuation_fragment": True},
        {"role": "user", "content": "write a long report"},
        {"role": "assistant", "content": PARTIAL, "_length_continuation_fragment": True},
        {"role": "user", "content": "continue where you left off", "_length_continuation_nudge": True},
    ]


@pytest.mark.parametrize("status, message", [
    (429, "HTTP 429: RequestBurstTooFast — slow down traffic growth"),  # max_retries_exhausted_result
    (401, "HTTP 401: invalid api key"),  # nonretryable_client_error_result
])
def test_terminal_error_keeps_partial_and_collapses_this_turns_trail(status, message):
    messages = _messages_with_fragment()
    error = _Http(status, message)
    classified = classify_api_error(error, provider="openrouter", model="m")
    retry = SimpleNamespace(provider_stale_refresh_attempted=False, primary_recovery_attempted=True)
    with patch("agent.conversation_loop._credential_refresh_profile", lambda a: None), \
            patch("agent.turn_recovery_autorecover.auto_recover_after_exhaustion", lambda *a, **k: None):
        verdict = settle_unrecovered_error(
            _Agent(), api_error=error, classified=classified, _retry=retry, status_code=status,
            error_msg=message.lower(), is_context_length_error=False, is_rate_limited=status == 429,
            _is_zai_coding_overload=False, _provider="openrouter", _base="https://openrouter.ai/api/v1",
            _model="m", messages=messages, api_messages=[], api_kwargs=None, active_system_prompt="",
            conversation_history=None, approx_tokens=10, retry_count=3, max_retries=3,
            compression_attempts=0, api_call_count=3, current_turn_user_idx=2,
        )
    assert verdict.action == "return"
    result = verdict.result
    assert result.get("partial") is True and result["failed"] is True
    assert result["final_response"] == PARTIAL  # transport diagnostics belong to the error surface
    # Gateway retention contract: final must differ from the error string.
    assert result["final_response"].strip() != str(result["error"]).strip()
    # No dangling synthetic nudge: this turn persists as user -> one assistant row;
    # the earlier turn (before current_turn_user_idx) is left untouched.
    assert [m["role"] for m in messages] == ["user", "assistant", "user", "assistant"]
    assert messages[1]["content"] == "stale"
    assert (messages[3]["content"], messages[3]["finish_reason"]) == (PARTIAL, "error")


def test_only_visible_current_turn_parts_can_settle_without_a_user_anchor():
    # The earlier fragment belongs to a different turn. Compaction may leave
    # the live nudge in place, or strip the whole live trail.
    agent = _Agent()
    messages = _messages_with_fragment()
    earlier = messages[:3]
    parts = [(PARTIAL, True), (PARTIAL + " More.", True)]
    agent._hold_stream = True
    assert not _settle_network_continuation(agent, messages, -1, parts)
    agent._hold_stream = False
    assert not _settle_network_continuation(agent, messages, -1, [])
    assert not _settle_network_continuation(agent, messages, -1, [(" ", True)])
    assert messages == _messages_with_fragment()
    for trail in [messages, earlier.copy()]:
        assert _settle_network_continuation(agent, trail, -1, parts) == PARTIAL + " More."
        assert trail[:-1] == earlier and trail[-1]["finish_reason"] == "error"


@pytest.mark.parametrize("cut", ["network", "length", "before_delivery"])
def test_recovery_wait_only_skipped_after_this_turn_delivered_a_network_fragment(loop_agent, monkeypatch, cut):
    """A new API attempt resets the live accumulator, but never refunds pre-delivery waits."""
    def interrupted():
        yield _make_stream_chunk(content=PARTIAL)
        if cut == "length":
            yield _make_stream_chunk(finish_reason="length")
        else:
            raise httpx.RemoteProtocolError("transport interrupted")

    def unavailable():
        raise httpx.RemoteProtocolError("peer closed connection without sending complete message body")
        yield

    def recovered():
        yield _make_stream_chunk(content="Recovered.")
        yield _make_stream_chunk(finish_reason="stop")

    monkeypatch.setenv("ORIA_CORE_STREAM_RETRIES", "0")
    loop_agent._api_max_retries = 2
    loop_agent._auto_recovery_cycles = 5
    client = MagicMock()
    create = client.chat.completions.create
    first = [] if cut == "before_delivery" else [interrupted()]
    create.side_effect = [*first, unavailable(), unavailable(), recovered()]
    seen = []
    with (
        patch.object(loop_agent, "_create_request_openai_client", return_value=client),
        patch.object(loop_agent, "_close_request_openai_client"),
        patch.object(loop_agent, "_try_recover_primary_transport", return_value=False),
        patch.object(loop_agent, "_try_activate_fallback", return_value=False) as fallback,
        patch.object(loop_agent, "_persist_session"),
        patch.object(loop_agent, "_save_trajectory"),
        patch.object(loop_agent, "_cleanup_task_resources"),
        patch("agent.turn_recovery.interruptible_backoff_sleep", return_value=None) as ladder,
        patch("agent.turn_api_error.interruptible_backoff_sleep", return_value=None) as ordinary,
    ):
        result = loop_agent.run_conversation(
            "write this report", conversation_history=_messages_with_fragment()[:2], stream_callback=seen.append,
        )
    ordinary.assert_called_once()
    assert fallback.called
    if cut == "network":
        ladder.assert_not_called()
        assert create.call_count == 3
        assert result["partial"] and result["failed"] and not result["completed"]
        assert result["final_response"] == PARTIAL == "".join(piece for piece in seen if piece)
        assert [(row["role"], row["content"]) for row in result["messages"]] == [
            ("user", "earlier turn"), ("assistant", "stale"), ("user", "write this report"), ("assistant", PARTIAL),
        ]
    else:
        ladder.assert_called_once()
        assert result["completed"] and result["final_response"].endswith("Recovered.")

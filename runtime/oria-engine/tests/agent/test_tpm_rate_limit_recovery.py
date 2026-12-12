"""A provider's minute-long token bucket must outlive the usual short 429 retries."""
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import pytest

from agent.error_classifier import FailoverReason, classify_api_error
from agent.turn_recovery import interruptible_backoff_sleep
from gateway.session_settlement_recovery import completion_payload
from tests.agent.test_partial_stream_finish_reason import _make_stream_chunk, loop_agent


def _error(
    code="ModelAccountTpmRateLimitExceeded", message="TPM (Tokens Per Minute) limit of the model exceeded",
    headers=None,
):
    err = Exception("Error code: 429")
    err.status_code = 429
    err.body = {"error": {"code": code, "message": message}}
    err.response = SimpleNamespace(headers=headers or {})
    return err


@pytest.mark.parametrize("code, message, reason, tpm", [
    ("ModelAccountTpmRateLimitExceeded", "请稍后重试", FailoverReason.rate_limit, True),
    ("rate_limit_exceeded", "Rate limit reached on tokens per minute", FailoverReason.rate_limit, True),
    ("rate_limit_exceeded", "Requests per minute exceeded", FailoverReason.rate_limit, False),
    ("insufficient_quota", "No quota, including TPM", FailoverReason.billing, False),
    ("terminal_quota_exhausted", "No tokens per minute left", FailoverReason.billing, False),
])
def test_only_transient_token_buckets_get_the_long_wait(code, message, reason, tpm):
    verdict = classify_api_error(_error(code, message))
    assert verdict.reason == reason
    assert (verdict.error_context.get("rate_limit_unit") == "tokens_per_minute") is tpm
    assert verdict.retryable is (reason == FailoverReason.rate_limit)


@pytest.mark.real_retry_backoff
@pytest.mark.parametrize("outcome", ["recover", "exhaust", "cancel", "header", "body"])
def test_followup_waits_inside_existing_retry_budget(loop_agent, monkeypatch, outcome):
    def recovered():
        yield _make_stream_chunk(content="Recovered.")
        yield _make_stream_chunk(finish_reason="stop")

    monkeypatch.setenv("ORIA_CORE_STREAM_RETRIES", "0")
    loop_agent._api_max_retries = 3
    loop_agent._auto_recovery_cycles = 5
    client = MagicMock()
    create = client.chat.completions.create
    first = _error()
    if outcome == "header":
        first.response.headers["Retry-After"] = "12"
        first.body["error"]["retry_after"] = 25
    if outcome == "body":
        first.body["retry_after"] = 15
    create.side_effect = [first, _error(), _error()] if outcome == "exhaust" else [first, recovered()]

    def wait(agent, *args, **kwargs):
        if outcome == "cancel":
            agent._interrupt_requested = True
            return interruptible_backoff_sleep(agent, *args, **kwargs)

    with (
        patch.object(loop_agent, "_create_request_openai_client", return_value=client),
        patch.object(loop_agent, "_close_request_openai_client"),
        patch.object(loop_agent, "_try_activate_fallback", return_value=False),
        patch.object(loop_agent, "_persist_session"),
        patch.object(loop_agent, "_save_trajectory"),
        patch.object(loop_agent, "_cleanup_task_resources"),
        patch.object(loop_agent, "_emit_diagnostic_wait") as notice,
        patch("agent.turn_recovery.interruptible_backoff_sleep", return_value=None) as ladder,
        patch("agent.turn_api_error.interruptible_backoff_sleep", side_effect=wait) as sleep,
    ):
        result = loop_agent.run_conversation(
            "Follow up", conversation_history=[
                {"role": "user", "content": "Earlier"}, {"role": "assistant", "content": "Done."},
            ], stream_callback=lambda _: None,
        )
    ladder.assert_not_called()
    assert create.call_count == {"exhaust": 3, "cancel": 1}.get(outcome, 2)
    waits = [call.args[1] for call in sleep.call_args_list]
    assert len(waits) == (2 if outcome == "exhaust" else 1)
    if outcome in ("header", "body"):
        assert waits == [12 if outcome == "header" else 15]
    else:
        assert all(60 <= wait <= 63 for wait in waits), waits
    assert "tokens per minute" in notice.call_args.args[0].lower()
    assert [m["content"] for m in result["messages"] if m["role"] == "user"] == ["Earlier", "Follow up"]
    if outcome == "cancel":
        assert result["interrupted"] and not result["completed"]
    elif outcome == "exhaust":
        assert result["failed"] and result["failure_reason"] == "rate_limit" and result["failure_retryable"]
        payload = completion_payload(
            {"admission_id": "a", "request_id": "r"}, {"outcome": "failed"}, "", {"result": result},
        )
        surface = payload["error_surface"]
        assert surface["code"] == "rate_limit" and surface["retryable"] and surface["layer"] == "provider"
        assert "resets_at" not in surface
    else:
        assert result["completed"] and result["final_response"] == "Recovered."

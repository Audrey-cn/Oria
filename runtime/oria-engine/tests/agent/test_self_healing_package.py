"""Phase 1 Track 1A regression tests: image shrink, error classification/attribution, and
reset-window extraction self-healing paths."""

from __future__ import annotations

import asyncio
import base64
import time
from types import SimpleNamespace

import pytest

from agent.error_classifier import (
    FailoverReason,
    _is_byte_size_limit_message,
    classify_api_error,
    is_workspace_reasoning_rejection,
    names_quota_exhaustion,
)
from agent import provider_error_resets
from agent.error_surface import _agent_signed_in, _with_limit_details, build_error_surface_from_result
from agent import turn_recovery_codex
from agent.primary_auth_fallback import (
    PrimaryAuthFailure, lead_failed_turn_with_primary_auth, primary_auth_failure_from_exc,
    route_snapshot,
)
from agent import fallback_notice
from agent import route_verdicts


class MockAPIError(Exception):
    def __init__(self, message, status_code=None, body=None, headers=None):
        super().__init__(message)
        self.status_code = status_code
        self.body = body or {}
        self.response = SimpleNamespace(headers=headers or {})


# ── Deliverable 1: Oversized image auto-shrink ────────────────────────────

def _big_data_url() -> str:
    payload = base64.b64encode(b"x" * (4 * 1024 * 1024 + 64)).decode()
    return f"data:image/jpeg;base64,{payload}"


def _small_data_url() -> str:
    return "data:image/jpeg;base64," + base64.b64encode(b"tiny").decode()


def test_shrink_data_url_accepts_byte_reduction():
    from agent.conversation_compression_image_shrink import _shrink_data_url

    big = _big_data_url()
    resized, unshrinkable = _shrink_data_url(
        big, max_dimension=8000,
        resize_fn=lambda path, **kwargs: _small_data_url(),
    )
    assert resized is not None and len(resized) < len(big)
    assert unshrinkable is False


def test_try_shrink_image_parts_replaces_openai_image_url(monkeypatch):
    import tools.vision_tools
    from agent.conversation_compression_image_shrink import try_shrink_image_parts_in_messages

    monkeypatch.setattr(tools.vision_tools, "_resize_image_for_vision",
                        lambda path, **kwargs: _small_data_url())
    msgs = [{"role": "user", "content": [
        {"type": "image_url", "image_url": {"url": _big_data_url()}},
    ]}]
    assert try_shrink_image_parts_in_messages(msgs) is True
    assert msgs[0]["content"][0]["image_url"]["url"] == _small_data_url()


def test_conversation_compression_reexports_image_shrink():
    from agent import conversation_compression

    assert conversation_compression.try_shrink_image_parts_in_messages is not None
    assert conversation_compression._IMAGE_SHRINK_TARGET_BYTES == 4 * 1024 * 1024


# ── Deliverable 2: classifier additions ───────────────────────────────────

def test_prompt_injection_guardrail_is_non_retryable():
    err = MockAPIError("Request blocked: prompt injection patterns detected", status_code=403)
    classified = classify_api_error(err, provider="openrouter", model="m")
    assert classified.reason is FailoverReason.guardrail_blocked
    assert classified.retryable is False


def test_region_blocked_by_code_and_wording():
    err = MockAPIError("unsupported_country_region_territory", status_code=403,
                       body={"error": {"code": "unsupported_country_region_territory"}})
    assert classify_api_error(err, provider="openai", model="m").reason is FailoverReason.region_blocked
    err2 = MockAPIError("This model is not available in your country", status_code=403)
    assert classify_api_error(err2, provider="openai", model="m").reason is FailoverReason.region_blocked


def test_workspace_reasoning_rejection_does_not_fallback():
    msg = "reasoning_effort_not_allowed: reasoning level isn't available for the selected model in your workspace"
    assert is_workspace_reasoning_rejection(msg) is True
    classified = classify_api_error(MockAPIError(msg, status_code=400), provider="openai", model="m")
    assert classified.reason is FailoverReason.reasoning_configuration
    assert classified.retryable is False and classified.should_fallback is False


def test_gemini_prompt_block_is_content_policy():
    class GeminiAPIError(Exception):
        code = "gemini_prompt_blocked"

    err = MockAPIError("blocked")
    err.__cause__ = GeminiAPIError("prompt feedback block")
    assert classify_api_error(err, provider="gemini", model="m").reason is FailoverReason.content_policy_blocked


@pytest.mark.parametrize("text", [
    "Request size exceeds the limit of 33554432",
    "request body too large, must be less than 20MB",
    "decoded body exceeds 50331648 bytes",
    "Content-Length exceeds the request body limit for 12 bytes",
])
def test_byte_size_limit_detection(text):
    assert _is_byte_size_limit_message(text) is True


@pytest.mark.parametrize("text", [
    "Request body too large for gpt-4.1 model. Max size: 8000 tokens.",
    "tools[0].description content length exceeds maximum allowed",
    "response body exceeded the configured size",
])
def test_byte_size_limit_rejects_token_and_field_caps(text):
    assert _is_byte_size_limit_message(text) is False


def test_names_quota_exhaustion_distinguishes_throttle():
    assert names_quota_exhaustion("You have exceeded your current quota") is True
    assert names_quota_exhaustion("Rate limit exceeded") is False
    assert names_quota_exhaustion("service is overloaded") is False


# ── Deliverable 2: error surface helpers ──────────────────────────────────

def test_with_limit_details_stamps_reset_and_plan():
    surface = _with_limit_details(
        {"layer": "provider", "code": "rate_limit"},
        {"failure_resets_at": 1730000000, "free_plan_limit": {"org_id": "o1", "billing_url": "u"}},
    )
    assert surface["resets_at"] == 1730000000.0
    assert surface["code"] == "free_plan_limit"


def test_agent_signed_in_detects_anthropic_oauth_verdict():
    agent = SimpleNamespace(provider="anthropic", _is_anthropic_oauth=True)
    assert _agent_signed_in(agent, "anthropic") is True
    assert _agent_signed_in(SimpleNamespace(provider="anthropic"), "anthropic") is False


def test_primary_auth_failure_leads_failed_turn_copy():
    from oria_core_cli.auth_constants import AuthError

    failure = primary_auth_failure_from_exc(
        AuthError("grant revoked", provider="openai", code="invalid_grant", relogin_required=True),
        provider="openai", backup="openai-codex",
    )
    assert failure is not None and failure.relogin
    agent = SimpleNamespace(provider="openai-codex", _primary_auth_failure=failure)
    result = {"failed": True, "final_response": "Backup provider is out of credits.",
              "failure_reason": "billing", "error": "insufficient credits"}
    lead_failed_turn_with_primary_auth(agent, result)
    assert "needs you to sign in again" in result["final_response"]
    assert result["primary_auth_failure"]["provider"] == "openai"


def test_error_surface_names_primary_login_for_auth_result():
    surface = build_error_surface_from_result(
        {"failed": True, "failure_reason": "auth", "error": "backup refused",
         "primary_auth_failure": {"provider": "openai", "relogin": "oria-core auth add openai"}},
        provider="openai-codex",
    )
    assert surface["layer"] == "auth"
    assert surface["provider"] == "openai"


def test_route_snapshot_identity():
    assert route_snapshot({"provider": "openai", "base_url": "https://api", "api_key": "k"}) == (
        "openai", "https://api", "k")


def test_fallback_trigger_quotes_provider_once():
    agent = SimpleNamespace()
    fallback_notice.record_fallback_trigger(agent, FailoverReason.rate_limit, "429 too many requests")
    assert fallback_notice.fallback_trigger_text(agent, FailoverReason.rate_limit).startswith("rate limit:")
    assert fallback_notice.fallback_trigger_text(agent, FailoverReason.rate_limit) == "rate limit"


# ── Deliverable 2: reset windows, codex soft failure, route verdicts ─────

def test_reset_from_vendor_headers_duration():
    ctx = {}
    provider_error_resets.set_reset_from_vendor_headers(
        ctx, {"x-ratelimit-reset-requests": "1m30s"})
    assert ctx["reset_at"] > time.time() + 60


def test_unified_headers_only_bind_when_rejected():
    now = time.time()
    ctx = {}
    provider_error_resets.set_reset_from_unified_headers(
        ctx, {"anthropic-ratelimit-unified-status": "allowed",
              "anthropic-ratelimit-unified-5h-reset": str(now + 300)})
    assert ctx["account_window_open"] is True and "reset_at" not in ctx

    blocked = {}
    provider_error_resets.set_reset_from_unified_headers(
        blocked, {"anthropic-ratelimit-unified-status": "blocked",
                  "anthropic-ratelimit-unified-5h-reset": str(now + 300),
                  "anthropic-ratelimit-unified-7d-reset": str(now + 500)})
    assert blocked["reset_at"] == pytest.approx(now + 300, abs=5)


def test_metadata_header_is_case_insensitive():
    payload = {"metadata": {"headers": {"Retry-After": "12"}}}
    assert provider_error_resets.metadata_header(payload, "retry-after") == "12"


def test_classify_codex_soft_failure_billing():
    agent = SimpleNamespace(api_mode="codex_responses", provider="openai-codex", model="m",
                            base_url="https://api", api_key="k")
    agent._extract_api_error_context = lambda exc: {}
    response = SimpleNamespace(status="failed", error={"code": "insufficient_quota", "message": "quota"})
    classified, ctx = turn_recovery_codex.classify_codex_soft_failure(agent, response)
    assert classified.reason is FailoverReason.billing and ctx == {}


def test_xai_bad_credentials_403_is_scoped():
    err = Exception("unauthenticated:bad-credentials")
    assert turn_recovery_codex._is_xai_bad_credentials_403("xai-oauth", 403, err) is True
    assert turn_recovery_codex._is_xai_bad_credentials_403("openai", 403, err) is False
    assert turn_recovery_codex._is_xai_bad_credentials_403("xai-oauth", 401, err) is False


def test_route_verdicts_reset_rearms_and_restores():
    agent = SimpleNamespace(
        base_url="https://api.primary/v1", _route_visit=2,
        _reasoning_disable_rejected=True, _reasoning_floor_required=True,
        _reasoning_effort_rejected=True, _reasoning_effort_levels=("high",),
        _stream_options_unsupported=True, _disable_streaming=False,
        _codex_reasoning_replay_enabled=False, _codex_reasoning_replay_rejected=True,
        _fallback_activated=False,
    )
    snapshot = route_verdicts.snapshot_route_verdicts(agent)
    route_verdicts.reset_route_verdicts(agent)
    assert agent._route_visit == 3
    assert agent._reasoning_disable_rejected is False
    assert agent._reasoning_effort_levels == ()
    assert agent._codex_reasoning_replay_enabled is True
    route_verdicts.apply_route_verdicts(agent, snapshot)
    assert agent._reasoning_effort_levels == ("high",)

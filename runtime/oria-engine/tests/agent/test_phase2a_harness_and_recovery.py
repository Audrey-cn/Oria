"""Focused coverage for Phase 2 Track 2A harness/recovery pieces.

Deliverable 1: fast edit type-checking selection (tsrs + compat + noise + server-scoped verdict
cache); Deliverable 3: hook context spill access, output-budget stale scaling, auxiliary error
policy, credential-pool error/cooldown/bound-refresh behavior, and the auxiliary stream opener.
"""

import asyncio
import os
import time
from types import SimpleNamespace

import pytest

from agent.error_classifier import ClassifiedError, FailoverReason
from agent.lsp import compat, noise
from agent.lsp.edit_check import EditChecks
from agent.lsp.servers import SERVERS, UNTRUSTED_SAFE_SERVERS, servers_for_file


# ── Deliverable 1: type-checker selection / noise ────────────────────────────


def test_tsconfig_with_removed_option_declines_tsrs(tmp_path):
    (tmp_path / "tsconfig.json").write_text(
        '{\n // comment\n "compilerOptions": {"baseUrl": ".",},\n}\n', encoding="utf-8")
    assert compat.tsconfig_needs_typescript6(str(tmp_path)) is True


def test_modern_tsconfig_and_missing_config_keep_tsrs(tmp_path):
    assert compat.tsconfig_needs_typescript6(str(tmp_path)) is False
    (tmp_path / "tsconfig.json").write_text('{"compilerOptions": {"strict": true}}', encoding="utf-8")
    assert compat.tsconfig_needs_typescript6(str(tmp_path)) is False


def test_unreadable_tsconfig_declines_tsrs(tmp_path):
    (tmp_path / "tsconfig.json").write_text("{not json", encoding="utf-8")
    assert compat.tsconfig_needs_typescript6(str(tmp_path)) is True


def test_registry_prefers_tsrs_and_defers_to_typescript():
    files = servers_for_file("/repo/src/app.ts")
    assert [s.server_id for s in files[:2]] == ["tsrs", "typescript"]
    tsrs = files[0]
    assert tsrs.defers_to == "typescript"
    assert tsrs.declines is compat.tsconfig_needs_typescript6
    assert "tsrs" in UNTRUSTED_SAFE_SERVERS
    assert next(s for s in SERVERS if s.server_id == "tsrs").server_id == "tsrs"


def test_mixin_self_attribute_noise_is_dropped():
    text = (
        "class FooMixin:\n"
        "    def f(self):\n"
        "        self.missing\n"
        "\n"
        "class Plain:\n"
        "    def f(self):\n"
        "        self.missing\n"
    )
    pyright_at_attr = {"code": "reportAttributeAccessIssue", "message": "attribute is unknown",
                       "range": {"start": {"line": 2, "character": 13}}}
    ty_at_self = {"code": "missing-attribute", "message": "has no attribute",
                  "range": {"start": {"line": 2, "character": 8}}}
    plain = {**pyright_at_attr, "range": {"start": {"line": 6, "character": 13}}}
    kept = noise.drop_mixin_self_attributes("f.py", text, [pyright_at_attr, ty_at_self, plain])
    assert kept == [plain]


def test_verdict_cache_is_server_scoped():
    checks = EditChecks()
    diags = [{"message": "boom"}]
    checks.remember("/p/a.ts", "tsrs", "text", diags)
    assert checks.recall("/p/a.ts", "tsrs", "text") == diags
    assert checks.recall("/p/a.ts", "typescript", "text") is None  # another checker's verdict is not ours
    assert checks.recall("/p/a.ts", "tsrs", "different") is None


# ── Deliverable 3: output budget / hook spill ────────────────────────────────


@pytest.mark.parametrize("budget,hops", [(None, 1), (True, 1), (0, 1), (32768, 1), (32769, 2), (100000, 4)])
def test_output_budget_hops(budget, hops):
    from agent.output_budget_timeout import output_budget_hops
    assert output_budget_hops(budget) == hops


def test_output_budget_stale_multiplier_reads_extra_body():
    from agent.output_budget_timeout import output_budget_stale_multiplier
    assert output_budget_stale_multiplier({"extra_body": {"max_output_tokens": 70000}}) == 3
    assert output_budget_stale_multiplier({"extra_body": {}}) == 1
    assert output_budget_stale_multiplier(["not", "a", "dict"]) == 1


def test_agent_hook_output_spill_previews_oversized_text(tmp_path):
    from agent.hook_output_spill import spill_if_oversized
    cfg = {"enabled": True, "max_chars": 20, "preview_head": 5, "preview_tail": 5, "directory": str(tmp_path)}
    text = "x" * 100
    preview = spill_if_oversized(text, session_id="sess", config=cfg)
    assert "truncated" in preview and preview != text
    assert any(tmp_path.joinpath("sess").iterdir())


# ── Deliverable 3: auxiliary error policy / stream recovery ──────────────────


def _verdict(reason, **hints):
    return ClassifiedError(reason, **hints)


def test_error_policy_labels_and_terminal_failures():
    from agent.auxiliary_error_policy import (
        Failure, fallback_label, resend_cannot_help, same_provider_retry, stream_negotiation_reraises,
    )

    assert fallback_label(Failure(ValueError("x"), _verdict(FailoverReason.billing))) == "payment error"
    assert fallback_label(Failure(ValueError("x"), _verdict(FailoverReason.rate_limit))) == "rate limit"
    assert fallback_label(Failure(ValueError("x"), _verdict(FailoverReason.auth))) == "auth error"
    assert fallback_label(Failure(ValueError("x"), _verdict(FailoverReason.content_policy_blocked))) is None
    assert fallback_label(Failure(ValueError("x"), _verdict(FailoverReason.unknown, retryable=False,
                                                         should_fallback=False))) is None
    assert same_provider_retry(_verdict(FailoverReason.timeout, retryable=True)) is True
    assert resend_cannot_help(_verdict(FailoverReason.content_policy_blocked)) is True
    assert stream_negotiation_reraises(_verdict(FailoverReason.rate_limit, status_code=429)) is True


def test_cancelled_attempt_is_terminal():
    from agent.auxiliary_error_policy import classify_attempt
    verdict = classify_attempt(asyncio.CancelledError(), "auto", client=None)
    assert verdict.error_context.get("interrupted") is True
    assert verdict.retryable is False


def test_stream_recovery_performer_opens_on_step_client():
    from agent.auxiliary_stream_recovery import _performer

    class FakeAux:
        class Step:
            def __init__(self, kind, args):
                self.kind, self.args = kind, args

        def _ladder_step_call(self, step, req, retry_kwargs, candidate_kwargs):
            return "call", step.args, {}

        def _relay_sync_stream(self, client, kwargs, *, provider, api_mode):
            return ("stream", client, kwargs, provider)

    req = SimpleNamespace(request_provider="p", resolved_api_mode="chat_completions", kwargs={})
    kwargs = {"model": "m"}
    step = FakeAux.Step("call", (object(), kwargs))
    out = _performer(FakeAux(), req, {}, None)(step)
    assert out[0] == "stream" and out[1] is step.args[0]


def test_stream_recovery_caller_pinned_key_reraises(monkeypatch):
    from agent import auxiliary_client
    from agent.auxiliary_stream_recovery import open_stream_with_pool_recovery

    def boom(client, kwargs, *, provider, api_mode):
        raise RuntimeError("refused")

    monkeypatch.setattr(auxiliary_client, "_relay_sync_stream", boom)
    req = SimpleNamespace(client=object(), kwargs={}, request_provider="p", resolved_api_mode="chat_completions",
                          resolved_api_key="pinned", base_info="", resolved_provider="p",
                          resolved_model="m", resolved_base_url="", final_model="m")
    with pytest.raises(RuntimeError, match="refused"):
        open_stream_with_pool_recovery(req, {"main_runtime": None}, task="compression")


# ── Deliverable 3: credential-pool errors / cooldowns / bound refresh ───────


def test_bench_kinds_and_transient_streaks():
    from agent.credential_pool_errors import (
        COOLDOWN_KIND_QUOTA, COOLDOWN_KIND_TRANSIENT, COOLDOWN_KIND_WINDOW, bench_fields, bench_kind,
        next_transient_strike, redact_error_text,
    )

    assert bench_kind(429, {"reason": "quota exceeded"}, "rate_limit") == COOLDOWN_KIND_QUOTA
    assert bench_kind(429, {"reason": "rate limited"}, "rate_limit") == COOLDOWN_KIND_TRANSIENT
    assert bench_kind(429, {"reset_at": time.time() + 60}, "rate_limit") == COOLDOWN_KIND_WINDOW
    assert bench_kind(402, {}, "billing") == COOLDOWN_KIND_QUOTA
    assert bench_kind(503, {}, "server_error") is None
    now = 100.0
    assert next_transient_strike({"transient_at": now - 10, "transient_strikes": 2}, now) == 3
    assert next_transient_strike({"transient_at": now - 9000, "transient_strikes": 2}, now) == 1
    assert "sk-secret1" not in redact_error_text("key sk-secret1 rejected", ["sk-secret1"])
    kind, reset_at, extra = bench_fields({}, 429, {"reason": "too many requests"}, "rate_limit")
    assert kind == COOLDOWN_KIND_TRANSIENT and reset_at is None and extra["transient_strikes"] == 1


def test_model_cooldowns_are_model_scoped_and_kinds_matter():
    from agent.credential_pool_model_cooldowns import is_entitlement_bench, model_cooldown_until

    now = time.time()
    window = SimpleNamespace(model_cooldowns={"claude-a": now + 3600}, model_cooldown_kinds={"claude-a": "window"})
    assert model_cooldown_until(window, "claude-a") is not None
    assert model_cooldown_until(window, "claude-b") is None
    entitlement = SimpleNamespace(model_cooldowns={"claude-a": now + 10**9},
                                  model_cooldown_kinds={"claude-a": "entitlement"})
    assert is_entitlement_bench(entitlement, "claude-a", now + 10**9, now) is True
    assert model_cooldown_until(entitlement, None) is None  # a model-less caller is not blocked
    assert model_cooldown_until(entitlement, "claude-a") is not None


def test_merge_row_model_cooldowns_keeps_latest_and_kind():
    from agent.credential_pool_model_cooldowns import merge_row_model_cooldowns

    disk = {"model_cooldowns": {"a": 10.0}, "model_cooldown_kinds": {"a": "window"}, "access_token": "k1"}
    mem = {"model_cooldowns": {"b": 20.0}, "model_cooldown_kinds": {"b": "quota"}, "access_token": "k1"}
    merged, relogin = merge_row_model_cooldowns(mem, disk)
    assert relogin is False
    assert merged["model_cooldowns"] == {"a": 10.0, "b": 20.0}
    assert merged["model_cooldown_kinds"] == {"a": "window", "b": "quota"}


def test_bound_refresh_returns_none_for_missing_or_dead_rows():
    import threading
    from agent.credential_pool import STATUS_DEAD
    from agent.credential_pool_bound_refresh import _is_benched, refresh_bound_entry

    entry = SimpleNamespace(id="x", last_status=STATUS_DEAD)
    assert _is_benched(SimpleNamespace(_is_sole_credential=lambda: False), entry) is True

    pool = SimpleNamespace(_lock=threading.RLock(), _find=lambda pred: None)
    assert refresh_bound_entry(pool, "missing") is None


# ── Deliverable 2: terminal secret handoff / foreground registry ────────────


def test_secret_handoff_publishes_and_restores_one_generation(tmp_path):
    from terminal_backends.local_secret_handoff import SecretHandoff, _parse_records

    assert _parse_records(b"FOO=declare -x FOO=\0\0") == {"FOO": 'declare -x FOO='}
    assert _parse_records(b"FOO=cut-off") is None

    snapshot = tmp_path / "oria-snap.sh"
    snapshot.write_bytes(b"__oria_sgen=g1\nexport -p\n")
    handoff = SecretHandoff()
    write_fd, reader = handoff.start_reader(str(snapshot), "g1")
    os.write(write_fd, b'FOO=declare -x FOO="bar"\0\0')
    os.close(write_fd)
    reader.join(2)
    assert handoff.names() == {"FOO"}

    snap_fd, pipe_fd = handoff.open_source([str(snapshot)])
    try:
        data = os.read(pipe_fd, 4096)
    finally:
        os.close(snap_fd)
        os.close(pipe_fd)
    assert b'declare -x FOO="bar"' in data
    handoff.forget()
    assert handoff.names() == set()


def test_foreground_registry_force_kills_registered_spawns(monkeypatch):
    import terminal_backends.environment_foreground as foreground

    killed = []
    env = SimpleNamespace(_force_kill_process=lambda proc: killed.append(proc),
                          _kill_process=lambda proc: killed.append(proc))
    proc = SimpleNamespace(name="child")

    monkeypatch.setattr(foreground, "_live_foreground", {})
    monkeypatch.setattr(foreground, "_exit_fenced", False)
    monkeypatch.setattr(foreground, "_spawns_in_flight", 0)
    monkeypatch.setattr(foreground, "_cleanup_epoch", 0)
    monkeypatch.setattr(foreground, "_cleanup_waiters", 0)
    epoch = foreground._enter_foreground_spawn()
    assert foreground._leave_foreground_spawn(env, proc, epoch) == ""
    assert foreground.kill_live_foreground_processes(now=True) == 1
    assert killed == [proc]

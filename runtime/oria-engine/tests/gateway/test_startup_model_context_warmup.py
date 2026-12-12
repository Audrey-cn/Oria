"""Model-context prefetch runs independently after canonical runtime readiness."""

import gateway.run as gateway_run
from gateway.run_runtime import warm_gateway_model_context_sync


def test_model_context_warmup_primes_default_route(monkeypatch):
    """The optional prefetch resolves the default route exactly once."""
    resolved: list = []

    def fake_resolve(model=None, route=None):
        resolved.append((model, route))
        return gateway_run._GatewayModelContext(
            model="m", provider="p", base_url="", context_length=128000, context_source="detected")

    monkeypatch.setattr(gateway_run, "_resolve_gateway_model_context", fake_resolve)
    warm_gateway_model_context_sync()
    assert resolved == [(None, None)]


def test_model_context_warmup_failure_is_non_fatal(monkeypatch):
    """A resolver failure leaves the first turn's normal lazy resolution available."""
    def boom(model=None, route=None):
        raise RuntimeError("catalog unreachable")

    monkeypatch.setattr(gateway_run, "_resolve_gateway_model_context", boom)
    warm_gateway_model_context_sync()

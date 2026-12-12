from __future__ import annotations

"""Shared provider-auth attempt owner contracts."""


from dataclasses import asdict
import json
from pathlib import Path
import secrets
import threading
import time
from urllib.parse import parse_qs, urlparse

import pytest


def _pending_flow(lifecycle, *, release: threading.Event, persisted: list[object]):
    def poll(_cancelled):
        release.wait(timeout=2)
        return {"credential": secrets.token_urlsafe(24)}

    return lifecycle._StartedProviderAuth(
        kind="browser",
        authorization_url="https://provider.example/authorize",
        user_code=None,
        expires_in=600,
        poll=poll,
        complete=None,
        persist=persisted.append,
    )


def _capture_worker_threads(lifecycle, monkeypatch):
    real_thread = threading.Thread
    workers = []

    def thread_factory(*args, **kwargs):
        worker = real_thread(*args, **kwargs)
        workers.append(worker)
        return worker

    monkeypatch.setattr(lifecycle.threading, "Thread", thread_factory)
    return workers


def test_nested_profile_scope_preserves_an_outer_authoritative_secret_fence(
    tmp_path, monkeypatch
):
    from agent.secret_scope import (
        get_secret,
        is_secret_scope_authoritative,
        reset_secret_scope,
        set_secret_scope,
    )
    from oria_core_cli import provider_auth_lifecycle as lifecycle

    launch_home = tmp_path / "launch"
    profile_home = tmp_path / "profiles" / "work"
    launch_home.mkdir()
    profile_home.mkdir(parents=True)
    monkeypatch.setenv("ORIA_CORE_HOME", str(launch_home))
    monkeypatch.setenv("ANTHROPIC_API_KEY", "launch-only-secret")

    outer_token = set_secret_scope({}, authoritative=True)
    try:
        with lifecycle._profile_scope(profile_home):
            assert is_secret_scope_authoritative()
            assert get_secret("ANTHROPIC_API_KEY") is None
    finally:
        reset_secret_scope(outer_token)


def test_launch_profile_scope_retains_process_environment_fallback(tmp_path, monkeypatch):
    from agent.secret_scope import get_secret, is_secret_scope_authoritative
    from oria_core_cli import provider_auth_lifecycle as lifecycle

    launch_home = tmp_path / "launch"
    launch_home.mkdir()
    monkeypatch.setenv("ORIA_CORE_HOME", str(launch_home))
    monkeypatch.setenv("ANTHROPIC_API_KEY", "launch-secret")

    with lifecycle._profile_scope(launch_home):
        assert not is_secret_scope_authoritative()
        assert get_secret("ANTHROPIC_API_KEY") == "launch-secret"


def test_non_launch_auth_worker_pool_does_not_seed_from_launch_environment(
    tmp_path, monkeypatch
):
    from agent.credential_pool import load_pool
    from oria_core_cli import provider_auth_lifecycle as lifecycle

    launch_home = tmp_path / "launch"
    profile_home = tmp_path / "profiles" / "work"
    launch_home.mkdir()
    profile_home.mkdir(parents=True)
    monkeypatch.setenv("ORIA_CORE_HOME", str(launch_home))
    monkeypatch.setenv("ANTHROPIC_API_KEY", "launch-only-secret")
    observed_tokens: list[str] = []

    def poll(_cancelled):
        observed_tokens.extend(
            entry.access_token or ""
            for entry in load_pool("anthropic", read_only=True).entries()
        )
        return {"credential": "profile-auth-result"}

    monkeypatch.setattr(
        lifecycle,
        "_start_provider_auth",
        lambda **_kwargs: lifecycle._StartedProviderAuth(
            kind="browser",
            authorization_url="https://provider.example/authorize",
            user_code=None,
            expires_in=600,
            poll=poll,
            complete=None,
            persist=lambda _payload: None,
        ),
    )
    workers = _capture_worker_threads(lifecycle, monkeypatch)

    lifecycle.start_provider_auth_attempt(
        profile_home=profile_home,
        provider="anthropic",
        owner_id=secrets.token_urlsafe(12),
    )
    workers[0].join(timeout=2)

    assert not workers[0].is_alive()
    assert observed_tokens == []


def test_attempt_identity_includes_profile_and_provider(tmp_path, monkeypatch):
    from oria_core_cli import provider_auth_lifecycle as lifecycle

    release = threading.Event()
    persisted: list[object] = []
    monkeypatch.setattr(
        lifecycle,
        "_start_provider_auth",
        lambda **_kwargs: _pending_flow(
            lifecycle, release=release, persisted=persisted
        ),
    )
    owner = secrets.token_urlsafe(12)
    home = tmp_path / "profile-a"
    other_home = tmp_path / "profile-b"
    home.mkdir()
    other_home.mkdir()

    attempt = lifecycle.start_provider_auth_attempt(
        profile_home=home, provider="test-oauth", owner_id=owner
    )

    with pytest.raises(lifecycle.AuthAttemptNotFound):
        lifecycle.get_provider_auth_attempt(
            profile_home=other_home,
            provider="test-oauth",
            attempt_id=attempt.attempt_id,
        )
    with pytest.raises(lifecycle.AuthAttemptNotFound):
        lifecycle.get_provider_auth_attempt(
            profile_home=home,
            provider="other-oauth",
            attempt_id=attempt.attempt_id,
        )
    assert lifecycle.get_provider_auth_attempt(
        profile_home=home,
        provider="test-oauth",
        attempt_id=attempt.attempt_id,
    ).status == "pending"

    lifecycle.cancel_owner_auth_attempts(owner_id=owner)
    release.set()


def test_cancel_fences_a_late_worker_before_persistence(tmp_path, monkeypatch):
    from oria_core_cli import provider_auth_lifecycle as lifecycle

    release = threading.Event()
    persisted: list[object] = []
    monkeypatch.setattr(
        lifecycle,
        "_start_provider_auth",
        lambda **_kwargs: _pending_flow(
            lifecycle, release=release, persisted=persisted
        ),
    )
    owner = secrets.token_urlsafe(12)
    workers = _capture_worker_threads(lifecycle, monkeypatch)
    home = tmp_path / "profile"
    home.mkdir()
    attempt = lifecycle.start_provider_auth_attempt(
        profile_home=home, provider="test-oauth", owner_id=owner
    )

    cancelled = lifecycle.cancel_provider_auth_attempt(
        profile_home=home,
        provider="test-oauth",
        attempt_id=attempt.attempt_id,
    )
    release.set()
    workers[0].join(timeout=2)

    assert not workers[0].is_alive()
    assert cancelled.status == "cancelled"
    assert lifecycle.get_provider_auth_attempt(
        profile_home=home,
        provider="test-oauth",
        attempt_id=attempt.attempt_id,
    ).status == "cancelled"
    assert persisted == []


def test_owner_teardown_invalidates_every_owned_attempt(tmp_path, monkeypatch):
    from oria_core_cli import provider_auth_lifecycle as lifecycle

    release = threading.Event()
    persisted: list[object] = []
    monkeypatch.setattr(
        lifecycle,
        "_start_provider_auth",
        lambda **_kwargs: _pending_flow(
            lifecycle, release=release, persisted=persisted
        ),
    )
    owner = secrets.token_urlsafe(12)
    workers = _capture_worker_threads(lifecycle, monkeypatch)
    home = tmp_path / "profile"
    home.mkdir()
    attempts = [
        lifecycle.start_provider_auth_attempt(
            profile_home=home, provider="test-oauth", owner_id=owner
        )
        for _ in range(2)
    ]

    lifecycle.cancel_owner_auth_attempts(owner_id=owner)
    release.set()
    for worker in workers:
        worker.join(timeout=2)

    assert all(not worker.is_alive() for worker in workers)
    assert {
        lifecycle.get_provider_auth_attempt(
            profile_home=home,
            provider="test-oauth",
            attempt_id=attempt.attempt_id,
        ).status
        for attempt in attempts
    } == {"cancelled"}
    assert persisted == []


def test_real_anthropic_driver_checks_state_exchanges_and_persists(
    tmp_path, monkeypatch
):
    from oria_core_cli import provider_auth_lifecycle as lifecycle

    home = tmp_path / "profile"
    home.mkdir()
    monkeypatch.setenv("ORIA_CORE_HOME", str(home))
    for env_var in (
        "ANTHROPIC_API_KEY",
        "ANTHROPIC_TOKEN",
        "CLAUDE_CODE_OAUTH_TOKEN",
    ):
        monkeypatch.delenv(env_var, raising=False)
    code = secrets.token_urlsafe(16)
    access_token = secrets.token_urlsafe(24)
    refresh_token = secrets.token_urlsafe(24)
    exchange_requests = []

    class _Response:
        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return False

        def read(self):
            return json.dumps(
                {
                    "access_token": access_token,
                    "refresh_token": refresh_token,
                    "expires_in": 3600,
                }
            ).encode()

    def fake_urlopen(request, timeout):
        exchange_requests.append((request, timeout))
        return _Response()

    monkeypatch.setattr("urllib.request.urlopen", fake_urlopen)
    attempt = lifecycle.start_provider_auth_attempt(
        profile_home=home,
        provider="anthropic",
        owner_id=secrets.token_urlsafe(12),
        label="primary",
    )
    state = parse_qs(urlparse(attempt.authorization_url).query)["state"][0]

    with pytest.raises(lifecycle.ProviderAuthError):
        lifecycle.complete_provider_auth_attempt(
            profile_home=home,
            provider="anthropic",
            attempt_id=attempt.attempt_id,
            authorization_code=f"{code}#wrong-state",
        )
    assert exchange_requests == []

    status = lifecycle.complete_provider_auth_attempt(
        profile_home=home,
        provider="anthropic",
        attempt_id=attempt.attempt_id,
        authorization_code=f"{code}#{state}",
    )

    assert status.status == "connected"
    assert len(exchange_requests) == 1
    saved = json.loads((home / ".anthropic_oauth.json").read_text())
    assert saved["accessToken"] == access_token
    from agent.credential_pool import load_pool

    entries = load_pool("anthropic").entries()
    assert any(entry.label == "primary" and entry.access_token == access_token for entry in entries)


def test_worker_failure_after_deadline_is_expired_not_failed(tmp_path, monkeypatch):
    from oria_core_cli import provider_auth_lifecycle as lifecycle

    now = [100.0]
    started = threading.Event()
    release = threading.Event()

    def poll(_cancelled):
        started.set()
        release.wait(timeout=2)
        raise RuntimeError("synthetic worker failure")

    monkeypatch.setattr(lifecycle.time, "time", lambda: now[0])
    monkeypatch.setattr(
        lifecycle,
        "_start_provider_auth",
        lambda **_kwargs: lifecycle._StartedProviderAuth(
            kind="browser",
            authorization_url="https://provider.example/authorize",
            user_code="CODE",
            expires_in=1,
            poll=poll,
            complete=None,
            persist=lambda _payload: None,
        ),
    )
    workers = _capture_worker_threads(lifecycle, monkeypatch)
    home = tmp_path / "profile"
    home.mkdir()
    attempt = lifecycle.start_provider_auth_attempt(
        profile_home=home,
        provider="test-oauth",
        owner_id=secrets.token_urlsafe(12),
    )
    assert started.wait(timeout=2)
    now[0] = 102.0
    release.set()
    workers[0].join(timeout=2)

    assert not workers[0].is_alive()
    assert lifecycle.get_provider_auth_attempt(
        profile_home=home,
        provider="test-oauth",
        attempt_id=attempt.attempt_id,
    ).status == "expired"


def test_persistence_wins_when_cancel_arrives_inside_commit(tmp_path, monkeypatch):
    from oria_core_cli import provider_auth_lifecycle as lifecycle

    persist_entered = threading.Event()
    release_persist = threading.Event()
    cancel_lock_attempted = threading.Event()
    persisted = []

    class _ObservedLock:
        def __init__(self, lock):
            self._lock = lock

        def __enter__(self):
            if threading.current_thread().name == "auth-canceller":
                cancel_lock_attempted.set()
            self._lock.acquire()
            return self

        def __exit__(self, *_args):
            self._lock.release()

    monkeypatch.setattr(
        lifecycle, "_attempts_lock", _ObservedLock(lifecycle._attempts_lock)
    )

    def persist(payload):
        persist_entered.set()
        release_persist.wait(timeout=2)
        persisted.append(payload)

    monkeypatch.setattr(
        lifecycle,
        "_start_provider_auth",
        lambda **_kwargs: lifecycle._StartedProviderAuth(
            kind="browser",
            authorization_url="https://provider.example/authorize",
            user_code="CODE",
            expires_in=600,
            poll=lambda _cancelled: {"credential": "synthetic"},
            complete=None,
            persist=persist,
        ),
    )
    workers = _capture_worker_threads(lifecycle, monkeypatch)
    home = tmp_path / "profile"
    home.mkdir()
    attempt = lifecycle.start_provider_auth_attempt(
        profile_home=home,
        provider="test-oauth",
        owner_id=secrets.token_urlsafe(12),
    )
    assert persist_entered.wait(timeout=2)
    cancel_result = []
    canceller = threading.Thread(
        name="auth-canceller",
        target=lambda: cancel_result.append(
            lifecycle.cancel_provider_auth_attempt(
                profile_home=home,
                provider="test-oauth",
                attempt_id=attempt.attempt_id,
            )
        )
    )
    canceller.start()
    assert cancel_lock_attempted.wait(timeout=2)
    assert cancel_result == []
    release_persist.set()
    workers[0].join(timeout=2)
    canceller.join(timeout=2)

    assert persisted == [{"credential": "synthetic"}]
    assert cancel_result[0].status == "connected"


def test_nous_driver_preserves_routing_tls_and_timeout_options(monkeypatch):
    from oria_core_cli import auth
    from oria_core_cli import provider_auth_lifecycle as lifecycle

    client_options = {}
    requested = {}

    class _Client:
        def close(self):
            pass

    def client_factory(**kwargs):
        client_options.update(kwargs)
        return _Client()

    def request_device_code(client, portal_base_url, client_id, scope):
        requested.update(
            portal_base_url=portal_base_url,
            client_id=client_id,
            scope=scope,
        )
        return {
            "device_code": "device-code",
            "user_code": "USER-CODE",
            "verification_uri": "https://portal.example.com/verify",
            "verification_uri_complete": "https://portal.example.com/verify?code=USER-CODE",
            "expires_in": 600,
            "interval": 1,
        }

    monkeypatch.setattr("httpx.Client", client_factory)
    monkeypatch.setattr(auth, "_request_device_code", request_device_code)
    monkeypatch.setattr(
        auth,
        "_poll_for_token",
        lambda *_args, **_kwargs: {
            "access_token": "synthetic-access",
            "refresh_token": "synthetic-refresh",
            "expires_in": 3600,
            "inference_base_url": "https://provider.example.com/authoritative/v1",
            "scope": "inference:invoke provider:granted",
        },
    )
    monkeypatch.setattr(
        auth, "refresh_nous_oauth_from_state", lambda state, **_kwargs: state
    )

    started = lifecycle._start_nous(
        label="work",
        options={
            "portal_base_url": "https://portal.example.com",
            "inference_base_url": "https://inference.example.com/v1",
            "client_id": "desktop-client",
            "scope": "inference:invoke tool:invoke",
            "timeout_seconds": 23.0,
            "insecure": True,
            "ca_bundle": "/tmp/test-ca.pem",
        },
    )
    payload = started.poll(threading.Event())

    assert requested == {
        "portal_base_url": "https://portal.example.com",
        "client_id": "desktop-client",
        "scope": "inference:invoke tool:invoke",
    }
    assert client_options["timeout"].connect == 23.0
    assert client_options["verify"] is False
    assert payload["inference_base_url"] == (
        "https://provider.example.com/authoritative/v1"
    )
    assert payload["scope"] == "inference:invoke provider:granted"
    assert payload["tls"] == {"insecure": True, "ca_bundle": None}


def test_xai_driver_uses_validated_configured_base_url(monkeypatch):
    from oria_core_cli import auth
    from oria_core_cli import provider_auth_lifecycle as lifecycle

    monkeypatch.setenv("ORIA_CORE_XAI_BASE_URL", "https://api.x.ai/custom/v1/")
    monkeypatch.setattr(
        auth,
        "_xai_oauth_discovery",
        lambda timeout: {"token_endpoint": "https://auth.x.ai/token"},
    )
    monkeypatch.setattr(
        auth,
        "_xai_oauth_request_device_code",
        lambda _client: {
            "device_code": "device-code",
            "user_code": "USER-CODE",
            "verification_uri": "https://auth.x.ai/verify",
            "expires_in": 600,
            "interval": 1,
        },
    )
    monkeypatch.setattr(
        auth,
        "_xai_oauth_poll_device_token",
        lambda *_args, **_kwargs: {
            "access_token": "synthetic-access",
            "refresh_token": "synthetic-refresh",
        },
    )

    class _Client:
        def close(self):
            pass

    monkeypatch.setattr("httpx.Client", lambda **_kwargs: _Client())
    started = lifecycle._start_xai(options={"timeout_seconds": 7.0})

    assert started.poll(threading.Event())["base_url"] == "https://api.x.ai/custom/v1"


def test_codex_driver_reuses_request_primitive_and_configured_base(monkeypatch):
    from oria_core_cli import auth
    from oria_core_cli import provider_auth_lifecycle as lifecycle

    monkeypatch.setenv("ORIA_CORE_CODEX_BASE_URL", "https://chatgpt.com/custom-codex/")
    calls = []
    monkeypatch.setattr(
        auth,
        "_codex_request_device_authorization",
        lambda **kwargs: (
            calls.append(kwargs),
            {
                "user_code": "USER-CODE",
                "device_auth_id": "device-id",
                "interval": 3,
                "expires_in": 900,
            },
        )[1],
    )

    class _Response:
        def __init__(self, payload):
            self.status_code = 200
            self._payload = payload

        def json(self):
            return self._payload

    class _Client:
        def __init__(self):
            self.responses = iter(
                [
                    _Response(
                        {
                            "authorization_code": "authorization-code",
                            "code_verifier": "verifier",
                        }
                    ),
                    _Response(
                        {
                            "access_token": "synthetic-access",
                            "refresh_token": "synthetic-refresh",
                        }
                    ),
                ]
            )

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return False

        def post(self, *_args, **_kwargs):
            return next(self.responses)

        def close(self):
            pass

    monkeypatch.setattr("httpx.Client", lambda **_kwargs: _Client())
    started = lifecycle._start_codex(options={"timeout_seconds": 8.0})

    class _NoWait:
        def wait(self, _seconds):
            return False

    payload = started.poll(_NoWait())

    assert calls == [{"timeout_seconds": 8.0}]
    assert payload["base_url"] == "https://chatgpt.com/custom-codex"


def test_device_code_attempt_rejects_authorization_code_completion(
    tmp_path, monkeypatch
):
    from oria_core_cli import provider_auth_lifecycle as lifecycle

    release = threading.Event()
    monkeypatch.setattr(
        lifecycle,
        "_start_provider_auth",
        lambda **_kwargs: _pending_flow(lifecycle, release=release, persisted=[]),
    )
    owner = secrets.token_urlsafe(12)
    home = tmp_path / "profile"
    home.mkdir()
    attempt = lifecycle.start_provider_auth_attempt(
        profile_home=home, provider="nous", owner_id=owner
    )

    with pytest.raises(lifecycle.AuthCompletionNotSupported):
        lifecycle.complete_provider_auth_attempt(
            profile_home=home,
            provider="nous",
            attempt_id=attempt.attempt_id,
            authorization_code=secrets.token_urlsafe(16),
        )

    lifecycle.cancel_owner_auth_attempts(owner_id=owner)
    release.set()


@pytest.mark.parametrize(
    "url",
    [
        "javascript:alert(1)",
        "file:///tmp/authorize",
        "https://user:password@provider.example/authorize",
        "http://provider.example/authorize",
    ],
)
def test_start_rejects_unsafe_authorization_urls(tmp_path, monkeypatch, url):
    from oria_core_cli import provider_auth_lifecycle as lifecycle

    monkeypatch.setattr(
        lifecycle,
        "_start_provider_auth",
        lambda **_kwargs: lifecycle._StartedProviderAuth(
            kind="browser",
            authorization_url=url,
            user_code=None,
            expires_in=600,
            poll=None,
            complete=lambda _code: {},
            persist=lambda _credential: None,
        ),
    )
    home = tmp_path / "profile"
    home.mkdir()

    with pytest.raises(lifecycle.UnsafeAuthorizationURL):
        lifecycle.start_provider_auth_attempt(
            profile_home=home,
            provider="test-oauth",
            owner_id=secrets.token_urlsafe(12),
        )


def test_expired_attempt_is_terminal_and_public_results_are_secret_free(
    tmp_path, monkeypatch
):
    from oria_core_cli import provider_auth_lifecycle as lifecycle

    credential = secrets.token_urlsafe(24)
    monkeypatch.setattr(
        lifecycle,
        "_start_provider_auth",
        lambda **_kwargs: lifecycle._StartedProviderAuth(
            kind="browser",
            authorization_url="https://provider.example/authorize",
            user_code=None,
            expires_in=-1,
            poll=None,
            complete=lambda _code: {"credential": credential},
            persist=lambda _credential: None,
        ),
    )
    home = tmp_path / "profile"
    home.mkdir()
    attempt = lifecycle.start_provider_auth_attempt(
        profile_home=home,
        provider="test-oauth",
        owner_id=secrets.token_urlsafe(12),
    )
    status = lifecycle.get_provider_auth_attempt(
        profile_home=home,
        provider="test-oauth",
        attempt_id=attempt.attempt_id,
    )

    assert status.status == "expired"
    assert credential not in repr(asdict(attempt))
    assert credential not in repr(asdict(status))

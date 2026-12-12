"""One process-local owner for Hermes provider authentication attempts.

Attempt metadata is safe to return to UI clients. Provider credentials remain
inside worker payloads and cross exactly one generation/cancellation fence
immediately before the existing Hermes durable credential owner is invoked.
"""

from __future__ import annotations

from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import secrets
import threading
import time
from typing import Callable, Literal
from urllib.parse import urlencode, urlparse


AuthState = Literal["pending", "connected", "failed", "cancelled", "expired"]


class ProviderAuthError(RuntimeError):
    """Base class for public, credential-free authentication errors."""


class AuthAttemptNotFound(ProviderAuthError):
    pass


class AuthCompletionNotSupported(ProviderAuthError):
    pass


class UnsafeAuthorizationURL(ProviderAuthError):
    pass


class UnsupportedProviderAuth(ProviderAuthError):
    pass


@dataclass(frozen=True)
class AuthAttempt:
    attempt_id: str
    kind: Literal["browser"]
    authorization_url: str
    user_code: str | None
    expires_at: str


@dataclass(frozen=True)
class AuthStatus:
    attempt_id: str
    status: AuthState


@dataclass(frozen=True)
class _StartedProviderAuth:
    """Provider driver result retained only inside this process."""

    kind: Literal["browser"]
    authorization_url: str
    user_code: str | None
    expires_in: int
    poll: Callable[[threading.Event], object] | None
    complete: Callable[[str], object] | None
    persist: Callable[[object], None]


@dataclass
class _AttemptRecord:
    profile_home: Path
    provider: str
    attempt_id: str
    owner_id: str
    started: _StartedProviderAuth | None
    expires_at: float
    generation: int = 0
    status: AuthState = "pending"
    cancelled: threading.Event | None = None


_attempts: dict[tuple[str, str, str], _AttemptRecord] = {}
_attempts_lock = threading.RLock()


def _profile_identity(profile_home: Path) -> str:
    return str(Path(profile_home).resolve())


def _key(profile_home: Path, provider: str, attempt_id: str) -> tuple[str, str, str]:
    return (_profile_identity(profile_home), provider, attempt_id)


def _iso_timestamp(timestamp: float) -> str:
    return datetime.fromtimestamp(timestamp, tz=timezone.utc).isoformat().replace(
        "+00:00", "Z"
    )


def _validate_authorization_url(value: str) -> str:
    raw = str(value or "").strip()
    try:
        parsed = urlparse(raw)
    except Exception as exc:
        raise UnsafeAuthorizationURL("provider returned an unsafe authorization URL") from exc
    if (
        parsed.scheme != "https"
        or not parsed.hostname
        or parsed.username is not None
        or parsed.password is not None
    ):
        raise UnsafeAuthorizationURL("provider returned an unsafe authorization URL")
    return raw


@contextmanager
def _profile_scope(profile_home: Path):
    from agent.secret_scope import (
        build_profile_secret_scope,
        is_secret_scope_authoritative,
        reset_secret_scope,
        set_secret_scope,
    )
    from oria_core_constants import (
        get_process_oria_core_home,
        reset_oria_core_home_override,
        set_oria_core_home_override,
    )

    home = Path(profile_home).resolve()
    authoritative = (
        is_secret_scope_authoritative()
        or home != get_process_oria_core_home().resolve()
    )
    home_token = set_oria_core_home_override(home)
    secret_token = set_secret_scope(
        build_profile_secret_scope(home), authoritative=authoritative
    )
    try:
        yield
    finally:
        reset_secret_scope(secret_token)
        reset_oria_core_home_override(home_token)


def _public_status(record: _AttemptRecord) -> AuthStatus:
    return AuthStatus(attempt_id=record.attempt_id, status=record.status)


def _expire_if_needed(record: _AttemptRecord) -> None:
    if record.status == "pending" and time.time() >= record.expires_at:
        record.status = "expired"
        record.generation += 1
        record.started = None
        if record.cancelled is not None:
            record.cancelled.set()


def _lookup(
    *, profile_home: Path, provider: str, attempt_id: str
) -> _AttemptRecord:
    record = _attempts.get(_key(profile_home, provider, attempt_id))
    if record is None:
        raise AuthAttemptNotFound("authentication attempt was not found")
    _expire_if_needed(record)
    return record


def _commit_if_current(record: _AttemptRecord, generation: int, payload: object) -> bool:
    """Cross the single owner fence and persist atomically with cancellation."""
    with _attempts_lock:
        current = _attempts.get(
            _key(record.profile_home, record.provider, record.attempt_id)
        )
        if current is not record:
            return False
        _expire_if_needed(record)
        if record.status != "pending" or record.generation != generation:
            return False
        started = record.started
        if started is None:
            return False
        with _profile_scope(record.profile_home):
            started.persist(payload)
        record.status = "connected"
        record.generation += 1
        record.started = None
        return True


def _fail_if_current(record: _AttemptRecord, generation: int) -> None:
    with _attempts_lock:
        current = _attempts.get(
            _key(record.profile_home, record.provider, record.attempt_id)
        )
        if current is record:
            _expire_if_needed(record)
        if current is record and record.status == "pending" and record.generation == generation:
            record.status = "failed"
            record.generation += 1
            record.started = None


def _poll_worker(record: _AttemptRecord, generation: int) -> None:
    try:
        with _attempts_lock:
            started = record.started
        if started is None or started.poll is None:
            return
        with _profile_scope(record.profile_home):
            payload = started.poll(record.cancelled or threading.Event())
        _commit_if_current(record, generation, payload)
    except Exception:
        _fail_if_current(record, generation)


def start_provider_auth_attempt(
    *,
    profile_home: Path,
    provider: str,
    owner_id: str = "process",
    label: str | None = None,
    provider_options: dict[str, object] | None = None,
) -> AuthAttempt:
    home = Path(profile_home).resolve()
    with _profile_scope(home):
        started = _start_provider_auth(
            profile_home=home,
            provider=provider,
            label=label,
            options=provider_options,
        )
    authorization_url = _validate_authorization_url(started.authorization_url)
    now = time.time()
    expires_at = now + int(started.expires_in)
    attempt_id = secrets.token_urlsafe(18)
    record = _AttemptRecord(
        profile_home=home,
        provider=provider,
        attempt_id=attempt_id,
        owner_id=owner_id,
        started=started,
        expires_at=expires_at,
        cancelled=threading.Event(),
    )
    with _attempts_lock:
        _attempts[_key(home, provider, attempt_id)] = record
        _expire_if_needed(record)
    if started.poll is not None and record.status == "pending":
        threading.Thread(
            target=_poll_worker,
            args=(record, record.generation),
            daemon=True,
            name=f"provider-auth-{provider}-{attempt_id[:6]}",
        ).start()
    return AuthAttempt(
        attempt_id=attempt_id,
        kind=started.kind,
        authorization_url=authorization_url,
        user_code=started.user_code,
        expires_at=_iso_timestamp(expires_at),
    )


def get_provider_auth_attempt(
    *, profile_home: Path, provider: str, attempt_id: str
) -> AuthStatus:
    with _attempts_lock:
        return _public_status(
            _lookup(
                profile_home=profile_home,
                provider=provider,
                attempt_id=attempt_id,
            )
        )


def complete_provider_auth_attempt(
    *,
    profile_home: Path,
    provider: str,
    attempt_id: str,
    authorization_code: str,
) -> AuthStatus:
    with _attempts_lock:
        record = _lookup(
            profile_home=profile_home,
            provider=provider,
            attempt_id=attempt_id,
        )
        if record.status != "pending":
            return _public_status(record)
        started = record.started
        if started is None or started.complete is None:
            raise AuthCompletionNotSupported(
                "this authentication attempt does not accept an authorization code"
            )
        complete = started.complete
        generation = record.generation
    try:
        with _profile_scope(record.profile_home):
            payload = complete(authorization_code)
        _commit_if_current(record, generation, payload)
    except ProviderAuthError:
        raise
    except Exception:
        _fail_if_current(record, generation)
    with _attempts_lock:
        return _public_status(record)


def cancel_provider_auth_attempt(
    *, profile_home: Path, provider: str, attempt_id: str
) -> AuthStatus:
    with _attempts_lock:
        record = _lookup(
            profile_home=profile_home,
            provider=provider,
            attempt_id=attempt_id,
        )
        if record.status == "pending":
            record.status = "cancelled"
            record.generation += 1
            record.started = None
            if record.cancelled is not None:
                record.cancelled.set()
        return _public_status(record)


def cancel_owner_auth_attempts(*, owner_id: str) -> None:
    with _attempts_lock:
        for record in _attempts.values():
            if record.owner_id != owner_id or record.status != "pending":
                continue
            record.status = "cancelled"
            record.generation += 1
            record.started = None
            if record.cancelled is not None:
                record.cancelled.set()


def _persist(provider: str, label: str | None = None) -> Callable[[object], None]:
    def persist(payload: object) -> None:
        from oria_core_cli.auth import persist_oauth_pool_credentials

        if not isinstance(payload, dict):
            raise ProviderAuthError("provider returned an invalid authentication result")
        persist_oauth_pool_credentials(provider, payload, label=label)

    return persist


def _start_anthropic(
    label: str | None = None, options: dict[str, object] | None = None
) -> _StartedProviderAuth:
    del options
    from agent import anthropic_credentials as anthropic

    verifier, challenge = anthropic._generate_pkce()
    oauth_state = secrets.token_urlsafe(32)
    auth_url = "https://claude.ai/oauth/authorize?" + urlencode(
        {
            "code": "true",
            "client_id": anthropic._OAUTH_CLIENT_ID,
            "response_type": "code",
            "redirect_uri": anthropic._OAUTH_REDIRECT_URI,
            "scope": anthropic._OAUTH_SCOPES,
            "code_challenge": challenge,
            "code_challenge_method": "S256",
            "state": oauth_state,
        }
    )

    def complete(submitted: str) -> object:
        import urllib.request

        code, separator, received_state = str(submitted or "").strip().partition("#")
        if not code or not separator or received_state != oauth_state:
            raise ProviderAuthError("authorization code did not match this attempt")
        body = json.dumps(
            {
                "grant_type": "authorization_code",
                "client_id": anthropic._OAUTH_CLIENT_ID,
                "code": code,
                "state": received_state,
                "redirect_uri": anthropic._OAUTH_REDIRECT_URI,
                "code_verifier": verifier,
            }
        ).encode()
        result = None
        for endpoint in anthropic._OAUTH_TOKEN_URLS:
            request = urllib.request.Request(
                endpoint,
                data=body,
                headers={
                    "Content-Type": "application/json",
                    "User-Agent": anthropic._OAUTH_TOKEN_USER_AGENT,
                },
                method="POST",
            )
            try:
                with urllib.request.urlopen(request, timeout=15) as response:
                    result = json.loads(response.read().decode())
                break
            except Exception:
                continue
        if not isinstance(result, dict) or not result.get("access_token"):
            raise ProviderAuthError("authorization-code exchange failed")
        return {
            "access_token": result["access_token"],
            "refresh_token": result.get("refresh_token"),
            "expires_at_ms": int(time.time() * 1000)
            + int(result.get("expires_in", 3600)) * 1000,
        }

    return _StartedProviderAuth(
        kind="browser",
        authorization_url=auth_url,
        user_code=None,
        expires_in=600,
        poll=None,
        complete=complete,
        persist=_persist("anthropic", label),
    )


def _start_nous(
    label: str | None = None, options: dict[str, object] | None = None
) -> _StartedProviderAuth:
    from oria_core_cli import auth

    options = options or {}
    timeout_seconds = float(options.get("timeout_seconds") or 15.0)
    insecure = bool(options.get("insecure", False))
    ca_bundle = str(
        options.get("ca_bundle")
        or os.getenv("ORIA_CORE_CA_BUNDLE")
        or os.getenv("SSL_CERT_FILE")
        or ""
    ) or None
    attempt = auth._start_nous_device_code_attempt(
        portal_base_url=options.get("portal_base_url") or None,
        inference_base_url=options.get("inference_base_url") or None,
        client_id=options.get("client_id") or None,
        scope=options.get("scope") or None,
        timeout_seconds=timeout_seconds,
        insecure=insecure,
        ca_bundle=ca_bundle,
    )
    data = attempt.device_data

    def poll(_cancelled: threading.Event) -> object:
        return auth._complete_nous_device_code_attempt(attempt)

    return _StartedProviderAuth(
        kind="browser",
        authorization_url=str(data.get("verification_uri_complete") or data["verification_uri"]),
        user_code=str(data["user_code"]),
        expires_in=int(data["expires_in"]),
        poll=poll,
        complete=None,
        persist=_persist("nous", label),
    )


def _start_xai(
    label: str | None = None, options: dict[str, object] | None = None
) -> _StartedProviderAuth:
    import httpx
    from oria_core_cli import auth

    options = options or {}
    timeout_seconds = float(options.get("timeout_seconds") or 20.0)
    discovery = auth._xai_oauth_discovery(timeout_seconds)
    client = httpx.Client(
        timeout=httpx.Timeout(max(20.0, timeout_seconds)),
        headers={"Accept": "application/json"},
    )
    data = auth._xai_oauth_request_device_code(client)

    def poll(_cancelled: threading.Event) -> object:
        try:
            tokens = auth._xai_oauth_poll_device_token(
                client,
                token_endpoint=discovery["token_endpoint"],
                device_code=str(data["device_code"]),
                expires_in=int(data["expires_in"]),
                poll_interval=int(data["interval"]),
            )
        finally:
            client.close()
        return {
            "tokens": tokens,
            "discovery": discovery,
            "redirect_uri": "",
            "base_url": auth._xai_validate_inference_base_url(
                os.getenv("ORIA_CORE_XAI_BASE_URL", "").strip().rstrip("/")
                or os.getenv("XAI_BASE_URL", "").strip().rstrip("/"),
                fallback=auth.DEFAULT_XAI_OAUTH_BASE_URL,
            ),
            "last_refresh": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        }

    return _StartedProviderAuth(
        kind="browser",
        authorization_url=str(data.get("verification_uri_complete") or data["verification_uri"]),
        user_code=str(data["user_code"]),
        expires_in=int(data["expires_in"]),
        poll=poll,
        complete=None,
        persist=_persist("xai-oauth", label),
    )


def _start_codex(
    label: str | None = None, options: dict[str, object] | None = None
) -> _StartedProviderAuth:
    from oria_core_cli import auth

    issuer = "https://auth.openai.com"
    options = options or {}
    timeout_seconds = float(options.get("timeout_seconds") or 15.0)
    data = auth._codex_request_device_authorization(
        timeout_seconds=timeout_seconds
    )
    user_code = str(data["user_code"])
    expires_in = int(data["expires_in"])

    def poll(cancelled: threading.Event) -> object:
        return auth._codex_complete_device_authorization(
            data,
            cancelled=cancelled,
            timeout_seconds=timeout_seconds,
        )

    return _StartedProviderAuth(
        kind="browser",
        authorization_url=f"{issuer}/codex/device",
        user_code=user_code,
        expires_in=expires_in,
        poll=poll,
        complete=None,
        persist=_persist("openai-codex", label),
    )


def _start_minimax(
    label: str | None = None, options: dict[str, object] | None = None
) -> _StartedProviderAuth:
    import httpx
    from oria_core_cli import auth

    config = auth.PROVIDER_REGISTRY["minimax-oauth"]
    options = options or {}
    region = str(options.get("region") or "global")
    if region == "cn":
        portal_base_url = config.extra["cn_portal_base_url"]
        inference_base_url = config.extra["cn_inference_base_url"]
    else:
        portal_base_url = config.portal_base_url
        inference_base_url = config.inference_base_url
    timeout_seconds = float(options.get("timeout_seconds") or 15.0)
    verifier, challenge, state = auth._minimax_pkce_pair()
    client = httpx.Client(
        timeout=httpx.Timeout(timeout_seconds),
        headers={"Accept": "application/json"},
        follow_redirects=True,
    )
    data = auth._minimax_request_user_code(
        client,
        portal_base_url=portal_base_url,
        client_id=config.client_id,
        code_challenge=challenge,
        state=state,
    )

    def poll(_cancelled: threading.Event) -> object:
        try:
            tokens = auth._minimax_poll_token(
                client,
                portal_base_url=portal_base_url,
                client_id=config.client_id,
                user_code=str(data["user_code"]),
                code_verifier=verifier,
                expired_in=int(data["expired_in"]),
                interval_ms=data.get("interval"),
            )
        finally:
            client.close()
        now = datetime.now(timezone.utc)
        expires_at = auth._minimax_resolve_token_expiry_unix(
            int(tokens["expired_in"]), now=now
        )
        return {
            "provider": "minimax-oauth",
            "region": region,
            "portal_base_url": portal_base_url,
            "inference_base_url": inference_base_url,
            "client_id": config.client_id,
            "scope": auth.MINIMAX_OAUTH_SCOPE,
            "token_type": tokens.get("token_type", "Bearer"),
            "access_token": tokens["access_token"],
            "refresh_token": tokens["refresh_token"],
            "resource_url": tokens.get("resource_url"),
            "obtained_at": now.isoformat(),
            "expires_at": datetime.fromtimestamp(expires_at, tz=timezone.utc).isoformat(),
            "expires_in": max(0, int(expires_at - now.timestamp())),
        }

    raw_expiry = int(data["expired_in"])
    if auth._minimax_expired_in_looks_like_unix_ms(
        raw_expiry, now_ms=int(time.time() * 1000)
    ):
        expires_in = max(1, int(raw_expiry / 1000 - time.time()))
    else:
        expires_in = max(1, raw_expiry)
    return _StartedProviderAuth(
        kind="browser",
        authorization_url=str(data["verification_uri"]),
        user_code=str(data["user_code"]),
        expires_in=expires_in,
        poll=poll,
        complete=None,
        persist=_persist("minimax-oauth", label),
    )


def _start_provider_auth(
    *,
    profile_home: Path,
    provider: str,
    label: str | None = None,
    options: dict[str, object] | None = None,
) -> _StartedProviderAuth:
    del profile_home
    drivers = {
        "anthropic": _start_anthropic,
        "nous": _start_nous,
        "openai-codex": _start_codex,
        "xai-oauth": _start_xai,
        "minimax-oauth": _start_minimax,
    }
    try:
        driver = drivers[provider]
    except KeyError as exc:
        raise UnsupportedProviderAuth(
            "provider does not have a Hermes-owned authentication flow"
        ) from exc
    return driver(label, options)


def run_provider_auth_cli(
    *,
    profile_home: Path,
    provider: str,
    label: str | None = None,
    provider_options: dict[str, object] | None = None,
) -> AuthStatus:
    """Run one shared-owner attempt to completion for the interactive CLI."""
    owner_id = f"cli:{secrets.token_urlsafe(12)}"
    attempt = start_provider_auth_attempt(
        profile_home=profile_home,
        provider=provider,
        owner_id=owner_id,
        label=label,
        provider_options=provider_options,
    )
    try:
        print(f"Open: {attempt.authorization_url}")
        if attempt.user_code:
            print(f"Code: {attempt.user_code}")
            if (provider_options or {}).get("open_browser", False):
                try:
                    from oria_core_cli import auth

                    if not auth._is_remote_session() and auth._can_open_graphical_browser():
                        auth.webbrowser.open(attempt.authorization_url)
                except Exception:
                    pass
        else:
            from oria_core_cli.secret_prompt import masked_secret_prompt

            code = masked_secret_prompt("Authorization code: ").strip()
            if not code:
                return cancel_provider_auth_attempt(
                    profile_home=profile_home,
                    provider=provider,
                    attempt_id=attempt.attempt_id,
                )
            return complete_provider_auth_attempt(
                profile_home=profile_home,
                provider=provider,
                attempt_id=attempt.attempt_id,
                authorization_code=code,
            )
        while True:
            status = get_provider_auth_attempt(
                profile_home=profile_home,
                provider=provider,
                attempt_id=attempt.attempt_id,
            )
            if status.status != "pending":
                return status
            time.sleep(1)
    except KeyboardInterrupt:
        return cancel_provider_auth_attempt(
            profile_home=profile_home,
            provider=provider,
            attempt_id=attempt.attempt_id,
        )
    finally:
        cancel_owner_auth_attempts(owner_id=owner_id)

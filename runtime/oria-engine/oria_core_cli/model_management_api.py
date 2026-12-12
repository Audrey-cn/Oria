"""Narrow Profile-scoped model and provider adapters for desktop clients."""

from __future__ import annotations

import copy
from datetime import datetime, timedelta, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import threading
from typing import Literal, TypedDict
from urllib.parse import urlparse
from oria_core_cli.provider_auth_lifecycle import AuthAttempt, AuthStatus


_credential_environment_lock = threading.RLock()
_custom_provider_lock = threading.RLock()


class CustomProviderInput(TypedDict):
    name: str
    base_url: str
    api_mode: Literal["chat_completions", "anthropic_messages"]
    default_model: str
    models: list[str]
    discovery: bool


_CUSTOM_PROVIDER_FIELDS = frozenset(
    {"name", "base_url", "api_mode", "default_model", "models", "discovery"}
)
_CUSTOM_API_MODES = frozenset({"chat_completions", "anthropic_messages"})
_TERMINAL_INFERENCE_PATH = re.compile(
    r"/(?:chat/completions|responses|messages|completions)$", re.IGNORECASE
)


def _validate_custom_provider(value: object) -> CustomProviderInput:
    if not isinstance(value, dict):
        raise ValueError("custom provider input is required")
    extra = set(value) - _CUSTOM_PROVIDER_FIELDS
    if extra:
        raise ValueError(f"unsupported custom provider field: {sorted(extra)[0]}")
    name = value.get("name")
    base_url = value.get("base_url")
    api_mode = value.get("api_mode")
    default_model = value.get("default_model")
    models = value.get("models")
    discovery = value.get("discovery")
    if not isinstance(name, str) or not name.strip():
        raise ValueError("name is required")
    if not isinstance(base_url, str) or not base_url.strip():
        raise ValueError("base_url is required")
    normalized_url = _TERMINAL_INFERENCE_PATH.sub(
        "", base_url.strip().rstrip("/")
    ).rstrip("/")
    parsed = urlparse(normalized_url)
    if (
        parsed.scheme not in {"http", "https"}
        or not parsed.hostname
        or parsed.username is not None
        or parsed.password is not None
    ):
        raise ValueError("base_url must be an HTTP(S) URL without credentials")
    if api_mode not in _CUSTOM_API_MODES:
        raise ValueError("unsupported API mode")
    if not isinstance(default_model, str) or not default_model.strip():
        raise ValueError("default_model is required")
    if not isinstance(models, list) or not models:
        raise ValueError("models must be a non-empty list")
    normalized_models: list[str] = []
    for item in models:
        if not isinstance(item, str) or not item.strip():
            raise ValueError("model IDs must be non-empty strings")
        model_id = item.strip()
        if model_id in normalized_models:
            raise ValueError("model IDs must be unique")
        normalized_models.append(model_id)
    normalized_default = default_model.strip()
    if normalized_default not in normalized_models:
        raise ValueError("default_model must be present in models")
    if not isinstance(discovery, bool):
        raise ValueError("discovery must be a boolean")
    return {
        "name": name.strip(),
        "base_url": normalized_url,
        "api_mode": api_mode,
        "default_model": normalized_default,
        "models": normalized_models,
        "discovery": discovery,
    }


def _provider_key_slug(provider_key: str) -> str:
    from oria_core_cli.providers import custom_provider_slug

    return custom_provider_slug(provider_key, provider_key)


def _slug_key(raw: str) -> str:
    value = str(raw or "").strip().lower()
    return value.split(":", 1)[1] if value.startswith("custom:") else value


def _name_key(name: str) -> str:
    return re.sub(r"[^a-z0-9_-]+", "-", name.strip().lower()).strip("-_") or "custom"


def _provider_entry(provider: CustomProviderInput) -> dict[str, object]:
    return {
        "name": provider["name"],
        "api": provider["base_url"],
        "transport": provider["api_mode"],
        "default_model": provider["default_model"],
        "models": {model: {} for model in provider["models"]},
        "discover_models": provider["discovery"],
    }


def _read_profile_config(profile_home: Path) -> dict[str, object]:
    from oria_core_cli.config import read_user_config_raw

    return read_user_config_raw(Path(profile_home) / "config.yaml")


def _load_profile_config_readonly() -> dict[str, object]:
    from oria_core_cli.config import load_config_readonly

    return load_config_readonly()


def _save_profile_config(profile_home: Path, config: dict[str, object]) -> None:
    from oria_core_cli.config import _CONFIG_LOCK
    from oria_core_provider_reference import provider_config_write_guard
    from utils import atomic_roundtrip_yaml_save

    path = Path(profile_home) / "config.yaml"
    with provider_config_write_guard(
        profile_home,
        config,
        owner_lock=_CONFIG_LOCK,
        read_current=lambda: _read_profile_config(profile_home),
        intentional_provider_owner=True,
    ):
        atomic_roundtrip_yaml_save(path, config)


def _find_provider(
    config: dict[str, object], provider: str
) -> tuple[str, dict[str, object]] | None:
    providers = config.get("providers")
    if not isinstance(providers, dict):
        return None
    requested = str(provider or "").strip().lower()
    for key, entry in providers.items():
        if not isinstance(entry, dict):
            continue
        slug = _provider_key_slug(str(key))
        if requested in {str(key).strip().lower(), slug.lower()}:
            return str(key), entry
    return None


def _allocate_provider_key(config: dict[str, object], name: str) -> str:
    providers = config.get("providers")
    claimed = {
        str(key).strip().lower()
        for key in providers.keys()
    } if isinstance(providers, dict) else set()
    try:
        from oria_core_cli.auth import PROVIDER_REGISTRY

        claimed.update(str(key).strip().lower() for key in PROVIDER_REGISTRY)
    except Exception:
        pass
    base = _name_key(name)
    key = base
    suffix = 2
    while key.lower() in claimed or _provider_key_slug(key).lower() in claimed:
        key = f"{base}-{suffix}"
        suffix += 1
    return key


def _public_provider_row(
    *, profile_home: Path, provider: str, picker_context: object | None = None
) -> dict[str, object]:
    from oria_core_cli.inventory import build_model_options_payload, load_picker_context
    from oria_core_cli.provider_auth_lifecycle import _profile_scope

    with _profile_scope(profile_home):
        payload = build_model_options_payload(picker_context or load_picker_context())
    row = next(
        (item for item in payload.get("providers", []) if item.get("slug") == provider),
        None,
    )
    if row is None:
        raise RuntimeError("saved custom provider is absent from Oria Core inventory")
    return dict(row)


def _probe_custom_provider(provider: CustomProviderInput) -> dict[str, object]:
    from oria_core_cli.models import probe_api_models

    result = probe_api_models(
        None,
        provider["base_url"],
        timeout=5.0,
        api_mode=provider["api_mode"],
    )
    discovered = result.get("models")
    return {
        "ok": discovered is not None,
        "reachable": discovered is not None,
        "models": list(discovered or []),
    }


def test_custom_provider(*, provider: object) -> dict[str, object]:
    return _probe_custom_provider(_validate_custom_provider(provider))


def _provider_connection_result(
    provider: str,
    *,
    authenticated: bool,
    reachable: bool,
    message: str | None,
) -> dict[str, object]:
    return {
        "provider": provider,
        "ok": authenticated and reachable,
        "reachable": reachable,
        "authenticated": authenticated,
        "message": message,
        "checkedAt": datetime.now(timezone.utc).isoformat(),
    }


def _validated_http_endpoint(value: object) -> str:
    if not isinstance(value, str) or not value.strip():
        raise ValueError("configured provider endpoint is missing")
    endpoint = value.strip().rstrip("/")
    if re.search(r"[\s${}]", endpoint):
        raise ValueError("configured provider endpoint is unsafe")
    try:
        parsed = urlparse(endpoint)
        # Accessing ``port`` performs range and integer validation.
        parsed.port
    except ValueError as exc:
        raise ValueError("configured provider endpoint is unsafe") from exc
    if (
        parsed.scheme not in {"http", "https"}
        or not parsed.hostname
        or parsed.username is not None
        or parsed.password is not None
    ):
        raise ValueError("configured provider endpoint is unsafe")
    return endpoint


def _find_saved_provider(
    config: dict[str, object], provider: str
) -> dict[str, object] | None:
    direct = _find_provider(config, provider)
    if direct is not None:
        return direct[1]

    from oria_core_cli.config import get_compatible_custom_providers
    from oria_core_cli.providers import custom_provider_aliases

    requested = provider.strip().lower()
    for entry in get_compatible_custom_providers(config):
        if not isinstance(entry, dict):
            continue
        aliases = custom_provider_aliases(
            str(entry.get("name") or ""),
            str(entry.get("provider_key") or ""),
        )
        if requested in aliases:
            return entry
    return None


def _custom_provider_aliases_for(entry: dict[str, object]) -> set[str]:
    from oria_core_cli.providers import custom_provider_aliases

    return set(
        custom_provider_aliases(
            str(entry.get("name") or ""),
            str(entry.get("provider_key") or ""),
        )
    )


def _find_provider_delete_target(
    config: dict[str, object], provider: str
) -> tuple[str, dict[str, object], bool] | None:
    """Locate a saved custom provider across ``providers:`` dict and ``custom_providers:`` list.

    Returns ``(key, entry, is_list)``. ``key`` is the ``providers:`` dict key for
    dict entries, or the saved display identity for ``custom_providers:`` list
    rows (the durable ``provider_key`` when present, else the display ``name``).
    """
    direct = _find_provider(config, provider)
    if direct is not None:
        return direct[0], direct[1], False
    from oria_core_cli.config import get_compatible_custom_providers

    requested = provider.strip().lower()
    for entry in get_compatible_custom_providers(config):
        if not isinstance(entry, dict):
            continue
        if requested in _custom_provider_aliases_for(entry):
            identity = str(entry.get("provider_key") or entry.get("name") or "").strip()
            return identity, entry, True
    return None


def _provider_row_entry(
    config: dict[str, object], aliases: set[str], *, from_list: bool
) -> dict[str, object] | None:
    """Return the saved provider row matching ``aliases``, across both stores."""
    if from_list:
        from oria_core_cli.config import get_compatible_custom_providers

        for entry in get_compatible_custom_providers(config):
            if isinstance(entry, dict) and _custom_provider_aliases_for(entry) & aliases:
                return entry
        return None
    providers = config.get("providers")
    if isinstance(providers, dict):
        for key, entry in providers.items():
            if _provider_key_slug(str(key)).lower() in {a.lower() for a in aliases} or str(
                key
            ).strip().lower() in {a.lower() for a in aliases}:
                return entry
    return None


def _drop_provider_row(
    config: dict[str, object], aliases: set[str], *, from_list: bool
) -> None:
    """Remove a saved provider row from ``providers:`` dict or ``custom_providers:`` list."""
    if from_list:
        from oria_core_cli.config import get_compatible_custom_providers

        rows = config.get("custom_providers")
        if isinstance(rows, list):
            kept = [
                row
                for row in rows
                if not (
                    isinstance(row, dict) and _custom_provider_aliases_for(row) & aliases
                )
            ]
            config["custom_providers"] = kept
        return
    providers = config.get("providers")
    if isinstance(providers, dict):
        for key in list(providers.keys()):
            slug = _provider_key_slug(str(key)).lower()
            key_lower = str(key).strip().lower()
            if any(a.lower() in {key_lower, slug} for a in aliases):
                providers.pop(key, None)


def _derive_custom_key_env(name: str) -> str:
    slug = re.sub(r"[^A-Za-z0-9]", "_", str(name or "").upper()).strip("_")
    return f"ORIA_CORE_CUSTOM_{slug}_API_KEY"


def _persist_custom_key_env(profile_home: Path, provider: str, env_var: str) -> None:
    """Point a saved custom provider at ``env_var`` so the secret stays out of config.yaml."""
    from oria_core_cli.config import _CONFIG_LOCK

    with _CONFIG_LOCK:
        config = _read_profile_config(profile_home)
        target = _find_provider_delete_target(config, provider)
        if target is None:
            raise ValueError("unknown provider")
        key, entry, from_list = target
        if str(entry.get("key_env") or "").strip() == env_var and not entry.get("api_key"):
            return
        if from_list:
            rows = config.get("custom_providers")
            if isinstance(rows, list):
                aliases = _custom_provider_aliases_for(entry)
                new_rows = []
                changed = False
                for row in rows:
                    if (
                        isinstance(row, dict)
                        and _custom_provider_aliases_for(row) & aliases
                    ):
                        row["key_env"] = env_var
                        row.pop("api_key", None)
                        row.pop("api_key_env", None)
                        changed = True
                    new_rows.append(row)
                if changed:
                    config["custom_providers"] = new_rows
        else:
            providers = config.get("providers")
            if isinstance(providers, dict):
                found_entry = providers.get(str(key))
                if isinstance(found_entry, dict):
                    found_entry["key_env"] = env_var
                    found_entry.pop("api_key", None)
                    found_entry.pop("api_key_env", None)
        _save_profile_config(profile_home, config)


def _credential_valid_for_probe(value: object, *, min_ttl_seconds: float = 5.0) -> bool:
    if not isinstance(value, str) or not value.strip():
        return False
    try:
        expires_at = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except (TypeError, ValueError):
        return False
    if expires_at.tzinfo is None:
        expires_at = expires_at.replace(tzinfo=timezone.utc)
    return expires_at > datetime.now(timezone.utc) + timedelta(seconds=min_ttl_seconds)


def _readonly_oauth_probe_target(
    provider: str,
    *,
    definition: object | None,
) -> tuple[str | None, str, str, dict[str, str] | None, bool, bool]:
    from oria_core_cli import auth
    from oria_core_cli.auth import has_usable_secret

    state = auth.get_provider_auth_state(provider)
    if not isinstance(state, dict):
        return (None, "", "", None, False, False)

    if provider == "nous":
        api_key = str(state.get("agent_key") or "").strip()
        expires_at = state.get("agent_key_expires_at")
        env_url = auth._nous_inference_env_override()
        saved_url = auth._validate_nous_inference_url_from_network(
            state.get("inference_base_url")
        )
        base_url = str(
            env_url
            or saved_url
            or getattr(definition, "base_url", "")
            or auth.DEFAULT_NOUS_INFERENCE_URL
        ).strip()
        api_mode = "chat_completions"
    else:
        api_key = str(state.get("access_token") or "").strip()
        expires_at = state.get("expires_at")
        base_url = str(
            state.get("inference_base_url")
            or getattr(definition, "base_url", "")
            or ""
        ).strip()
        api_mode = "anthropic_messages"

    authenticated = has_usable_secret(api_key) and _credential_valid_for_probe(
        expires_at
    )
    return (
        api_key if authenticated else None,
        base_url,
        api_mode,
        None,
        authenticated,
        bool(base_url),
    )


def _saved_provider_probe_target(
    provider: str, entry: dict[str, object]
) -> tuple[str | None, str, str, dict[str, str] | None, bool]:
    from oria_core_cli.auth import has_usable_secret
    from oria_core_cli.config import get_env_value_prefer_dotenv, normalize_extra_headers

    base_url = ""
    for field in ("api", "url", "base_url"):
        value = entry.get(field)
        if isinstance(value, str) and value.strip():
            base_url = value.strip().rstrip("/")
            break
    base_url = _validated_http_endpoint(base_url)

    raw_mode = str(entry.get("transport") or entry.get("api_mode") or "chat_completions")
    api_mode = {
        "openai_chat": "chat_completions",
        "chat_completions": "chat_completions",
        "anthropic_messages": "anthropic_messages",
        "local": "chat_completions",
        "none": "chat_completions",
    }.get(raw_mode.strip().lower(), raw_mode.strip().lower())

    inline_key = str(entry.get("api_key") or "").strip()
    key_env = str(entry.get("key_env") or entry.get("api_key_env") or "").strip()
    resolved_key = inline_key if has_usable_secret(inline_key) else ""
    if not resolved_key and key_env:
        resolved_key = str(get_env_value_prefer_dotenv(key_env) or "").strip()
    explicitly_no_auth = raw_mode.strip().lower() in {"local", "none", "no_auth"}
    authenticated = has_usable_secret(resolved_key) or explicitly_no_auth
    headers = normalize_extra_headers(entry.get("extra_headers")) or None
    return (resolved_key or None, base_url, api_mode, headers, authenticated)


def _authoritative_api_key_provider_endpoint(
    provider: str,
    *,
    pconfig: object,
    definition: object | None,
    api_key: str,
    resolved_base_url: object,
    persist_zai_detected_endpoint: bool,
) -> str | None:
    """Bind named-Profile endpoint overrides to the credential authority."""
    from agent.secret_scope import get_secret, is_secret_scope_authoritative
    from oria_core_cli import auth

    if not is_secret_scope_authoritative():
        return None

    env_var = str(getattr(pconfig, "base_url_env_var", "") or "")
    env_url = str(get_secret(env_var, "") or "").strip() if env_var else ""
    process_env_url = os.environ.get(env_var, "").strip() if env_var else ""
    default_url = str(
        getattr(pconfig, "inference_base_url", "")
        or getattr(definition, "base_url", "")
        or ""
    ).strip()
    resolved_url = str(resolved_base_url or "").strip().rstrip("/")
    process_bound_url = process_env_url.rstrip("/")
    if provider == "lmstudio" and process_bound_url:
        process_bound_url = auth._normalize_lmstudio_runtime_base_url(process_bound_url)
    elif provider == "actual" and process_bound_url:
        process_bound_url = auth.normalize_actual_base_url(process_bound_url)
    if not env_url and (not process_bound_url or resolved_url != process_bound_url):
        return None

    if provider in {"kimi-coding", "kimi-coding-cn"}:
        base_url = auth._resolve_kimi_base_url(api_key, default_url, env_url)
    elif provider == "zai":
        base_url = auth._resolve_zai_base_url(
            api_key,
            default_url,
            env_url,
            persist_detected_endpoint=persist_zai_detected_endpoint,
        )
    else:
        base_url = env_url or default_url
    if provider == "lmstudio":
        base_url = auth._normalize_lmstudio_runtime_base_url(base_url)
    elif provider == "actual":
        base_url = auth.normalize_actual_base_url(base_url)
    return base_url.strip().rstrip("/")


def _builtin_provider_probe_target(
    provider: str,
) -> tuple[str | None, str, str, dict[str, str] | None, bool, bool]:
    from oria_core_cli import auth
    from oria_core_cli.auth import has_usable_secret
    from oria_core_cli.providers import (
        ORIA_CORE_OVERLAYS,
        TRANSPORT_TO_API_MODE,
        get_provider,
    )

    pconfig = auth.PROVIDER_REGISTRY.get(provider)
    definition = get_provider(provider, allow_network=False)
    if pconfig is None and definition is None:
        raise LookupError("model provider not found")

    auth_type = str(
        getattr(pconfig, "auth_type", "")
        or getattr(definition, "auth_type", "")
        or "api_key"
    )
    creds: dict[str, object]
    is_keyless = getattr(ORIA_CORE_OVERLAYS.get(provider), "keyless", False)
    if provider in {"nous", "minimax-oauth"}:
        return _readonly_oauth_probe_target(provider, definition=definition)
    elif provider == "openai-codex":
        creds = auth.resolve_codex_runtime_credentials(refresh_if_expiring=False)
    elif provider == "xai-oauth":
        creds = auth.resolve_xai_oauth_runtime_credentials(refresh_if_expiring=False)
    elif provider == "qwen-oauth":
        creds = auth.resolve_qwen_runtime_credentials(refresh_if_expiring=False)
    elif auth_type == "api_key" and pconfig is not None:
        if provider == "zai":
            creds = auth.resolve_api_key_provider_credentials(
                provider,
                persist_zai_detected_endpoint=False,
            )
        else:
            creds = auth.resolve_api_key_provider_credentials(provider)
    elif provider == "openrouter":
        from oria_core_cli.runtime_provider import _resolve_openrouter_runtime

        creds = _resolve_openrouter_runtime(requested_provider=provider)
    else:
        return (None, "", "", None, False, False)

    api_key = creds.get("api_key")
    if callable(api_key):
        api_key = api_key()
    api_key = str(api_key or "").strip()
    if auth_type == "api_key" and pconfig is not None:
        authoritative_endpoint = _authoritative_api_key_provider_endpoint(
            provider,
            pconfig=pconfig,
            definition=definition,
            api_key=api_key,
            resolved_base_url=creds.get("base_url"),
            persist_zai_detected_endpoint=False,
        )
        if authoritative_endpoint is not None:
            creds = {**creds, "base_url": authoritative_endpoint}
    base_url = str(
        creds.get("base_url")
        or getattr(pconfig, "inference_base_url", "")
        or getattr(definition, "base_url", "")
        or ""
    ).strip().rstrip("/")
    transport = str(getattr(definition, "transport", "") or "")
    api_mode = str(
        creds.get("api_mode")
        or TRANSPORT_TO_API_MODE.get(transport)
        or ("anthropic_messages" if provider in {"anthropic", "minimax-oauth"} else "chat_completions")
    )
    no_auth = is_keyless or provider in {"lmstudio"} or (
        provider == "actual" and urlparse(base_url).hostname in {"localhost", "127.0.0.1", "::1"}
    )
    authenticated = has_usable_secret(api_key) or no_auth
    probe_supported = api_mode in {"chat_completions", "anthropic_messages"} and bool(base_url)
    return (api_key or None, base_url, api_mode, None, authenticated, probe_supported)


def test_provider_connection(*, profile_home: Path, provider: str) -> dict[str, object]:
    """Live-probe one already configured provider without mutating its Profile."""
    if (
        not isinstance(provider, str)
        or not provider
        or provider != provider.strip()
        or provider != provider.lower()
    ):
        raise ValueError("provider must be a canonical Oria Core slug")

    from oria_core_cli.provider_auth_lifecycle import _profile_scope
    from oria_core_cli.providers import normalize_provider

    with _profile_scope(profile_home):
        config = _load_profile_config_readonly()
        saved_entry = _find_saved_provider(config, provider)

        model = config.get("model")
        selected_provider = (
            str(model.get("provider") or "").strip().lower()
            if isinstance(model, dict)
            else ""
        )
        if saved_entry is None and normalize_provider(provider) != provider:
            try:
                from oria_core_cli.auth import PROVIDER_REGISTRY

                if provider not in PROVIDER_REGISTRY:
                    raise ValueError("provider must be a canonical Oria Core slug")
            except ImportError:
                raise ValueError("provider must be a canonical Oria Core slug")

        if isinstance(saved_entry, dict):
            try:
                api_key, base_url, api_mode, headers, authenticated = (
                    _saved_provider_probe_target(provider, saved_entry)
                )
            except ValueError:
                return _provider_connection_result(
                    provider,
                    authenticated=False,
                    reachable=False,
                    message="Provider endpoint is not configured",
                )
            probe_supported = api_mode in {"chat_completions", "anthropic_messages"}
        else:
            try:
                api_key, base_url, api_mode, headers, authenticated, probe_supported = (
                    _builtin_provider_probe_target(provider)
                )
            except LookupError:
                raise
            except Exception:
                if selected_provider != provider:
                    raise LookupError("model provider not found")
                return _provider_connection_result(
                    provider,
                    authenticated=False,
                    reachable=False,
                    message="Provider credentials are not configured",
                )
            if selected_provider == provider and isinstance(model, dict):
                configured_url = model.get("base_url")
                if isinstance(configured_url, str) and configured_url.strip():
                    try:
                        configured_url = _validated_http_endpoint(configured_url)
                    except ValueError:
                        return _provider_connection_result(
                            provider,
                            authenticated=authenticated,
                            reachable=False,
                            message="Provider endpoint is not configured",
                        )
                    base_url = configured_url
                configured_mode = model.get("api_mode")
                if isinstance(configured_mode, str) and configured_mode.strip():
                    api_mode = configured_mode.strip().lower()
                    probe_supported = api_mode in {
                        "chat_completions",
                        "anthropic_messages",
                    }
            if not authenticated and selected_provider != provider:
                raise LookupError("model provider not found")

        if not probe_supported:
            return _provider_connection_result(
                provider,
                authenticated=authenticated,
                reachable=False,
                message="Provider transport does not support a live probe",
            )

        try:
            base_url = _validated_http_endpoint(base_url)
        except ValueError:
            return _provider_connection_result(
                provider,
                authenticated=authenticated,
                reachable=False,
                message="Provider endpoint is not configured",
            )

        snapshot_authenticated = authenticated
        try:
            from oria_core_cli.models import probe_api_models

            result = probe_api_models(
                api_key,
                base_url,
                timeout=5.0,
                api_mode=api_mode,
                request_headers=headers,
            )
            # An endpoint that answered at the HTTP level (even 401/403) is
            # transport-reachable; only fetch success (models) or an answered
            # probe makes reachable true. Unauthorized is reported separately
            # via `authenticated`.
            reachable = result.get("models") is not None or result.get("responded") is True
            # Live credential acceptance: when the server answered but returned
            # no catalog (e.g. 401/403), the configured token was rejected
            # (expired or invalid). Downgrade authenticated even when a local key
            # exists, so the UI does not show a valid green for a dead token.
            # This is downgrade-only: a valid 200-with-catalog and the local
            # no-auth / unsupported cases keep their snapshot value.
            live_rejected = (
                result.get("responded") is True and result.get("models") is None
            )
            if live_rejected:
                authenticated = False
        except Exception:
            return _provider_connection_result(
                provider,
                authenticated=authenticated,
                reachable=False,
                message="Provider endpoint probe failed",
            )
        message: str | None
        if not reachable:
            message = "Provider endpoint is unreachable"
        elif not authenticated:
            message = (
                "Provider credentials were rejected or expired"
                if live_rejected and snapshot_authenticated
                else "Provider credentials are not configured"
            )
        else:
            message = None
        return _provider_connection_result(
            provider,
            authenticated=authenticated,
            reachable=reachable,
            message=message,
        )


def upsert_custom_provider(
    *,
    profile_home: Path,
    provider: object,
    existing_provider: str | None = None,
    picker_context: object | None = None,
) -> dict[str, object]:
    validated = _validate_custom_provider(provider)
    from oria_core_provider_reference import provider_reference_fence

    with provider_reference_fence(profile_home), _custom_provider_lock:
        config = _read_profile_config(profile_home)
        existing = _find_provider(config, existing_provider or "") if existing_provider else None
        if existing_provider and existing is None:
            raise LookupError("custom provider not found")
        provider_key = existing[0] if existing else _allocate_provider_key(config, validated["name"])
        providers = config.get("providers")
        if not isinstance(providers, dict):
            providers = {}
        previous = providers.get(provider_key)
        previous_entry = copy.deepcopy(previous)
        # This surface owns only its safe fields. Preserve any non-secret
        # credential indirection already attached through Task 2, but never
        # accept or materialize a secret in this payload.
        entry = _provider_entry(validated)
        if isinstance(previous, dict):
            for field in ("key_env", "api_key", "extra_headers"):
                if field in previous:
                    entry[field] = copy.deepcopy(previous[field])
        providers[provider_key] = entry
        config["providers"] = providers
        _save_profile_config(profile_home, config)
        try:
            return _public_provider_row(
                profile_home=profile_home,
                provider=provider_key,
                picker_context=picker_context,
            )
        except Exception:
            # Roll back only the exact entry this attempt wrote. An unrelated
            # config owner can commit while inventory projection runs; a stale
            # whole-document restore would erase that valid concurrent write.
            from oria_core_provider_reference import mutate_profile_config
            from utils import atomic_roundtrip_yaml_save

            def _rollback(current):
                current_providers = current.get("providers")
                if (
                    isinstance(current_providers, dict)
                    and current_providers.get(provider_key) == entry
                ):
                    if isinstance(previous_entry, dict):
                        current_providers[provider_key] = previous_entry
                    else:
                        current_providers.pop(provider_key, None)

            mutate_profile_config(
                profile_home,
                _rollback,
                read_current=lambda: _read_profile_config(profile_home),
                write_current=lambda current: atomic_roundtrip_yaml_save(
                    Path(profile_home) / "config.yaml", current
                ),
            )
            raise


def _matches_provider(value: object, aliases: set[str]) -> bool:
    return isinstance(value, str) and value.strip().lower() in aliases


def _session_reference_rows(profile_home: Path, aliases: set[str]) -> list[dict[str, object]]:
    from oria_core_state import SessionDB

    db_path = Path(profile_home) / "state.db"
    if not db_path.exists():
        return []
    db = SessionDB(db_path=db_path)
    matches: list[dict[str, object]] = []
    try:
        offset = 0
        while True:
            rows = db.list_sessions_rich(
                limit=500,
                offset=offset,
                include_children=True,
                include_archived=True,
                project_compression_tips=False,
            )
            if not rows:
                break
            for row in rows:
                raw = row.get("model_config")
                try:
                    model_config = json.loads(raw) if isinstance(raw, str) else raw
                except (TypeError, json.JSONDecodeError):
                    model_config = {}
                runtime_lock = (
                    model_config.get("browser_model_lock")
                    if isinstance(model_config, dict)
                    else None
                )
                if isinstance(model_config, dict) and (
                    _matches_provider(model_config.get("provider"), aliases)
                    or (
                        isinstance(runtime_lock, dict)
                        and _matches_provider(runtime_lock.get("provider"), aliases)
                    )
                ):
                    matches.append(
                        {"id": row.get("id"), "model_config": copy.deepcopy(raw)}
                    )
            offset += len(rows)
    finally:
        db.close()
    return matches


def _automation_reference_rows(profile_home: Path, aliases: set[str]) -> list[dict[str, object]]:
    from cron.jobs import load_jobs, use_cron_store

    with use_cron_store(profile_home):
        jobs = load_jobs()
    return [
        copy.deepcopy(job) for job in jobs
        if isinstance(job, dict)
        and (
            _matches_provider(job.get("provider"), aliases)
            or _matches_provider(job.get("provider_snapshot"), aliases)
        )
    ]


def _fallback_references(config: dict[str, object], aliases: set[str]) -> list[dict]:
    from oria_core_cli.fallback_config import get_fallback_chain

    rows = get_fallback_chain(config)
    return [
        copy.deepcopy(row) for row in rows
        if isinstance(row, dict) and _matches_provider(row.get("provider"), aliases)
    ]


def _auxiliary_references(config: dict[str, object], aliases: set[str]) -> list[str]:
    auxiliary = config.get("auxiliary")
    if not isinstance(auxiliary, dict):
        return []
    return [
        str(name) for name, row in auxiliary.items()
        if isinstance(row, dict) and _matches_provider(row.get("provider"), aliases)
    ]


def _config_reference_state(
    config: dict[str, object], aliases: set[str]
) -> dict[str, object]:
    model_cfg = config.get("model")
    profile_default = (
        copy.deepcopy(model_cfg)
        if isinstance(model_cfg, dict)
        and _matches_provider(model_cfg.get("provider"), aliases)
        else None
    )
    auxiliary = config.get("auxiliary")
    auxiliary_rows = {
        str(name): copy.deepcopy(row)
        for name, row in auxiliary.items()
        if isinstance(auxiliary, dict)
        and isinstance(row, dict)
        and _matches_provider(row.get("provider"), aliases)
    } if isinstance(auxiliary, dict) else {}
    return {
        "profile_default": profile_default,
        "fallbacks": _fallback_references(config, aliases),
        "auxiliary": auxiliary_rows,
    }


def _delete_snapshot(*, profile_home: Path, provider: str) -> dict[str, object]:
    config = _read_profile_config(profile_home)
    target = _find_provider_delete_target(config, provider)
    if target is None:
        raise LookupError("custom provider not found")
    key, entry, from_list = target
    slug = key
    aliases = {key.lower(), _provider_key_slug(key).lower()}
    if from_list:
        aliases |= _custom_provider_aliases_for(entry)
    sessions = _session_reference_rows(profile_home, aliases)
    automations = _automation_reference_rows(profile_home, aliases)
    config_references = _config_reference_state(config, aliases)
    fallbacks = config_references["fallbacks"]
    auxiliary = config_references["auxiliary"]
    profile_default = config_references["profile_default"] is not None
    revision_state = {
        "provider": slug,
        "entry": entry,
        "profile_default": profile_default,
        "sessions": sessions,
        "automations": automations,
        "config_references": config_references,
    }
    revision = hashlib.sha256(
        json.dumps(revision_state, sort_keys=True, default=str).encode("utf-8")
    ).hexdigest()
    return {
        "provider": slug,
        "profile_default": profile_default,
        "session_count": len(sessions),
        "automation_count": len(automations),
        "fallback_count": len(fallbacks),
        "auxiliary_count": len(auxiliary),
        "requires_confirmation": bool(
            profile_default or sessions or automations or fallbacks or auxiliary
        ),
        "revision": revision,
        "_key": key,
        "_entry": entry,
        "_from_list": from_list,
        "_sessions": sessions,
        "_automations": automations,
        "_aliases": aliases,
        "_config_references": config_references,
    }


def preflight_delete_custom_provider(
    *, profile_home: Path, provider: str
) -> dict[str, object]:
    snapshot = _delete_snapshot(profile_home=profile_home, provider=provider)
    return {key: value for key, value in snapshot.items() if not key.startswith("_")}


def _remove_config_references(config: dict[str, object], aliases: set[str]) -> None:
    model_cfg = config.get("model")
    if isinstance(model_cfg, dict) and _matches_provider(model_cfg.get("provider"), aliases):
        for field in ("provider", "base_url", "api_key", "key_env", "api_mode"):
            model_cfg.pop(field, None)

    from oria_core_cli.fallback_cmd import _read_chain, _write_chain

    chain = _read_chain(config)
    kept = [row for row in chain if not _matches_provider(row.get("provider"), aliases)]
    if len(kept) != len(chain):
        _write_chain(config, kept)

    auxiliary = config.get("auxiliary")
    if isinstance(auxiliary, dict):
        for row in auxiliary.values():
            if isinstance(row, dict) and _matches_provider(row.get("provider"), aliases):
                for field in ("provider", "base_url", "api_key", "key_env", "api_mode"):
                    row.pop(field, None)


def _clear_session_references_if_exact(
    profile_home: Path,
    aliases: set[str],
    expected: list[dict[str, object]],
) -> None:
    if not expected:
        return
    from oria_core_state import SessionDB

    db = SessionDB(db_path=Path(profile_home) / "state.db")
    expected_by_id = {str(row["id"]): row.get("model_config") for row in expected}
    try:
        def _do(conn):
            placeholders = ",".join("?" for _ in expected_by_id)
            rows = conn.execute(
                f"SELECT id, model_config FROM sessions WHERE id IN ({placeholders})",
                tuple(expected_by_id),
            ).fetchall()
            current = {str(row["id"]): row["model_config"] for row in rows}
            if current != expected_by_id:
                raise RuntimeError("stale_preflight")
            for session_id, raw in expected_by_id.items():
                try:
                    model_config = json.loads(raw) if isinstance(raw, str) else raw
                except (TypeError, json.JSONDecodeError):
                    model_config = {}
                if not isinstance(model_config, dict):
                    raise RuntimeError("stale_preflight")
                if _matches_provider(model_config.get("provider"), aliases):
                    for field in ("provider", "base_url", "api_mode"):
                        model_config.pop(field, None)
                runtime_lock = model_config.get("browser_model_lock")
                if isinstance(runtime_lock, dict) and _matches_provider(
                    runtime_lock.get("provider"), aliases
                ):
                    model_config.pop("browser_model_lock", None)
                merged = json.dumps(model_config) if model_config else None
                conn.execute(
                    "UPDATE sessions SET model_config = ? WHERE id = ?",
                    (merged, session_id),
                )

        db._execute_write(_do)
    finally:
        db.close()


def _clear_automation_references_if_exact(
    profile_home: Path,
    aliases: set[str],
    expected: list[dict[str, object]],
) -> None:
    if not expected:
        return
    from cron.jobs import _jobs_lock, load_jobs, save_jobs, use_cron_store

    with use_cron_store(profile_home):
        with _jobs_lock():
            jobs = load_jobs()
            current = [
                copy.deepcopy(job)
                for job in jobs
                if isinstance(job, dict)
                and (
                    _matches_provider(job.get("provider"), aliases)
                    or _matches_provider(job.get("provider_snapshot"), aliases)
                )
            ]
            if current != expected:
                raise RuntimeError("stale_preflight")
            for job in jobs:
                if not isinstance(job, dict):
                    continue
                provider_match = _matches_provider(job.get("provider"), aliases)
                snapshot_match = _matches_provider(job.get("provider_snapshot"), aliases)
                if provider_match or snapshot_match:
                    if provider_match:
                        job["provider"] = None
                    if snapshot_match:
                        job["provider_snapshot"] = None
                    job["base_url"] = None
            save_jobs(jobs)


def _key_env_is_shared(
    config: dict[str, object], *, deleting_key: str, key_env: str
) -> bool:
    providers = config.get("providers")
    custom_shared = bool(
        isinstance(providers, dict)
        and any(
            str(key) != deleting_key
            and isinstance(entry, dict)
            and str(entry.get("key_env") or "").strip() == key_env
            for key, entry in providers.items()
        )
    )
    if custom_shared:
        return True
    from oria_core_cli.auth import PROVIDER_REGISTRY

    return any(
        key_env in tuple(provider.api_key_env_vars or ())
        for provider in PROVIDER_REGISTRY.values()
    )


def delete_custom_provider(
    *, profile_home: Path, provider: str, revision: str, confirm: bool
) -> dict[str, object]:
    from oria_core_provider_reference import provider_reference_fence

    with provider_reference_fence(profile_home), _custom_provider_lock:
        snapshot = _delete_snapshot(profile_home=profile_home, provider=provider)
        if not isinstance(revision, str) or revision != snapshot["revision"]:
            raise RuntimeError("stale_preflight")
        if snapshot["requires_confirmation"] and not confirm:
            raise PermissionError("confirmation required")
        aliases = snapshot["_aliases"]
        from_list = snapshot["_from_list"]

        # Keep the provider row as a durable retry anchor until every
        # dependent owner has committed its cleanup. Each owner is compared
        # against the exact preflight record immediately before mutation.
        from oria_core_cli.config import _CONFIG_LOCK

        with _CONFIG_LOCK:
            config = _read_profile_config(profile_home)
            found = _provider_row_entry(config, aliases, from_list=from_list)
            if (
                found != snapshot["_entry"]
                or _config_reference_state(config, aliases)
                != snapshot["_config_references"]
            ):
                raise RuntimeError("stale_preflight")
            _remove_config_references(config, aliases)
            _save_profile_config(profile_home, config)

        _clear_session_references_if_exact(
            profile_home, aliases, snapshot["_sessions"]
        )
        _clear_automation_references_if_exact(
            profile_home, aliases, snapshot["_automations"]
        )

        # A new reference added while dependent owners were being cleaned must
        # keep the provider recoverable. Re-snapshot all owners immediately
        # before the final provider-row removal.
        final = _delete_snapshot(profile_home=profile_home, provider=provider)
        if (
            final["_entry"] != snapshot["_entry"]
            or final["profile_default"]
            or final["session_count"]
            or final["automation_count"]
            or final["fallback_count"]
            or final["auxiliary_count"]
        ):
            raise RuntimeError("stale_preflight")

        with _CONFIG_LOCK:
            config = _read_profile_config(profile_home)
            found = _provider_row_entry(config, aliases, from_list=from_list)
            empty_references = {
                "profile_default": None,
                "fallbacks": [],
                "auxiliary": {},
            }
            if (
                found != snapshot["_entry"]
                or _config_reference_state(config, aliases) != empty_references
            ):
                raise RuntimeError("stale_preflight")
            remaining_config = copy.deepcopy(config)
            _drop_provider_row(remaining_config, aliases, from_list=from_list)

        # Keep the provider row as the retry anchor until credential cleanup
        # succeeds. Sharing is evaluated against the authority that will
        # remain after deletion, including built-in provider mappings.
        entry = snapshot["_entry"]
        key_env = (
            str(entry.get("key_env") or "").strip()
            if isinstance(entry, dict)
            else ""
        )
        if key_env:
            from oria_core_cli.credential_lifecycle import remove_provider_env_credential
            from oria_core_cli.provider_auth_lifecycle import _profile_scope
            from oria_core_constants import get_process_oria_core_home

            if not _key_env_is_shared(
                remaining_config,
                deleting_key=str(snapshot["_key"]),
                key_env=key_env,
            ):
                launch = (
                    Path(profile_home).resolve()
                    == get_process_oria_core_home().resolve()
                )
                with _profile_scope(profile_home):
                    remove_provider_env_credential(
                        key_env,
                        update_process_env=launch,
                    )

        with _CONFIG_LOCK:
            config = _read_profile_config(profile_home)
            found = _provider_row_entry(config, aliases, from_list=from_list)
            empty_references = {
                "profile_default": None,
                "fallbacks": [],
                "auxiliary": {},
            }
            if (
                found != snapshot["_entry"]
                or _config_reference_state(config, aliases) != empty_references
            ):
                raise RuntimeError("stale_preflight")
            _drop_provider_row(config, aliases, from_list=from_list)
            _save_profile_config(profile_home, config)
        return {"provider": snapshot["provider"], "deleted": True}


def _copyable_provider_entry(entry: dict[str, object]) -> dict[str, object]:
    allowed = {
        "name", "api", "url", "base_url", "transport", "api_mode",
        "default_model", "model", "models", "discover_models", "context_length",
    }
    return copy.deepcopy({key: value for key, value in entry.items() if key in allowed})


def _has_private_provider_config(entry: dict[str, object] | None) -> bool:
    return bool(
        isinstance(entry, dict)
        and (
            str(entry.get("api_key") or "").strip()
            or entry.get("extra_headers")
        )
    )


def _profile_secret(profile_home: Path, env_var: str) -> str:
    from agent.secret_scope import build_profile_secret_scope

    # Profile copy is a durable-file operation. Runtime secret resolution
    # intentionally falls back to process-level injection when multiplexing is
    # off; using it here could mistake the launch process's key for a named
    # Profile credential. Read the exact Profile-owned .env mapping instead.
    return str(build_profile_secret_scope(profile_home, include_vault=False).get(env_var) or "")


def _copy_provider_plan(
    *, source_home: Path, target_home: Path, provider: str
) -> tuple[dict[str, object], dict[str, object] | None, str, str, str]:
    source = _find_provider(_read_profile_config(source_home), provider)
    canonical = _slug_key(provider)
    if source is None:
        return (
            {
                "provider": canonical,
                "ok": False,
                "error": "source_provider_missing",
                "credential_effect": "unchanged",
            },
            None,
            "",
            "",
            "",
        )
    key, raw_entry = source
    canonical = key
    entry = _copyable_provider_entry(raw_entry)
    target = _find_provider(_read_profile_config(target_home), canonical)
    if target is not None and _copyable_provider_entry(target[1]) != entry:
        return (
            {
                "provider": canonical,
                "ok": False,
                "error": "target_provider_conflict",
                "credential_effect": "unchanged",
            },
            None,
            key,
            "",
            "",
        )
    source_key_env = str(raw_entry.get("key_env") or "").strip()
    target_key_env = (
        str(target[1].get("key_env") or "").strip() if target is not None else source_key_env
    )
    if target is None and source_key_env:
        entry["key_env"] = source_key_env
    source_secret = (
        _profile_secret(source_home, source_key_env) if source_key_env else ""
    )
    target_secret = (
        _profile_secret(target_home, target_key_env) if target_key_env else ""
    )
    target_private = _has_private_provider_config(target[1] if target else None)
    if (target_key_env and target_secret) or target_private:
        effect = "unchanged"
    elif target_key_env and source_secret:
        effect = "copied_by_oria_core"
    elif source_key_env or _has_private_provider_config(raw_entry):
        effect = "requires_auth"
    else:
        effect = "unchanged"
    return (
        {"provider": canonical, "ok": True, "credential_effect": effect},
        entry,
        key,
        source_secret,
        target_key_env,
    )


def preflight_copy_profile_providers(
    *, source_home: Path, target_home: Path, providers: list[str]
) -> dict[str, object]:
    results: list[dict[str, object]] = []
    for provider in providers:
        try:
            public = _copy_provider_plan(
                source_home=source_home,
                target_home=target_home,
                provider=provider,
            )[0]
        except Exception:
            public = {
                "provider": _slug_key(provider),
                "ok": False,
                "error": "copy_failed",
                "credential_effect": "unchanged",
            }
        results.append(public)
    return {"providers": results, "continuous_sync": False}


def copy_profile_providers(
    *, source_home: Path, target_home: Path, providers: list[str]
) -> dict[str, object]:
    results: list[dict[str, object]] = []
    for provider in providers:
        try:
            public, entry, key, secret, target_key_env = _copy_provider_plan(
                source_home=source_home,
                target_home=target_home,
                provider=provider,
            )
            if not public["ok"]:
                results.append(public)
                continue
            from oria_core_provider_reference import mutate_profile_config

            def _copy_entry(config):
                target_providers = config.get("providers")
                if not isinstance(target_providers, dict):
                    target_providers = {}
                existing = _find_provider(config, key)
                if (
                    existing is not None
                    and _copyable_provider_entry(existing[1]) != entry
                ):
                    raise RuntimeError("target provider changed after copy preflight")
                if existing is None:
                    target_providers[key] = entry
                    config["providers"] = target_providers

            mutate_profile_config(
                target_home,
                _copy_entry,
                read_current=lambda: _read_profile_config(target_home),
            )
            if public["credential_effect"] == "copied_by_oria_core":
                from oria_core_cli.credential_lifecycle import save_provider_env_credential
                from oria_core_cli.provider_auth_lifecycle import _profile_scope
                from oria_core_constants import get_process_oria_core_home

                launch = Path(target_home).resolve() == get_process_oria_core_home().resolve()
                try:
                    with _profile_scope(target_home):
                        save_provider_env_credential(
                            target_key_env,
                            secret,
                            update_process_env=launch,
                        )
                except Exception:
                    # Credential writes are idempotent, but a caller can lose
                    # the response after the durable owner committed. Observe
                    # the exact target Profile before classifying the outcome.
                    if _profile_secret(target_home, target_key_env) != secret:
                        raise
            results.append(public)
        except Exception:
            results.append(
                {
                    "provider": _slug_key(provider),
                    "ok": False,
                    "error": "copy_failed",
                    "credential_effect": "unchanged",
                }
            )
    return {"providers": results, "continuous_sync": False}


def save_provider_key(
    *,
    profile_home: Path,
    provider: str,
    api_key: str,
    vault_backed: bool = False,
    picker_context: object | None = None,
) -> dict[str, object]:
    from agent.secret_scope import (
        build_profile_secret_scope,
        is_secret_scope_authoritative,
        reset_secret_scope,
        set_secret_scope,
    )
    from oria_core_cli.auth import PROVIDER_REGISTRY
    from oria_core_cli.config import is_managed
    from oria_core_cli.credential_lifecycle import save_provider_env_credential
    from oria_core_cli.inventory import build_models_payload, load_picker_context
    from oria_core_cli.provider_auth_lifecycle import _profile_scope
    from oria_core_constants import get_process_oria_core_home

    from agent.desktop_vault import vault_profile_for_home
    vault_backed = vault_backed or vault_profile_for_home(profile_home) is not None
    provider = str(provider or "").strip()
    secret = str(api_key or "").strip()
    if not provider or not secret:
        raise ValueError("provider and api_key are required")
    config = PROVIDER_REGISTRY.get(provider)
    if config is None:
        # Saved custom provider: resolve its credential target (key_env). If the
        # entry holds an inline api_key (or none), migrate it to an env reference
        # so the secret never lands in config.yaml.
        with _profile_scope(profile_home):
            doc = _read_profile_config(profile_home)
        target = _find_provider_delete_target(doc, provider)
        if target is None:
            raise ValueError("unknown provider")
        _key, entry, _from_list = target
        env_var = str(entry.get("key_env") or "").strip()
        if not env_var:
            env_var = _derive_custom_key_env(str(entry.get("name") or provider))
        display_name = str(entry.get("name") or provider)
    else:
        if config.auth_type != "api_key" or not config.api_key_env_vars:
            raise ValueError("provider does not accept an API key")
        env_var = config.api_key_env_vars[0]
        display_name = config.name
    launch_profile = Path(profile_home).resolve() == get_process_oria_core_home().resolve()
    with _credential_environment_lock:
        with _profile_scope(profile_home):
            if is_managed():
                raise PermissionError("managed credentials are read-only")
            if vault_backed:
                from oria_core_cli.credential_lifecycle import update_vault_credential
                update_vault_credential(env_var, secret)
            elif launch_profile:
                save_provider_env_credential(env_var, secret)
            else:
                save_provider_env_credential(
                    env_var, secret, update_process_env=False
                )
            if config is None:
                _persist_custom_key_env(profile_home, provider, env_var)
            # _profile_scope was installed before the durable .env update.
            # Rebuild it so inventory sees the new Profile value without ever
            # copying a named Profile secret into process-global os.environ.
            secret_token = set_secret_scope(
                build_profile_secret_scope(Path(profile_home)),
                authoritative=is_secret_scope_authoritative(),
            )
            try:
                payload = build_models_payload(
                    picker_context or load_picker_context(),
                    picker_hints=True,
                    max_models=50,
                )
            finally:
                reset_secret_scope(secret_token)
    row = next(
        (item for item in payload.get("providers", []) if item.get("slug") == provider),
        None,
    )
    if row is None:
        row = {
            "slug": provider,
            "name": display_name,
            "is_current": False,
            "models": [],
            "total_models": 0,
        }
    result = dict(row)
    result["authenticated"] = True
    return result



def disconnect_provider(*, profile_home: Path, provider: str, vault_backed: bool = False) -> dict[str, object]:
    from oria_core_cli.auth import PROVIDER_REGISTRY, clear_provider_auth
    from oria_core_cli.credential_lifecycle import remove_provider_env_credential
    from oria_core_cli.provider_auth_lifecycle import _profile_scope
    from oria_core_constants import get_process_oria_core_home

    from agent.desktop_vault import vault_profile_for_home
    vault_backed = vault_backed or vault_profile_for_home(profile_home) is not None
    provider = str(provider or "").strip()
    if not provider:
        raise ValueError("provider is required")
    config = PROVIDER_REGISTRY.get(provider)
    env_vars = tuple(getattr(config, "api_key_env_vars", ()) or ())
    launch_profile = Path(profile_home).resolve() == get_process_oria_core_home().resolve()
    with _credential_environment_lock:
        with _profile_scope(profile_home):
            if vault_backed and config is None:
                target = _find_provider_delete_target(_read_profile_config(profile_home), provider)
                if target and target[1].get("key_env"):
                    env_vars = (target[1]["key_env"],)
            if vault_backed:
                from oria_core_cli.config import require_env_writable, validate_env_var_name_for_write
                for env_var in env_vars:
                    validate_env_var_name_for_write(env_var)
                    require_env_writable(env_var, "remove")
            found = False
            for env_var in env_vars:
                if vault_backed:
                    from oria_core_cli.credential_lifecycle import update_vault_credential
                    removal = update_vault_credential(env_var, None)
                elif launch_profile:
                    removal = remove_provider_env_credential(env_var)
                else:
                    removal = remove_provider_env_credential(
                        env_var, update_process_env=False
                    )
                found = bool(
                    removal.get("found")
                ) or found
            found = clear_provider_auth(provider) or found
            if provider == "copilot":
                # Copilot can be re-seeded from ``gh auth token`` or any of
                # three ambient environment variables even after its saved
                # Hermes credential is cleared. The env-var sources were
                # suppressed by ``remove_provider_env_credential`` above;
                # suppress the remaining gh CLI source without mutating the
                # user's gh CLI login.
                from oria_core_cli.auth import suppress_credential_source

                suppress_credential_source(provider, "gh_cli")
                found = True
    if not found:
        raise LookupError("no credentials found for provider")
    return {
        "slug": provider,
        "name": config.name if config is not None else provider,
        "disconnected": True,
    }


def start_provider_auth(
    *, profile_home: Path, provider: str, owner_id: str = "gateway"
) -> AuthAttempt:
    from oria_core_cli.provider_auth_lifecycle import start_provider_auth_attempt

    return start_provider_auth_attempt(
        profile_home=profile_home, provider=provider, owner_id=owner_id
    )


def get_provider_auth_status(
    *, profile_home: Path, provider: str, attempt_id: str
) -> AuthStatus:
    from oria_core_cli.provider_auth_lifecycle import get_provider_auth_attempt

    return get_provider_auth_attempt(
        profile_home=profile_home, provider=provider, attempt_id=attempt_id
    )


def complete_provider_auth(
    *,
    profile_home: Path,
    provider: str,
    attempt_id: str,
    authorization_code: str,
) -> AuthStatus:
    from oria_core_cli.provider_auth_lifecycle import complete_provider_auth_attempt

    return complete_provider_auth_attempt(
        profile_home=profile_home,
        provider=provider,
        attempt_id=attempt_id,
        authorization_code=authorization_code,
    )


def cancel_provider_auth(
    *, profile_home: Path, provider: str, attempt_id: str
) -> AuthStatus:
    from oria_core_cli.provider_auth_lifecycle import cancel_provider_auth_attempt

    return cancel_provider_auth_attempt(
        profile_home=profile_home, provider=provider, attempt_id=attempt_id
    )

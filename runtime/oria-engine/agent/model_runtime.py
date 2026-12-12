"""Immutable, single-use model-runtime preparation and installation.

Preparation may perform configuration resolution, provider probes, and client
construction, but it never mutates the live agent runtime.  Installation is a
small owner-checked in-memory transaction.
"""

from __future__ import annotations

import logging
import threading
import uuid
import weakref
from dataclasses import dataclass, field
from pathlib import Path
from types import MappingProxyType, SimpleNamespace
from typing import Any, Mapping, Optional

from oria_core_constants import get_oria_core_home, resolve_reasoning_config

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class ModelRoute:
    model: str
    provider: str
    api_key: Any = field(repr=False, compare=False)
    base_url: str
    api_mode: str
    capabilities: Mapping[str, Any] | None = field(default=None, repr=False, compare=False)


@dataclass(frozen=True)
class ModelRouteIdentity:
    model: str
    provider: str
    base_url: str
    api_mode: str


@dataclass(frozen=True)
class PreparedRuntimeFields:
    values: Mapping[str, Any] = field(repr=False, compare=False)
    disposable_resources: tuple[Any, ...] = field(repr=False, compare=False)


@dataclass(frozen=True)
class PreparedModelRuntime:
    token: str
    profile_home: Path
    agent_generation: int
    request_generation: int
    config_revision: str
    route: ModelRoute
    runtime: PreparedRuntimeFields = field(repr=False, compare=False)


@dataclass(frozen=True)
class PreviousRuntimeHandle:
    token: str
    agent_generation: int


@dataclass(frozen=True)
class InstalledModelRuntime:
    previous: Optional[PreviousRuntimeHandle]
    install_generation: int = 0


@dataclass(frozen=True)
class ModelRuntimeRequestTicket:
    agent_generation: int
    request_generation: int


class ModelRuntimePreparationError(RuntimeError, ValueError):
    """A candidate runtime could not be prepared without touching live state."""


class ModelRuntimeInstallError(RuntimeError):
    """A prepared runtime is stale, foreign, disposed, or already consumed."""


class ModelRuntimeInvariantError(ModelRuntimeInstallError):
    """The installed live fields do not identify the prepared route."""


@dataclass
class _OwnedPreparation:
    prepared: PreparedModelRuntime


@dataclass
class _OwnedPreviousRuntime:
    handle: PreviousRuntimeHandle
    prepared: PreparedModelRuntime
    installed_generation: int


_TOKEN_OWNERS_LOCK = threading.RLock()
_TOKEN_OWNERS: weakref.WeakValueDictionary[str, _ModelRuntimeOwner] = (
    weakref.WeakValueDictionary()
)


def _normal_profile_home(value: Any) -> Path:
    return Path(value).expanduser().resolve(strict=False)


def _freeze(value: Any) -> Any:
    if isinstance(value, Mapping):
        return MappingProxyType({key: _freeze(item) for key, item in value.items()})
    if isinstance(value, list):
        return tuple(_freeze(item) for item in value)
    if isinstance(value, tuple):
        return tuple(_freeze(item) for item in value)
    if isinstance(value, set):
        return frozenset(_freeze(item) for item in value)
    return value


def _thaw(value: Any) -> Any:
    if isinstance(value, Mapping):
        return {key: _thaw(item) for key, item in value.items()}
    if isinstance(value, tuple):
        return [_thaw(item) for item in value]
    if isinstance(value, frozenset):
        return {_thaw(item) for item in value}
    return value


def _close_resource(resource: Any) -> None:
    close = getattr(resource, "close", None)
    if callable(close):
        try:
            close()
        except Exception:
            logger.debug("candidate model-runtime resource close failed", exc_info=True)


def _unique_resources(*resources: Any) -> tuple[Any, ...]:
    result = []
    seen = set()
    for resource in resources:
        if resource is None or id(resource) in seen:
            continue
        seen.add(id(resource))
        result.append(resource)
    return tuple(result)


class _ModelRuntimeOwner:
    def __init__(self) -> None:
        self.lock = threading.RLock()
        self.profile_home: Optional[Path] = None
        self.agent_generation = 0
        self.request_generation = 0
        self.install_generation = 0
        self.closed = False
        self.publishing = False
        self.recovery_state: Any = None
        self.preparations: dict[str, _OwnedPreparation] = {}
        self.tombstones: dict[str, str] = {}
        self.previous_runtimes: dict[str, _OwnedPreviousRuntime] = {}
        self.previous_tombstones: dict[str, str] = {}

    def _claim_profile(self, profile_home: Path, *, preparing: bool) -> None:
        home = _normal_profile_home(profile_home)
        if self.profile_home is None:
            self.profile_home = home
            return
        if self.profile_home != home:
            error = (
                ModelRuntimePreparationError
                if preparing
                else ModelRuntimeInstallError
            )
            raise error("model runtime owner belongs to another Profile")

    def begin_request(self, profile_home: Path) -> ModelRuntimeRequestTicket:
        with self.lock:
            if self.closed:
                raise ModelRuntimePreparationError("model runtime owner is closed")
            if self.publishing:
                raise ModelRuntimePreparationError(
                    "model runtime publication is in progress"
                )
            self._claim_profile(profile_home, preparing=True)
            self.request_generation += 1
            return ModelRuntimeRequestTicket(
                agent_generation=self.agent_generation,
                request_generation=self.request_generation,
            )

    def validate_preparation(
        self,
        expected_generation: int,
        request_generation: int,
        *,
        profile_home: Path,
        allow_request_begin: bool = False,
    ) -> None:
        with self.lock:
            if self.closed:
                raise ModelRuntimePreparationError("model runtime owner is closed")
            if self.publishing:
                raise ModelRuntimePreparationError(
                    "model runtime publication is in progress"
                )
            if expected_generation != self.agent_generation:
                raise ModelRuntimePreparationError(
                    "model runtime owner generation changed during preparation"
                )
            self._claim_profile(profile_home, preparing=True)
            if allow_request_begin and request_generation == self.request_generation + 1:
                self.request_generation = request_generation
            if request_generation != self.request_generation:
                raise ModelRuntimePreparationError(
                    "model runtime request was superseded during preparation"
                )

    def assert_current(
        self, expected_generation: int, request_generation: int
    ) -> None:
        if self.closed:
            raise ModelRuntimeInstallError("model runtime owner is closed")
        if expected_generation != self.agent_generation:
            raise ModelRuntimeInstallError("model runtime owner generation changed")
        if request_generation != self.request_generation:
            raise ModelRuntimeInstallError(
                "model runtime request was superseded"
            )

    def register(self, prepared: PreparedModelRuntime) -> None:
        with self.lock:
            self.validate_preparation(
                prepared.agent_generation,
                prepared.request_generation,
                profile_home=prepared.profile_home,
            )
            self.preparations[prepared.token] = _OwnedPreparation(prepared)
            with _TOKEN_OWNERS_LOCK:
                _TOKEN_OWNERS[prepared.token] = self

    def consume(
        self,
        prepared: PreparedModelRuntime,
        expected_generation: int,
    ) -> PreparedModelRuntime:
        if self.publishing:
            raise ModelRuntimeInstallError("model runtime publication is in progress")
        record = self.preparations.get(prepared.token)
        if record is None:
            state = self.tombstones.get(prepared.token)
            if state is not None:
                raise ModelRuntimeInstallError(
                    f"prepared model runtime is {state}"
                )
            raise ModelRuntimeInstallError("prepared model runtime has a foreign token")
        canonical = record.prepared
        if canonical is not prepared:
            raise ModelRuntimeInstallError(
                "prepared model runtime is not the registered canonical bundle"
            )
        if expected_generation != self.agent_generation:
            raise ModelRuntimeInstallError("model runtime owner generation changed")
        if canonical.agent_generation != self.agent_generation:
            raise ModelRuntimeInstallError("prepared model runtime has a stale owner")
        if canonical.request_generation != self.request_generation:
            raise ModelRuntimeInstallError("prepared model runtime request was superseded")
        self._claim_profile(canonical.profile_home, preparing=False)
        self.preparations.pop(canonical.token, None)
        self.tombstones[canonical.token] = "consumed"
        return canonical

    def dispose(self, prepared: PreparedModelRuntime) -> None:
        with self.lock:
            record = self.preparations.get(prepared.token)
            if record is None or record.prepared is not prepared:
                return
            self.preparations.pop(prepared.token, None)
            self.tombstones[prepared.token] = "disposed"
            resources = record.prepared.runtime.disposable_resources
        for resource in resources:
            _close_resource(resource)

    def retain_previous(
        self, prepared: PreparedModelRuntime, *, installed_generation: int
    ) -> PreviousRuntimeHandle:
        handle = PreviousRuntimeHandle(
            token=prepared.token,
            agent_generation=self.agent_generation,
        )
        self.previous_runtimes[handle.token] = _OwnedPreviousRuntime(
            handle=handle,
            prepared=prepared,
            installed_generation=installed_generation,
        )
        return handle

    def consume_previous(
        self,
        handle: PreviousRuntimeHandle,
        *,
        profile_home: Path,
    ) -> PreparedModelRuntime:
        if self.publishing:
            raise ModelRuntimeInstallError("model runtime publication is in progress")
        if not isinstance(handle, PreviousRuntimeHandle):
            raise ModelRuntimeInstallError("invalid previous model runtime handle")
        record = self.previous_runtimes.get(handle.token)
        if record is None:
            state = self.previous_tombstones.get(handle.token)
            if state is not None:
                raise ModelRuntimeInstallError(
                    f"previous model runtime handle is {state}"
                )
            raise ModelRuntimeInstallError(
                "previous model runtime handle belongs to another owner"
            )
        if record.handle is not handle:
            raise ModelRuntimeInstallError(
                "previous model runtime handle is not canonical"
            )
        if self.closed:
            raise ModelRuntimeInstallError("model runtime owner is closed")
        if handle.agent_generation != self.agent_generation:
            raise ModelRuntimeInstallError(
                "previous model runtime handle has a stale owner"
            )
        if record.installed_generation != self.install_generation:
            raise ModelRuntimeInstallError(
                "previous model runtime handle was superseded"
            )
        if _normal_profile_home(record.prepared.profile_home) != _normal_profile_home(
            profile_home
        ):
            raise ModelRuntimeInstallError(
                "previous model runtime belongs to another Profile"
            )
        self.previous_runtimes.pop(handle.token, None)
        self.previous_tombstones[handle.token] = "consumed"
        return record.prepared

    def dispose_previous(self, handle: PreviousRuntimeHandle) -> None:
        with self.lock:
            if not isinstance(handle, PreviousRuntimeHandle):
                raise ModelRuntimeInstallError(
                    "invalid previous model runtime handle"
                )
            record = self.previous_runtimes.get(handle.token)
            if record is None:
                state = self.previous_tombstones.get(handle.token)
                if state is not None:
                    raise ModelRuntimeInstallError(
                        f"previous model runtime handle is {state}"
                    )
                raise ModelRuntimeInstallError(
                    "previous model runtime handle belongs to another owner"
                )
            if record.handle is not handle:
                raise ModelRuntimeInstallError(
                    "previous model runtime handle is not canonical"
                )
            if handle.agent_generation != self.agent_generation:
                raise ModelRuntimeInstallError(
                    "previous model runtime handle has a stale owner"
                )
            self.previous_runtimes.pop(handle.token, None)
            self.previous_tombstones[handle.token] = "disposed"
            resources = record.prepared.runtime.disposable_resources
        for resource in resources:
            _close_resource(resource)

    def invalidate(self, *, closed: bool = False) -> int:
        with self.lock:
            if self.publishing:
                raise ModelRuntimeInstallError(
                    "model runtime publication is in progress"
                )
            pending = [
                record.prepared.runtime.disposable_resources
                for record in self.preparations.values()
            ]
            pending.extend(
                record.prepared.runtime.disposable_resources
                for record in self.previous_runtimes.values()
            )
            for token in self.preparations:
                self.tombstones[token] = "disposed"
            for token in self.previous_runtimes:
                self.previous_tombstones[token] = "disposed"
            self.preparations.clear()
            self.previous_runtimes.clear()
            self.agent_generation += 1
            self.request_generation = 0
            self.install_generation += 1
            if closed:
                self.closed = True
            generation = self.agent_generation
        for resources in pending:
            for resource in resources:
                _close_resource(resource)
        return generation


def _owner_for(agent: Any) -> _ModelRuntimeOwner:
    owner = getattr(agent, "_model_runtime_owner", None)
    if isinstance(owner, _ModelRuntimeOwner):
        return owner
    with _TOKEN_OWNERS_LOCK:
        owner = getattr(agent, "_model_runtime_owner", None)
        if isinstance(owner, _ModelRuntimeOwner):
            return owner
        owner = _ModelRuntimeOwner()
        agent._model_runtime_owner = owner
        return owner


def begin_model_runtime_request(
    agent: Any, *, profile_home: Optional[Path] = None
) -> ModelRuntimeRequestTicket:
    home = get_oria_core_home() if profile_home is None else profile_home
    return _owner_for(agent).begin_request(_normal_profile_home(home))


def invalidate_model_runtime_owner(agent: Any) -> int:
    return _owner_for(agent).invalidate()


def close_model_runtime_owner(agent: Any) -> int:
    return _owner_for(agent).invalidate(closed=True)


def model_runtime_owner(agent: Any) -> _ModelRuntimeOwner:
    """Return the Agent-local coordinator owner for an atomic outer section."""
    return _owner_for(agent)


def _timeout_from_snapshot(config: Mapping[str, Any], provider: str, model: str) -> Optional[float]:
    providers = config.get("providers", {})
    provider_config = providers.get(provider, {}) if isinstance(providers, Mapping) else {}
    if not isinstance(provider_config, Mapping):
        return None
    models = provider_config.get("models", {})
    model_config = models.get(model, {}) if isinstance(models, Mapping) else {}
    raw = model_config.get("timeout_seconds") if isinstance(model_config, Mapping) else None
    if raw is None:
        raw = provider_config.get("request_timeout_seconds")
    try:
        result = float(raw)
    except (TypeError, ValueError):
        return None
    return result if result > 0 else None


def _base_headers(provider: str, base_url: str, api_key: Any) -> dict[str, str]:
    from utils import base_url_host_matches

    if base_url_host_matches(base_url, "openrouter.ai"):
        from agent.auxiliary_client import build_or_headers
        return build_or_headers()
    if base_url_host_matches(base_url, "ai-gateway.vercel.sh"):
        from agent.auxiliary_client import _AI_GATEWAY_HEADERS
        return dict(_AI_GATEWAY_HEADERS)
    if base_url_host_matches(base_url, "integrate.api.nvidia.com"):
        from agent.auxiliary_client import build_nvidia_nim_headers
        return build_nvidia_nim_headers(base_url)
    if base_url_host_matches(base_url, "api.routermint.com"):
        from run_agent import _routermint_headers
        return _routermint_headers()
    if base_url_host_matches(base_url, "githubcopilot.com"):
        from oria_core_cli.models import copilot_default_headers
        return copilot_default_headers()
    if base_url_host_matches(base_url, "api.kimi.com"):
        return {"User-Agent": "claude-code/0.1.0"}
    if base_url_host_matches(base_url, "portal.qwen.ai"):
        from run_agent import _qwen_portal_headers
        return _qwen_portal_headers()
    if base_url_host_matches(base_url, "chatgpt.com"):
        from agent.auxiliary_client import _codex_cloudflare_headers
        return _codex_cloudflare_headers(api_key)
    if base_url_host_matches(base_url, "x.ai"):
        from tools.xai_http import oria_core_xai_default_headers
        return oria_core_xai_default_headers()
    try:
        from providers import get_provider_profile
        profile = get_provider_profile(provider)
        if profile and profile.default_headers:
            return dict(profile.default_headers)
    except Exception:
        logger.debug("provider-profile headers unavailable during preparation", exc_info=True)
    return {}


def _client_headers_from_snapshot(
    config: Mapping[str, Any], provider: str, base_url: str, api_key: Any,
    custom_providers: list[dict[str, Any]],
) -> dict[str, str]:
    from oria_core_cli.config import get_custom_provider_extra_headers, normalize_extra_headers

    headers = _base_headers(provider, base_url, api_key)
    model_config = config.get("model", {})
    if isinstance(model_config, Mapping):
        headers.update(normalize_extra_headers(model_config.get("default_headers")))
    headers.update(get_custom_provider_extra_headers(base_url, custom_providers))
    return headers


def _credential_pool_for_route(agent: Any, provider: str) -> Any:
    old_provider = str(getattr(agent, "provider", "") or "").strip().lower()
    new_provider = str(provider or "").strip().lower()
    current = getattr(agent, "_credential_pool", None)
    if old_provider == new_provider and current is not None:
        return current
    try:
        from agent.credential_pool import load_pool
        return load_pool(provider, read_only=True)
    except Exception:
        logger.warning(
            "prepare_model_runtime: credential pool reload failed for %s; "
            "continuing without pool rotation",
            provider,
        )
        return None


def _pool_entry_id(pool: Any, api_key: Any) -> Any:
    try:
        return pool.entry_id_for_api_key(api_key) if pool is not None else None
    except Exception:
        return None


def _effective_lmstudio_context(
    configured: Optional[int], runtime_result: Any,
) -> Optional[int]:
    explicit = (
        configured
        if isinstance(configured, int) and not isinstance(configured, bool) and configured > 0
        else None
    )
    raw_runtime = getattr(runtime_result, "context_length", runtime_result)
    runtime = (
        raw_runtime
        if isinstance(raw_runtime, int)
        and not isinstance(raw_runtime, bool)
        and raw_runtime > 0
        else None
    )
    if bool(getattr(runtime_result, "rejected", False)) or (
        bool(getattr(runtime_result, "load_attempted", False)) and runtime is None
    ):
        return None
    if runtime is not None and explicit is not None:
        return min(runtime, explicit)
    return runtime if runtime is not None else explicit


def _owned_context_pin_for_route(
    config: Mapping[str, Any], route: ModelRoute
) -> Optional[int]:
    """Return the Profile model pin only when it owns the target route."""
    model_config = config.get("model", {})
    if not isinstance(model_config, Mapping):
        return None
    from oria_core_cli.route_identity import should_clear_context_pin

    if should_clear_context_pin(
        model_config.get("default") or model_config.get("model"),
        route.model,
        model_config.get("base_url"),
        route.base_url,
        model_config.get("provider"),
        route.provider,
    ):
        return None
    raw = model_config.get("context_length")
    if isinstance(raw, bool):
        return None
    try:
        parsed = int(raw)
    except (TypeError, ValueError):
        return None
    return parsed if parsed > 0 else None


def _resolve_route(agent: Any, route: ModelRoute) -> ModelRoute:
    import re
    from oria_core_cli.providers import determine_api_mode, is_actual_route

    api_mode = route.api_mode or determine_api_mode(
        route.provider, route.base_url, model=route.model,
    )
    base_url = route.base_url
    if is_actual_route(route.provider, base_url):
        api_mode = "chat_completions"
        if base_url:
            from oria_core_cli.auth import normalize_actual_base_url
            base_url = normalize_actual_base_url(base_url)
    if not base_url and route.provider.strip().lower() == "openai":
        base_url = "https://api.openai.com/v1"
    if (
        api_mode == "anthropic_messages"
        and route.provider in {"opencode-zen", "opencode-go"}
        and isinstance(base_url, str)
        and base_url
    ):
        base_url = re.sub(r"/v1/?$", "", base_url)
    old_provider = str(getattr(agent, "provider", "") or "").strip().lower()
    new_provider = str(route.provider or "").strip().lower()
    if not base_url:
        if old_provider != new_provider:
            raise ModelRuntimePreparationError(
                f"switch_model: no base_url resolved for provider '{route.provider}' "
                f"(switching from '{getattr(agent, 'provider', '')}'); refusing to keep "
                "the previous provider's endpoint"
            )
        base_url = str(getattr(agent, "base_url", "") or "")
    if new_provider == "moa":
        return ModelRoute(
            route.model, route.provider, route.api_key or "moa-virtual-provider",
            "moa://local", "chat_completions",
        )
    return ModelRoute(route.model, route.provider, route.api_key, base_url, api_mode, route.capabilities)


def _load_lmstudio_runtime(
    agent: Any,
    route: ModelRoute,
    effective_key: Any,
    destination_context: Optional[int],
) -> Any:
    """Run the existing loader against an explicit isolated route view."""
    loader = getattr(type(agent), "_ensure_lmstudio_runtime_loaded", None)
    if callable(loader):
        route_view = SimpleNamespace(
            provider=route.provider,
            model=route.model,
            base_url=route.base_url,
            api_key=effective_key,
            lmstudio_load_mode=getattr(agent, "lmstudio_load_mode", "explicit"),
        )
        return loader(route_view, destination_context)
    from oria_core_cli.models_local import ensure_lmstudio_model_loaded
    return ensure_lmstudio_model_loaded(
        route.model,
        route.base_url,
        effective_key,
        destination_context,
        return_load_result=True,
    )


def _build_openai_client_for_route(
    agent: Any,
    route: ModelRoute,
    client_kwargs: Mapping[str, Any],
) -> Any:
    """Build through the existing factory with target-route identity."""
    factory = agent._create_openai_client
    unbound_factory = getattr(factory, "__func__", None)
    if callable(unbound_factory):
        route_view = SimpleNamespace(
            provider=route.provider,
            model=route.model,
            base_url=route.base_url,
            api_mode=route.api_mode,
            _build_keepalive_http_client=agent._build_keepalive_http_client,
            _client_log_context=lambda: (
                f"candidate_provider={route.provider} candidate_model={route.model}"
            ),
        )
        return unbound_factory(
            route_view,
            dict(client_kwargs),
            reason="prepare_model_runtime",
            shared=True,
        )
    return factory(
        dict(client_kwargs), reason="prepare_model_runtime", shared=True,
    )


def _prepare_compressor_payload(
    agent: Any,
    route: ModelRoute,
    effective_key: Any,
    effective_context: Optional[int],
    custom_providers: list[dict[str, Any]],
) -> Optional[dict[str, Any]]:
    compressor = getattr(agent, "context_compressor", None)
    if compressor is None:
        return None
    from agent.context_compressor import resolve_model_threshold
    from agent.model_metadata import get_model_context_length

    context_length = get_model_context_length(
        route.model,
        base_url=route.base_url,
        api_key=effective_key if isinstance(effective_key, str) else "",
        provider=route.provider,
        config_context_length=effective_context,
        custom_providers=custom_providers,
    )
    config_percent = getattr(
        compressor, "_config_threshold_percent", getattr(compressor, "threshold_percent", 0.5),
    )
    base_percent = resolve_model_threshold(
        route.model, getattr(compressor, "model_thresholds", None), config_percent,
    )
    threshold_percent = compressor._effective_threshold_percent(context_length, base_percent)
    max_tokens = getattr(compressor, "max_tokens", None)
    threshold_tokens = compressor._compute_threshold_tokens(
        context_length, threshold_percent, max_tokens,
    )
    threshold_cap = getattr(compressor, "threshold_tokens_cap", None)
    if isinstance(threshold_cap, int) and threshold_cap > 0:
        threshold_tokens = min(threshold_tokens, threshold_cap, context_length)
    return {
        "model": route.model,
        "context_length": context_length,
        "base_url": route.base_url,
        "api_key": effective_key,
        "provider": route.provider,
        "api_mode": route.api_mode,
        "_base_threshold_percent": base_percent,
        "threshold_percent": threshold_percent,
        "threshold_tokens": threshold_tokens,
        "tail_token_budget": int(
            threshold_tokens * getattr(compressor, "summary_target_ratio", 0.2)
        ),
        "max_summary_tokens": min(int(context_length * 0.05), 10_000),
        "last_prompt_tokens": 0,
        "last_completion_tokens": 0,
        "last_total_tokens": 0,
        "last_real_prompt_tokens": 0,
        "last_rough_tokens_when_real_prompt_fit": 0,
        "last_compression_rough_tokens": 0,
        "_pending_request_rough_tokens": 0,
    }


def _primary_runtime(
    route: ModelRoute,
    effective_key: Any,
    client_kwargs: Mapping[str, Any],
    use_prompt_caching: bool,
    use_native_cache_layout: bool,
    reasoning_config: Any,
    compressor_payload: Optional[Mapping[str, Any]],
    anthropic_fields: Mapping[str, Any],
) -> dict[str, Any]:
    payload = compressor_payload or {}
    runtime = {
        "model": route.model,
        "provider": route.provider,
        "requested_provider": route.provider,
        "base_url": route.base_url,
        "api_mode": route.api_mode,
        "api_key": effective_key,
        "client_kwargs": dict(client_kwargs),
        "use_prompt_caching": use_prompt_caching,
        "use_native_cache_layout": use_native_cache_layout,
        "reasoning_config": reasoning_config,
        "compressor_model": payload.get("model", route.model),
        "compressor_base_url": payload.get("base_url", route.base_url),
        "compressor_api_key": payload.get("api_key", effective_key),
        "compressor_provider": payload.get("provider", route.provider),
        "compressor_context_length": payload.get("context_length", 0),
        "compressor_api_mode": payload.get("api_mode", route.api_mode),
        "compressor_threshold_tokens": payload.get("threshold_tokens", 0),
        "compressor_payload": dict(payload) if payload else None,
    }
    runtime.update(anthropic_fields)
    return runtime


def _pruned_fallback_chain(agent: Any, route: ModelRoute) -> tuple[Any, ...]:
    old_provider = str(getattr(agent, "provider", "") or "").strip().lower()
    new_provider = str(route.provider or "").strip().lower()
    chain = list(getattr(agent, "_fallback_chain", []) or [])
    if old_provider and new_provider and old_provider != new_provider:
        chain = [
            entry for entry in chain
            if str(entry.get("provider", "") or "").strip().lower()
            not in {old_provider, new_provider}
        ]
    return tuple(chain)


def prepare_model_runtime(
    agent: Any,
    route: ModelRoute,
    *,
    profile_home: Path,
    config_snapshot: Mapping[str, Any],
    config_revision: str,
    expected_generation: int,
    request_generation: int,
) -> PreparedModelRuntime:
    owner = _owner_for(agent)
    owner.validate_preparation(
        expected_generation,
        request_generation,
        profile_home=profile_home,
        allow_request_begin=True,
    )
    if not isinstance(config_snapshot, Mapping):
        raise ModelRuntimePreparationError("config_snapshot must be a mapping")
    config = _thaw(_freeze(config_snapshot))
    candidate_resources: tuple[Any, ...] = ()
    try:
        resolved = _resolve_route(agent, route)
        effective_key = resolved.api_key or getattr(agent, "api_key", "")
        custom_providers: list[dict[str, Any]]
        from oria_core_cli.config import (
            apply_custom_provider_tls_to_client_kwargs,
            get_compatible_custom_providers,
            get_custom_provider_context_length,
        )
        custom_providers = get_compatible_custom_providers(config)
        destination_context = _owned_context_pin_for_route(config, resolved)
        if destination_context is None:
            destination_context = get_custom_provider_context_length(
                model=resolved.model,
                base_url=resolved.base_url,
                custom_providers=custom_providers,
            )
        runtime_context = None
        if resolved.provider.strip().lower() == "lmstudio" or callable(getattr(type(agent), "_ensure_lmstudio_runtime_loaded", None)):
            load_mode = str(getattr(agent, "lmstudio_load_mode", "explicit") or "explicit").strip().lower()
            if load_mode != "jit":
                runtime_context = _load_lmstudio_runtime(
                    agent, resolved, effective_key, destination_context,
                )
        effective_context = _effective_lmstudio_context(
            destination_context, runtime_context,
        )
        use_prompt_caching, use_native_cache_layout = agent._anthropic_prompt_cache_policy(
            provider=resolved.provider,
            base_url=resolved.base_url,
            api_mode=resolved.api_mode,
            model=resolved.model,
        )
        reasoning_config = resolve_reasoning_config(config, resolved.model)
        credential_pool = _credential_pool_for_route(agent, resolved.provider)

        client = None
        anthropic_client = None
        anthropic_key = ""
        anthropic_base_url = None
        is_anthropic_oauth = False
        client_kwargs: dict[str, Any] = {}
        bedrock_fields = {}
        if resolved.provider.strip().lower() == "moa":
            from agent.moa_loop import build_moa_facade
            client = build_moa_facade(agent, resolved.model)
            candidate_resources = _unique_resources(client)
        elif resolved.provider == "bedrock" and resolved.api_mode in {"anthropic_messages", "bedrock_converse"}:
            from agent.bedrock_adapter import bedrock_region_from_runtime_url, bedrock_guardrail_config
            region = bedrock_region_from_runtime_url(resolved.base_url)
            bedrock_fields = {"_bedrock_region": region, "_bedrock_guardrail_config": bedrock_guardrail_config()}
            effective_key = anthropic_key = "aws-sdk"
            anthropic_base_url = resolved.base_url
            if resolved.api_mode == "anthropic_messages":
                from agent.anthropic_adapter import build_anthropic_bedrock_client
                anthropic_client = build_anthropic_bedrock_client(region, timeout=_timeout_from_snapshot(config, resolved.provider, resolved.model))
                candidate_resources = _unique_resources(anthropic_client)
        elif resolved.api_mode == "anthropic_messages":
            from agent.anthropic_adapter import (
                build_anthropic_client,
            )
            from agent.anthropic_credentials import resolve_anthropic_token, anthropic_route_is_oauth
            native = resolved.provider == "anthropic"
            if native:
                effective_key = effective_key or resolve_anthropic_token(model=resolved.model) or ""
            if resolved.provider == "minimax-oauth" and isinstance(effective_key, str) and effective_key:
                try:
                    from oria_core_cli.auth import build_minimax_oauth_token_provider
                    effective_key = build_minimax_oauth_token_provider()
                except Exception as exc:
                    logger.warning(
                        "MiniMax OAuth token provider preparation failed (%s); using static bearer",
                        exc,
                    )
            anthropic_key = effective_key
            anthropic_base_url = resolved.base_url or getattr(agent, "_anthropic_base_url", None)
            anthropic_client = build_anthropic_client(
                effective_key,
                anthropic_base_url,
                timeout=_timeout_from_snapshot(config, resolved.provider, resolved.model),
                normalize_proxy_environment=False,
            )
            candidate_resources = _unique_resources(anthropic_client)
            is_anthropic_oauth = (
                anthropic_route_is_oauth(anthropic_base_url, effective_key, provider=resolved.provider)
            )
        else:
            client_kwargs = {
                "api_key": effective_key,
                "base_url": resolved.base_url,
            }
            apply_custom_provider_tls_to_client_kwargs(
                client_kwargs, resolved.base_url, custom_providers,
            )
            headers = _client_headers_from_snapshot(
                config, resolved.provider, resolved.base_url, effective_key,
                custom_providers,
            )
            if headers:
                client_kwargs["default_headers"] = headers
            timeout = _timeout_from_snapshot(config, resolved.provider, resolved.model)
            if timeout is not None:
                client_kwargs["timeout"] = timeout
            client = _build_openai_client_for_route(
                agent, resolved, client_kwargs,
            )
            candidate_resources = _unique_resources(client)

        pool_entry_id = _pool_entry_id(credential_pool, effective_key)
        compressor_payload = _prepare_compressor_payload(
            agent, resolved, effective_key, effective_context, custom_providers,
        )
        compression_state = {}
        if compressor_payload is not None and getattr(agent, "compression_enabled", False):
            # Probe the target summarizer on detached state. A preparation can be
            # discarded, so its threshold and notices must never alter the live agent.
            import copy
            from agent.conversation_compression import revalidate_compression_feasibility
            from agent.auxiliary_task_config import session_auxiliary_scope
            candidate = copy.copy(agent)
            candidate.context_compressor = copy.copy(agent.context_compressor)
            candidate.model, candidate.provider = resolved.model, resolved.provider
            candidate.requested_provider = resolved.provider
            candidate.base_url, candidate.api_mode = resolved.base_url, resolved.api_mode
            candidate.api_key = effective_key
            candidate._custom_providers = custom_providers
            candidate._emit_diagnostic_status = lambda *_args, **_kwargs: None
            candidate.context_compressor._aux_context_ceiling = None
            for name, value in compressor_payload.items():
                setattr(candidate.context_compressor, name, value)
            with session_auxiliary_scope(config.get("auxiliary", {})):
                revalidate_compression_feasibility(candidate)
            for name in (*compressor_payload, "_aux_context_ceiling", "_tail_token_budget"):
                if hasattr(candidate.context_compressor, name):
                    compressor_payload[name] = getattr(candidate.context_compressor, name)
            compression_state = {name: getattr(candidate, name, None) for name in
                ("_compression_feasibility_checked", "_last_feasibility_notice", "_compression_warning")}
        anthropic_fields = {}
        if resolved.api_mode == "anthropic_messages":
            anthropic_fields = {
                "anthropic_api_key": anthropic_key,
                "anthropic_base_url": anthropic_base_url,
                "is_anthropic_oauth": is_anthropic_oauth,
            }
        primary_runtime = _primary_runtime(
            resolved,
            effective_key,
            client_kwargs,
            use_prompt_caching,
            use_native_cache_layout,
            reasoning_config,
            compressor_payload,
            anthropic_fields,
        )
        from agent.native_compaction import resolve_native_compaction_capabilities
        from agent.agent_init import _custom_provider_extra_body_for_agent
        capabilities = (dict(resolved.capabilities) if isinstance(resolved.capabilities, Mapping)
                        else resolve_native_compaction_capabilities(model=resolved.model, base_url=resolved.base_url,
                            provider=resolved.provider, is_codex_backend=resolved.provider == "openai-codex"))
        request_overrides = dict(getattr(agent, "request_overrides", {}) or {})
        request_overrides.pop("extra_body", None)
        extra_body = _custom_provider_extra_body_for_agent(provider=resolved.provider, model=resolved.model,
                            base_url=resolved.base_url, custom_providers=custom_providers)
        if extra_body:
            request_overrides["extra_body"] = dict(extra_body)
        primary_runtime["runtime_capabilities"] = capabilities
        primary_runtime["request_overrides"] = request_overrides
        from agent.custom_entry_pool import custom_entry_for_endpoint, entry_declares_credential, SNAPSHOT_OWNER_KEY, entry_scoped_pool
        custom_route = resolved.provider == "custom" or resolved.provider.startswith("custom:")
        match = custom_entry_for_endpoint(resolved.base_url, resolved.provider, config) if custom_route else None
        entry = match[1] if match else None
        provenance = ({"name": match[0], **{k: entry.get(k) for k in ("provider_key", "base_url", "key_env", "api_key_env")},
                       "declares_credential": entry_declares_credential(entry)} if match else None)
        primary_runtime[SNAPSHOT_OWNER_KEY] = provenance
        if custom_route:
            credential_pool = entry_scoped_pool(credential_pool, resolved.provider, entry)
        fallback_chain = _pruned_fallback_chain(agent, resolved)
        runtime_values = {
            **bedrock_fields,
            **compression_state,
            "runtime_capabilities": capabilities,
            "request_overrides": request_overrides,
            "_custom_providers": custom_providers,
            "_cached_system_prompt": None,
            "_reasoning_echo_flag": bool(config.get("model", {}).get("reasoning_echo", False)) if isinstance(config.get("model"), Mapping) else False,
            "model": resolved.model,
            "provider": resolved.provider,
            "requested_provider": resolved.provider,
            "base_url": resolved.base_url,
            "api_mode": resolved.api_mode,
            "api_key": effective_key,
            "client": client,
            "_anthropic_client": anthropic_client,
            "_anthropic_api_key": anthropic_key,
            "_anthropic_base_url": anthropic_base_url,
            "_is_anthropic_oauth": is_anthropic_oauth,
            "_client_kwargs": client_kwargs,
            "_credential_pool": credential_pool,
            "_credential_pool_entry_id": pool_entry_id,
            "_config_context_length": destination_context,
            "_use_prompt_caching": use_prompt_caching,
            "_use_native_cache_layout": use_native_cache_layout,
            "reasoning_config": reasoning_config,
            "_primary_runtime": primary_runtime,
            "_fallback_chain": fallback_chain,
            "_fallback_model": fallback_chain[0] if fallback_chain else None,
        }
        prepared = PreparedModelRuntime(
            token=uuid.uuid4().hex,
            profile_home=_normal_profile_home(profile_home),
            agent_generation=expected_generation,
            request_generation=request_generation,
            config_revision=str(config_revision),
            route=resolved,
            runtime=PreparedRuntimeFields(
                values=_freeze(runtime_values),
                disposable_resources=candidate_resources,
            ),
        )
        owner.register(prepared)
        return prepared
    except (ModelRuntimePreparationError, ModelRuntimeInstallError):
        for resource in candidate_resources:
            _close_resource(resource)
        raise
    except Exception as exc:
        for resource in candidate_resources:
            _close_resource(resource)
        raise ModelRuntimePreparationError(str(exc)) from exc


def _capture_current_runtime(
    agent: Any,
    owner: _ModelRuntimeOwner,
    prepared: PreparedModelRuntime,
) -> PreparedModelRuntime:
    fallback_chain = tuple(getattr(agent, "_fallback_chain", []) or [])
    route = ModelRoute(
        model=str(getattr(agent, "model", "") or ""),
        provider=str(getattr(agent, "provider", "") or ""),
        api_key=getattr(agent, "api_key", ""),
        base_url=str(getattr(agent, "base_url", "") or ""),
        api_mode=str(getattr(agent, "api_mode", "") or ""),
    )
    values = {
        name: getattr(agent, name, None)
        for name in prepared.runtime.values
    }
    primary_runtime = dict(getattr(agent, "_primary_runtime", {}) or {})
    compressor = getattr(agent, "context_compressor", None)
    if compressor is not None:
        compressor_names = (
            "model",
            "context_length",
            "base_url",
            "api_key",
            "provider",
            "api_mode",
            "_base_threshold_percent",
            "threshold_percent",
            "threshold_tokens",
            "tail_token_budget",
            "max_summary_tokens",
            "last_prompt_tokens",
            "last_completion_tokens",
            "last_total_tokens",
            "last_real_prompt_tokens",
            "last_rough_tokens_when_real_prompt_fit",
            "last_compression_rough_tokens",
            "_aux_context_ceiling",
            "_tail_token_budget",
            "_pending_request_rough_tokens",
        )
        compressor_payload = {
            name: getattr(compressor, name)
            for name in compressor_names
            if hasattr(compressor, name)
        }
        primary_runtime.update({
            "compressor_model": compressor_payload.get("model", route.model),
            "compressor_base_url": compressor_payload.get("base_url", ""),
            "compressor_api_key": compressor_payload.get("api_key", ""),
            "compressor_provider": compressor_payload.get("provider", ""),
            "compressor_context_length": compressor_payload.get("context_length", 0),
            "compressor_api_mode": compressor_payload.get("api_mode", ""),
            "compressor_threshold_tokens": compressor_payload.get("threshold_tokens", 0),
            "compressor_payload": compressor_payload,
        })
    values["_primary_runtime"] = primary_runtime
    values["_fallback_chain"] = fallback_chain
    values["_fallback_model"] = fallback_chain[0] if fallback_chain else None
    previous = PreparedModelRuntime(
        token=uuid.uuid4().hex,
        profile_home=prepared.profile_home,
        agent_generation=owner.agent_generation,
        request_generation=owner.request_generation,
        config_revision=prepared.config_revision,
        route=route,
        runtime=PreparedRuntimeFields(
            values=_freeze(values),
            disposable_resources=_unique_resources(
                getattr(agent, "client", None), getattr(agent, "_anthropic_client", None),
            ),
        ),
    )
    return previous


def _apply_compressor_payload(agent: Any, primary_runtime: Mapping[str, Any]) -> None:
    compressor = getattr(agent, "context_compressor", None)
    payload = primary_runtime.get("compressor_payload")
    if compressor is None or not isinstance(payload, Mapping):
        return
    for name, value in payload.items():
        setattr(compressor, name, _thaw(value))


def _retire_displaced_resources(
    agent: Any, previous: Optional[PreparedModelRuntime], displaced: tuple[Any, ...],
) -> None:
    if previous is not None:
        return
    old_client = displaced[0]
    old_anthropic = displaced[1]
    new_client = getattr(agent, "client", None)
    new_anthropic = getattr(agent, "_anthropic_client", None)
    if old_client is not None and old_client is not new_client:
        retire = getattr(agent, "_retire_shared_openai_client", None)
        if callable(retire):
            try:
                retire(old_client, reason="model_runtime_install")
            except Exception:
                logger.debug("displaced OpenAI client retirement failed", exc_info=True)
        else:
            _close_resource(old_client)
    if (
        old_anthropic is not None
        and old_anthropic is not new_anthropic
        and old_anthropic is not old_client
    ):
        _close_resource(old_anthropic)


def _install_canonical_model_runtime(
    agent: Any,
    owner: _ModelRuntimeOwner,
    canonical: PreparedModelRuntime,
    *, retain_previous: bool,
) -> InstalledModelRuntime:
    assignments = tuple(canonical.runtime.values.items())
    previous_runtime = (
        _capture_current_runtime(agent, owner, canonical)
        if retain_previous
        else None
    )
    displaced = (
        getattr(agent, "client", None), getattr(agent, "_anthropic_client", None),
    )
    for name, value in assignments:
        setattr(agent, name, _thaw(value))
    # The prepared OpenAI client may have captured an isolated route view.
    from agent.served_model import install_served_model_capture
    install_served_model_capture(agent, getattr(agent, "client", None))
    agent._fallback_model = (
        agent._fallback_chain[0] if agent._fallback_chain else None
    )
    _apply_compressor_payload(agent, getattr(agent, "_primary_runtime", {}))
    transport_cache = getattr(agent, "_transport_cache", None)
    if hasattr(transport_cache, "clear"):
        try:
            transport_cache.clear()
        except Exception:
            logger.debug("transport cache reset failed after model install", exc_info=True)
    from agent.route_verdicts import reset_route_verdicts
    reset_route_verdicts(agent)
    agent._fallback_activated = False
    # A committed route replaces the old fallback, including any deferred notice.
    # Keep this inside the owner lock, after stale/invalid bundles are rejected.
    agent._provider_fallback_active = False
    agent._provider_fallback_route = None
    agent._hidden_fallback_notice = None
    agent._fallback_index = 0
    try:
        from agent.chat_completion_helpers import _reset_stale_streak
        _reset_stale_streak(agent)
    except Exception:
        logger.debug("stale streak reset failed after model install", exc_info=True)
    _retire_displaced_resources(agent, previous_runtime, displaced)
    owner.install_generation += 1
    previous_handle = (
        owner.retain_previous(
            previous_runtime,
            installed_generation=owner.install_generation,
        )
        if previous_runtime is not None
        else None
    )
    return InstalledModelRuntime(
        previous=previous_handle,
        install_generation=owner.install_generation,
    )


def install_prepared_model_runtime(
    agent: Any,
    prepared: PreparedModelRuntime,
    *,
    expected_generation: int,
    retain_previous: bool = False,
) -> InstalledModelRuntime:
    owner = _owner_for(agent)
    if not isinstance(prepared, PreparedModelRuntime):
        raise ModelRuntimeInstallError("invalid prepared model runtime")
    with owner.lock:
        canonical = owner.consume(prepared, expected_generation)
        return _install_canonical_model_runtime(
            agent,
            owner,
            canonical,
            retain_previous=retain_previous,
        )


def install_previous_model_runtime(
    agent: Any,
    handle: PreviousRuntimeHandle,
    *,
    profile_home: Path,
) -> tuple[InstalledModelRuntime, ModelRouteIdentity, str]:
    """Consume one authenticated handle and restore its retained runtime."""
    owner = _owner_for(agent)
    with owner.lock:
        canonical = owner.consume_previous(handle, profile_home=profile_home)
        installed = _install_canonical_model_runtime(
            agent,
            owner,
            canonical,
            retain_previous=False,
        )
        route = ModelRouteIdentity(
            model=canonical.route.model,
            provider=canonical.route.provider,
            base_url=canonical.route.base_url,
            api_mode=canonical.route.api_mode,
        )
        return installed, route, canonical.config_revision


def dispose_prepared_model_runtime(prepared: PreparedModelRuntime) -> None:
    if not isinstance(prepared, PreparedModelRuntime):
        return
    with _TOKEN_OWNERS_LOCK:
        owner = _TOKEN_OWNERS.get(prepared.token)
    if owner is not None:
        owner.dispose(prepared)


def dispose_previous_model_runtime(
    agent: Any, handle: PreviousRuntimeHandle
) -> None:
    _owner_for(agent).dispose_previous(handle)


__all__ = [
    "InstalledModelRuntime",
    "ModelRoute",
    "ModelRouteIdentity",
    "ModelRuntimeInstallError",
    "ModelRuntimeInvariantError",
    "ModelRuntimePreparationError",
    "ModelRuntimeRequestTicket",
    "PreparedModelRuntime",
    "PreparedRuntimeFields",
    "PreviousRuntimeHandle",
    "begin_model_runtime_request",
    "close_model_runtime_owner",
    "dispose_prepared_model_runtime",
    "dispose_previous_model_runtime",
    "install_prepared_model_runtime",
    "install_previous_model_runtime",
    "invalidate_model_runtime_owner",
    "model_runtime_owner",
    "prepare_model_runtime",
]

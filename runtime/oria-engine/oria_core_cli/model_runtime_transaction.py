"""Profile-CAS coordination and recovery fencing for model runtimes."""

from __future__ import annotations

import copy
import hashlib
import json
from dataclasses import dataclass, replace
from pathlib import Path
from types import MappingProxyType
from typing import Any, Callable, Literal, Mapping

from agent.model_runtime import (
    ModelRoute,
    ModelRouteIdentity,
    ModelRuntimeInstallError,
    ModelRuntimeInvariantError,
    ModelRuntimePreparationError,
    ModelRuntimeRequestTicket,
    PreparedModelRuntime,
    PreviousRuntimeHandle,
    begin_model_runtime_request,
    close_model_runtime_owner,
    dispose_prepared_model_runtime,
    dispose_previous_model_runtime,
    install_prepared_model_runtime,
    install_previous_model_runtime,
    model_runtime_owner,
    prepare_model_runtime,
)


ModelSwitchScope = Literal["global", "session", "once"]
ModelSwitchStatus = Literal[
    "committed",
    "session_only",
    "deferred",
    "cancelled",
    "stale",
    "rejected",
    "rehydrate_required",
]


@dataclass(frozen=True)
class ModelRuntimeSwitchOutcome:
    status: ModelSwitchStatus
    route: ModelRouteIdentity
    config_revision: str
    install_generation: int
    previous_runtime: PreviousRuntimeHandle | None = None
    error_code: str = ""
    error_message: str = ""


@dataclass(frozen=True)
class ModelRuntimeRecoveryState:
    profile_home: Path
    route: ModelRouteIdentity
    config_revision: str
    error_code: str
    status: Literal["pending", "running", "failed"]


class ModelRuntimeRecoveryError(RuntimeError):
    """A prompt cannot enter while committed runtime state needs rehydration."""


class _StaleConfigRevision(RuntimeError):
    def __init__(self, current_revision: str) -> None:
        super().__init__("model runtime configuration changed")
        self.current_revision = current_revision


class _RecoveryFenceActive(RuntimeError):
    def __init__(self, state: ModelRuntimeRecoveryState) -> None:
        super().__init__("model runtime recovery fence is active")
        self.state = state


_PROTECTED_RUNTIME_FIELDS = (
    "model",
    "provider",
    "requested_provider",
    "base_url",
    "api_mode",
    "api_key",
    "client",
    "_anthropic_client",
    "_anthropic_api_key",
    "_anthropic_base_url",
    "_is_anthropic_oauth",
    "_client_kwargs",
    "_credential_pool",
    "_credential_pool_entry_id",
    "_config_context_length",
    "_use_prompt_caching",
    "_use_native_cache_layout",
    "reasoning_config",
    "_primary_runtime",
    "_fallback_chain",
    "_fallback_model",
)


def _normal_home(profile_home: Path) -> Path:
    return Path(profile_home).expanduser().resolve(strict=False)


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


def _read_exact_config(profile_home: Path) -> dict[str, Any]:
    from oria_core_cli.config import read_user_config_raw

    return read_user_config_raw(_normal_home(profile_home) / "config.yaml")


def _canonical_revision_value(value: Any) -> Any:
    if isinstance(value, Mapping):
        return {
            key: _canonical_revision_value(item)
            for key, item in value.items()
        }
    if isinstance(value, (list, tuple)):
        return [_canonical_revision_value(item) for item in value]
    return value


def model_runtime_config_revision(config: Mapping[str, Any]) -> str:
    revision_payload = {
        "providers": _canonical_revision_value(config.get("providers")),
        "custom_providers": _canonical_revision_value(
            config.get("custom_providers")
        ),
        "model": _canonical_revision_value(config.get("model")),
    }
    return hashlib.sha256(
        json.dumps(
            revision_payload,
            sort_keys=True,
            separators=(",", ":"),
            default=str,
        ).encode("utf-8")
    ).hexdigest()


def _identity(route: ModelRoute) -> ModelRouteIdentity:
    return ModelRouteIdentity(
        model=str(route.model or ""),
        provider=str(route.provider or ""),
        base_url=str(route.base_url or ""),
        api_mode=str(route.api_mode or ""),
    )


def _outcome(
    status: ModelSwitchStatus,
    route: ModelRoute | ModelRouteIdentity,
    revision: str,
    install_generation: int,
    *,
    previous: PreviousRuntimeHandle | None = None,
    error_code: str = "",
    error_message: str = "",
) -> ModelRuntimeSwitchOutcome:
    identity = route if isinstance(route, ModelRouteIdentity) else _identity(route)
    return ModelRuntimeSwitchOutcome(
        status=status,
        route=identity,
        config_revision=str(revision),
        install_generation=install_generation,
        previous_runtime=previous,
        error_code=error_code,
        error_message=error_message,
    )


def commit_global_model_route(
    *, profile_home: Path, expected_revision: str, route: ModelRoute
) -> str:
    """Commit one exact Profile route iff its preparation authority is current."""
    return _commit_global_model_route(
        profile_home=profile_home,
        expected_revision=expected_revision,
        route=route,
    )


def _commit_global_model_route(
    *,
    profile_home: Path,
    expected_revision: str,
    route: ModelRoute,
    owner_lock: Any | None = None,
    before_commit: Callable[[], None] | None = None,
    after_commit: Callable[[str], None] | None = None,
) -> str:
    from oria_core_cli.route_identity import should_clear_context_pin
    from oria_core_provider_reference import (
        mutate_profile_config,
        validate_provider_reference,
    )

    home = _normal_home(profile_home)

    def mutate(config: dict[str, Any]) -> str:
        if before_commit is not None:
            before_commit()
        current_revision = model_runtime_config_revision(config)
        if current_revision != expected_revision:
            raise _StaleConfigRevision(current_revision)
        validate_provider_reference(home, route.provider, config=config)
        model = config.get("model")
        if not isinstance(model, dict):
            model = {"default": model} if model else {}
            config["model"] = model
        if "context_length" in model and should_clear_context_pin(
            model.get("default") or model.get("model"),
            route.model,
            model.get("base_url"),
            route.base_url,
            model.get("provider"),
            route.provider,
        ):
            model["context_length"] = None
        model["default"] = route.model
        model["provider"] = route.provider
        if route.api_mode:
            model["api_mode"] = route.api_mode
        else:
            model.pop("api_mode", None)
        if route.base_url:
            model["base_url"] = route.base_url
        else:
            model.pop("base_url", None)
        model.pop("api_key", None)
        return model_runtime_config_revision(config)

    return mutate_profile_config(
        home,
        mutate,
        owner_lock=owner_lock,
        after_write=after_commit,
    )


def _failure_status(exc: BaseException, *, closed: bool) -> ModelSwitchStatus:
    message = str(exc).lower()
    if closed or "closed" in message:
        return "cancelled"
    if "superseded" in message:
        return "rejected"
    if "generation" in message or "stale" in message:
        return "stale"
    return "rejected"


def _failure_code(status: ModelSwitchStatus, phase: str) -> str:
    if status == "cancelled":
        return "agent_closed"
    if status == "stale":
        return "stale_generation"
    if "prepare" in phase:
        return "preparation_failed"
    return "install_rejected"


def _safe_failure_message(status: ModelSwitchStatus, phase: str) -> str:
    if status == "cancelled":
        return "Model runtime request was cancelled."
    if status == "stale":
        return "Model runtime request became stale."
    if "prepare" in phase:
        return "Model runtime preparation was rejected."
    return "Model runtime installation was rejected."


def _assert_live_route_matches(agent: Any, route: ModelRoute) -> None:
    actual = (
        str(getattr(agent, "model", "") or ""),
        str(getattr(agent, "provider", "") or ""),
        str(getattr(agent, "base_url", "") or ""),
        str(getattr(agent, "api_mode", "") or ""),
    )
    expected = (route.model, route.provider, route.base_url, route.api_mode)
    if actual != expected:
        raise ModelRuntimeInvariantError("installed model runtime route mismatch")


def _mark_rehydrate_required(
    owner: Any,
    profile_home: Path,
    route: ModelRoute,
    revision: str,
) -> None:
    owner.recovery_state = ModelRuntimeRecoveryState(
        profile_home=_normal_home(profile_home),
        route=_identity(route),
        config_revision=revision,
        error_code="install_invariant_failed",
        status="pending",
    )


def _recovery_fence_outcome(
    owner: Any, state: ModelRuntimeRecoveryState
) -> ModelRuntimeSwitchOutcome:
    return _outcome(
        "rehydrate_required",
        state.route,
        state.config_revision,
        owner.install_generation,
        error_code="rehydration_required",
        error_message="Committed model runtime requires rehydration.",
    )


def _raise_if_recovery_fenced(owner: Any) -> None:
    state = owner.recovery_state
    if state is not None:
        raise _RecoveryFenceActive(state)


def execute_model_runtime_switch(
    agent: Any | None,
    route: ModelRoute,
    *,
    profile_home: Path,
    scope: ModelSwitchScope,
    retain_previous: bool = False,
    allow_deferred: bool = False,
    request_ticket: ModelRuntimeRequestTicket | None = None,
) -> ModelRuntimeSwitchOutcome:
    """Prepare outside the owner lock, then atomically commit and install."""
    home = _normal_home(profile_home)
    if scope not in {"global", "session", "once"}:
        return _outcome(
            "rejected",
            route,
            "",
            0,
            error_code="invalid_scope",
            error_message="Model runtime switch scope is invalid.",
        )
    if agent is None and scope != "global" and not (
        scope == "session" and allow_deferred
    ):
        return _outcome(
            "rejected",
            route,
            "",
            0,
            error_code="agent_required",
            error_message="A live Agent is required for a runtime switch.",
        )

    if agent is None:
        try:
            exact_config = copy.deepcopy(_read_exact_config(home))
            revision = model_runtime_config_revision(exact_config)
            if scope == "session":
                from oria_core_provider_reference import validate_provider_reference

                validate_provider_reference(home, route.provider, config=exact_config)
                return _outcome("deferred", route, revision, 0)
            committed_revision = commit_global_model_route(
                profile_home=home,
                expected_revision=revision,
                route=route,
            )
            return _outcome("committed", route, committed_revision, 0)
        except _StaleConfigRevision as exc:
            return _outcome(
                "stale",
                route,
                exc.current_revision,
                0,
                error_code="config_revision_changed",
                error_message=(
                    "Model runtime configuration changed during preparation."
                ),
            )
        except Exception:
            return _outcome(
                "rejected",
                route,
                "",
                0,
                error_code="config_commit_failed",
                error_message="Model runtime configuration could not be committed.",
            )

    owner = model_runtime_owner(agent)
    with owner.lock:
        if owner.recovery_state is not None:
            return _recovery_fence_outcome(owner, owner.recovery_state)
        if request_ticket is not None:
            try:
                owner.assert_current(
                    request_ticket.agent_generation,
                    request_ticket.request_generation,
                )
            except ModelRuntimeInstallError as exc:
                status = _failure_status(exc, closed=owner.closed)
                return _outcome(
                    status,
                    route,
                    "",
                    owner.install_generation,
                    error_code=_failure_code(status, "prepare"),
                    error_message=_safe_failure_message(status, "prepare"),
                )

    try:
        exact_config = copy.deepcopy(_read_exact_config(home))
        revision = model_runtime_config_revision(exact_config)
        config_snapshot = _freeze(exact_config)
    except Exception:
        return _outcome(
            "rejected",
            route,
            "",
            0,
            error_code="config_read_failed",
            error_message="Model runtime configuration could not be read.",
        )
    prepared: PreparedModelRuntime | None = None
    try:
        with owner.lock:
            _raise_if_recovery_fenced(owner)
            if request_ticket is None:
                ticket = begin_model_runtime_request(agent, profile_home=home)
            else:
                ticket = request_ticket
                owner.assert_current(
                    ticket.agent_generation, ticket.request_generation
                )
        prepared = prepare_model_runtime(
            agent,
            route,
            profile_home=home,
            config_snapshot=config_snapshot,
            config_revision=revision,
            expected_generation=ticket.agent_generation,
            request_generation=ticket.request_generation,
        )
    except _RecoveryFenceActive as exc:
        return _recovery_fence_outcome(owner, exc.state)
    except (ModelRuntimePreparationError, ModelRuntimeInstallError) as exc:
        if prepared is not None:
            dispose_prepared_model_runtime(prepared)
        status = _failure_status(exc, closed=owner.closed)
        return _outcome(
            status,
            route,
            revision,
            owner.install_generation,
            error_code=_failure_code(status, "prepare"),
            error_message=_safe_failure_message(status, "prepare"),
        )
    except Exception:
        if prepared is not None:
            dispose_prepared_model_runtime(prepared)
        return _outcome(
            "rejected",
            route,
            revision,
            owner.install_generation,
            error_code="preparation_failed",
            error_message="Model runtime preparation failed.",
        )

    try:
        installed = None
        post_commit_failed = False
        if scope == "global":
            def assert_current() -> None:
                _raise_if_recovery_fenced(owner)
                owner.assert_current(
                    ticket.agent_generation, ticket.request_generation
                )

            def install_after_commit(committed: str) -> None:
                nonlocal installed, post_commit_failed
                try:
                    installed = install_prepared_model_runtime(
                        agent,
                        prepared,
                        expected_generation=ticket.agent_generation,
                        retain_previous=retain_previous or scope == "once",
                    )
                    _assert_live_route_matches(agent, prepared.route)
                except Exception:
                    _mark_rehydrate_required(owner, home, prepared.route, committed)
                    post_commit_failed = True
                    if installed is not None and installed.previous is not None:
                        dispose_previous_model_runtime(agent, installed.previous)
                    dispose_prepared_model_runtime(prepared)

            committed_revision = _commit_global_model_route(
                profile_home=home,
                expected_revision=revision,
                route=prepared.route,
                owner_lock=owner.lock,
                before_commit=assert_current,
                after_commit=install_after_commit,
            )
            if post_commit_failed:
                return _outcome(
                    "rehydrate_required",
                    prepared.route,
                    committed_revision,
                    owner.install_generation,
                    error_code="install_invariant_failed",
                    error_message="Committed model runtime requires rehydration.",
                )
        else:
            with owner.lock:
                _raise_if_recovery_fenced(owner)
                owner.assert_current(
                    ticket.agent_generation, ticket.request_generation
                )
                committed_revision = revision
                installed = install_prepared_model_runtime(
                    agent,
                    prepared,
                    expected_generation=ticket.agent_generation,
                    retain_previous=retain_previous or scope == "once",
                )
                _assert_live_route_matches(agent, prepared.route)

        if installed is None:
            raise ModelRuntimeInvariantError(
                "committed model runtime was not installed"
            )
        status: ModelSwitchStatus = {
            "global": "committed",
            "session": "session_only",
            "once": "session_only",
        }[scope]
        return _outcome(
            status,
            prepared.route,
            committed_revision,
            installed.install_generation,
            previous=(
                installed.previous
                if retain_previous or scope == "once"
                else None
            ),
        )
    except _RecoveryFenceActive as exc:
        dispose_prepared_model_runtime(prepared)
        return _recovery_fence_outcome(owner, exc.state)
    except _StaleConfigRevision as exc:
        dispose_prepared_model_runtime(prepared)
        return _outcome(
            "stale",
            prepared.route,
            exc.current_revision,
            owner.install_generation,
            error_code="config_revision_changed",
            error_message="Model runtime configuration changed during preparation.",
        )
    except (ModelRuntimeInstallError, ModelRuntimePreparationError) as exc:
        dispose_prepared_model_runtime(prepared)
        status = _failure_status(exc, closed=owner.closed)
        return _outcome(
            status,
            prepared.route,
            revision,
            owner.install_generation,
            error_code=_failure_code(status, "install"),
            error_message=_safe_failure_message(status, "install"),
        )
    except Exception:
        dispose_prepared_model_runtime(prepared)
        return _outcome(
            "rejected",
            prepared.route,
            revision,
            owner.install_generation,
            error_code="install_failed",
            error_message="Model runtime installation failed.",
        )


def reserve_model_runtime_switch(
    agent: Any, *, profile_home: Path
) -> ModelRuntimeRequestTicket:
    """Reserve the Task 2 request generation for a queued live switch."""
    return begin_model_runtime_request(agent, profile_home=_normal_home(profile_home))


def restore_previous_model_runtime(
    agent: Any, handle: PreviousRuntimeHandle, *, profile_home: Path
) -> ModelRuntimeSwitchOutcome:
    owner = model_runtime_owner(agent)
    try:
        with owner.lock:
            _raise_if_recovery_fenced(owner)
            current_route = ModelRouteIdentity(
                model=str(getattr(agent, "model", "") or ""),
                provider=str(getattr(agent, "provider", "") or ""),
                base_url=str(getattr(agent, "base_url", "") or ""),
                api_mode=str(getattr(agent, "api_mode", "") or ""),
            )
            installed, restored_route, config_revision = install_previous_model_runtime(
                agent,
                handle,
                profile_home=_normal_home(profile_home),
            )
            _assert_live_route_matches(
                agent,
                ModelRoute(
                    model=restored_route.model,
                    provider=restored_route.provider,
                    api_key="",
                    base_url=restored_route.base_url,
                    api_mode=restored_route.api_mode,
                ),
            )
            return _outcome(
                "session_only",
                restored_route,
                config_revision,
                installed.install_generation,
            )
    except _RecoveryFenceActive as exc:
        return _recovery_fence_outcome(owner, exc.state)
    except (ModelRuntimeInstallError, ModelRuntimePreparationError) as exc:
        status = _failure_status(exc, closed=owner.closed)
        return _outcome(
            status,
            current_route,
            "",
            owner.install_generation,
            error_code=_failure_code(status, "install"),
            error_message=_safe_failure_message(status, "install"),
        )


def _snapshot_runtime_value(value: Any) -> Any:
    if isinstance(value, Mapping):
        return {
            key: _snapshot_runtime_value(item)
            for key, item in value.items()
        }
    if isinstance(value, list):
        return [_snapshot_runtime_value(item) for item in value]
    if isinstance(value, tuple):
        return tuple(_snapshot_runtime_value(item) for item in value)
    if isinstance(value, set):
        return {_snapshot_runtime_value(item) for item in value}
    return value


def publish_model_runtime_outcome(
    agent: Any,
    outcome: ModelRuntimeSwitchOutcome,
    publish: Callable[[], None],
) -> bool:
    owner = model_runtime_owner(agent)
    with owner.lock:
        if outcome.status not in {"committed", "session_only", "deferred"}:
            return False
        if owner.closed:
            return False
        if owner.recovery_state is not None:
            return False
        if outcome.install_generation != owner.install_generation:
            return False
        before = {
            name: _snapshot_runtime_value(getattr(agent, name, None))
            for name in _PROTECTED_RUNTIME_FIELDS
        }
        owner.publishing = True
        try:
            publish()
        finally:
            owner.publishing = False
        changed = [
            name
            for name, value in before.items()
            if getattr(agent, name, None) is not value
            and getattr(agent, name, None) != value
        ]
        if changed:
            for name in changed:
                setattr(agent, name, before[name])
            raise ModelRuntimeInvariantError(
                "model runtime publication callback mutated installed fields"
            )
        return True


def _resolve_committed_model_route(
    profile_home: Path, config: Mapping[str, Any]
) -> ModelRoute:
    model = config.get("model")
    if not isinstance(model, Mapping):
        raise ModelRuntimeRecoveryError(
            "model runtime rehydration could not resolve committed configuration"
        )
    model_name = str(model.get("default") or model.get("model") or "").strip()
    provider = str(model.get("provider") or "").strip()
    if not model_name or not provider:
        raise ModelRuntimeRecoveryError(
            "model runtime rehydration could not resolve committed route"
        )
    from oria_core_cli.provider_auth_lifecycle import _profile_scope
    from oria_core_cli.runtime_provider import resolve_runtime_provider

    with _profile_scope(_normal_home(profile_home)):
        runtime = resolve_runtime_provider(
            requested=provider,
            explicit_base_url=str(model.get("base_url") or "") or None,
            target_model=model_name,
        )
    return ModelRoute(
        model=model_name,
        provider=provider,
        api_key=runtime.get("api_key", ""),
        base_url=str(runtime.get("base_url") or model.get("base_url") or ""),
        api_mode=str(runtime.get("api_mode") or model.get("api_mode") or ""),
    )


def ensure_model_runtime_ready(agent: Any) -> None:
    """Fence prompt entry and rehydrate an exact committed Profile if needed."""
    owner = model_runtime_owner(agent)
    with owner.lock:
        state = owner.recovery_state
        if state is None:
            return
        if state.status == "running":
            raise ModelRuntimeRecoveryError(
                "model runtime rehydration is already running"
            )
        running = replace(state, status="running")
        owner.recovery_state = running

    prepared: PreparedModelRuntime | None = None
    failure: ModelRuntimeRecoveryError | None = None
    try:
        exact_config = copy.deepcopy(_read_exact_config(running.profile_home))
        revision = model_runtime_config_revision(exact_config)
        route = _resolve_committed_model_route(running.profile_home, exact_config)
        ticket = begin_model_runtime_request(
            agent, profile_home=running.profile_home
        )
        prepared = prepare_model_runtime(
            agent,
            route,
            profile_home=running.profile_home,
            config_snapshot=_freeze(exact_config),
            config_revision=revision,
            expected_generation=ticket.agent_generation,
            request_generation=ticket.request_generation,
        )
        from oria_core_provider_reference import provider_reference_fence

        with provider_reference_fence(running.profile_home):
            with owner.lock:
                owner.assert_current(
                    ticket.agent_generation, ticket.request_generation
                )
                current_revision = model_runtime_config_revision(
                    copy.deepcopy(_read_exact_config(running.profile_home))
                )
                if current_revision != revision:
                    raise _StaleConfigRevision(current_revision)
                install_prepared_model_runtime(
                    agent,
                    prepared,
                    expected_generation=ticket.agent_generation,
                )
                _assert_live_route_matches(agent, prepared.route)
                owner.recovery_state = None
    except Exception as exc:
        if prepared is not None:
            dispose_prepared_model_runtime(prepared)
        with owner.lock:
            current = owner.recovery_state
            if current is not None:
                owner.recovery_state = replace(
                    current,
                    error_code=(
                        "rehydration_stale"
                        if isinstance(exc, _StaleConfigRevision)
                        else "rehydration_failed"
                    ),
                    status="failed",
                )
        failure = ModelRuntimeRecoveryError(
            "model runtime rehydration failed; provider execution is fenced"
        )
    if failure is not None:
        raise failure


__all__ = [
    "ModelRuntimeRecoveryError",
    "ModelRuntimeRecoveryState",
    "ModelRuntimeSwitchOutcome",
    "ModelSwitchScope",
    "ModelSwitchStatus",
    "close_model_runtime_owner",
    "commit_global_model_route",
    "ensure_model_runtime_ready",
    "execute_model_runtime_switch",
    "model_runtime_config_revision",
    "publish_model_runtime_outcome",
    "reserve_model_runtime_switch",
    "restore_previous_model_runtime",
]

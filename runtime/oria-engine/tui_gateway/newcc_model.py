"""NewCC model extensions, bound onto the upstream server namespace."""
from __future__ import annotations
import base64
import contextlib
import contextvars
import copy
import hashlib
import hmac
import inspect
import json
import os
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Callable, NamedTuple, Optional
from tui_gateway import git_probe
from agent.profile_handoff import generate_profile_handoff_package
from agent.replay_cleanup import sanitize_replay_history
from .method_ctx import bind_module


def _store_deferred_model_override(
    session: dict, override: dict[str, str], *, pin_session_override: bool,
    preserve_failed_build_generation: bool = False,
) -> int:
    """Publish one lazy intent unless an Agent build already owns it."""
    lock = session.setdefault("agent_build_lock", threading.Lock())
    ready = session.get("agent_ready")
    with lock:
        build_in_progress = bool(session.get("agent_build_started")) and not (
            ready is not None and ready.is_set()
        )
        if build_in_progress:
            raise ValueError(
                "Agent initialization is in progress; retry the model switch when it finishes."
            )
        completed_failed_build = (preserve_failed_build_generation and ready is not None and ready.is_set()
                                  and session.get("agent") is None and session.get("agent_error") is not None)
        if not completed_failed_build:
            if ready is not None and ready.is_set() and session.get("agent") is None:
                ready.clear()
            session.pop("agent_error", None)
            session.pop("_agent_build_thread", None)
            session["agent_build_started"] = False
        # The native config setter owns replacement of a completed failed build.
        # Keep its generation/error/ready marker intact until it performs that CAS.
        generation = int(session.get("_deferred_model_generation", 0)) + 1
        session["_deferred_model_generation"] = generation
        session["_deferred_model_override"] = dict(override)
        if pin_session_override:
            session["model_override"] = dict(override)
        return generation


_git_branch_for_cwd = git_probe.branch


_resolve_cwd_git = git_probe.resolve


def _persisted_session_cwd(session: dict) -> str | None:
    """The cwd to stamp on the session's DB row, or None to leave it unset.

    See :func:`_ensure_session_db_row` for why the launch directory counts as a
    workspace for terminal sessions but not for the desktop.
    """
    if session.get("workspace_kind") == "projectless":
        if session.get("projectless_output_directory") and session.get("cwd"):
            # Managed standalone sessions preserve their private execution
            # boundary even though the Desktop renderer receives cwd=null.
            return _session_cwd(session)
        # TUI/CLI callers that omitted an explicit workspace retain the legacy
        # null stored cwd rather than promoting the process launch directory.
        return None
    return _newcc_upstream_persisted_session_cwd(session)


class _RawConfigDocument(dict):
    """Raw config plus the immutable provider baseline from that exact read."""

    def __init__(
        self,
        data: dict,
        provider_baseline: tuple[str, ...],
        config_path: Path,
    ):
        super().__init__(data)
        self.provider_baseline = provider_baseline
        self.config_path = config_path


def _resolved_config_home() -> Path:
    override = get_oria_core_home_override()
    return Path(override) if override else _oria_core_home


def _raw_config_document(data: dict, path: Path) -> _RawConfigDocument:
    from oria_core_provider_reference import provider_reference_state

    return _RawConfigDocument(data, provider_reference_state(data), path)


def _load_cfg_raw() -> dict:
    """Retain target backend/read-failure semantics and pin the provider baseline."""
    from oria_core_cli.config_read_errors import FailedConfigRead
    data = _newcc_upstream_load_cfg_raw()
    if isinstance(data, FailedConfigRead):
        return data
    return _raw_config_document(data, _active_config_path())


def _save_cfg(cfg: dict):
    global _cfg_cache, _cfg_mtime, _cfg_path

    from oria_core_cli.config import _CONFIG_LOCK, read_user_config_raw
    from oria_core_provider_reference import provider_config_write_guard
    from utils import atomic_roundtrip_yaml_save

    path = getattr(cfg, "config_path", _resolved_config_home() / "config.yaml")
    # Comment-, ordering-, and Unicode-preserving full-state write.
    # Replaces the previous `yaml.safe_dump(cfg, f)` (and later
    # `atomic_config_write`, which is not comment-preserving) which clobbered
    # the user's hand-written config every time we touched a single setting
    # (top-level keys reordered alphabetically, comments dropped, kaomoji
    # mangled to \\uXXXX escapes). Fails closed on an unreadable existing
    # config.yaml the same way atomic_config_write does (see
    # atomic_roundtrip_yaml_save's require_readable_config_before_write call).
    baseline = getattr(cfg, "provider_baseline", None)
    with provider_config_write_guard(
        path.parent,
        cfg,
        owner_lock=_CONFIG_LOCK,
        read_current=lambda: read_user_config_raw(path),
        baseline=baseline,
    ):
        atomic_roundtrip_yaml_save(path, cfg)
    with _cfg_lock:
        _cfg_cache = copy.deepcopy(cfg)
        _cfg_path = path
        try:
            _cfg_mtime = path.stat().st_mtime
        except Exception:
            _cfg_mtime = None


def _model_switch_profile_home(session: dict | None) -> Path:
    """Return the exact Profile authority for one TUI/Desktop session."""
    if isinstance(session, dict) and session.get("profile_home"):
        return Path(session["profile_home"])
    return _resolved_config_home()


def _public_model_override(route, *, deferred: bool = False) -> dict[str, str]:
    """Project a runtime route without retaining credentials or clients."""
    override = {
        "model": str(route.model or ""),
        "provider": str(route.provider or ""),
    }
    # A lazy deferred selection is only an intent consumed by provider
    # resolution during Agent creation.  It must not become a shadow endpoint
    # authority.  Installed live sessions may persist their resolved public
    # transport identity so resume restores the same runtime.
    if deferred:
        from providers import get_provider_profile
        profile = get_provider_profile(route.provider)
        if (profile is not None and profile.auth_type == "external_process"
                and str(route.base_url or "") == str(profile.base_url or "")):
            # A registered process URI selects a local transport, not a saved
            # remote credential/endpoint authority. Native rebuilds need it.
            override["base_url"] = str(route.base_url or "")
            override["api_mode"] = str(route.api_mode or "")
    if not deferred:
        override["base_url"] = str(route.base_url or "")
        override["api_mode"] = str(route.api_mode or "")
    return override


def _dispose_session_one_turn_restore(session: dict | None) -> None:
    """Release a retained once runtime that will no longer be restored."""
    if not isinstance(session, dict):
        return
    handle = session.pop("one_turn_model_restore", None)
    agent = session.get("agent")
    if handle is None or agent is None:
        return
    try:
        from agent.model_runtime import (
            ModelRuntimeInstallError,
            PreviousRuntimeHandle,
            dispose_previous_model_runtime,
        )

        if isinstance(handle, PreviousRuntimeHandle):
            dispose_previous_model_runtime(agent, handle)
    except ModelRuntimeInstallError:
        logger.debug("TUI one-turn runtime was already unavailable")


def _restore_one_turn_model_runtime(sid: str, session: dict, handle):
    """Restore one opaque retained runtime and publish its projection."""
    from dataclasses import replace

    from agent.model_runtime import (
        ModelRuntimeInstallError,
        dispose_previous_model_runtime,
    )
    from oria_core_cli.model_runtime_transaction import (
        publish_model_runtime_outcome,
        restore_previous_model_runtime,
    )

    agent = session.get("agent")
    if agent is None:
        raise ValueError("A live Agent is required for runtime restoration.")
    try:
        outcome = restore_previous_model_runtime(
            agent,
            handle,
            profile_home=_model_switch_profile_home(session),
        )
    except BaseException:
        # An unexpected resolver/install interruption must not strand the
        # retained runtime. Disposal is idempotent and consumes the opaque
        # handle exactly once when it is still owned.
        try:
            dispose_previous_model_runtime(agent, handle)
        except ModelRuntimeInstallError:
            logger.debug("interrupted TUI restore handle was already unavailable")
        raise
    if outcome.status != "session_only":
        try:
            dispose_previous_model_runtime(agent, handle)
        except ModelRuntimeInstallError:
            logger.debug("failed TUI restore handle was already unavailable")
        return outcome

    def publish() -> None:
        _restart_slash_worker(sid, session)
        _persist_live_session_runtime(session)
        _persist_live_session_system_prompt(session)
        _append_model_switch_marker(
            session, model=outcome.route.model, provider=outcome.route.provider
        )
        _emit("session.info", sid, _session_info(agent, session))

    if publish_model_runtime_outcome(agent, outcome, publish):
        return outcome
    return replace(
        outcome,
        status="stale",
        error_code="stale_publication",
        error_message="A newer model runtime superseded restoration.",
    )


def _queue_model_switch(
    session: dict,
    *,
    raw: str,
    confirm_expensive_model: bool,
    display_model: str,
    display_provider: str,
) -> int:
    """Replace a busy-session switch and return its monotonic generation."""
    queue_lock = session.setdefault("_model_switch_queue_lock", threading.Lock())
    # One linearization boundary must own both authorities. Otherwise request A
    # can reserve Task 2 ticket 1, request B can reserve ticket 2 and publish
    # its pending row, then A can overwrite that row with its stale ticket.
    # This lock is released before pending execution takes the Task 2 owner
    # lock, so the consumer side cannot form an inverse lock order.
    with queue_lock:
        request_ticket = None
        agent = session.get("agent")
        if agent is not None:
            from oria_core_cli.model_runtime_transaction import reserve_model_runtime_switch

            request_ticket = reserve_model_runtime_switch(
                agent, profile_home=_model_switch_profile_home(session)
            )
        generation = int(session.get("_model_switch_queue_generation", 0)) + 1
        session["_model_switch_queue_generation"] = generation
        session["pending_model_switch"] = {
            "raw": raw,
            "confirm_expensive_model": confirm_expensive_model,
            "display_model": display_model,
            "display_provider": display_provider,
            "generation": generation,
            "request_ticket": request_ticket,
        }
        return generation


def _pop_pending_model_switch(session: dict) -> dict | None:
    """Claim one queued switch without racing its atomic replacement."""
    queue_lock = session.setdefault("_model_switch_queue_lock", threading.Lock())
    with queue_lock:
        return session.pop("pending_model_switch", None)


def _apply_model_switch(
    sid: str,
    session: dict,
    raw_input: str,
    *,
    confirm_expensive_model: bool = False,
    pin_session_override: bool = True,
    parsed_flags: Any | None = None,
    persist_override: bool | None = None,
    preview_only: bool = False,
    queued_generation: int | None = None,
    request_ticket: Any | None = None,
    count_switch: bool = True,
    preserve_failed_build_generation: bool = False,
) -> dict:
    """Run resolution, Task 2 coordination, and publication in one Profile scope."""
    profile_home = _model_switch_profile_home(session)
    profile_secrets = build_profile_secret_scope(profile_home)
    authoritative = _profile_secret_scope_is_authoritative(profile_home)
    home_token = set_oria_core_home_override(profile_home)
    secret_token = set_secret_scope(
        profile_secrets, authoritative=authoritative
    )
    try:
        return _apply_model_switch_scoped(
            sid,
            session,
            raw_input,
            confirm_expensive_model=confirm_expensive_model,
            pin_session_override=pin_session_override,
            parsed_flags=parsed_flags,
            persist_override=persist_override,
            preview_only=preview_only,
            queued_generation=queued_generation,
            request_ticket=request_ticket,
            profile_home=profile_home,
            profile_secrets=profile_secrets,
            authoritative=authoritative,
            count_switch=count_switch,
            preserve_failed_build_generation=preserve_failed_build_generation,
        )
    finally:
        reset_secret_scope(secret_token)
        reset_oria_core_home_override(home_token)


def _apply_model_switch_scoped(
    sid: str,
    session: dict,
    raw_input: str,
    *,
    confirm_expensive_model: bool,
    pin_session_override: bool,
    parsed_flags: Any | None,
    persist_override: bool | None,
    preview_only: bool,
    queued_generation: int | None,
    request_ticket: Any | None,
    profile_home: Path,
    profile_secrets: dict[str, str],
    authoritative: bool,
    count_switch: bool = True,
    preserve_failed_build_generation: bool = False,
) -> dict:
    from oria_core_cli.model_switch import (
        parse_model_switch_args,
        switch_model,
        MODEL_SWITCH_ERR_ONCE_WITH_GLOBAL,
        MODEL_SWITCH_ERROR_TEXT,
    )
    from oria_core_cli.runtime_provider import resolve_runtime_provider

    if parsed_flags is None:
        parsed_flags = parse_model_switch_args(raw_input)
    if getattr(parsed_flags, "errors", None):
        raise ValueError(parsed_flags.error_messages()[0])
    if getattr(parsed_flags, "is_reset", False):
        _dispose_session_one_turn_restore(session)
        return _reset_session_model_override(sid, session)
    reasoning_effort = getattr(parsed_flags, "reasoning_effort", "") or ""
    if hasattr(parsed_flags, "model_input"):
        model_input = parsed_flags.model_input
        explicit_provider = parsed_flags.explicit_provider
        is_global_flag = parsed_flags.is_global
        is_session = parsed_flags.is_session
        one_turn = parsed_flags.is_once
    else:
        model_input, explicit_provider, is_global_flag, _force_refresh, is_session = parsed_flags
        one_turn = False
    # Conflict validation delegates to the shared single-owner parser; the
    # TUI surfaces it as a raised ValueError (its historical behavior)
    # using the canonical error copy.
    if is_global_flag and one_turn:
        raise ValueError(MODEL_SWITCH_ERROR_TEXT[MODEL_SWITCH_ERR_ONCE_WITH_GLOBAL])
    # TUI/Desktop persistence is explicit: only an RPC/profile scope that
    # deliberately opts into global mutation may write config.yaml. Config
    # sync, plain picks, session, and once scopes stay session-local.
    persist_global = (
        persist_override if persist_override is not None else bool(is_global_flag)
    )
    if not model_input:
        raise ValueError("model value required")

    agent = session.get("agent")
    if one_turn and not agent:
        raise ValueError("/model --once requires a live session")
    if agent:
        current_provider = getattr(agent, "provider", "") or ""
        current_model = getattr(agent, "model", "") or ""
        current_base_url = getattr(agent, "base_url", "") or ""
        current_api_key = getattr(agent, "api_key", "") or ""
    else:
        current_model = _resolve_model()
        current_provider = explicit_provider.strip()
        current_base_url = ""
        current_api_key = ""
        if not explicit_provider:
            runtime = resolve_runtime_provider(requested=None)
            current_provider = str(runtime.get("provider", "") or "")
            current_base_url = str(runtime.get("base_url", "") or "")
            # Preserve callable bearer providers without stringifying them.
            _runtime_key = runtime.get("api_key", "")
            current_api_key = (
                _runtime_key
                if callable(_runtime_key) and not isinstance(_runtime_key, str)
                else str(_runtime_key or "")
            )

    from oria_core_cli.newcc_model_library import model_library_home, model_library_scope
    library_home = model_library_home()
    credential_home = library_home or profile_home
    if library_home is not None:
        profile_secrets = build_profile_secret_scope(credential_home)

    # NewCC shares provider inventory/credentials; routing and persistence
    # continue to belong to the session's Profile.
    user_provs = None
    custom_provs = None
    cfg = None
    try:
        from oria_core_cli.config import (
            get_compatible_custom_providers,
            load_config,
        )

        cfg = load_config()
        with model_library_scope(config=cfg):
            from oria_core_cli.runtime_provider import load_config as model_config
            providers_cfg = model_config()
            user_provs = providers_cfg.get("providers")
            custom_provs = get_compatible_custom_providers(providers_cfg)
    except Exception:
        pass

    with model_library_scope(config=cfg):
        result = switch_model(
            raw_input=model_input,
            current_provider=current_provider,
            current_model=current_model,
            current_base_url=current_base_url,
            current_api_key=current_api_key,
            is_global=persist_global,
            explicit_provider=explicit_provider,
            user_providers=user_provs,
            custom_providers=custom_provs,
        )
    if not result.success:
        raise ValueError(result.error_message or "model switch failed")
    selected_provider_cfg = None
    selected_provider_name = explicit_provider.strip() or result.target_provider
    try:
        from oria_core_cli.config import read_user_config_raw

        raw_cfg = read_user_config_raw(credential_home / "config.yaml")
        raw_providers = raw_cfg.get("providers")
        if isinstance(raw_providers, dict):
            selected_provider_cfg = raw_providers.get(
                selected_provider_name
            ) or raw_providers.get(result.target_provider)
    except Exception:
        pass
    if selected_provider_cfg is None and isinstance(user_provs, dict):
        selected_provider_cfg = user_provs.get(
            selected_provider_name
        ) or user_provs.get(result.target_provider)
    selected_key_env = (
        str(selected_provider_cfg.get("key_env") or "").strip()
        if isinstance(selected_provider_cfg, dict)
        else ""
    )
    selected_api_key = (
        str(selected_provider_cfg.get("api_key") or "").strip()
        if isinstance(selected_provider_cfg, dict)
        else ""
    )
    configured_secret_ref = bool(selected_key_env) or (
        selected_api_key.startswith("${") and selected_api_key.endswith("}")
    )
    configured_secret_env = selected_key_env
    if not configured_secret_env and configured_secret_ref:
        configured_secret_env = selected_api_key[2:-1].strip()
    built_in_secret_envs: tuple[str, ...] = ()
    if not configured_secret_ref:
        try:
            from oria_core_cli.providers import resolve_provider_full

            provider_cfg = resolve_provider_full(
                selected_provider_name, user_provs, custom_provs
            )
            built_in_secret_envs = tuple(
                str(name)
                for name in getattr(provider_cfg, "api_key_env_vars", ())
                if name
            )
        except Exception:
            pass
    if not configured_secret_ref and not built_in_secret_envs:
        # Registry providers remain real even with a cold/offline models.dev
        # catalog. A missing catalog row must not turn an absent credential
        # into an accepted keyless route.
        from oria_core_cli.auth import PROVIDER_REGISTRY
        registry_provider = PROVIDER_REGISTRY.get(selected_provider_name)
        built_in_secret_envs = tuple(getattr(registry_provider, "api_key_env_vars", ()) or ())
    if authoritative and selected_provider_cfg is None and not result.api_key:
        from oria_core_cli.providers import ORIA_CORE_OVERLAYS
        keyless = bool(getattr(ORIA_CORE_OVERLAYS.get(selected_provider_name), "keyless", False))
        if not keyless:
            raise ValueError("Selected provider credential is unavailable in this Profile.")
    # A custom provider's explicit env reference belongs to this Profile's
    # secret scope and must be present there. Built-in providers are different:
    # their canonical resolver may return a manual/OAuth credential from the
    # Profile's auth.json pool without any .env entry. Do not second-guess that
    # resolver authority with api_key_env_vars membership.
    if (
        authoritative
        and configured_secret_env
        and not profile_secrets.get(configured_secret_env)
    ):
        raise ValueError("Selected provider credential is unavailable in this Profile.")
    if (
        configured_secret_ref or built_in_secret_envs
    ) and (not result.api_key or result.api_key == "no-key-required"):
        raise ValueError("Selected provider credential is unavailable in this Profile.")

    if agent:
        try:
            from oria_core_cli.context_switch_guard import merge_preflight_compression_warning

            _cfg_ctx = None
            if isinstance(cfg, dict):
                _mc = cfg.get("model", {})
                if isinstance(_mc, dict) and _mc.get("context_length") is not None:
                    _cfg_ctx = int(_mc["context_length"])
            merge_preflight_compression_warning(
                result,
                agent=agent,
                messages=list(session.get("history", [])),
                custom_providers=custom_provs,
                config_context_length=_cfg_ctx,
            )
        except Exception as exc:
            logger.debug("preflight-compression switch warning failed: %s", exc)

    if not confirm_expensive_model:
        try:
            from oria_core_cli.model_selection_guards import combined_selection_warning

            warning = combined_selection_warning(
                result.new_model,
                provider=result.target_provider,
                base_url=result.base_url or current_base_url,
                api_key=result.api_key or current_api_key,
                model_info=result.model_info,
            )
        except Exception:
            warning = None
        if warning is not None:
            confirm_msg = warning.message
            if result.warning_message:
                confirm_msg = f"{confirm_msg}\n\n{result.warning_message}"
            return {
                "value": result.new_model,
                "warning": confirm_msg,
                "confirm_required": True,
                "confirm_message": confirm_msg,
            }

    if preview_only:
        return {
            "value": result.new_model,
            "warning": result.warning_message or "",
            "confirm_required": False,
            "confirm_message": "",
            "scope": "once" if one_turn else ("global" if persist_global else "session"),
        }

    from agent.model_runtime import (
        ModelRoute,
        ModelRuntimeInstallError,
        PreviousRuntimeHandle,
        dispose_previous_model_runtime,
    )
    from oria_core_cli.model_runtime_transaction import (
        execute_model_runtime_switch,
        publish_model_runtime_outcome,
    )

    scope = "once" if one_turn else ("global" if persist_global else "session")
    route = ModelRoute(
        model=result.new_model,
        provider=result.target_provider,
        api_key=result.api_key,
        base_url=result.base_url or "",
        api_mode=result.api_mode or "",
        capabilities=getattr(result, "runtime_capabilities", None),
    )
    outcome = execute_model_runtime_switch(
        agent,
        route,
        profile_home=profile_home,
        scope=scope,
        retain_previous=scope == "once",
        allow_deferred=agent is None and scope == "session",
        request_ticket=request_ticket,
    )
    if outcome.status not in {"committed", "session_only", "deferred"}:
        raise ValueError(
            outcome.error_message or "Model runtime switch was rejected."
        )

    # A lazy global write is config-only. A lazy session selection is a
    # validated intent that provider authority resolves when the Agent is
    # created; it carries no endpoint, credential, or client.
    if agent is None:
        if outcome.status == "deferred":
            deferred_override = _public_model_override(
                outcome.route, deferred=True
            )
            _store_deferred_model_override(
                session,
                deferred_override,
                pin_session_override=pin_session_override,
                preserve_failed_build_generation=preserve_failed_build_generation,
            )
        return {
            "value": result.new_model,
            "warning": result.warning_message or "",
            "confirm_required": False,
            "confirm_message": "",
            "scope": scope,
            "deferred": outcome.status == "deferred",
        }

    pending_previous = session.get("one_turn_model_restore")
    did_publish = False

    def publish() -> None:
        nonlocal did_publish
        if (
            queued_generation is not None
            and int(session.get("_model_switch_queue_generation", 0))
            != queued_generation
        ):
            return
        if pin_session_override and not one_turn:
            session["model_override"] = _public_model_override(outcome.route)
            if not persist_global and session.get("follow_profile_config"):
                profile_model, profile_provider = _config_model_target()
                session["composer_override_profile"] = {"model": profile_model, "provider": profile_provider}
        if reasoning_effort:
            _apply_switch_reasoning(sid, session, agent, reasoning_effort,
                                    persist_global=persist_global, one_turn=one_turn)
        _restart_slash_worker(sid, session)
        _persist_live_session_runtime(session)
        _persist_live_session_system_prompt(session)
        _append_model_switch_marker(
            session, model=outcome.route.model, provider=outcome.route.provider
        )
        if (
            isinstance(pending_previous, PreviousRuntimeHandle)
            and pending_previous is not outcome.previous_runtime
        ):
            try:
                dispose_previous_model_runtime(agent, pending_previous)
            except ModelRuntimeInstallError:
                logger.debug("superseded TUI once runtime was unavailable")
        if one_turn:
            session["one_turn_model_restore"] = outcome.previous_runtime
        else:
            session.pop("one_turn_model_restore", None)
        _emit("session.info", sid, _session_info(agent, session))
        did_publish = True

    publication_accepted = publish_model_runtime_outcome(agent, outcome, publish)
    if not publication_accepted or not did_publish:
        if outcome.previous_runtime is not None:
            try:
                dispose_previous_model_runtime(agent, outcome.previous_runtime)
            except ModelRuntimeInstallError:
                logger.debug("stale TUI once runtime was unavailable")
        if (
            queued_generation is not None
            and int(session.get("_model_switch_queue_generation", 0))
            != queued_generation
        ):
            return {
                "value": result.new_model,
                "warning": result.warning_message or "",
                "confirm_required": False,
                "confirm_message": "",
                "scope": scope,
                "deferred": True,
                "stale": True,
            }
        raise ValueError("Model runtime publication was superseded.")
    if count_switch:
        from oria_core_cli.observability.shared_metrics_events import record_model_switch
        record_model_switch(from_provider=current_provider, to_provider=result.target_provider,
                            surface=_session_source(session), from_model=current_model,
                            session_id=getattr(agent, "session_id", None))
    return {
        "value": result.new_model,
        "warning": result.warning_message or "",
        "confirm_required": False,
        "confirm_message": "",
        "scope": scope,
    }


def _apply_pending_model_switch(sid: str, session: dict) -> None:
    """Apply a model switch queued while a turn was running.

    ``config.set model`` on a busy session doesn't mutate the live agent (the
    worker thread is reading model/client mid-request); it stashes the pick in
    ``session["pending_model_switch"]``.  This runs on the TURN thread at turn
    start — before the first model call, nothing in flight — so the in-place
    swap (client rebuild, the slow part) is safe here.  A failed switch keeps
    the current model and never blocks the turn, matching
    ``_sync_agent_model_with_config``.
    """
    if session.get("agent") is None:
        return
    while pending := _pop_pending_model_switch(session):
        try:
            result = _apply_model_switch(
                sid,
                session,
                pending["raw"],
                confirm_expensive_model=bool(
                    pending.get("confirm_expensive_model")
                ),
                queued_generation=int(pending.get("generation", 0) or 0),
                request_ticket=pending.get("request_ticket"),
            )
            # A queued pick is a deliberate user action; honour the
            # expensive-model confirmation rather than applying it silently.
            if result.get("confirm_required"):
                _report_dropped_model_pick(sid, session, pending,
                    result.get("confirm_message") or result.get("warning") or "selection requires confirmation")
        except Exception as e:
            _report_dropped_model_pick(sid, session, pending, str(e))



def _report_dropped_model_pick(sid, session, pending, detail):
    model = str(pending.get("display_model") or pending.get("raw") or "model")
    logger.warning("Queued model switch to %s dropped for session %s: %s", model, sid, detail.split("\n", 1)[0])
    _emit("notification.show", sid, {"level": "warn", "text": f"Model pick {model} was dropped; choose it again.",
        "key": "model_switch.dropped", "id": "model_switch.dropped"})
    _emit_session_info(sid, session)

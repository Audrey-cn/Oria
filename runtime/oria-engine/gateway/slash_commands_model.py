"""Gateway slash commands that switch or tune the model route:
/model, /codex-runtime, /reasoning, /fast, /personality.

Split out of ``gateway/slash_commands.py``; bound onto ``GatewayRunner`` through
``GatewaySlashCommandsMixin``. Origin internals are imported lazily inside the bodies to avoid
the import cycle.
"""

from __future__ import annotations

import asyncio
import contextlib
import dataclasses
import logging
import threading
import inspect
from pathlib import Path
from gateway.session import (MODEL_RUNTIME_PROJECTION_RECOVERY_VERSION, SessionSource, build_session_key, sanitize_model_override, sanitize_model_runtime_projection_recovery)
from gateway.session_state import ModelRuntimeProjectionRecovery, OneTurnProjectionRepairOwner
from typing import Any, Optional

from agent.i18n import t
from gateway.platforms.event import MessageEvent
from oria_core_cli.config import atomic_config_write
from utils import base_url_host_matches

logger = logging.getLogger("gateway.run")  # log-record parity with gateway/run.py

# /fast argument -> (service tier, persisted value, i18n label key; None = value.upper()).
_FAST_SELECTIONS = {
    "fast": ("priority", "fast", "gateway.fast.label_fast"),
    "on": ("priority", "fast", "gateway.fast.label_fast"),
    "normal": (None, "normal", "gateway.fast.label_normal"),
    "off": (None, "normal", "gateway.fast.label_normal"),
    "auto": ("auto", "auto", None),
    "cold": ("cold", "cold", None),
    "ultrafast": ("ultrafast", "ultrafast", None),
}


def _fast_route_supports(model: str, runtime: dict, tier: Optional[str] = None) -> bool:
    """The turn's own gate (``run_turn.py::_resolve_turn_agent_config``): a tier /fast accepts must be
    one the session's next request actually carries, so proxies and other providers are refused."""
    from oria_core_cli.models import resolve_fast_mode_overrides

    return resolve_fast_mode_overrides(
        model, provider=runtime.get("provider"), base_url=runtime.get("base_url"), tier=tier) is not None


# /reasoning display-toggle arguments -> show_reasoning value.
_REASONING_DISPLAY_TOGGLES = {"show": True, "on": True, "hide": False, "off": False}


def _model_switch_skew_guard() -> Optional[str]:
    """Refuse a model switch when the gateway is running stale code: a first-time lazy import on
    a new code path can crash on a stale cached dependency. Scoped to the highest-risk trigger."""
    from gateway.code_skew import detect_code_skew

    skew = detect_code_skew()
    if not skew:
        return None
    boot_rev, disk_rev = skew
    return t(
        "gateway.model.error_prefix",
        error=t("gateway.model.err_skew", boot_rev=boot_rev, disk_rev=disk_rev),
    )


async def _persist_model_switch_to_config(result, config_path) -> None:
    """Write-through a resolved /model switch to the profile config at ``config_path``, off the
    event loop (the route comparison can do cold-start disk I/O)."""
    from oria_core_cli.model_switch import persist_model_selection
    await asyncio.to_thread(persist_model_selection, result, config_path)


@dataclasses.dataclass
class _ModelSwitchContext:
    """Everything a /model switch needs beyond the target: current route + persistence policy."""

    session_key: str
    source: Any
    config_path: Any
    persist_global: bool
    one_turn: bool = False
    reasoning_effort: str = ""  # `--reasoning <level>` riding with the pick (typed path only)
    restore_snapshot: Optional[dict] = None
    current_model: str = ""
    current_provider: str = "openrouter"
    # The provider actually configured/overridden (None = unset): ``current_provider`` defaults to
    # openrouter for switch_model, which must not label the configured model in metrics.
    route_provider: Optional[str] = None
    current_base_url: str = ""
    current_api_key: str = ""
    user_provs: Any = None
    custom_provs: Any = None
    raw_input: str = ""
    explicit_provider: str = ""
    runtime_agent: Any = None
    request_ticket: Any = None
    boundary_generation: int | None = None
    excluded_provs: list = dataclasses.field(default_factory=list)

    def read_config(self) -> None:
        """Fill the current route from ``config_path``; fail-open to the defaults."""
        from gateway.run import _load_gateway_config
        try:
            cfg = _load_gateway_config(config_path=self.config_path)
            if not cfg:
                return
            model_cfg = cfg.get("model", {})
            if isinstance(model_cfg, dict):
                self.current_model = model_cfg.get("default", "")
                self.current_provider = model_cfg.get("provider", self.current_provider)
                self.route_provider = model_cfg.get("provider")
                self.current_base_url = model_cfg.get("base_url", "")
            self.user_provs = cfg.get("providers")
            try:
                from oria_core_cli.config import get_compatible_custom_providers
                self.custom_provs = get_compatible_custom_providers(cfg)
            except Exception:
                self.custom_provs = cfg.get("custom_providers")
            excl = cfg.get("model_catalog", {}).get("excluded_providers")
            if isinstance(excl, list):
                self.excluded_provs = excl
        except Exception:
            pass

    def apply_override(self, override: dict) -> None:
        """A session /model override supersedes the configured route."""
        if override:
            self.current_model = override.get("model", self.current_model)
            self.current_provider = override.get("provider", self.current_provider)
            self.route_provider = override.get("provider", self.route_provider)
            self.current_base_url = override.get("base_url", self.current_base_url)
            self.current_api_key = override.get("api_key", self.current_api_key)



_TEXT_LISTING_MODELS = 5


def _model_provider_listing_lines(providers) -> list[str]:
    """Text-list body for ``/model`` with no args on platforms without a picker."""
    lines: list[str] = []
    for p in providers:
        tag = t("gateway.model.current_tag") if p["is_current"] else ""
        lines.append(f"**{p['name']}** `--provider {p['slug']}`{tag}:")
        if p["models"]:
            shown = p["models"][:_TEXT_LISTING_MODELS]  # uncapped rows arrive full; this is a preview
            model_strs = ", ".join(f"`{m}`" for m in shown)
            hidden = p["total_models"] - len(shown)
            extra = t("gateway.model.more_models_suffix", count=hidden) if hidden > 0 else ""
            lines.append(f"  {model_strs}{extra}")
        elif p.get("api_url"):
            lines.append(f"  `{p['api_url']}`")
        lines.append("")
    return lines


def _clean_str(value):
    return value.strip() if isinstance(value, str) else ""


class _ModelRuntimeProjectionOwnerSuperseded(RuntimeError):
    pass


class GatewayModelCommandsMixin:
    """Model-route slash commands (/model, /codex-runtime, /reasoning, /fast, /personality)."""

    def _cached_agent_for_model_switch(self, session_key: str):
        """Return the idle Agent that owns this session's live runtime."""
        cache = getattr(self, "_agent_cache", None)
        if cache is None:
            return None
        lock = getattr(self, "_agent_cache_lock", None)
        if lock is not None:
            with lock:
                cached = cache.get(session_key)
        else:
            cached = cache.get(session_key)
        if isinstance(cached, (tuple, list)):
            return cached[0] if cached else None
        return cached


    async def _reserve_gateway_model_runtime_request(
        self,
        session_key: str,
        profile_home: Path,
        *,
        one_turn: bool = False,
    ):
        """Reserve live request order before fallible model resolution."""
        # Never nest the short boundary lock with the cache lock. Eviction
        # may claim the cache first; generation + exact-owner checks close the
        # gap without an ABBA lock order.
        agent = self._cached_agent_for_model_switch(session_key)
        state = self._session_state(session_key)
        with state.persistent.model_runtime_boundary_lock:
            boundary_generation = (
                state.persistent.model_runtime_boundary_generation
            )
        if agent is None:
            return None, None, boundary_generation
        from oria_core_cli.model_runtime_transaction import (
            reserve_model_runtime_switch,
        )

        async def reserve():
            if one_turn and self._pending_one_turn_model_restores.get(
                session_key
            ) is not None:
                return None
            return await asyncio.to_thread(
                reserve_model_runtime_switch,
                agent,
                profile_home=Path(profile_home),
            )

        async with state.persistent.model_runtime_switch_lock:
            ticket = await reserve()
        return agent, ticket, boundary_generation


    async def _reserve_gateway_model_runtime_request_for_conversation(
        self,
        session_key: str,
        profile_home: Path,
        *,
        conversation_generation: int,
        one_turn: bool = False,
    ):
        """Reserve only if slow baseline work stayed in one conversation."""
        agent = self._cached_agent_for_model_switch(session_key)
        state = self._session_state(session_key)
        async with state.persistent.model_runtime_switch_lock:
            with state.persistent.model_runtime_boundary_lock:
                boundary_generation = (
                    state.persistent.model_runtime_boundary_generation
                )
                current_conversation_generation = (
                    state.persistent.model_runtime_conversation_generation
                )
            if current_conversation_generation != conversation_generation:
                return None, None, boundary_generation, False
            if agent is None:
                return None, None, boundary_generation, True
            if one_turn and self._pending_one_turn_model_restores.get(
                session_key
            ) is not None:
                return agent, None, boundary_generation, True
            from oria_core_cli.model_runtime_transaction import (
                reserve_model_runtime_switch,
            )

            ticket = await asyncio.to_thread(
                reserve_model_runtime_switch,
                agent,
                profile_home=Path(profile_home),
            )
            return agent, ticket, boundary_generation, True


    async def _consume_model_command_auto_reset_boundary(
        self, source: SessionSource, session_key: str
    ) -> str:
        """Advance a pending auto-reset before any model request ownership."""
        store = getattr(self, "session_store", None)
        if store is None:
            return session_key
        entry = await asyncio.to_thread(store.get_or_create_session, source)
        resolved_key = str(getattr(entry, "session_key", None) or session_key)
        if not getattr(entry, "was_auto_reset", False):
            return session_key
        self._clear_conversation_scope(
            resolved_key, reason="auto_reset_model_command"
        )
        self._evict_cached_agent(resolved_key)
        entry.was_auto_reset = False
        return resolved_key


    def _projection_override_for_recovery(
        self, anchor: ModelRuntimeProjectionRecovery
    ) -> dict[str, Any] | None:
        """Build the persistable route projection without shadow authority."""
        if anchor.store_should_clear:
            return None
        return dict(anchor.store_projection or {})


    def _model_command_persisted_baseline_sync(
        self, session_key: str
    ) -> dict[str, Any]:
        """Resolve a handler-local baseline without publishing live memory."""
        store = getattr(self, "session_store", None)
        if store is None:
            return {}
        persisted = store.get_model_override(session_key)
        if not persisted:
            return {}
        baseline: dict[str, Any] = dict(persisted)
        provider = baseline.get("provider")
        runtime: dict[str, Any] = {}
        if provider:
            from gateway.run import (
                _rehydrated_model_route,
                _resolve_runtime_agent_kwargs_for_provider,
            )

            try:
                runtime = _resolve_runtime_agent_kwargs_for_provider(provider)
            except Exception:
                logger.debug(
                    "Model command baseline credential resolution failed "
                    "(provider=%s)",
                    provider,
                    exc_info=True,
                )
            baseline["api_key"] = runtime.get("api_key")
            if not baseline.get("base_url"):
                baseline["base_url"] = runtime.get("base_url")
            baseline["api_mode"], baseline["base_url"] = _rehydrated_model_route(
                provider=provider,
                model=str(baseline.get("model") or ""),
                base_url=baseline.get("base_url"),
                persisted_api_mode=persisted.get("api_mode"),
                provider_api_mode=runtime.get("api_mode"),
            )
        return baseline


    def _model_runtime_projection_recovery_payload(
        self, anchor: ModelRuntimeProjectionRecovery
    ) -> dict[str, Any]:
        payload = sanitize_model_runtime_projection_recovery(
            {
                "version": MODEL_RUNTIME_PROJECTION_RECOVERY_VERSION,
                "scope": anchor.scope,
                "config_revision": anchor.config_revision,
                "install_generation": anchor.install_generation,
                "route": {
                    "model": anchor.model,
                    "provider": anchor.provider,
                    "base_url": anchor.base_url,
                    "api_mode": anchor.api_mode,
                },
                "store_projection": anchor.store_projection,
                "store_should_clear": anchor.store_should_clear,
                "pending": {
                    "db": anchor.db_pending,
                    "store": anchor.store_pending,
                },
                "previous_model": anchor.previous_model,
                "provider_label": anchor.provider_label,
                "suppress_note": anchor.suppress_note,
                "profile": str(getattr(anchor.source, "profile", None) or ""),
                "attempt_count": anchor.attempt_count,
            }
        )
        if payload is None:
            raise ValueError("Invalid model runtime projection recovery cursor")
        return payload


    def _persist_model_runtime_projection_recovery_sync(
        self, anchor: ModelRuntimeProjectionRecovery
    ) -> None:
        # Emergency process-local fence is published before either durable
        # medium is touched. If all writes fail, ordinary turns and /model
        # still see this anchor and retry instead of serving through a split
        # route. It is reconciliation state, not route authority.
        state = self._session_state(anchor.session_key).persistent
        state.model_runtime_projection_recovery = anchor
        store = getattr(self, "session_store", None)
        if store is None:
            raise RuntimeError("SessionStore is unavailable")
        if anchor.session_id is None:
            get_session_id = getattr(store, "get_session_id", None)
            if callable(get_session_id):
                anchor.session_id = str(
                    get_session_id(anchor.session_key) or ""
                ) or None
            else:
                entry = store.get_or_create_session(anchor.source)
                anchor.session_id = (
                    str(getattr(entry, "session_id", None) or "") or None
                )
        if anchor.session_id is None:
            raise RuntimeError("SessionStore projection owner is unavailable")
        persisted = store.set_model_runtime_projection_recovery(
            anchor.session_key,
            self._model_runtime_projection_recovery_payload(anchor),
            expected_session_id=anchor.session_id,
        )
        if persisted is False:
            raise RuntimeError("SessionStore projection owner was superseded")
        state.model_runtime_projection_recovery = anchor


    def _clear_model_runtime_projection_recovery_sync(
        self, session_key: str, *, expected_session_id: str | None = None
    ) -> None:
        store = getattr(self, "session_store", None)
        if store is not None:
            cleared = store.set_model_runtime_projection_recovery(
                session_key,
                None,
                expected_session_id=expected_session_id,
            )
            if cleared is False:
                raise _ModelRuntimeProjectionOwnerSuperseded(
                    "SessionStore projection owner was superseded"
                )
        self._session_state(
            session_key
        ).persistent.model_runtime_projection_recovery = None


    def _persist_committed_model_runtime_recovery_sync(
        self, anchor: ModelRuntimeProjectionRecovery
    ) -> None:
        """Durably anchor a committed global outcome across a lost response."""
        last_error = None
        for _attempt in range(2):
            try:
                self._persist_model_runtime_projection_recovery_sync(anchor)
                return
            except Exception as exc:
                last_error = exc
        assert last_error is not None
        raise last_error


    def _load_model_runtime_projection_recovery_sync(
        self, session_key: str
    ) -> ModelRuntimeProjectionRecovery | None:
        store = getattr(self, "session_store", None)
        if store is None:
            return None
        raw_payload = store.get_model_runtime_projection_recovery(session_key)
        payload = sanitize_model_runtime_projection_recovery(raw_payload)
        if raw_payload is not None and payload is None:
            raise ValueError("Invalid model runtime projection recovery cursor")
        if payload is None:
            return None
        source = store.get_session_source(session_key)
        if source is None:
            return None
        from gateway.run import _oria_core_home

        payload_profile = _clean_str(payload.get("profile"))
        source_profile = _clean_str(getattr(source, "profile", None))
        if payload_profile != source_profile:
            raise ValueError("Model runtime recovery Profile does not match owner")
        profile_home = Path(_oria_core_home)
        if payload_profile:
            profile_home = Path(self._resolve_profile_home_for_source(source))
        route = payload["route"]
        pending = payload["pending"]
        state = self._session_state(session_key)
        entry = store.get_or_create_session(source)
        return ModelRuntimeProjectionRecovery(
            source=source,
            profile_home=profile_home,
            session_key=session_key,
            session_id=str(getattr(entry, "session_id", None) or "") or None,
            scope=payload["scope"],
            model=route["model"],
            provider=route["provider"],
            base_url=route.get("base_url"),
            api_mode=route.get("api_mode"),
            config_revision=payload["config_revision"],
            install_generation=payload["install_generation"],
            boundary_generation=(
                state.persistent.model_runtime_boundary_generation
            ),
            conversation_generation=(
                state.persistent.model_runtime_conversation_generation
            ),
            previous_model=payload["previous_model"],
            provider_label=payload["provider_label"],
            store_projection=payload.get("store_projection"),
            db_pending=pending["db"],
            store_pending=pending["store"],
            store_should_clear=payload["store_should_clear"],
            suppress_note=payload["suppress_note"],
            attempt_count=payload["attempt_count"],
        )


    def _new_model_runtime_projection_recovery(
        self,
        *,
        outcome,
        result,
        session_key: str,
        source: SessionSource,
        profile_home: Path,
        current_model: str,
        scope: str,
        boundary_generation: int | None,
        override: dict[str, Any],
    ) -> ModelRuntimeProjectionRecovery:
        state = self._session_state(session_key)
        return ModelRuntimeProjectionRecovery(
            source=source,
            profile_home=Path(profile_home),
            session_key=session_key,
            session_id=None,
            scope=scope,
            model=outcome.route.model,
            provider=outcome.route.provider,
            base_url=outcome.route.base_url,
            api_mode=outcome.route.api_mode,
            config_revision=outcome.config_revision,
            install_generation=outcome.install_generation,
            boundary_generation=(
                boundary_generation
                if boundary_generation is not None
                else state.persistent.model_runtime_boundary_generation
            ),
            conversation_generation=(
                state.persistent.model_runtime_conversation_generation
            ),
            previous_model=current_model,
            provider_label=result.provider_label or outcome.route.provider,
            store_projection=sanitize_model_override(override),
        )


    def _finish_model_runtime_projection_sync(
        self,
        anchor: ModelRuntimeProjectionRecovery,
        *,
        override: dict[str, Any] | None,
        expected_agent=None,
        cancellation_event: threading.Event | None = None,
        boundary_generation: int | None = None,
        publish_memory_override: bool = True,
    ) -> tuple[bool, str]:
        """Idempotently complete the two durable writes, then memory/cache."""

        def cancelled() -> bool:
            return cancellation_event is not None and cancellation_event.is_set()

        def boundary_invalidated() -> bool:
            if boundary_generation is None:
                return False
            with state.persistent.model_runtime_boundary_lock:
                return (
                    state.persistent.model_runtime_boundary_generation
                    != boundary_generation
                )

        def conversation_invalidated() -> bool:
            with state.persistent.model_runtime_boundary_lock:
                return (
                    state.persistent.model_runtime_conversation_generation
                    != anchor.conversation_generation
                )

        state = self._session_state(anchor.session_key)
        try:
            self._persist_model_runtime_projection_recovery_sync(anchor)
            if cancelled() or boundary_invalidated():
                raise RuntimeError("publication cancelled")
            session_entry = None
            store = getattr(self, "session_store", None)
            if store is not None:
                session_entry = store.get_or_create_session(anchor.source)
                current_session_id = getattr(session_entry, "session_id", None)
                if anchor.session_id is None:
                    anchor.session_id = current_session_id
                elif current_session_id != anchor.session_id:
                    raise RuntimeError("SessionStore projection owner was superseded")
                if getattr(session_entry, "was_auto_reset", False):
                    session_entry.was_auto_reset = False

            if anchor.db_pending:
                if cancelled() or boundary_invalidated():
                    raise RuntimeError("publication cancelled")
                db_owner = getattr(self, "_session_db", None)
                sync_db = getattr(db_owner, "_db", db_owner)
                update_model = getattr(sync_db, "update_session_model", None)
                if anchor.session_id is None or not callable(update_model):
                    raise RuntimeError("Session DB projection owner is unavailable")
                update_model(anchor.session_id, anchor.model)
                anchor.db_pending = False
                self._persist_model_runtime_projection_recovery_sync(anchor)

            if anchor.store_pending:
                if cancelled() or boundary_invalidated():
                    raise RuntimeError("publication cancelled")
                if store is not None:
                    stored = store.set_model_override(
                        anchor.session_key,
                        override,
                        expected_session_id=anchor.session_id,
                    )
                    if stored is False:
                        raise RuntimeError(
                            "SessionStore projection owner was superseded"
                        )
                anchor.store_pending = False
                self._persist_model_runtime_projection_recovery_sync(anchor)
        except Exception as exc:
            if conversation_invalidated():
                return False, "The request was superseded before publication."
            try:
                self._persist_model_runtime_projection_recovery_sync(anchor)
            except Exception:
                state.persistent.model_runtime_projection_recovery = anchor
            logger.warning(
                "Gateway model projection needs recovery for %s: %s",
                anchor.session_key,
                type(exc).__name__,
            )
            return False, "Model route committed, but Gateway projection recovery is required."

        if boundary_invalidated():
            if not conversation_invalidated():
                try:
                    self._persist_model_runtime_projection_recovery_sync(anchor)
                except Exception:
                    state.persistent.model_runtime_projection_recovery = anchor
            return False, "The request was superseded before publication."
        if cancelled():
            try:
                self._persist_model_runtime_projection_recovery_sync(anchor)
            except Exception:
                state.persistent.model_runtime_projection_recovery = anchor
            return False, "Model route committed, but Gateway projection recovery is required."

        # Settle the durable cursor before publishing any success-only process
        # state. If clearing it gets a lost response, retry remains idempotent
        # and this attempt must not claim success.
        try:
            self._clear_model_runtime_projection_recovery_sync(
                anchor.session_key,
                expected_session_id=anchor.session_id,
            )
        except Exception:
            state.persistent.model_runtime_projection_recovery = anchor
            return False, (
                "Model route committed, but Gateway projection recovery is required."
            )

        from oria_core_cli.model_switch import format_model_for_display

        note = (
            None
            if anchor.suppress_note
            else (
                f"[Note: model was just switched from "
                f"{format_model_for_display(anchor.previous_model)} to "
                f"{format_model_for_display(anchor.model)} via "
                f"{anchor.provider_label or anchor.provider}. "
                f"{'This override applies to the next turn only. ' if anchor.scope == 'once' else ''}"
                f"Adjust your self-identification accordingly.]"
            )
        )
        if not hasattr(self, "_pending_model_notes"):
            self._pending_model_notes = {}
        cache = getattr(self, "_agent_cache", None)
        lock = getattr(self, "_agent_cache_lock", None)
        evicted = None
        if lock is not None:
            lock.acquire()
        try:
            with state.persistent.model_runtime_boundary_lock:
                if (
                    state.persistent.model_runtime_conversation_generation
                    != anchor.conversation_generation
                    or (
                        boundary_generation is not None
                        and state.persistent.model_runtime_boundary_generation
                        != boundary_generation
                    )
                ):
                    return False, "The request was superseded before publication."
                if note is None:
                    self._pending_model_notes.pop(anchor.session_key, None)
                else:
                    self._pending_model_notes[anchor.session_key] = note
                if not publish_memory_override or override is None:
                    self._session_model_overrides.pop(anchor.session_key, None)
                else:
                    self._session_model_overrides[anchor.session_key] = override
                if cache is not None and anchor.scope != "once":
                    cached = cache.get(anchor.session_key)
                    cached_agent = (
                        cached[0]
                        if isinstance(cached, (tuple, list)) and cached
                        else cached
                    )
                    if expected_agent is None or cached_agent is expected_agent:
                        if cached_agent is not None:
                            cache.pop(anchor.session_key, None)
                            evicted = cached_agent
        finally:
            if lock is not None:
                lock.release()
        if evicted is not None:
            running_ids = {
                id(candidate)
                for _, candidate in self._running_agent_items()
                if candidate is not None
            }
            if id(evicted) not in running_ids:
                self._release_evicted_agent_soft(evicted)
            if state.persistent.model_runtime_recovery_agent is evicted:
                state.persistent.model_runtime_recovery_agent = None
        return True, ""


    async def _retry_pending_model_runtime_projection(self, session_key: str) -> bool:
        """Retry a durable partial projection without resolving a route."""
        state = self._session_state(session_key)
        async with state.persistent.model_runtime_switch_lock:
            try:
                applied, _recovery_was_pending = (
                    await self._retry_pending_model_runtime_projection_admitted(
                        session_key
                    )
                )
            except Exception:
                logger.warning(
                    "Gateway model projection recovery remains unavailable for %s",
                    session_key,
                )
                return False
            return applied


    @staticmethod
    async def _await_model_runtime_projection_worker(func, /, *args, **kwargs):
        """Own one recovery worker through completion even if cancelled."""
        worker = asyncio.create_task(asyncio.to_thread(func, *args, **kwargs))
        try:
            return await asyncio.shield(worker)
        except asyncio.CancelledError:
            try:
                await asyncio.shield(worker)
            except Exception:
                logger.warning(
                    "Gateway model projection worker failed during cancellation",
                    exc_info=True,
                )
            raise


    async def _settle_model_runtime_emergency_agent(
        self, session_key: str
    ) -> None:
        """Release a detached emergency owner after durable recovery settles."""
        state = self._session_state(session_key).persistent
        agent = state.model_runtime_recovery_agent
        if agent is None:
            return
        state.model_runtime_recovery_agent = None
        if self._cached_agent_for_model_switch(session_key) is agent:
            # Recovery may follow a failed one-turn restoration, so a cached
            # emergency owner cannot be assumed to match the reconciled
            # durable route. Detach only that exact Agent; the next turn
            # rebuilds from the authoritative Profile/session projection.
            self._evict_cached_agent_if_exact(session_key, agent)
            return
        await self._await_model_runtime_projection_worker(
            self._settle_then_release_evicted_agent,
            session_key,
            agent,
            None,
            None,
        )


    async def _retry_pending_model_runtime_projection_admitted(
        self, session_key: str
    ) -> tuple[bool, bool]:
        """Retry while the caller owns ``model_runtime_switch_lock``."""
        state = self._session_state(session_key)
        anchor = state.persistent.model_runtime_projection_recovery
        if anchor is None:
            try:
                anchor = await self._await_model_runtime_projection_worker(
                    self._load_model_runtime_projection_recovery_sync,
                    session_key,
                )
            except Exception:
                logger.warning(
                    "Gateway model projection recovery owner is unavailable for %s",
                    session_key,
                )
                return False, False
            if anchor is None:
                return True, False
            state.persistent.model_runtime_projection_recovery = anchor
        with state.persistent.model_runtime_boundary_lock:
            conversation_invalidated = (
                state.persistent.model_runtime_conversation_generation
                != anchor.conversation_generation
            )
            retry_publication_generation = (
                state.persistent.model_runtime_boundary_generation
            )
        if conversation_invalidated:
            try:
                await self._await_model_runtime_projection_worker(
                    self._clear_model_runtime_projection_recovery_sync,
                    session_key,
                    expected_session_id=anchor.session_id,
                )
            except _ModelRuntimeProjectionOwnerSuperseded:
                # The boundary installed a replacement SessionEntry. Drop
                # only the stale process latch, then adopt (and fence on) the
                # replacement owner's durable cursor without mutating it.
                state.persistent.model_runtime_projection_recovery = None
                replacement = await self._await_model_runtime_projection_worker(
                    self._load_model_runtime_projection_recovery_sync,
                    session_key,
                )
                state.persistent.model_runtime_projection_recovery = replacement
                await self._settle_model_runtime_emergency_agent(session_key)
                return replacement is None, True
            await self._settle_model_runtime_emergency_agent(session_key)
            return True, True
        if anchor.scope == "global":
            authoritative = await self._await_model_runtime_projection_worker(
                self._rebase_global_projection_recovery_sync, anchor
            )
            if not authoritative:
                return False, True
        anchor.attempt_count += 1
        await self._await_model_runtime_projection_worker(
            self._persist_model_runtime_projection_recovery_sync,
            anchor,
        )
        override = self._projection_override_for_recovery(anchor)
        applied, _error = await self._await_model_runtime_projection_worker(
            self._finish_model_runtime_projection_sync,
            anchor,
            override=override,
            boundary_generation=retry_publication_generation,
            publish_memory_override=False,
        )
        if applied:
            await self._settle_model_runtime_emergency_agent(session_key)
        return applied, True


    @staticmethod
    def _rebase_global_projection_recovery_sync(
        anchor: ModelRuntimeProjectionRecovery,
    ) -> bool:
        """Keep a recovery cursor subordinate to exact Profile authority."""
        from oria_core_cli.config import read_user_config_raw
        from oria_core_cli.model_runtime_transaction import (
            model_runtime_config_revision,
        )

        config = read_user_config_raw(Path(anchor.profile_home) / "config.yaml")
        revision = model_runtime_config_revision(config)
        if revision == anchor.config_revision:
            return True
        model_cfg = config.get("model", {})
        if not isinstance(model_cfg, dict):
            return False
        model = str(model_cfg.get("default") or model_cfg.get("model") or "")
        provider = str(model_cfg.get("provider") or "")
        if not model or not provider:
            return False
        anchor.model = model
        anchor.provider = provider
        anchor.base_url = model_cfg.get("base_url")
        anchor.api_mode = model_cfg.get("api_mode")
        anchor.store_projection = sanitize_model_override(
            {
                "model": model,
                "provider": provider,
                "base_url": model_cfg.get("base_url"),
                "api_mode": model_cfg.get("api_mode"),
            }
        )
        anchor.config_revision = revision
        anchor.provider_label = provider
        # A lost-response write may already have projected the superseded
        # route. Re-write both independent owners to the current authority.
        anchor.db_pending = True
        anchor.store_pending = True
        return True


    def _rollback_session_projection_sync(
        self,
        *,
        session_key: str,
        source: SessionSource,
        expected_session_id: str | None,
        previous_model: str,
        previous_override: dict[str, Any] | None,
    ) -> bool:
        """Best-effort idempotent compensation after restoring a live session."""
        try:
            store = getattr(self, "session_store", None)
            db_owner = getattr(self, "_session_db", None)
            sync_db = getattr(db_owner, "_db", db_owner)
            update_model = getattr(sync_db, "update_session_model", None)
            if (
                store is None
                or expected_session_id is None
                or not callable(update_model)
            ):
                raise RuntimeError("Session DB projection owner is unavailable")
            update_model(expected_session_id, previous_model)
            stored = store.set_model_override(
                session_key,
                previous_override,
                expected_session_id=expected_session_id,
            )
            if stored is False:
                raise RuntimeError("SessionStore projection owner was superseded")
            self._clear_model_runtime_projection_recovery_sync(
                session_key, expected_session_id=expected_session_id
            )
            self._pending_model_notes.pop(session_key, None)
            if previous_override:
                self._session_model_overrides[session_key] = dict(previous_override)
            else:
                self._session_model_overrides.pop(session_key, None)
            return True
        except Exception:
            logger.warning(
                "Gateway session model projection rollback failed for %s",
                session_key,
                exc_info=True,
            )
            return False


    def _record_previous_session_projection_recovery(
        self,
        *,
        session_key: str,
        source: SessionSource,
        profile_home: Path,
        boundary_generation: int,
        expected_session_id: str | None,
        previous_model: str,
        previous_override: dict[str, Any] | None,
        agent,
        outcome,
        failed_target_model: str,
    ) -> bool:
        """Fence a restored/evicted session until its old projection reconciles."""
        restored_override = sanitize_model_override(previous_override) or {}
        provider = str(
            restored_override.get("provider")
            or getattr(agent, "provider", "")
        )
        route_model = str(
            restored_override.get("model")
            or getattr(agent, "model", previous_model)
        )
        base_url = restored_override.get("base_url") or getattr(
            agent, "base_url", None
        )
        api_mode = restored_override.get("api_mode")
        if not provider:
            from oria_core_cli.config import read_user_config_raw

            config = read_user_config_raw(Path(profile_home) / "config.yaml")
            model_cfg = config.get("model", {})
            if isinstance(model_cfg, dict):
                provider = str(model_cfg.get("provider") or "")
                route_model = str(
                    route_model
                    or model_cfg.get("default")
                    or model_cfg.get("model")
                    or ""
                )
                base_url = base_url or model_cfg.get("base_url")
                api_mode = api_mode or model_cfg.get("api_mode")
        anchor = ModelRuntimeProjectionRecovery(
            source=source,
            profile_home=Path(profile_home),
            session_key=session_key,
            session_id=expected_session_id,
            scope="session",
            model=route_model,
            provider=provider,
            base_url=base_url,
            api_mode=api_mode,
            config_revision=outcome.config_revision,
            install_generation=outcome.install_generation,
            boundary_generation=boundary_generation,
            conversation_generation=(
                self._session_state(
                    session_key
                ).persistent.model_runtime_conversation_generation
            ),
            previous_model=failed_target_model,
            provider_label=provider,
            store_projection=restored_override or None,
            store_should_clear=not bool(restored_override),
            suppress_note=True,
        )
        try:
            self._persist_model_runtime_projection_recovery_sync(anchor)
        except Exception:
            # The process-local latch is installed before durable I/O.  A
            # superseded SessionEntry must not turn a typed projection failure
            # into an exception or write the replacement owner.
            logger.warning(
                "Failed to persist restored session projection recovery for %s",
                session_key,
            )
            return False
        return True


    def _record_one_turn_projection_recovery_sync(
        self,
        session_key: str,
        outcome=None,
        *,
        model: str | None = None,
        repair_owner: OneTurnProjectionRepairOwner | None = None,
    ) -> None:
        """Persist a consumed once-handle's remaining durable DB repair."""
        store = getattr(self, "session_store", None)
        source = self._get_cached_session_source(session_key)
        if source is None:
            get_source = getattr(store, "get_session_source", None)
            if callable(get_source):
                source = get_source(session_key)
        if source is None:
            raise RuntimeError("Session source is unavailable")
        store_projection = (
            store.get_model_override(session_key) if store is not None else None
        )
        cleaned_projection = sanitize_model_override(store_projection)
        if outcome is not None:
            route_model = outcome.route.model
            provider = outcome.route.provider
            base_url = outcome.route.base_url
            api_mode = outcome.route.api_mode
            config_revision = outcome.config_revision
            install_generation = outcome.install_generation
        else:
            from oria_core_cli.config import read_user_config_raw
            from oria_core_cli.model_runtime_transaction import (
                model_runtime_config_revision,
            )

            profile_home = self._model_runtime_profile_home_for_session(session_key)
            config = read_user_config_raw(profile_home / "config.yaml")
            model_cfg = config.get("model", {})
            if not isinstance(model_cfg, dict):
                model_cfg = {}
            route_model = str(
                model
                or (cleaned_projection or {}).get("model")
                or model_cfg.get("default")
                or model_cfg.get("model")
                or ""
            )
            provider = str(
                (cleaned_projection or {}).get("provider")
                or model_cfg.get("provider")
                or ""
            )
            base_url = (cleaned_projection or {}).get(
                "base_url", model_cfg.get("base_url")
            )
            api_mode = (cleaned_projection or {}).get(
                "api_mode", model_cfg.get("api_mode")
            )
            config_revision = model_runtime_config_revision(config)
            install_generation = 0
        if not route_model or not provider or not config_revision:
            raise RuntimeError("Durable model projection identity is unavailable")
        state = self._session_state(session_key)
        anchor = ModelRuntimeProjectionRecovery(
            source=source,
            profile_home=self._model_runtime_profile_home_for_session(session_key),
            session_key=session_key,
            session_id=(repair_owner.session_id if repair_owner is not None else None),
            scope="once",
            model=route_model,
            provider=provider,
            base_url=base_url,
            api_mode=api_mode,
            config_revision=config_revision,
            install_generation=install_generation,
            boundary_generation=(
                repair_owner.boundary_generation
                if repair_owner is not None
                else state.persistent.model_runtime_boundary_generation
            ),
            conversation_generation=(
                repair_owner.conversation_generation
                if repair_owner is not None
                else state.persistent.model_runtime_conversation_generation
            ),
            previous_model=route_model,
            provider_label=provider,
            store_projection=cleaned_projection,
            db_pending=True,
            store_pending=False,
            store_should_clear=store_projection is None,
            suppress_note=True,
        )
        self._persist_model_runtime_projection_recovery_sync(anchor)


    def _publish_gateway_model_switch_sync(
        self,
        *,
        agent,
        outcome,
        result,
        session_key: str,
        source: SessionSource,
        profile_home: Path,
        current_model: str,
        scope: str,
        projection_session_id: str | None = None,
        cancellation_event: threading.Event | None = None,
        boundary_generation: int | None = None,
    ) -> tuple[bool, str]:
        """Publish one installed/deferred route while its authority is current."""
        from agent.model_runtime import (
            ModelRuntimeInstallError,
            PreviousRuntimeHandle,
            dispose_previous_model_runtime,
        )
        from oria_core_cli.model_runtime_transaction import (
            publish_model_runtime_outcome,
        )

        one_turn = scope == "once"
        pending_restores = self._pending_one_turn_model_restores
        publication_errors: list[str] = []
        publication_applied = False
        projection_override = None
        committed_anchor = None
        if not one_turn:
            if agent is None:
                projection_override = {
                    "model": outcome.route.model,
                    "provider": outcome.route.provider,
                    "api_mode": outcome.route.api_mode,
                    "base_url": outcome.route.base_url,
                }
            else:
                projection_override = {
                    "model": outcome.route.model,
                    "provider": outcome.route.provider,
                    "api_key": getattr(agent, "api_key", result.api_key),
                    "base_url": outcome.route.base_url,
                    "api_mode": outcome.route.api_mode,
                }
            if agent is not None and scope == "global":
                committed_anchor = self._new_model_runtime_projection_recovery(
                    outcome=outcome,
                    result=result,
                    session_key=session_key,
                    source=source,
                    profile_home=profile_home,
                    current_model=current_model,
                    scope=scope,
                    boundary_generation=boundary_generation,
                    override=projection_override,
                )
                committed_anchor.session_id = projection_session_id
                try:
                    self._persist_committed_model_runtime_recovery_sync(
                        committed_anchor
                    )
                except Exception:
                    publication_errors.append(
                        "Committed model route requires Gateway projection recovery."
                    )

        def dispose_handle(handle) -> None:
            if agent is None or not isinstance(handle, PreviousRuntimeHandle):
                return
            try:
                dispose_previous_model_runtime(agent, handle)
            except ModelRuntimeInstallError:
                logger.debug("Gateway one-turn runtime was already unavailable")

        def publish() -> None:
            nonlocal publication_applied
            # The real gateway owners are synchronous beneath their async
            # facades. This callback itself runs in asyncio.to_thread while
            # Task 2 holds the installed-generation publication gate, so a
            # slower superseded request cannot write an older DB/session row.
            if cancellation_event is not None and cancellation_event.is_set():
                if committed_anchor is not None:
                    publication_errors.append(
                        "Committed model route requires Gateway projection recovery."
                    )
                return
            state = self._session_state(session_key)
            with state.persistent.model_runtime_boundary_lock:
                if (
                    boundary_generation is not None
                    and state.persistent.model_runtime_boundary_generation
                    != boundary_generation
                ):
                    return
            pending_previous = None
            if agent is not None:
                cache = getattr(self, "_agent_cache", None)
                cache_lock = getattr(self, "_agent_cache_lock", None)
                if cache_lock is not None:
                    cache_lock.acquire()
                try:
                    cached = cache.get(session_key) if cache is not None else None
                    cached_agent = (
                        cached[0]
                        if isinstance(cached, (tuple, list)) and cached
                        else cached
                    )
                    if cached_agent is not agent:
                        if committed_anchor is not None:
                            publication_errors.append(
                                "Committed model route requires Gateway projection recovery."
                            )
                        return
                    if one_turn:
                        pending_previous = pending_restores.get(session_key)
                finally:
                    if cache_lock is not None:
                        cache_lock.release()

            if one_turn:
                try:
                    state = self._session_state(session_key)
                    with state.persistent.model_runtime_boundary_lock:
                        once_conversation_generation = (
                            state.persistent.model_runtime_conversation_generation
                        )
                    if cancellation_event is not None and cancellation_event.is_set():
                        raise RuntimeError("publication cancelled")
                    store = getattr(self, "session_store", None)
                    get_session_id = getattr(store, "get_session_id", None)
                    current_session_id = (
                        get_session_id(session_key)
                        if callable(get_session_id)
                        else None
                    )
                    if (
                        projection_session_id is None
                        or current_session_id != projection_session_id
                    ):
                        raise RuntimeError(
                            "SessionStore projection owner was superseded"
                        )
                    db_owner = getattr(self, "_session_db", None)
                    sync_db = getattr(db_owner, "_db", db_owner)
                    update_model = getattr(sync_db, "update_session_model", None)
                    if callable(update_model):
                        update_model(projection_session_id, outcome.route.model)
                    if cancellation_event is not None and cancellation_event.is_set():
                        publication_errors.append(
                            "One-turn model projection was cancelled before publication."
                        )
                        return
                    with state.persistent.model_runtime_boundary_lock:
                        if (
                            boundary_generation is not None
                            and state.persistent.model_runtime_boundary_generation
                            != boundary_generation
                        ):
                            if (
                                state.persistent.model_runtime_conversation_generation
                                == once_conversation_generation
                            ):
                                publication_errors.append(
                                    "The request was superseded before publication."
                                )
                            return
                except Exception:
                    publication_errors.append(
                        "One-turn model projection failed; the temporary route was not published."
                    )
                    return
                cache = getattr(self, "_agent_cache", None)
                cache_lock = getattr(self, "_agent_cache_lock", None)
                repair_owner = OneTurnProjectionRepairOwner(
                    boundary_generation=(
                        boundary_generation
                        if boundary_generation is not None
                        else state.persistent.model_runtime_boundary_generation
                    ),
                    conversation_generation=once_conversation_generation,
                    session_id=projection_session_id,
                )
                from oria_core_cli.model_switch import format_model_for_display

                note = (
                    f"[Note: model was just switched from "
                    f"{format_model_for_display(current_model)} to "
                    f"{format_model_for_display(outcome.route.model)} via "
                    f"{result.provider_label or outcome.route.provider}. "
                    "This override applies to the next turn only. "
                    "Adjust your self-identification accordingly.]"
                )
                if cache_lock is not None:
                    cache_lock.acquire()
                try:
                    with state.persistent.model_runtime_boundary_lock:
                        if (
                            boundary_generation is not None
                            and state.persistent.model_runtime_boundary_generation
                            != boundary_generation
                        ) or (
                            state.persistent.model_runtime_conversation_generation
                            != once_conversation_generation
                        ):
                            publication_errors.append(
                                "The request was superseded before publication."
                            )
                            return
                        cached = (
                            cache.get(session_key) if cache is not None else None
                        )
                        cached_agent = (
                            cached[0]
                            if isinstance(cached, (tuple, list)) and cached
                            else cached
                        )
                        if cached_agent is not agent:
                            publication_errors.append(
                                "The request was superseded before publication."
                            )
                            return
                        pending_restores[session_key] = outcome.previous_runtime
                        state.conversation.one_turn_repair_owner = repair_owner
                        if not hasattr(self, "_pending_model_notes"):
                            self._pending_model_notes = {}
                        self._pending_model_notes[session_key] = note
                        publication_applied = True
                finally:
                    if cache_lock is not None:
                        cache_lock.release()
                if (
                    isinstance(pending_previous, PreviousRuntimeHandle)
                    and pending_previous is not outcome.previous_runtime
                ):
                    dispose_handle(pending_previous)
                return

            override = projection_override
            anchor = committed_anchor or self._new_model_runtime_projection_recovery(
                outcome=outcome,
                result=result,
                session_key=session_key,
                source=source,
                profile_home=profile_home,
                current_model=current_model,
                scope=scope,
                boundary_generation=boundary_generation,
                override=override or {},
            )
            anchor.session_id = projection_session_id
            applied, error = self._finish_model_runtime_projection_sync(
                anchor,
                override=override,
                expected_agent=agent,
                cancellation_event=cancellation_event,
                boundary_generation=boundary_generation,
            )
            publication_applied = applied
            if error:
                publication_errors.append(error)
            if applied:
                cache_lock = getattr(self, "_agent_cache_lock", None)
                if cache_lock is not None:
                    cache_lock.acquire()
                try:
                    pending_previous = pending_restores.pop(session_key, None)
                finally:
                    if cache_lock is not None:
                        cache_lock.release()
                if isinstance(pending_previous, PreviousRuntimeHandle):
                    dispose_handle(pending_previous)

        if agent is None:
            if outcome.status == "committed":
                # Lazy global is deliberately config-only. The next Agent
                # construction adopts the exact committed Profile route; no
                # session projection may become a second route authority.
                return True, ""
            if outcome.status != "deferred":
                return False, ""
            publish()
            return publication_applied, (
                publication_errors[-1] if publication_errors else ""
            )

        accepted = publish_model_runtime_outcome(agent, outcome, publish)
        if not accepted and outcome.previous_runtime is not None:
            dispose_handle(outcome.previous_runtime)
        elif accepted and publication_applied and not one_turn:
            dispose_handle(outcome.previous_runtime)
        return accepted and publication_applied, (
            publication_errors[-1] if publication_errors else ""
        )


    async def _execute_gateway_model_runtime_switch(
        self,
        *,
        result,
        session_key: str,
        source: SessionSource,
        current_model: str,
        profile_home: Path,
        scope: str,
        agent,
        request_ticket,
        boundary_generation,
    ):
        """Serialize install through publication in the shared async adapter."""
        state = self._session_state(session_key)
        async with state.persistent.model_runtime_switch_lock:
            recovered, recovery_was_pending = (
                await self._retry_pending_model_runtime_projection_admitted(
                    session_key
                )
            )
            if not recovered or recovery_was_pending:
                from agent.model_runtime import ModelRouteIdentity
                from oria_core_cli.model_runtime_transaction import (
                    ModelRuntimeSwitchOutcome,
                )

                error_code = (
                    "projection_recovered_retry_required"
                    if recovered
                    else "projection_recovery_required"
                )
                error_message = (
                    "The pending Gateway projection was recovered; retry the "
                    "model switch against the restored route."
                    if recovered
                    else (
                        "A committed model route still requires Gateway "
                        "projection recovery."
                    )
                )

                return (
                    ModelRuntimeSwitchOutcome(
                        status="rejected",
                        route=ModelRouteIdentity(
                            model=result.new_model,
                            provider=result.target_provider,
                            base_url=result.base_url,
                            api_mode=result.api_mode,
                        ),
                        config_revision="",
                        install_generation=0,
                        error_code=error_code,
                        error_message=error_message,
                    ),
                    False,
                )
            return await self._execute_gateway_model_runtime_switch_admitted(
                result=result,
                session_key=session_key,
                source=source,
                current_model=current_model,
                profile_home=profile_home,
                scope=scope,
                agent=agent,
                request_ticket=request_ticket,
                boundary_generation=boundary_generation,
            )


    async def _execute_gateway_model_runtime_switch_admitted(
        self,
        *,
        result,
        session_key: str,
        source: SessionSource,
        current_model: str,
        profile_home: Path,
        scope: str,
        agent,
        request_ticket,
        boundary_generation,
    ):
        """Run Task 2 off-loop, then generation-gate all Gateway projection."""
        from agent.model_runtime import ModelRoute, ModelRouteIdentity
        from oria_core_cli.model_runtime_transaction import (
            ModelRuntimeSwitchOutcome,
            execute_model_runtime_switch,
        )

        if scope == "once" and self._pending_one_turn_model_restores.get(
            session_key
        ) is not None:
            return (
                ModelRuntimeSwitchOutcome(
                    status="rejected",
                    route=ModelRouteIdentity(
                        model=result.new_model,
                        provider=result.target_provider,
                        base_url=result.base_url,
                        api_mode=result.api_mode,
                    ),
                    config_revision="",
                    install_generation=0,
                    error_code="once_already_pending",
                    error_message="A one-turn model switch is already pending.",
                ),
                False,
            )

        route = ModelRoute(
            model=result.new_model,
            provider=result.target_provider,
            api_key=result.api_key,
            base_url=result.base_url,
            api_mode=result.api_mode,
            capabilities=getattr(result, "runtime_capabilities", None),
        )
        if scope == "once" and agent is None:
            return (
                ModelRuntimeSwitchOutcome(
                    status="rejected",
                    route=ModelRouteIdentity(
                        model=route.model,
                        provider=route.provider,
                        base_url=route.base_url,
                        api_mode=route.api_mode,
                    ),
                    config_revision="",
                    install_generation=0,
                    error_code="missing_agent",
                    error_message="A live Agent is required for a runtime switch.",
                ),
                False,
            )
        previous_override = None
        projection_session_id = None
        store = getattr(self, "session_store", None)
        if scope in {"session", "once"} and store is None:
            return (
                ModelRuntimeSwitchOutcome(
                    status="rejected",
                    route=ModelRouteIdentity(
                        model=route.model,
                        provider=route.provider,
                        base_url=route.base_url,
                        api_mode=route.api_mode,
                    ),
                    config_revision="",
                    install_generation=0,
                    error_code="prior_projection_unavailable",
                    error_message=(
                        "The current session model projection could not be read."
                    ),
                ),
                False,
            )
        if store is not None:
            try:
                get_owned_projection = getattr(
                    store, "get_model_override_with_owner", None
                )
                if callable(get_owned_projection):
                    owned_projection = await asyncio.to_thread(
                        get_owned_projection, session_key
                    )
                else:
                    session_id = await asyncio.to_thread(
                        store.get_session_id, session_key
                    )
                    override_value = await asyncio.to_thread(
                        store.get_model_override, session_key
                    )
                    owned_projection = (
                        (session_id, override_value) if session_id else None
                    )
                if owned_projection is not None:
                    projection_session_id, previous_override = owned_projection
                elif scope in {"session", "once"}:
                    raise RuntimeError("SessionStore projection owner is unavailable")
            except Exception:
                if scope == "global":
                    owned_projection = None
                else:
                    return (
                        ModelRuntimeSwitchOutcome(
                            status="rejected",
                            route=ModelRouteIdentity(
                                model=route.model,
                                provider=route.provider,
                                base_url=route.base_url,
                                api_mode=route.api_mode,
                            ),
                            config_revision="",
                            install_generation=0,
                            error_code="prior_projection_unavailable",
                            error_message=(
                                "The current session model projection could not be read."
                            ),
                        ),
                        False,
                    )
        if scope in {"session", "once"} and projection_session_id is None:
            return (
                ModelRuntimeSwitchOutcome(
                    status="rejected",
                    route=ModelRouteIdentity(
                        model=route.model,
                        provider=route.provider,
                        base_url=route.base_url,
                        api_mode=route.api_mode,
                    ),
                    config_revision="",
                    install_generation=0,
                    error_code="prior_projection_unavailable",
                    error_message=(
                        "The current session model projection could not be read."
                    ),
                ),
                False,
            )
        transaction = asyncio.create_task(
            asyncio.to_thread(
                execute_model_runtime_switch,
                agent,
                route,
                profile_home=Path(profile_home),
                scope=scope,
                retain_previous=scope in {"session", "once"},
                allow_deferred=scope == "session",
                request_ticket=request_ticket,
            )
        )
        try:
            outcome = await asyncio.shield(transaction)
        except asyncio.CancelledError:
            outcome = await asyncio.shield(transaction)
            committed_recovery_durable = True
            if (
                scope == "global"
                and agent is not None
                and outcome.status == "committed"
            ):
                committed_override = {
                    "model": outcome.route.model,
                    "provider": outcome.route.provider,
                    "base_url": outcome.route.base_url,
                    "api_mode": outcome.route.api_mode,
                }
                anchor = self._new_model_runtime_projection_recovery(
                    outcome=outcome,
                    result=result,
                    session_key=session_key,
                    source=source,
                    profile_home=profile_home,
                    current_model=current_model,
                    scope=scope,
                    boundary_generation=boundary_generation,
                    override=committed_override,
                )
                anchor.session_id = projection_session_id
                try:
                    await asyncio.to_thread(
                        self._persist_committed_model_runtime_recovery_sync,
                        anchor,
                    )
                except Exception:
                    committed_recovery_durable = False
                    recovery_state = self._session_state(session_key).persistent
                    recovery_state.model_runtime_projection_recovery = anchor
                    recovery_state.model_runtime_recovery_agent = agent
                    logger.warning(
                        "Committed Gateway model route could not persist its recovery cursor"
                    )
            if agent is not None and outcome.previous_runtime is not None:
                from agent.model_runtime import (
                    ModelRuntimeInstallError,
                    dispose_previous_model_runtime,
                )

                try:
                    await asyncio.to_thread(
                        dispose_previous_model_runtime,
                        agent,
                        outcome.previous_runtime,
                    )
                except ModelRuntimeInstallError:
                    logger.debug(
                        "Cancelled Gateway once runtime was already unavailable"
                    )
                if committed_recovery_durable:
                    self._evict_cached_agent_if_exact(session_key, agent)
            raise
        if outcome.status not in {"committed", "session_only", "deferred"}:
            return outcome, False
        publication_cancelled = threading.Event()
        publication = asyncio.create_task(
            asyncio.to_thread(
                self._publish_gateway_model_switch_sync,
                agent=agent,
                outcome=outcome,
                result=result,
                session_key=session_key,
                source=source,
                profile_home=Path(profile_home),
                current_model=current_model,
                scope=scope,
                projection_session_id=projection_session_id,
                cancellation_event=publication_cancelled,
                boundary_generation=boundary_generation,
            )
        )
        publication_was_cancelled = False
        try:
            published, publication_error = await asyncio.shield(publication)
        except asyncio.CancelledError:
            publication_cancelled.set()
            published, publication_error = await asyncio.shield(publication)
            if published:
                # Publication crossed its generation/owner commit point before
                # cancellation won. Claim that completed result so the caller
                # can emit the matching success instead of creating a lost
                # response with no recovery work left to retry.
                return outcome, True
            publication_was_cancelled = True
        live_session_restored = False
        if (
            not published
            and scope in {"session", "once"}
            and agent is not None
            and outcome.previous_runtime is not None
        ):
            from agent.model_runtime import (
                dispose_previous_model_runtime,
                install_previous_model_runtime,
                ModelRuntimeInstallError,
            )

            if self._cached_agent_for_model_switch(session_key) is not agent:
                try:
                    await asyncio.to_thread(
                        dispose_previous_model_runtime,
                        agent,
                        outcome.previous_runtime,
                    )
                except ModelRuntimeInstallError:
                    pass
                recovery = self._session_state(
                    session_key
                ).persistent.model_runtime_projection_recovery
                if recovery is not None or (
                    scope == "once" and publication_error
                ):
                    rolled_back = await asyncio.to_thread(
                        self._rollback_session_projection_sync,
                        session_key=session_key,
                        source=source,
                        expected_session_id=projection_session_id,
                        previous_model=current_model,
                        previous_override=previous_override,
                    )
                    if not rolled_back:
                        await asyncio.to_thread(
                            self._record_previous_session_projection_recovery,
                            session_key=session_key,
                            source=source,
                            profile_home=Path(profile_home),
                            boundary_generation=boundary_generation,
                            expected_session_id=projection_session_id,
                            previous_model=current_model,
                            previous_override=previous_override,
                            agent=None,
                            outcome=outcome,
                            failed_target_model=result.new_model,
                        )
                publication_error = publication_error or (
                    "The request was superseded before publication."
                )
            else:
                try:
                    await asyncio.to_thread(
                        install_previous_model_runtime,
                        agent,
                        outcome.previous_runtime,
                        profile_home=Path(profile_home),
                    )
                    live_session_restored = True
                    rolled_back = await asyncio.to_thread(
                        self._rollback_session_projection_sync,
                        session_key=session_key,
                        source=source,
                        expected_session_id=projection_session_id,
                        previous_model=current_model,
                        previous_override=previous_override,
                    )
                    if not rolled_back:
                        await asyncio.to_thread(
                            self._record_previous_session_projection_recovery,
                            session_key=session_key,
                            source=source,
                            profile_home=Path(profile_home),
                            boundary_generation=boundary_generation,
                            expected_session_id=projection_session_id,
                            previous_model=current_model,
                            previous_override=previous_override,
                            agent=agent,
                            outcome=outcome,
                            failed_target_model=result.new_model,
                        )
                        publication_error = (
                            "Session route was restored, but Gateway projection recovery is required."
                        )
                except ModelRuntimeInstallError:
                    try:
                        await asyncio.to_thread(
                            dispose_previous_model_runtime,
                            agent,
                            outcome.previous_runtime,
                        )
                    except ModelRuntimeInstallError:
                        pass
                    rolled_back = await asyncio.to_thread(
                        self._rollback_session_projection_sync,
                        session_key=session_key,
                        source=source,
                        expected_session_id=projection_session_id,
                        previous_model=current_model,
                        previous_override=previous_override,
                    )
                    if not rolled_back:
                        await asyncio.to_thread(
                            self._record_previous_session_projection_recovery,
                            session_key=session_key,
                            source=source,
                            profile_home=Path(profile_home),
                            boundary_generation=boundary_generation,
                            expected_session_id=projection_session_id,
                            previous_model=current_model,
                            previous_override=previous_override,
                            agent=agent,
                            outcome=outcome,
                            failed_target_model=result.new_model,
                        )
                    self._evict_cached_agent_if_exact(session_key, agent)
                    publication_error = (
                        "Temporary model projection failed and the session requires recovery."
                    )
        elif not published and scope == "session" and agent is None:
            rolled_back = await asyncio.to_thread(
                self._rollback_session_projection_sync,
                session_key=session_key,
                source=source,
                expected_session_id=projection_session_id,
                previous_model=current_model,
                previous_override=previous_override,
            )
            if not rolled_back:
                await asyncio.to_thread(
                    self._record_previous_session_projection_recovery,
                    session_key=session_key,
                    source=source,
                    profile_home=Path(profile_home),
                    boundary_generation=boundary_generation,
                    expected_session_id=projection_session_id,
                    previous_model=current_model,
                    previous_override=previous_override,
                    agent=None,
                    outcome=outcome,
                    failed_target_model=result.new_model,
                )
            publication_error = publication_error or (
                "Deferred session projection failed; recovery is required."
            )
        if (
            not published
            and agent is not None
            and self._cached_agent_for_model_switch(session_key) is not agent
        ):
            # A boundary/cache replacement may detach the reserved owner while
            # its slow transaction is still preparing. Dispose any late Task 2
            # owner state and release the exact detached Agent off-loop.
            await asyncio.to_thread(
                self._settle_then_release_evicted_agent,
                session_key,
                agent,
                None,
            )
        if not published and publication_error:
            outcome = dataclasses.replace(
                outcome,
                error_code="projection_recovery_required",
                error_message=publication_error,
            )
        if publication_was_cancelled:
            if (
                agent is not None
                and (scope == "global" or not live_session_restored)
            ):
                self._evict_cached_agent_if_exact(session_key, agent)
            raise asyncio.CancelledError
        return outcome, published


    # ----------------------------------------------------------------- /model

    async def _perform_model_switch(
        self, ctx: _ModelSwitchContext, raw_input: str, explicit_provider, source
    ):
        """Resolve a /model switch off-loop. Returns ``(result, None)`` or ``(None, error_text)``."""
        from gateway.run import _load_gateway_config
        from oria_core_cli.model_switch import switch_model

        skew_error = _model_switch_skew_guard()
        if skew_error:
            return None, skew_error
        ctx.raw_input, ctx.explicit_provider = raw_input, explicit_provider
        ctx.session_key = await self._consume_model_command_auto_reset_boundary(source, ctx.session_key)
        if not await self._retry_pending_model_runtime_projection(ctx.session_key):
            return None, t("gateway.model.error_prefix", error="A committed model route still requires Gateway projection recovery.")
        state = self._session_state(ctx.session_key)
        with state.persistent.model_runtime_boundary_lock:
            conversation_generation = state.persistent.model_runtime_conversation_generation
        ctx.read_config()
        override = self._session_model_overrides.get(ctx.session_key, {})
        if not override:
            try:
                baseline = await asyncio.to_thread(self._model_command_persisted_baseline_sync, ctx.session_key)
            except Exception:
                return None, t("gateway.model.error_prefix", error="The current session model projection could not be read.")
            override = self._session_model_overrides.get(ctx.session_key, baseline)
        ctx.apply_override(override)
        (ctx.runtime_agent, ctx.request_ticket, ctx.boundary_generation, current) = await self._reserve_gateway_model_runtime_request_for_conversation(
            ctx.session_key, Path(ctx.config_path).parent,
            conversation_generation=conversation_generation, one_turn=ctx.one_turn)
        if not current:
            return None, t("gateway.model.error_prefix", error="Model switch failed: request superseded by a conversation boundary.")
        # Off-loop: switch_model() can hit a synchronous models.dev fetch (15s) on a cold cache.
        result = await asyncio.to_thread(
            switch_model, raw_input=raw_input, current_provider=ctx.current_provider,
            current_model=ctx.current_model, current_base_url=ctx.current_base_url,
            current_api_key=ctx.current_api_key, is_global=ctx.persist_global,
            explicit_provider=explicit_provider, user_providers=ctx.user_provs,
            custom_providers=ctx.custom_provs,
        )
        if not result.success:
            return None, t("gateway.model.error_prefix", error=result.error_message)
        try:
            from oria_core_cli.context_switch_guard import enrich_model_switch_warnings_for_gateway
            # Off-loop: merge_preflight_compression_warning() runs the sync provider probe ladder.
            await asyncio.to_thread(
                enrich_model_switch_warnings_for_gateway, result, self, session_key=ctx.session_key,
                source=source, custom_providers=ctx.custom_provs,
                load_gateway_config=_load_gateway_config,
            )
        except Exception as exc:
            logger.debug("preflight-compression switch warning failed: %s", exc)
        return result, None

    def _switch_cached_agent_model(self, result, ctx: _ModelSwitchContext, picker: bool) -> Optional[str]:
        """In-place swap on the cached agent; returns the error reply when it failed.

        The agent rolls back to the OLD model/client and re-raises; the commit (DB, override,
        eviction, config) is aborted so the next message doesn't rebuild a broken agent.
        """
        cached_agent = self._cached_agent_for(ctx.session_key)
        if cached_agent is None:
            return None
        try:
            cached_agent.switch_model(
                new_model=result.new_model, new_provider=result.target_provider,
                api_key=result.api_key, base_url=result.base_url, api_mode=result.api_mode,
                capabilities=getattr(result, "runtime_capabilities", None),
            )
        except Exception as exc:
            logger.warning(
                "%s model switch failed for cached agent: %s", "Picker" if picker else "In-place", exc
            )
            return t(
                "gateway.model.error_prefix",
                error=t("gateway.model.err_switch_failed", model=result.new_model, error=exc, current=ctx.current_model),
            )
        return None

    async def _record_model_switch(
        self, result, ctx: _ModelSwitchContext, *, source, one_turn: bool, picker: bool
    ) -> Optional[str]:
        """Persist a committed switch: session DB, next-turn note, config write-through, override map.

        Returns the warning for a ``--global`` switch whose ``config.yaml`` write or stale-override
        cleanup failed (the switch then stays a session override), else ``None``.
        """
        from oria_core_cli.model_switch import format_model_for_display

        # Persist the new model to the session DB so the dashboard shows the updated model (#34850).
        _sess_db = getattr(self, "_session_db", None)
        if _sess_db is not None:  # so the dashboard shows the updated model
            try:
                _sess_entry = await self.async_session_store.get_or_create_session(source)
                # Typed path: consume the auto-reset flag so the next message's cleanup does not
                # wipe the override stored below.
                if not picker and getattr(_sess_entry, "was_auto_reset", False):
                    # See #48031.
                    _sess_entry.was_auto_reset = False
                await _sess_db.update_session_model(
                    _sess_entry.session_id, result.new_model, provider=result.target_provider,
                    base_url=result.base_url, api_mode=result.api_mode,
                )
            except Exception as exc:
                logger.debug("Failed to persist model switch to DB: %s", exc)
        # Prepended to the next user message (no system messages mid-history). Display form strips
        # opaque Palantir RID prefixes; the override map keeps the full ID for the wire.
        if not hasattr(self, "_pending_model_notes"):
            self._pending_model_notes = {}
        self._pending_model_notes[ctx.session_key] = (
            f"[Note: model was just switched from {format_model_for_display(ctx.current_model)} to "
            f"{format_model_for_display(result.new_model)} "
            f"via {result.provider_label or result.target_provider}. "
            f"{'This override applies to the next turn only. ' if one_turn else ''}"
            f"Adjust your self-identification accordingly.]"
        )
        self._session_model_overrides[ctx.session_key] = {
            "model": result.new_model, "provider": result.target_provider, "api_key": result.api_key,
            "base_url": result.base_url, "api_mode": result.api_mode,
            "request_overrides": dict(result.request_overrides or {}),
            "capabilities": dict(result.runtime_capabilities or {}),
        }
        if one_turn:
            # A repeated --once before the turn runs must keep the EARLIEST snapshot: the later
            # command's snapshot is the first temporary model, not the user's standing override.
            self._claim_one_turn_restore(ctx.session_key, ctx.restore_snapshot)
        elif not picker and hasattr(self, "_pending_one_turn_model_restores"):
            self._pending_one_turn_model_restores.pop(ctx.session_key, None)
        # A --global switch has ONE durable authority: config.yaml. Write it first; on success drop
        # the session override (memory + store) — a redundant copy would shadow every later global
        # change after a restart (#100314: a stale override resumed `gpt-5.6-sol-900k` as the base
        # 272K model). On failure keep the override so the switch truthfully survives as session-only.
        global_error: Optional[str] = None
        if ctx.persist_global:
            try:
                await _persist_model_switch_to_config(result, ctx.config_path)
            except Exception as e:
                logger.warning("Failed to persist model switch: %s", e)
                global_error = t("gateway.model.err_config_not_updated", error=str(e) or type(e).__name__)
        # Precedence is session > channel_overrides > config.yaml: in a chat with a channel_overrides
        # model/provider the session override must stay, or the next turn runs the channel model.
        if ctx.persist_global and global_error is None and self._channel_override_for(source) is None:
            try:
                await self.async_session_store.set_model_override(ctx.session_key, None)
            except Exception as e:
                # Store still holds the stale copy: keep memory in agreement and report it (#100314).
                logger.warning("Failed to clear persisted session model override: %s", e)
                global_error = t("gateway.model.err_stale_override", error=e)
            else:
                self._session_model_overrides.pop(ctx.session_key, None)
        # Non-secret write-through so the override survives a restart (api_key/api_mode are
        # re-resolved on rehydration); a --once override must NOT outlive a restart.
        # Write-through the non-secret parts (model/provider/base_url) to the session store so the override
        # survives a gateway restart. api_key/api_mode are never persisted — they are re-resolved via
        # runtime provider resolution on rehydration. /model --once is intentionally EXCLUDED from the
        # write-through: a one-turn override must never survive a restart. The persisted value stays at the
        # pre-once state (the prior session override, or nothing), which is exactly what the finally-restore
        # reverts the in-memory dict to. (#29923 review defect: the original implementation wrote through,
        # so a crash before the restore rehydrated the once-model permanently.)
        elif not one_turn:
            try:
                await self.async_session_store.set_model_override(
                    ctx.session_key, self._session_model_overrides[ctx.session_key]
                )
            except Exception:
                logger.debug("Failed to persist session model override", exc_info=True)
        self._evict_cached_agent(ctx.session_key)  # next turn builds fresh from the override
        return global_error

    async def _model_switch_confirmation(
        self, result, ctx: _ModelSwitchContext, *, one_turn: bool, picker: bool,
        global_error: Optional[str] = None,
    ) -> str:
        """Confirmation text with full metadata (display form shortens opaque Palantir IDs)."""
        from gateway.run import _load_gateway_config
        from oria_core_cli.model_switch import format_model_for_display, resolve_display_context_length_async

        lines = [
            t("gateway.model.switched", model=format_model_for_display(result.new_model)),
            t("gateway.model.provider_label", provider=result.provider_label or result.target_provider),
        ]
        # Provider-aware chain: Codex OAuth, Nous and profile live-catalog caps win over the raw models.dev entry.
        mi = result.model_info
        model_cfg: dict = {}
        config_ctx = None
        with contextlib.suppress(Exception):  # fail-open on config read errors
            model_cfg = _load_gateway_config().get("model", {})
            if isinstance(model_cfg, dict) and model_cfg.get("context_length") is not None:
                config_ctx = int(model_cfg["context_length"])
        if not isinstance(model_cfg, dict):
            model_cfg = {}
        ctx_len = await resolve_display_context_length_async(
            result.new_model, result.target_provider,
            base_url=result.base_url or ctx.current_base_url or "",
            api_key=result.api_key or ctx.current_api_key or "", model_info=mi,
            custom_providers=ctx.custom_provs, config_context_length=config_ctx,
            configured_model=model_cfg.get("default") or model_cfg.get("model"),
            configured_provider=model_cfg.get("provider"),
            configured_base_url=model_cfg.get("base_url"),
        )
        if ctx_len:
            lines.append(t("gateway.model.context_label", tokens=f"{ctx_len:,}"))
        if mi and mi.max_output:
            lines.append(t("gateway.model.max_output_label", tokens=f"{mi.max_output:,}"))
        if mi:
            lines.append(t("gateway.model.capabilities_label", capabilities=mi.format_capabilities()))
        openrouter_claude = (
            base_url_host_matches(result.base_url or "", "openrouter.ai") and "claude" in result.new_model.lower()
        )
        if not picker and (openrouter_claude or result.api_mode == "anthropic_messages"):
            lines.append(t("gateway.model.prompt_caching_enabled"))
        if result.warning_message:
            lines.append(t("gateway.model.warning_prefix", warning=result.warning_message))
        if getattr(result, "usage_notice", ""):
            lines.append(f"⚠️ {result.usage_notice}")
        if ctx.persist_global and global_error is not None:
            # Never claim a clean global commit the disk did not take (#100314).
            lines.append(t("gateway.model.warning_prefix", warning=global_error))
            lines.append(t("gateway.model.session_only_hint"))
        elif ctx.persist_global:
            lines.append(t("gateway.model.saved_global"))
        elif one_turn:
            lines.append(t("gateway.model.next_turn_only"))
        else:
            lines.append(t("gateway.model.session_only_hint"))
        return "\n".join(lines)

    async def _commit_model_switch(
        self, result, ctx: _ModelSwitchContext, *, source, picker: bool = False
    ) -> str:
        """Apply a resolved switch (cached agent, session, config) and build the confirmation; shared
        by the typed path and the picker callback (``picker=True`` never carries --once).

        Entry for the picker / cost-confirm callbacks, which fire outside ``_handle_model_command``
        and take the switch lock themselves; the typed path already holds it."""
        result, error = await self._perform_model_switch(ctx, ctx.raw_input or result.new_model,
                                                       ctx.explicit_provider, source)
        if error is not None:
            return error
        async with self._model_switch_lock():
            return await self._commit_model_switch_locked(result, ctx, source=source, picker=picker)

    def _channel_override_for(self, source):
        """This chat's ``channel_overrides`` entry (model/provider), or None."""
        from gateway.run import _get_channel_override
        cfg = getattr(self, "config", None)
        if not cfg or source is None:
            return None
        return _get_channel_override(
            cfg, source.platform, str(source.chat_id) if source.chat_id else "",
            thread_id=str(source.thread_id) if getattr(source, "thread_id", None) else None,
            parent_id=str(source.parent_chat_id) if getattr(source, "parent_chat_id", None) else None,
        )

    def _model_switch_lock(self) -> asyncio.Lock:
        """Runner-wide lock over a /model command's read-resolve-commit. Slash commands bypass the busy
        guard while no agent runs, so a second /model on the same (or another) session otherwise
        interleaves with the first's store/config awaits: two ``--global`` picks left config.yaml on
        whichever thread wrote last and a ``--global`` cleanup wiped a session pick issued after it
        (#100314). Lazy: the runner is built without __init__ in tests."""
        lock = self.__dict__.get("_model_switch_lock_obj")
        if lock is None:
            lock = self.__dict__["_model_switch_lock_obj"] = asyncio.Lock()
        return lock

    def _record_switch_metrics(self, result, ctx: _ModelSwitchContext, source) -> None:
        """Slash dispatch does not install the routed profile's scope, so a multiplexed runner binds
        the owning home for the switch row and its switch_away friction."""
        from oria_core_cli.observability.shared_metrics_events import record_model_switch
        from oria_core_constants import reset_oria_core_home_override, set_oria_core_home_override

        home = None
        if getattr(getattr(self, "config", None), "multiplex_profiles", False):
            with contextlib.suppress(Exception):
                home = self._resolve_profile_home_for_source(source)
        session_id = None
        with contextlib.suppress(Exception):
            session_id = getattr(self._cached_agent_for(ctx.session_key), "session_id", None)
        token = set_oria_core_home_override(str(home)) if home else None
        try:
            record_model_switch(
                from_provider=ctx.route_provider, to_provider=result.target_provider, surface="gateway",
                from_model=ctx.current_model, session_id=session_id)
        finally:
            if token is not None:
                reset_oria_core_home_override(token)

    async def _commit_model_switch_locked(self, result, ctx: _ModelSwitchContext, *, source, picker: bool) -> str:
        one_turn = False if picker else ctx.one_turn
        from gateway.session_setting_commands import defer_local_model_pick, local_authority_live
        authority, live = local_authority_live(self, source)
        level = ""
        if live is not None:
            # A local session runs its frozen policy: the owner's canonical model mutation is the
            # only commit, landing at the next turn boundary (this command is the running turn).
            if one_turn:
                return t("gateway.model.error_prefix", error=t("gateway.model.err_once_local"))
            from oria_core_constants import parse_reasoning_effort
            effort = (ctx.reasoning_effort or "").strip().lower()
            level = effort if parse_reasoning_effort(effort) is not None else ""
            await asyncio.to_thread(defer_local_model_pick, authority, live, result, level)
            self._record_switch_metrics(result, ctx, source)
            global_error = None
            if ctx.persist_global:
                try:
                    await _persist_model_switch_to_config(result, ctx.config_path)
                except Exception as e:
                    logger.warning("Failed to persist model switch", exc_info=True)
                    global_error = t("gateway.model.err_config_not_updated", error=str(e) or type(e).__name__)
        else:
            scope = "global" if ctx.persist_global else ("once" if one_turn else "session")
            outcome, published = await self._execute_gateway_model_runtime_switch(
                result=result, session_key=ctx.session_key, source=source,
                current_model=ctx.current_model, profile_home=Path(ctx.config_path).parent,
                scope=scope, agent=ctx.runtime_agent, request_ticket=ctx.request_ticket,
                boundary_generation=ctx.boundary_generation)
            if outcome.status not in {"committed", "session_only", "deferred"} or not published:
                return t("gateway.model.error_prefix", error="Model switch failed: " + (outcome.error_message or outcome.error_code or "Model runtime publication failed"))
            self._record_switch_metrics(result, ctx, source)
            global_error = None
        reply = await self._model_switch_confirmation(
            result, ctx, one_turn=one_turn, picker=picker, global_error=global_error,
        )
        if level:
            # Committed with the local pick: only the config write-through and the reply remain.
            saved = (ctx.persist_global and global_error is None
                     and self._save_gateway_config_key("agent.reasoning_effort", level))
            reply += "\n" + t("gateway.reasoning.set_global" if saved else "gateway.reasoning.set_session",
                              effort=level)
        elif ctx.reasoning_effort and not one_turn:
            # `/model X --reasoning <level>`: same applier as /reasoning, same scope as the pick.
            # The record step already evicted the cached agent, so the pin lands on the rebuild.
            from gateway.run import _platform_config_key
            reply += "\n" + self._apply_reasoning_selection(
                ctx.session_key, _platform_config_key(source.platform), ctx.reasoning_effort,
                persist_global=ctx.persist_global and global_error is None)
        return reply + ("\n" + t("gateway.model.local_next_turn") if live is not None else "")

    async def _send_model_picker(self, event: MessageEvent, source, adapter, session_key: str, listing_kwargs: dict, on_model_selected) -> bool:
        """Send the interactive /model picker; False when nothing was sent (text fallback). *source*
        is session-key-normalized so the picker's thread metadata lands where the next turn reads."""
        from oria_core_cli.model_switch_providers import list_picker_providers
        try:  # off-loop: listing still reads config/disk cache synchronously (#41289)
            providers = await asyncio.to_thread(
                list_picker_providers, max_models=50, include_moa=True, **listing_kwargs
            )
        except Exception:
            providers = []
        if not providers:
            return False
        result = await adapter.send_model_picker(
            chat_id=source.chat_id, providers=providers,
            current_model=listing_kwargs["current_model"],
            current_provider=listing_kwargs["current_provider"], session_key=session_key,
            on_model_selected=on_model_selected,
            metadata=self._thread_metadata_for_source(source, self._reply_anchor_for_event(event)),
        )
        return bool(result.success)

    async def _model_listing_reply(
        self, event: MessageEvent, ctx: _ModelSwitchContext, profile_home
    ) -> Optional[str]:
        """``/model`` with no args: interactive picker where supported, else the text list."""
        from oria_core_cli.model_switch import list_authenticated_providers
        from oria_core_cli.providers import get_label

        listing_kwargs = dict(
            current_provider=ctx.current_provider, current_base_url=ctx.current_base_url,
            current_model=ctx.current_model, user_providers=ctx.user_provs,
            custom_providers=ctx.custom_provs, excluded_providers=ctx.excluded_provs,
            # Chat `/model` is a read path: catalogs come from the disk cache and stale ones warm
            # in the background, and only the selected custom endpoint is probed live, so one
            # degraded provider can't stall the reply (#74003). Mirrors the GUI read path.
            non_blocking_catalogs=True, probe_custom_providers=False, probe_current_custom_provider=True,
        )
        adapter = self._delivery_adapter_for(ctx.source)
        if adapter is not None and getattr(type(adapter), "send_model_picker", None) is not None:
            async def _picker_switch(model_id: str, provider_slug: str) -> str:
                # The picker callback binds the raw event source (pre-normalization).
                result, error = await self._perform_model_switch(ctx, model_id, provider_slug, event.source)
                if error is not None:
                    return error
                return await self._commit_model_switch(result, ctx, source=event.source, picker=True)

            async def _on_model_selected(_chat_id: str, model_id: str, provider_slug: str) -> str:
                if profile_home is None:
                    return await _picker_switch(model_id, provider_slug)
                from gateway.run import _profile_runtime_scope
                with _profile_runtime_scope(profile_home):
                    return await _picker_switch(model_id, provider_slug)

            if await self._send_model_picker(event, ctx.source, adapter, ctx.session_key, listing_kwargs, _on_model_selected):
                return None  # Picker sent — adapter handles the response

        lines = [t("gateway.model.current_label", model=ctx.current_model or t("gateway.shared.unknown_value"),
                   provider=get_label(ctx.current_provider)), ""]
        try:  # off-loop: listing still reads config/disk cache synchronously (#41289)
            providers = await asyncio.to_thread(list_authenticated_providers, max_models=_TEXT_LISTING_MODELS, **listing_kwargs)
            lines.extend(_model_provider_listing_lines(providers))
        except Exception:
            pass
        lines.append(t("gateway.model.usage_switch_model"))
        lines.append(t("gateway.model.usage_switch_provider"))
        lines.append(t("gateway.model.usage_persist"))
        lines.append(t("gateway.model.usage_reset"))
        return "\n".join(lines)

    async def _model_selection_guard_reply(
        self, event: MessageEvent, ctx: _ModelSwitchContext, result
    ) -> tuple[bool, Optional[str]]:
        """Selection-guard confirmation for the typed path (pickers confirm via their own UI).

        The unified registry (cost + data-policy guards) runs off-loop — pricing lookups may hit
        models.dev on a cache miss. Returns ``(fired, reply)``; the reply is None when the platform
        rendered confirm buttons itself.
        """
        try:
            from oria_core_cli.model_selection_guards import (
                combined_selection_warning, selection_context_for_agent)
            warning = await asyncio.to_thread(
                combined_selection_warning, result.new_model, provider=result.target_provider,
                base_url=result.base_url or ctx.current_base_url or "",
                api_key=result.api_key or ctx.current_api_key or "", model_info=result.model_info,
                selection_context=selection_context_for_agent(self._cached_agent_for(ctx.session_key)),
            )
        except Exception:
            warning = None
        if warning is None:
            return False, None

        async def _on_cost_confirm(choice: str) -> str:
            if choice == "cancel":
                return t("gateway.model.switch_cancelled", model=ctx.current_model or t("gateway.shared.unknown_value"))
            # "once" and "always" both proceed — selection guards have no persistent opt-out.
            return await self._commit_model_switch(result, ctx, source=ctx.source)

        _p = self._typed_command_prefix_for(event.source.platform)
        message = t("gateway.model.guard_confirm", title=warning.title, message=warning.message, prefix=_p)
        return True, await self._request_slash_confirm(
            event=event, command="model", title=warning.title, message=message, handler=_on_cost_confirm,
        )

    async def _handle_model_command(self, event: MessageEvent) -> Optional[str]:
        """Handle /model command — switch model. Taken under the switch lock BEFORE the first await so
        concurrent commands commit in issue order (see ``_model_switch_lock``)."""
        return await self._handle_model_command_locked(event)

    async def _handle_model_command_locked(self, event: MessageEvent) -> Optional[str]:
        from gateway.run import _oria_core_home
        from oria_core_cli.model_switch import parse_model_switch_args, resolve_persist_behavior

        profile_home = None
        if getattr(getattr(self, "config", None), "multiplex_profiles", False):
            profile_home = self._resolve_profile_home_for_source(event.source)
        request = parse_model_switch_args(event.get_command_args().strip())  # single-owner parser
        if request.errors:
            return f"❌ {request.error_messages()[0]}"  # gateway decoration over canonical copy
        if request.force_refresh:  # bust the disk cache so the picker shows live data
            with contextlib.suppress(Exception):
                from oria_core_cli.models import clear_provider_models_cache
                clear_provider_models_cache()
        # Normalize like a message turn (Telegram DM topic recovery) before deriving the override
        # key, so the override lands under the key the next turn reads.
        # Check for session override. See #30479.
        source = await asyncio.to_thread(self._normalize_source_for_session_key, event.source)
        session_key = self._session_key_for_source(source)
        ctx = _ModelSwitchContext(
            # Gateway routing columns — forward ALL of them at CREATE time, same fix as the
            # compression-rotation bug in agent/conversation_compression.py. Without these, the branched
            # child row has NULL routing columns until switch_session() below calls
            # _record_gateway_session_peer() — a crash/kill anywhere between here and there (most plausibly
            # mid-history-copy, since each append_message call a few lines down is independently
            # best-effort) leaves the branch permanently unroutable: unreachable by chat/thread lookup, and
            # unreachable via /resume's IDOR guard too (which requires the row's chat_id/thread_id to match
            # the caller's). user_id is critical for the fallback lookup path (oria_core_state.py:1994-2009)
            # that searches by the complete peer tuple when session_key doesn't match. origin_json and
            # display_name complete the identity (same shape as the reset path's db_create_kwargs in
            # gateway/session.py, #82633) so consumers that read routing/presentation data from state.db
            # (the mcp-serve plugin, mirror, channel directory) see the branch row fully formed with zero backfill gap.
            session_key=session_key,
            source=source,
            config_path=(profile_home or _oria_core_home) / "config.yaml",
            persist_global=resolve_persist_behavior(
                request.is_global, request.is_session, is_once=request.is_once,
                explicit_provider=request.explicit_provider,
            ),
            one_turn=request.is_once,
            reasoning_effort=request.reasoning_effort,
            restore_snapshot=self._snapshot_session_model_override(session_key) if request.is_once else None,
        )
        ctx.read_config()
        if request.is_reset:
            return await self._handle_model_reset(event, ctx)
        ctx.apply_override(self._session_model_overrides.get(session_key, {}))
        if not request.target and not request.explicit_provider:
            return await self._model_listing_reply(event, ctx, profile_home)
        result, error = await self._perform_model_switch(ctx, request.target, request.explicit_provider, source)
        if error is not None:
            return error
        guard_fired, guard_reply = await self._model_selection_guard_reply(event, ctx, result)
        if guard_fired:
            return guard_reply
        return await self._commit_model_switch_locked(result, ctx, source=source, picker=False)

    def _channel_default_route(self, source, config_path) -> tuple[str, str]:
        """``(model, provider)`` this chat runs with no session override: channel_overrides, else the
        owning profile's config.yaml (read from *config_path*: slash dispatch runs outside the routed
        profile's scope on a multiplexed runner)."""
        from gateway.run import _load_gateway_config, _resolve_gateway_model
        cfg = _load_gateway_config(config_path=config_path) or {}
        model_cfg = cfg.get("model")
        provider = str(model_cfg.get("provider") or "") if isinstance(model_cfg, dict) else ""
        channel = self._channel_override_for(source)
        if channel is not None and channel.model:
            return channel.model, channel.provider or ""
        return _resolve_gateway_model(cfg), "" if provider.lower() == "auto" else provider

    async def _handle_model_reset(self, event: MessageEvent, ctx: _ModelSwitchContext) -> Optional[str]:
        """``/model reset``: drop this session's /model override (memory, store and any armed
        ``--once`` restore) so the next turn resolves channel_overrides > config.yaml again. The
        transcript is kept; before this the only way off a persisted override was ``/new``."""
        source, session_key = ctx.source, ctx.session_key
        default_model, default_provider = await asyncio.to_thread(
            self._channel_default_route, source, ctx.config_path)
        from gateway.session_setting_commands import local_authority_live
        if local_authority_live(self, source)[1] is not None:
            # A local session runs a frozen policy with no override tier: reset is a session-scoped
            # pick of the configured default, committed by the owner like any typed /model.
            ctx.persist_global = False
            result, error = await self._perform_model_switch(ctx, default_model, default_provider, source)
            if error is not None:
                return error
            return await self._commit_model_switch_locked(result, ctx, source=source, picker=False)
        # A restart leaves the persisted override unloaded until first use: load it, or the reply
        # says "none active" while the store resurrects it on the next message.
        await asyncio.to_thread(self._rehydrate_session_model_override, session_key)
        previous = self._session_model_overrides.pop(session_key, None)
        self._pending_one_turn_model_restores.pop(session_key, None)
        try:
            await self.async_session_store.set_model_override(session_key, None)
        except Exception:
            logger.warning("Failed to clear persisted session model override", exc_info=True)
        shown = default_model or t("gateway.shared.unknown_value")
        if previous is None:
            return t("gateway.model.reset_none", model=shown)
        from oria_core_cli.model_switch import format_model_for_display
        _sess_db = getattr(self, "_session_db", None)
        if _sess_db is not None:  # the dashboard's session-model column (#34850)
            try:
                entry = await self.async_session_store.get_or_create_session(source)
                await _sess_db.update_session_model(entry.session_id, default_model, provider=default_provider or None)
            except Exception:
                logger.debug("Failed to persist model reset to DB", exc_info=True)
        if not hasattr(self, "_pending_model_notes"):
            self._pending_model_notes = {}
        self._pending_model_notes[session_key] = (
            f"[Note: the session model override was cleared; model changed from "
            f"{format_model_for_display(previous.get('model') or '')} back to the default "
            f"{format_model_for_display(default_model)}. Adjust your self-identification accordingly.]")
        self._evict_cached_agent(session_key)  # next turn builds from the default route
        return t("gateway.model.reset_done", model=format_model_for_display(shown))

    # -------------------------------------------------- usage-window limit: one-tap switch

    def _schedule_usage_limit_offer(self, event: MessageEvent, limit: dict, *, session_key: str = "",
                                    generation: Optional[int] = None) -> None:
        """After a usage-window refusal's reply: offer the plan's recommended model as a button where the
        platform already has quick-choice buttons, else one line of text.

        Runs as the adapter's post-delivery callback, so the offer always lands under the reply (the reply
        is sent after this turn returns). The tap switches this session only (never the default) and
        re-sends the refused message, like /retry. No credits button in a chat: anyone in the room could
        spend the owner's credits, so the Portal is named instead. Hermes never switches on its own."""
        try:
            adapter = self._delivery_adapter_for(event.source) if event.source is not None else None
            register = getattr(adapter, "register_post_delivery_callback", None)
            if session_key and callable(register):
                register(session_key, lambda: self._offer_usage_limit_switch(event, limit, generation),
                         generation=generation)
                return
            self._track_background_task(self._offer_usage_limit_switch(event, limit, generation))
        except Exception:
            logger.debug("usage-limit offer scheduling failed", exc_info=True)

    async def _offer_usage_limit_switch(self, event: MessageEvent, limit: dict,
                                        generation: Optional[int] = None) -> None:
        from agent.plan_limits import limit_next_steps_from_payload
        try:
            suggestions = [s for s in (limit.get("suggestions") or []) if isinstance(s, dict) and s.get("model")]
            source = event.source
            if source is None:
                return
            prefix = self._typed_command_prefix_for(source.platform)
            adapter = self._delivery_adapter_for(source)
            session_key = self._session_key_for_source(source)
            if suggestions and adapter is not None and getattr(type(adapter), "send_choice_picker", None) is not None:
                async def _on_choice(_chat_id: str, value: str) -> str:
                    if generation is not None and self._usage_limit_offer_is_stale(session_key, generation):
                        # A newer turn ran since the refusal: /retry would re-run that one, not the refused one.
                        return t("platform.discord.picker.choice_expired")
                    return await self._accept_usage_limit_switch(
                        event, value, offer=None if generation is None else (session_key, generation))

                choices = [{"value": str(s["model"]),
                            "label": t("gateway.usage_limit.switch_choice", model=str(s.get("label") or s["model"]),
                                       note=str(s.get("note") or "")),
                            "is_current": False} for s in suggestions]
                if await self._try_send_choice_picker(
                        event, session_key, title=t("gateway.usage_limit.picker_title"), choices=choices,
                        on_choice_selected=_on_choice):
                    return
            text = limit_next_steps_from_payload(limit, model_command=f"{prefix}model", topup_command=None, portal=True)
            if adapter is not None and text:
                await adapter.send(source.chat_id, text, metadata=self._reply_metadata(event))
        except Exception:
            logger.debug("usage-limit offer failed", exc_info=True)

    def _usage_limit_offer_is_stale(self, session_key: str, generation: int) -> bool:
        """True once the session has started a newer run than the refused one. Fails open (not stale)."""
        try:
            return int(self._session_state(session_key).persistent.run_generation) != int(generation)
        except (AttributeError, KeyError, TypeError, ValueError):
            return False

    async def _accept_usage_limit_switch(self, event: MessageEvent, model_id: str, *,
                                         offer: Optional[tuple[str, int]] = None) -> str:
        """The tap: switch this session to *model_id* on Nous, then re-send the refused message.
        ``offer`` is the refused turn's ``(session_key, run_generation)``."""
        from gateway.run import _oria_core_home
        source = await asyncio.to_thread(self._normalize_source_for_session_key, event.source)
        session_key = self._session_key_for_source(source)
        profile_home = None
        if getattr(getattr(self, "config", None), "multiplex_profiles", False):
            profile_home = self._resolve_profile_home_for_source(event.source)
        ctx = _ModelSwitchContext(session_key=session_key, source=source,
                                  config_path=(profile_home or _oria_core_home) / "config.yaml", persist_global=False)

        async def _switch() -> str:
            ctx.read_config()
            ctx.apply_override(self._session_model_overrides.get(session_key, {}))
            result, error = await self._perform_model_switch(ctx, model_id, "nous", event.source)
            if error is not None:
                return error
            return await self._commit_model_switch(result, ctx, source=event.source, picker=True)

        before = self._session_model_overrides.get(session_key)
        if profile_home is None:
            reply = await _switch()
        else:
            from gateway.run import _profile_runtime_scope
            with _profile_runtime_scope(profile_home):
                reply = await _switch()
        after = self._session_model_overrides.get(session_key)
        switched = after is not None and after is not before and after.get("provider") == "nous"
        if switched:
            # Only after the switch landed (an error reply leaves the override unchanged). Exactly a typed /retry from the same sender (rewinds the refused turn, runs the message
            # again, and the adapter delivers the reply). Called directly, the re-run's reply would be
            # returned to nobody.
            self._track_background_task(self._dispatch_usage_limit_retry(event, offer))
        return reply

    async def _dispatch_usage_limit_retry(self, event: MessageEvent, offer: Optional[tuple[str, int]] = None) -> None:
        from gateway.platforms.event import MessageType
        adapter = self._delivery_adapter_for(event.source)
        # Re-checked here, with no await before the /retry: the switch awaited model resolution, and a
        # turn that ran meanwhile is what /retry would rewind. The switch itself stands.
        if adapter is None or (offer is not None and self._usage_limit_offer_is_stale(*offer)):
            return
        try:
            await adapter.handle_message(MessageEvent(
                text="/retry", message_type=MessageType.TEXT, source=event.source,
                raw_message=event.raw_message, channel_prompt=event.channel_prompt))
        except Exception:
            logger.debug("usage-limit retry dispatch failed", exc_info=True)

    # -------------------------------------------------- /codex-runtime, /personality

    async def _handle_codex_runtime_command(self, event: MessageEvent) -> str:
        """Handle /codex-runtime; a real change evicts the cached agent so the new api_mode applies
        on the next message (avoids prompt-cache invalidation mid-session)."""
        from oria_core_cli import codex_runtime_switch as crs

        new_value, errors = crs.parse_args(event.get_command_args().strip() if event else "")
        if errors:
            return "❌ " + "\n❌ ".join(errors)
        try:
            from oria_core_cli.config import load_config, save_config
        except Exception as exc:
            return t("gateway.codex_runtime.config_load_failed", error=exc)
        result = crs.apply(
            load_config(), new_value, persist_callback=(save_config if new_value is not None else None),
        )
        if result.success and new_value is not None and result.requires_new_session:
            try:
                self._evict_cached_agent(self._session_key_for_source(event.source))
            except Exception:
                logger.debug("could not evict cached agent after codex-runtime change", exc_info=True)
        return f"{'✓' if result.success else '✗'} {result.message}"

    async def _handle_personality_command(self, event: MessageEvent) -> str:
        """Handle /personality — list or set a personality (oria_core_cli.personality owns the state)."""
        from gateway.run import _load_gateway_config
        from oria_core_cli.personality import (
            active_personality_name,
            available_personalities,
            describe_personality,
            persist_personality,
            resolve_personality,
        )

        args = event.get_command_args().strip()
        try:
            config = _load_gateway_config()
        except Exception:
            config = {}
        personalities = available_personalities(config)
        if not args:
            current = active_personality_name(config)
            lines = [t("gateway.personality.header"), t("gateway.personality.none_option")]
            for name, prompt in personalities.items():
                marker = " ✓" if name == current else ""
                lines.append(
                    t("gateway.personality.item", name=f"{name}{marker}", preview=describe_personality(prompt))
                )
            lines.append(t("gateway.personality.usage"))
            return "\n".join(lines)
        try:
            name, _new_prompt = resolve_personality(args, config)
        except ValueError:
            available = "`none`, " + ", ".join(f"`{n}`" for n in personalities)
            return t("gateway.personality.unknown", name=args.lower(), available=available)
        # Persists the selection only (never agent.system_prompt, a user-owned overlay) into the
        # routed profile's config.yaml; the next turn re-resolves the prompt — no process-global state.
        if not persist_personality(name):
            return t("gateway.personality.save_failed", error=t("gateway.personality.err_config_write"))
        if not name:
            return t("gateway.personality.cleared")
        return t("gateway.personality.set_to", name=name)

    # ----------------------------------------------------------- /reasoning, /fast

    def _save_gateway_config_key(self, key_path: str, value) -> bool:
        """Save a dot-separated key to config.yaml (shared by /reasoning, /fast and their pickers)."""
        from gateway.slash_commands import _nested_dict
        from gateway.run import _gateway_config_home
        from oria_core_cli.config import read_user_config_raw
        config_path = _gateway_config_home() / "config.yaml"
        try:
            user_config = read_user_config_raw(config_path)  # raw: never persist merged defaults
            *parents, leaf = key_path.split(".")
            _nested_dict(user_config, *parents)[leaf] = value
            atomic_config_write(config_path, user_config)
            return True
        except Exception as e:
            logger.error("Failed to save config key %s: %s", key_path, e)
            return False

    def _set_reasoning_override(self, session_key: str, value) -> None:
        """Store (or clear with None) the session reasoning override and drop the cached agent."""
        self._set_session_reasoning_override(session_key, value)
        self._evict_cached_agent(session_key)

    def _apply_reasoning_selection(
        self, session_key: str, platform_key: str, value: str, persist_global: bool = False,
    ) -> str:
        """Apply a /reasoning argument (typed or picked) and return the reply."""
        from oria_core_constants import parse_reasoning_effort

        value = (value or "").strip().lower()
        from gateway.session_setting_commands import local_live_for_route
        live = local_live_for_route(self, session_key)
        show = _REASONING_DISPLAY_TOGGLES.get(value)
        if show is not None:  # per-platform display toggle
            self._show_reasoning = show
            if live is not None:
                live.show_reasoning = show  # what this local session's viewers stream (config.get show_reasoning)
            self._save_gateway_config_key(f"display.platforms.{platform_key}.show_reasoning", show)
            key = "gateway.reasoning.display_set_on" if show else "gateway.reasoning.display_set_off"
            return t(key, platform=platform_key)
        if value == "reset":
            if persist_global:
                return t("gateway.reasoning.reset_global_unsupported")
            self._set_session_reasoning_override(session_key, None)
            self._reasoning_config = self._load_reasoning_config()
            self._evict_cached_agent(session_key)
            return t("gateway.reasoning.reset_done")

        parsed = parse_reasoning_effort(value)
        if parsed is None:
            return t("gateway.reasoning.unknown_arg", arg=value)
        self._reasoning_config = parsed
        if persist_global:
            if self._save_gateway_config_key("agent.reasoning_effort", value):
                # A local session runs its frozen level, not config.yaml's: it takes the level too.
                self._set_reasoning_override(session_key, parsed if live is not None else None)
                return t("gateway.reasoning.set_global", effort=value)
            self._set_reasoning_override(session_key, parsed)
            return t("gateway.reasoning.set_global_save_failed", effort=value)
        self._set_reasoning_override(session_key, parsed)
        return t("gateway.reasoning.set_session", effort=value)

    async def _try_send_choice_picker(
        self, event: MessageEvent, session_key: str, title: str, choices: list, on_choice_selected,
    ) -> bool:
        """Send an interactive choice picker when the adapter *type* supports it (the /model gate);
        a failed send returns False (text fallback) instead of erroring."""
        adapter = self._delivery_adapter_for(event.source)
        if adapter is None or getattr(type(adapter), "send_choice_picker", None) is None:
            return False
        try:
            result = await adapter.send_choice_picker(
                chat_id=event.source.chat_id, title=title, choices=choices, session_key=session_key,
                on_choice_selected=on_choice_selected, metadata=self._reply_metadata(event),
            )
            return bool(getattr(result, "success", False))
        except Exception as e:
            logger.warning("send_choice_picker failed, falling back to text: %s", e)
            return False

    async def _handle_reasoning_command(self, event: MessageEvent) -> Optional[str]:
        """Handle /reasoning command — manage reasoning effort and display toggle."""
        from gateway.run import _platform_config_key
        from oria_core_constants import VALID_REASONING_EFFORTS

        raw_args = event.get_command_args().strip()
        args, persist_global = self._parse_reasoning_command_args(raw_args)
        # Normalize (Telegram DM topic recovery) so the override key matches the next turn's.
        # See #30479.
        _reasoning_source = await asyncio.to_thread(self._normalize_source_for_session_key, event.source)
        session_key = self._session_key_for_source(_reasoning_source)
        self._show_reasoning = self._load_show_reasoning()
        from gateway.session_setting_commands import local_live
        if (_live := local_live(self, event.source)) is not None:
            self._show_reasoning = getattr(_live, "show_reasoning", None) is True
        # Effective model (session /model override wins) so per-model reasoning_overrides display.
        _session_model = str(
            ((getattr(self, "_session_model_overrides", {}) or {}).get(session_key) or {}).get("model") or ""
        )
        self._reasoning_config = self._resolve_session_reasoning_config(
            source=event.source, session_key=session_key, model=_session_model,
        )
        platform_key = _platform_config_key(event.source.platform)
        if raw_args:  # typed path — same applier the picker uses
            return self._apply_reasoning_selection(session_key, platform_key, args, persist_global=persist_global)
        rc = self._reasoning_config
        # Labels tell the truth about the route: a Hermes-internal step (``ultra``) that the wire
        # clamps is shown as "ultra (sends max on this route)" instead of a distinct level (#61634).
        from agent.reasoning_effort import effort_display_label
        from gateway.run import _load_gateway_config
        from oria_core_cli.codex_runtime_switch import get_current_runtime
        _session_route = ((getattr(self, "_session_model_overrides", {}) or {}).get(session_key) or {})
        _model_cfg = {}
        with contextlib.suppress(Exception):  # fail-open on config read errors, like /model does
            _model_cfg = _load_gateway_config(config_path=self.config_path).get("model", {}) or {}
        _route = (
            _session_route.get("provider") or _model_cfg.get("provider"),
            _session_model or _model_cfg.get("default") or _model_cfg.get("model"),
            get_current_runtime({"model": _model_cfg}),
        )
        if rc is None:
            level, current_effort = t("gateway.reasoning.level_default"), "medium"
        elif rc.get("enabled") is False:
            level, current_effort = t("gateway.reasoning.level_disabled"), "none"
        else:
            current_effort = rc.get("effort", "medium")
            level = effort_display_label(current_effort, *_route)
        display_state = t("gateway.reasoning.display_on") if self._show_reasoning else t("gateway.reasoning.display_off")
        has_session_override = session_key in (getattr(self, "_session_reasoning_overrides", {}) or {})
        scope = t("gateway.reasoning.scope_session") if has_session_override else t("gateway.reasoning.scope_global")

        async def _on_reasoning_choice(_chat_id: str, value: str) -> str:
            return self._apply_reasoning_selection(session_key, platform_key, value)

        picker_sent = await self._try_send_choice_picker(
            event,
            session_key,
            title=t("gateway.reasoning.picker_title", level=level, scope=scope, display=display_state),
            choices=[
                {"value": "none", "label": t("gateway.reasoning.choice_none"), "is_current": current_effort == "none"},
                *({"value": lv, "label": effort_display_label(lv, *_route), "is_current": lv == current_effort}
                  for lv in VALID_REASONING_EFFORTS),
                *({"value": v, "label": t(f"gateway.reasoning.choice_{v}"), "is_current": False}
                  for v in ("reset", "show", "hide")),
            ],
            on_choice_selected=_on_reasoning_choice,
        )
        if picker_sent:
            return None  # Picker sent — adapter handles the response
        return t("gateway.reasoning.status", level=level, scope=scope, display=display_state)

    def _apply_fast_selection(self, session_key: str, value: str, persist: bool = False) -> str:
        """Apply a /fast argument (typed or picked) and return the reply."""
        selection = _FAST_SELECTIONS.get(value)
        if selection is None:
            return t("gateway.fast.unknown_arg", arg=value)
        tier, saved_value, label_key = selection
        label = t(label_key) if label_key else value.upper()
        self._service_tier = tier
        from gateway.session_setting_commands import local_live_for_route
        if persist and self._save_gateway_config_key("agent.service_tier", saved_value):
            if local_live_for_route(self, session_key) is not None:
                # A local session runs its frozen tier, not config.yaml's: it takes the tier too.
                self._set_session_service_tier_override(session_key, tier)
            else:
                self._set_session_service_tier_override(session_key, None, clear=True)  # global wins
            self._evict_cached_agent(session_key)
            return t("gateway.fast.saved", label=label)
        # Session override — also the fallback after a failed config write (as /reasoning --global).
        self._set_session_service_tier_override(session_key, tier)
        self._evict_cached_agent(session_key)
        return t("gateway.fast.session_only", label=label)

    async def _handle_fast_command(self, event: MessageEvent) -> Optional[str]:
        """Handle /fast — the CLI Priority Processing toggle; session-scoped unless ``--global``
        (persists agent.service_tier, parity with /model)."""
        from agent.fast_mode import FAST_ARG_ALIASES, service_tier_word
        from gateway.run import _load_gateway_config, _resolve_gateway_model

        # The /reasoning parser strips --global (any position) and normalizes unicode dashes.
        args, persist_global = self._parse_reasoning_command_args(event.get_command_args().strip().lower())
        # Normalized like /model and /reasoning (#30479): the tier override must land under the key
        # the next turn reads, and the eligibility check must see that turn's route.
        source = await asyncio.to_thread(self._normalize_source_for_session_key, event.source)
        session_key = self._session_key_for_source(source)
        self._service_tier = self._resolve_session_service_tier(session_key=session_key)
        user_config = _load_gateway_config()
        try:
            # Off the loop: credential resolution can refresh an OAuth token, as the turn does.
            model, runtime = await asyncio.to_thread(
                self._resolve_session_agent_runtime, source=source, session_key=session_key, user_config=user_config)
        except Exception:
            # No usable route at all (the turn fails too): judge the configured model alone.
            model, runtime = _resolve_gateway_model(user_config), {}
        if not _fast_route_supports(model, runtime):
            return t("gateway.fast.not_supported")
        args = FAST_ARG_ALIASES.get(args, args)
        from agent.codex_service_tiers import ultrafast_offered
        ultrafast = ultrafast_offered(model, provider=runtime.get("provider"), base_url=runtime.get("base_url"),
                                      access_token=runtime.get("api_key"))
        if args == "ultrafast" and not ultrafast:
            return t("gateway.fast.ultrafast_not_supported", model=model)
        if args and args != "status":
            return self._apply_fast_selection(session_key, args, persist=persist_global)
        mode = service_tier_word(self._service_tier)
        status = {"fast": t("gateway.fast.status_fast"), "normal": t("gateway.fast.status_normal")}.get(mode, mode)

        async def _on_fast_choice(_chat_id: str, value: str) -> str:
            return self._apply_fast_selection(session_key, value, persist=persist_global)

        picker_sent = await self._try_send_choice_picker(
            event,
            session_key,
            title=t("gateway.fast.picker_title", mode=status),
            choices=[
                {"value": v, "label": t(f"gateway.fast.choice_{v}"), "is_current": mode == v}
                for v in ("fast", "normal", "auto", "cold", *(("ultrafast",) if ultrafast else ()))
            ],
            on_choice_selected=_on_fast_choice,
        )
        if picker_sent:
            return None  # Picker sent — adapter handles the response
        return t("gateway.fast.status", mode=status)

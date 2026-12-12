"""NewCC prepared model runtime lifecycle for gateway sessions."""
from __future__ import annotations
import asyncio
import logging
import inspect
import threading
from pathlib import Path
from typing import Any, Dict, Optional
from gateway.session_state import OneTurnProjectionRepairOwner
logger = logging.getLogger("gateway.run")

class GatewayModelRuntimeLifecycleMixin:
    def _model_runtime_agent_for_session(self, session_key: str):
        """Return the existing Agent owner without constructing a replacement."""
        from gateway.run import _AGENT_PENDING_SENTINEL, _oria_core_home
        cache = getattr(self, "_agent_cache", None)
        lock = getattr(self, "_agent_cache_lock", None)
        cached = None
        if cache is not None:
            if lock is not None:
                with lock:
                    cached = cache.get(session_key)
            else:
                cached = cache.get(session_key)
        if isinstance(cached, (tuple, list)):
            agent = cached[0] if cached else None
        else:
            agent = cached
        if agent is not None and agent is not _AGENT_PENDING_SENTINEL:
            return agent
        state = self._peek_session_state(session_key)
        agent = state.turn.agent if state is not None else None
        if agent is _AGENT_PENDING_SENTINEL:
            return None
        return agent


    def _model_runtime_profile_home_for_session(self, session_key: str) -> Path:
        """Resolve the exact Profile home already bound to a Gateway session."""
        from gateway.run import _AGENT_PENDING_SENTINEL, _oria_core_home
        source = self._get_cached_session_source(session_key)
        if source is None:
            store = getattr(self, "session_store", None)
            get_source = getattr(store, "get_session_source", None)
            if callable(get_source):
                try:
                    source = get_source(session_key)
                except Exception:
                    logger.debug(
                        "Could not load model-runtime owner source for %s",
                        session_key,
                        exc_info=True,
                    )
        if source is not None and getattr(
            getattr(self, "config", None), "multiplex_profiles", False
        ):
            try:
                return Path(self._resolve_profile_home_for_source(source))
            except Exception:
                logger.debug(
                    "Could not resolve one-turn model Profile for %s",
                    session_key,
                    exc_info=True,
                )
        return Path(_oria_core_home)


    def _claim_pending_one_turn_model_restore(
        self, session_key: str
    ) -> tuple[Any, OneTurnProjectionRepairOwner | None]:
        """Atomically claim a once handle and its immutable projection owner."""
        from gateway.run import _AGENT_PENDING_SENTINEL, _oria_core_home
        state = self._peek_session_state(session_key)
        if state is None:
            return None, None
        handle = state.conversation.one_turn_restore
        repair_owner = state.conversation.one_turn_repair_owner
        state.conversation.one_turn_restore = None
        state.conversation.one_turn_repair_owner = None
        return handle, repair_owner


    def _pop_pending_one_turn_model_restore(self, session_key: str):
        from gateway.run import _AGENT_PENDING_SENTINEL, _oria_core_home
        handle, _repair_owner = self._claim_pending_one_turn_model_restore(
            session_key
        )
        return handle


    def _dispose_pending_one_turn_model_restore(self, session_key: str) -> None:
        """Cancel and exactly-once dispose one retained previous runtime."""
        from gateway.run import _AGENT_PENDING_SENTINEL, _oria_core_home
        if not session_key:
            return
        agent = self._model_runtime_agent_for_session(session_key)
        handle = self._pop_pending_one_turn_model_restore(session_key)
        if handle is None:
            return
        if agent is None:
            # The Agent owner is already gone; its close/invalidation path owns
            # disposal. There is intentionally no second restore registry.
            return
        try:
            threading.Thread(
                target=self._dispose_model_runtime_handle_for_agent,
                args=(agent, handle),
                daemon=True,
                name=f"model-once-dispose-{str(session_key)[:24]}",
            ).start()
        except Exception:
            # Interpreter shutdown may reject a new worker. Exact disposal is
            # more important than latency in that terminal fallback.
            self._dispose_model_runtime_handle_for_agent(agent, handle)


    def _dispose_one_turn_model_restore_for_agent(
        self, session_key: str, agent
    ) -> None:
        """Claim and dispose the pending handle on its exact Agent owner."""
        from gateway.run import _AGENT_PENDING_SENTINEL, _oria_core_home
        handle = self._pop_pending_one_turn_model_restore(session_key)
        if handle is None:
            return
        self._dispose_model_runtime_handle_for_agent(agent, handle)


    @staticmethod
    def _dispose_model_runtime_handle_for_agent(agent, handle) -> None:
        """Dispose one claimed opaque handle without touching session state."""
        from gateway.run import _AGENT_PENDING_SENTINEL, _oria_core_home
        try:
            from agent.model_runtime import (
                ModelRuntimeInstallError,
                PreviousRuntimeHandle,
                dispose_previous_model_runtime,
            )

            if isinstance(handle, PreviousRuntimeHandle):
                dispose_previous_model_runtime(agent, handle)
        except ModelRuntimeInstallError:
            logger.debug("Gateway one-turn runtime was already unavailable")


    def _invalidate_model_runtime_boundary(
        self,
        session_key: str,
        agent: Any = None,
        *,
        invalidate_owner: bool = True,
        conversation_boundary: bool = False,
    ) -> int:
        """Invalidate Gateway request publication now and Task 2 off-loop."""
        from gateway.run import _AGENT_PENDING_SENTINEL, _oria_core_home
        state = self._session_state(session_key)
        with state.persistent.model_runtime_boundary_lock:
            state.persistent.model_runtime_boundary_generation += 1
            if conversation_boundary:
                state.persistent.model_runtime_conversation_generation += 1
            generation = state.persistent.model_runtime_boundary_generation
        if not invalidate_owner:
            return generation
        if agent is None:
            agent = self._model_runtime_agent_for_session(session_key)
        if agent is None or agent is _AGENT_PENDING_SENTINEL:
            return generation

        def invalidate() -> None:
            try:
                from agent.model_runtime import invalidate_model_runtime_owner

                invalidate_model_runtime_owner(agent)
            except Exception:
                logger.debug(
                    "Failed to invalidate model-runtime owner for %s",
                    session_key,
                    exc_info=True,
                )

        try:
            threading.Thread(
                target=invalidate,
                daemon=True,
                name=f"model-boundary-{str(session_key)[:24]}",
            ).start()
        except Exception:
            # Interpreter shutdown fallback. Normal gateway paths never run
            # potentially slow owner teardown on the event loop.
            invalidate()
        return generation


    def _evict_cached_agent_if_exact(self, session_key: str, expected_agent) -> bool:
        """Detach one exact cached Agent without evicting a newer replacement."""
        from gateway.run import _AGENT_PENDING_SENTINEL, _oria_core_home
        cache = getattr(self, "_agent_cache", None)
        if cache is None:
            return False
        lock = getattr(self, "_agent_cache_lock", None)
        if lock is not None:
            lock.acquire()
        try:
            cached = cache.get(session_key)
            cached_agent = (
                cached[0]
                if isinstance(cached, (tuple, list)) and cached
                else cached
            )
            if cached_agent is not expected_agent:
                return False
            self._invalidate_model_runtime_boundary(
                session_key, expected_agent, invalidate_owner=False
            )
            cache.pop(session_key, None)
            (
                handle,
                repair_owner,
            ) = self._claim_pending_one_turn_model_restore(session_key)
        finally:
            if lock is not None:
                lock.release()

        state = self._peek_session_state(session_key)
        if state is not None:
            state.conversation.ephemeral_pin = None
            state.conversation.vc_last = None
        repair_owner = self._rebase_one_turn_projection_repair_owner_generation(
            session_key, repair_owner
        )
        try:
            threading.Thread(
                target=self._settle_then_release_evicted_agent,
                args=(session_key, expected_agent, handle, repair_owner),
                daemon=True,
                name=f"agent-evict-exact-{str(session_key)[:24]}",
            ).start()
        except Exception:
            self._settle_then_release_evicted_agent(
                session_key, expected_agent, handle, repair_owner
            )
        return True


    def _repair_one_turn_projection_sync(
        self,
        session_key: str,
        model: str,
        *,
        projection_session_id: str | None = None,
        clear_note: bool = True,
    ) -> None:
        """Make the dashboard/note projection match a settled once owner."""
        from gateway.run import _AGENT_PENDING_SENTINEL, _oria_core_home
        store = getattr(self, "session_store", None)
        try:
            if projection_session_id is None:
                source = self._get_cached_session_source(session_key)
                if source is None:
                    get_source = getattr(store, "get_session_source", None)
                    if callable(get_source):
                        source = get_source(session_key)
                if source is None or store is None:
                    raise RuntimeError("Session projection owner is unavailable")
                entry = store.get_or_create_session(source)
                projection_session_id = entry.session_id
            db_owner = getattr(self, "_session_db", None)
            sync_db = getattr(db_owner, "_db", db_owner)
            update_model = getattr(sync_db, "update_session_model", None)
            if not projection_session_id or not callable(update_model):
                raise RuntimeError("Session DB projection owner is unavailable")
            update_model(projection_session_id, model)
        finally:
            # Never leave a false "temporary model active" promise attached
            # to an Agent that is about to become unreachable.
            if clear_note:
                notes = getattr(self, "_pending_model_notes", None)
                if isinstance(notes, dict):
                    notes.pop(session_key, None)


    def _durable_model_after_once_eviction(self, session_key: str) -> str:
        from gateway.run import _AGENT_PENDING_SENTINEL, _oria_core_home
        state = self._peek_session_state(session_key)
        override = state.conversation.model_override if state is not None else None
        if isinstance(override, dict) and override.get("model"):
            return str(override["model"])
        try:
            store = getattr(self, "session_store", None)
            persisted = (
                store.get_model_override(session_key) if store is not None else None
            )
            if isinstance(persisted, dict) and persisted.get("model"):
                return str(persisted["model"])
        except Exception:
            logger.debug(
                "Failed to read durable session model during once repair",
                exc_info=True,
            )
        try:
            import oria_core_yaml as yaml

            config_path = (
                self._model_runtime_profile_home_for_session(session_key)
                / "config.yaml"
            )
            config = yaml.safe_load(config_path.read_text(encoding="utf-8")) or {}
            model_cfg = config.get("model", {})
            if isinstance(model_cfg, dict):
                return str(model_cfg.get("default") or model_cfg.get("model") or "")
        except Exception:
            pass
        return ""


    def _one_turn_projection_session_id_sync(
        self, session_key: str
    ) -> str | None:
        """Capture the exact SessionDB row owned by the current conversation."""
        from gateway.run import _AGENT_PENDING_SENTINEL, _oria_core_home
        store = getattr(self, "session_store", None)
        source = self._get_cached_session_source(session_key)
        if source is None:
            get_source = getattr(store, "get_session_source", None)
            if callable(get_source):
                source = get_source(session_key)
        if source is None or store is None:
            return None
        entry = store.get_or_create_session(source)
        return str(getattr(entry, "session_id", None) or "") or None


    def _one_turn_projection_owner_is_current(
        self,
        session_key: str,
        repair_owner: OneTurnProjectionRepairOwner | None,
    ) -> bool:
        from gateway.run import _AGENT_PENDING_SENTINEL, _oria_core_home
        if repair_owner is None:
            return False
        state = self._session_state(session_key)
        with state.persistent.model_runtime_boundary_lock:
            generations_match = (
                state.persistent.model_runtime_boundary_generation
                == repair_owner.boundary_generation
                and state.persistent.model_runtime_conversation_generation
                == repair_owner.conversation_generation
            )
        if not generations_match:
            return False
        try:
            store = getattr(self, "session_store", None)
            get_session_id = getattr(store, "get_session_id", None)
            current_session_id = (
                get_session_id(session_key)
                if callable(get_session_id)
                else self._one_turn_projection_session_id_sync(session_key)
            )
        except Exception:
            return False
        if current_session_id != repair_owner.session_id:
            return False
        with state.persistent.model_runtime_boundary_lock:
            return (
                state.persistent.model_runtime_boundary_generation
                == repair_owner.boundary_generation
                and state.persistent.model_runtime_conversation_generation
                == repair_owner.conversation_generation
            )


    def _one_turn_projection_generations_are_current(
        self,
        session_key: str,
        repair_owner: OneTurnProjectionRepairOwner | None,
    ) -> bool:
        """Check only in-memory generations; safe inside the boundary RLock."""
        from gateway.run import _AGENT_PENDING_SENTINEL, _oria_core_home
        if repair_owner is None:
            return False
        state = self._session_state(session_key)
        with state.persistent.model_runtime_boundary_lock:
            return (
                state.persistent.model_runtime_boundary_generation
                == repair_owner.boundary_generation
                and state.persistent.model_runtime_conversation_generation
                == repair_owner.conversation_generation
            )


    def _one_turn_projection_generation_seed(
        self, session_key: str
    ) -> tuple[int, int]:
        from gateway.run import _AGENT_PENDING_SENTINEL, _oria_core_home
        state = self._session_state(session_key)
        with state.persistent.model_runtime_boundary_lock:
            return (
                state.persistent.model_runtime_boundary_generation,
                state.persistent.model_runtime_conversation_generation,
            )


    def _rebase_one_turn_projection_repair_owner_generation(
        self,
        session_key: str,
        repair_owner: OneTurnProjectionRepairOwner | None,
    ) -> OneTurnProjectionRepairOwner | None:
        """Advance cache-churn generations without changing the exact DB row."""
        from gateway.run import _AGENT_PENDING_SENTINEL, _oria_core_home
        if repair_owner is None:
            return None
        boundary_generation, conversation_generation = (
            self._one_turn_projection_generation_seed(session_key)
        )
        return OneTurnProjectionRepairOwner(
            boundary_generation=boundary_generation,
            conversation_generation=conversation_generation,
            session_id=repair_owner.session_id,
        )


    def _reconcile_failed_one_turn_restore_projection_sync(
        self,
        session_key: str,
        *,
        repair_owner: OneTurnProjectionRepairOwner | None,
    ) -> bool:
        """Repair or durably record projection after a consumed restore fails."""
        from gateway.run import _AGENT_PENDING_SENTINEL, _oria_core_home
        state = self._session_state(session_key)
        if not self._one_turn_projection_owner_is_current(
            session_key, repair_owner
        ):
            return True
        durable_model = self._durable_model_after_once_eviction(session_key)
        with state.persistent.model_runtime_boundary_lock:
            if not self._one_turn_projection_generations_are_current(
                session_key, repair_owner
            ):
                return True
            notes = getattr(self, "_pending_model_notes", None)
            if isinstance(notes, dict):
                notes.pop(session_key, None)
        if not durable_model:
            logger.warning(
                "Durable model identity is unavailable after one-turn restore "
                "failure for %s",
                session_key,
            )
            return False
        try:
            self._repair_one_turn_projection_sync(
                session_key,
                durable_model,
                projection_session_id=repair_owner.session_id,
                clear_note=False,
            )
            return True
        except Exception:
            if not self._one_turn_projection_owner_is_current(
                session_key, repair_owner
            ):
                return True
            try:
                self._record_one_turn_projection_recovery_sync(
                    session_key,
                    model=durable_model,
                    repair_owner=repair_owner,
                )
            except Exception:
                logger.warning(
                    "Failed to persist one-turn projection recovery for %s",
                    session_key,
                    exc_info=True,
                )
                return False
            logger.warning(
                "Failed to reconcile one-turn restore projection for %s",
                session_key,
                exc_info=True,
            )
            # Immediate DB repair failed, but the durable cursor now fences
            # the session and makes releasing the old Agent safe.
            return True


    def _settle_one_turn_model_restore_for_eviction(
        self,
        session_key: str,
        agent: Any,
        handle,
        repair_owner: OneTurnProjectionRepairOwner | None = None,
    ) -> bool:
        """Restore an accepted once runtime and repair projection off-loop."""
        from gateway.run import _AGENT_PENDING_SENTINEL, _oria_core_home
        if handle is None:
            return True
        outcome = None
        try:
            from agent.model_runtime import PreviousRuntimeHandle
            from oria_core_cli.model_runtime_transaction import (
                publish_model_runtime_outcome,
                restore_previous_model_runtime,
            )

            if not isinstance(handle, PreviousRuntimeHandle):
                return True
            outcome = restore_previous_model_runtime(
                agent,
                handle,
                profile_home=self._model_runtime_profile_home_for_session(
                    session_key
                ),
            )
            if outcome.status != "session_only":
                raise RuntimeError("one-turn restore rejected")
            def publish() -> None:
                if not self._one_turn_projection_owner_is_current(
                    session_key, repair_owner
                ):
                    return
                self._repair_one_turn_projection_sync(
                    session_key,
                    outcome.route.model,
                    projection_session_id=repair_owner.session_id,
                    clear_note=False,
                )
                state = self._session_state(session_key)
                with state.persistent.model_runtime_boundary_lock:
                    if self._one_turn_projection_generations_are_current(
                        session_key, repair_owner
                    ):
                        notes = getattr(self, "_pending_model_notes", None)
                        if isinstance(notes, dict):
                            notes.pop(session_key, None)

            accepted = publish_model_runtime_outcome(agent, outcome, publish)
            if not accepted:
                raise RuntimeError("one-turn restore stale")
            return True
        except Exception:
            self._dispose_model_runtime_handle_for_agent(agent, handle)
            return self._reconcile_failed_one_turn_restore_projection_sync(
                session_key, repair_owner=repair_owner
            )


    def _settle_then_release_evicted_agent(
        self,
        session_key: str,
        agent: Any,
        handle,
        repair_owner: OneTurnProjectionRepairOwner | None = None,
    ) -> None:
        """Settle a claimed once handle before soft-releasing its owner."""
        from gateway.run import _AGENT_PENDING_SENTINEL, _oria_core_home
        settled = self._settle_one_turn_model_restore_for_eviction(
            session_key, agent, handle, repair_owner
        )
        if not settled:
            self._session_state(
                session_key
            ).persistent.model_runtime_recovery_agent = agent
            return
        try:
            from agent.model_runtime import invalidate_model_runtime_owner

            invalidate_model_runtime_owner(agent)
        except Exception:
            logger.debug(
                "Failed to invalidate evicted model-runtime owner for %s",
                session_key,
                exc_info=True,
            )
        self._release_evicted_agent_soft(agent)


    def _dispose_commit_then_release_evicted_agent(
        self,
        agent: Any,
        session_key: str,
        handle,
        repair_owner: OneTurnProjectionRepairOwner | None = None,
    ) -> None:
        """Settle a claimed once handle before cap-eviction cleanup."""
        from gateway.run import _AGENT_PENDING_SENTINEL, _oria_core_home
        settled = self._settle_one_turn_model_restore_for_eviction(
            session_key, agent, handle, repair_owner
        )
        if not settled:
            self._session_state(
                session_key
            ).persistent.model_runtime_recovery_agent = agent
            return
        try:
            from agent.model_runtime import invalidate_model_runtime_owner

            invalidate_model_runtime_owner(agent)
        except Exception:
            logger.debug(
                "Failed to invalidate evicted model-runtime owner for %s",
                session_key,
                exc_info=True,
            )
        self._commit_then_release_soft(agent, session_key)


    async def _restore_pending_one_turn_model_override(
        self, session_key: str, run_generation: int | None = None
    ) -> bool:
        """Restore one opaque retained runtime after ``/model --once``."""
        from gateway.run import _AGENT_PENDING_SENTINEL, _oria_core_home
        if not session_key:
            return True
        state = self._peek_session_state(session_key)
        if run_generation is not None and not self._is_session_run_current(session_key, run_generation):
            return False
        if state is not None and isinstance(state.conversation.one_turn_restore, dict):
            from gateway.run_inbound import GatewayInboundMixin
            GatewayInboundMixin._restore_pending_one_turn_model_override(self, session_key, run_generation)
            return True
        handle, repair_owner = self._claim_pending_one_turn_model_restore(
            session_key
        )
        if handle is None:
            return True
        restore_state = self._session_state(session_key)
        agent = self._model_runtime_agent_for_session(session_key)
        if agent is None:
            def reconcile_missing_owner() -> bool:
                return self._reconcile_failed_one_turn_restore_projection_sync(
                    session_key,
                    repair_owner=repair_owner,
                )

            work = asyncio.create_task(
                asyncio.to_thread(reconcile_missing_owner)
            )
            try:
                await asyncio.shield(work)
            except asyncio.CancelledError:
                await asyncio.shield(work)
                raise
            return False

        from agent.model_runtime import (
            ModelRuntimeInstallError,
            PreviousRuntimeHandle,
            dispose_previous_model_runtime,
        )
        from oria_core_cli.model_runtime_transaction import (
            publish_model_runtime_outcome,
            restore_previous_model_runtime,
        )

        if not isinstance(handle, PreviousRuntimeHandle):
            logger.debug("Ignoring legacy Gateway one-turn restore payload")
            return False

        profile_home = self._model_runtime_profile_home_for_session(session_key)

        def restore_and_publish() -> bool:
            projection_repaired = True

            def dispose() -> None:
                try:
                    dispose_previous_model_runtime(agent, handle)
                except ModelRuntimeInstallError:
                    logger.debug(
                        "Gateway one-turn runtime was already unavailable"
                    )

            try:
                outcome = restore_previous_model_runtime(
                    agent,
                    handle,
                    profile_home=profile_home,
                )
            except BaseException:
                dispose()
                reconciled = self._reconcile_failed_one_turn_restore_projection_sync(
                    session_key,
                    repair_owner=repair_owner,
                )
                if reconciled:
                    self._evict_cached_agent_if_exact(session_key, agent)
                else:
                    restore_state.persistent.model_runtime_recovery_agent = agent
                # Restore internals can retain credential-bearing clients.
                # Keep unexpected exception payloads out of Gateway logs.
                logger.debug("Failed to restore one-turn model runtime")
                return False
            if outcome.status != "session_only":
                dispose()
                reconciled = self._reconcile_failed_one_turn_restore_projection_sync(
                    session_key,
                    repair_owner=repair_owner,
                )
                if reconciled:
                    self._evict_cached_agent_if_exact(session_key, agent)
                else:
                    restore_state.persistent.model_runtime_recovery_agent = agent
                return False

            def publish() -> None:
                nonlocal projection_repaired
                state = self._peek_session_state(session_key)
                restore_owner_current = self._one_turn_projection_owner_is_current(
                    session_key, repair_owner
                )
                if not restore_owner_current:
                    return
                db_owner = getattr(self, "_session_db", None)
                sync_db = getattr(db_owner, "_db", db_owner)
                update_model = getattr(sync_db, "update_session_model", None)
                if (
                    repair_owner is not None
                    and callable(update_model)
                    and not inspect.iscoroutinefunction(update_model)
                ):
                    try:
                        update_model(
                            repair_owner.session_id, outcome.route.model
                        )
                    except Exception:
                        projection_repaired = False
                        logger.debug(
                            "Failed to publish restored model to DB",
                            exc_info=True,
                        )
                else:
                    projection_repaired = False
                with restore_state.persistent.model_runtime_boundary_lock:
                    restore_owner_current = (
                        self._one_turn_projection_generations_are_current(
                        session_key, repair_owner
                        )
                    )
                    if restore_owner_current:
                        notes = getattr(self, "_pending_model_notes", None)
                        if isinstance(notes, dict):
                            notes.pop(session_key, None)
                if not projection_repaired and restore_owner_current:
                    try:
                        self._record_one_turn_projection_recovery_sync(
                            session_key, outcome, repair_owner=repair_owner
                        )
                    except Exception:
                        restore_state.persistent.model_runtime_recovery_agent = agent
                        logger.warning(
                            "Failed to persist restored model projection recovery for %s",
                            session_key,
                        )
                # A live once switch never changed model_override. Preserve
                # that owner exactly; only the installed Agent and dashboard
                # projection return to the prior runtime.
                if state is not None:
                    state.conversation.one_turn_restore = None
                    state.conversation.one_turn_repair_owner = None

            accepted = publish_model_runtime_outcome(agent, outcome, publish)
            if not accepted:
                # The restore itself was consumed but a newer install won
                # before projection. No retained handle remains to dispose.
                logger.debug(
                    "Suppressed stale Gateway one-turn restore publication"
                )
            return accepted and projection_repaired

        work = asyncio.create_task(asyncio.to_thread(restore_and_publish))
        try:
            return await asyncio.shield(work)
        except asyncio.CancelledError:
            # The opaque handle has already been claimed. Let its off-loop
            # restore/disposal owner finish exactly once before propagating
            # cancellation; no other registry or caller can race it.
            await asyncio.shield(work)
            raise


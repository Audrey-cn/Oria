"""Prompt polishing on the canonical owner, without a conversation turn or history mutation."""
from functools import partial

from gateway.session_busy_controls import authorize
from gateway.session_llm_oneshot import DeferredReply, _session_runtime
from oria_core_state_runtime import RuntimeStoreError


def handlers(connection):
    return {"composer.rewrite": partial(rewrite, connection),
            "composer.rewrite.cancel": partial(cancel, connection)}


def _authorize(connection, ref, params, method):
    from tui_gateway.contracts.registry import METHODS
    try:
        METHODS[method].params.model_validate(params)
    except ValueError as error:
        raise RuntimeStoreError("invalid_params") from error
    if ref.session_id:
        authorize(connection, ref, params, "session:read")
    else:
        from gateway.session_authorities import require_serving
        require_serving(connection.authority)
        if "session:read" not in connection.actor.capabilities:
            raise RuntimeStoreError("permission_denied")


async def rewrite(connection, ref, params):
    _authorize(connection, ref, params, "composer.rewrite")
    authority = connection.authority
    runtime = _session_runtime(authority, ref) if ref.session_id else lambda: None

    def work():
        from gateway.session_authorities import owner_scope
        from tui_gateway.oria_composer import rewrite_prompt
        with owner_scope(authority):
            main = runtime()
            if not main and not params.get("prefer_model"):
                main = {"provider": params.get("provider"), "model": params.get("model")}
            return rewrite_prompt({**params, "profile": authority.profile_id}, main or {})
    # Let the serial socket dispatcher immediately accept cancellation and other controls.
    return DeferredReply(work)


async def cancel(connection, ref, params):
    _authorize(connection, ref, params, "composer.rewrite.cancel")
    from tui_gateway.oria_composer import cancel_rewrite
    cancel_rewrite(connection.authority.profile_id, params["request_id"])
    return {"status": "cancelled"}

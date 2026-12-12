"""Bind a local turn's missing-credential prompt to its attached desktop.

A vault-capable desktop acknowledges an encrypted entry by name. Execution grants and output
redaction use that same private native peer. Classic viewers keep their profile .env workflow.
"""
from __future__ import annotations

import contextlib
import hmac
import logging
import time
from threading import Event

logger = logging.getLogger(__name__)

SECRET_TIMEOUT_S = 120  # main's CLI secret panel deadline (oria_core_cli/callbacks.py)
VAULT_REJOIN_TIMEOUT_S = 12


def _skipped(var_name, reason, message):
    return {"success": True, "reason": reason, "stored_as": var_name, "validated": False,
            "skipped": True, "message": message}


@contextlib.contextmanager
def secret_prompt_scope(turn, agent):
    """Bind this turn's secret-capture callback (a ContextVar, so parallel tool workers inherit it)."""
    from gateway.run_turn_progress import local_viewer_turn
    if not local_viewer_turn(turn):
        yield
        return
    from tools.skills_tool import bind_turn_secret_capture
    authority, session_id, generation = turn._approval_owner

    from agent.desktop_vault import bind_vault_host
    from gateway.session_server_requests import ask_vault_host, ask_viewer_result
    from oria_core_constants import profile_name_for_home
    live = authority.sessions.get(session_id)
    peers = [peer for peer in live.event_stream.fanout.transports() if getattr(peer, "oria_vault", False)] if live else []
    peer = peers[0] if len(peers) == 1 else None
    # Canonical authorities are keyed by their profile home, not by the Bot profile name.
    profile = (profile_name_for_home(authority.profile_id) or "default") if peer else None
    closed = Event()
    cancelled = lambda: closed.is_set() or bool(getattr(agent, "_interrupt_requested", False))

    def attached():
        return peer is not None and authority.sessions.get(session_id) is live and live.event_stream.fanout.contains(peer)

    def rejoin_execution(payload):
        """Wait only before dispatch. Never replay a command or transfer an old execution lease."""
        nonlocal peer
        origin = peer
        proof = getattr(origin, "vault_continuity", None)
        identity = getattr(origin, "auth_identity", None)
        if not proof or not identity or not getattr(origin, "closed", False):
            return None
        deadline = time.monotonic() + VAULT_REJOIN_TIMEOUT_S

        def stale():
            return (cancelled() or time.monotonic() >= deadline
                    or authority.sessions.get(session_id) is not live
                    or live.event_stream.execution.get("execution_generation") != generation)

        while not stale():
            candidates = [p for p in live.event_stream.fanout.transports()
                          if getattr(p, "oria_vault", False) and not getattr(p, "closed", False)]
            if candidates:
                target = candidates[0]
                if (len(candidates) != 1 or getattr(target, "auth_identity", None) != identity
                        or not hmac.compare_digest(proof, getattr(target, "vault_continuity", None) or b"")):
                    return None
                grant = ask_vault_host(live.event_stream, target, session_id, "oria.vault.execution",
                                       {**payload, "profile": profile, "resume_generation": generation}, stale)
                if stale() or not live.event_stream.fanout.contains(target):
                    return None
                if grant != {"pending": True}:
                    if isinstance(grant, dict) and isinstance(grant.get("env"), dict):
                        peer = target
                        return grant
                    return None
            closed.wait(0.08)
        return None

    def private_request(method, payload, expired):
        if not attached() or expired():
            return None
        result = ask_vault_host(live.event_stream, peer, session_id, method,
                                {"profile": profile, **payload}, expired)
        return result if attached() and not expired() else None

    def host(method, payload):
        if method == "oria.vault.execution" and getattr(peer, "closed", False):
            return rejoin_execution(payload)
        return private_request(method, payload, cancelled)

    def output_host(method, payload):
        if method in ("oria.vault.stream.push", "oria.vault.stream.close"):
            return private_request(method, payload, lambda: not attached())
        return None

    def callback(var_name, prompt, metadata=None):
        from gateway.session_server_requests import ask_viewer
        live = authority.sessions.get(session_id)
        if live is None or (peers and not attached()):
            return _skipped(var_name, "cancelled", "Secret setup was skipped.")
        params = {"env_var": var_name, "prompt": prompt, **({"metadata": metadata} if metadata else {})}
        if peer is not None:
            params["metadata"] = {**(metadata or {}), "oria_vault": True}
            # The prompt carries an acknowledgement. Only the tool boundary gets the grant.
            result = ask_viewer_result(live.event_stream, session_id, "secret", params,
                                       timeout=SECRET_TIMEOUT_S, cancelled=cancelled)
            if not result or result.get("vaultEnvVar") != var_name:
                return _skipped(var_name, "cancelled", "Secret setup was skipped.")
            return {"success": True, "stored_as": var_name, "validated": False, "skipped": False}
        value = ask_viewer(live.event_stream, session_id, "secret", params, timeout=SECRET_TIMEOUT_S,
                           cancelled=lambda: bool(getattr(agent, "_interrupt_requested", False)))
        if not value:
            return _skipped(var_name, "cancelled", "Secret setup was skipped.")
        from oria_core_cli.config import save_env_value_secure
        return {**save_env_value_secure(var_name, value), "skipped": False,
                "message": "Secret stored securely. The secret value was not exposed to the model."}

    with bind_vault_host(host if peers else None, output_host=output_host if peers else None), bind_turn_secret_capture(callback):
        try:
            yield
        finally:
            closed.set()

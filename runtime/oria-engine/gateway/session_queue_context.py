"""Resolve a desktop queue item's private context at claim, never at enqueue."""
import asyncio
import os

from gateway.owner_identity import same_owner
from gateway.session_surface import admit_surface
from oria_core_constants import profile_name_for_home
from oria_core_state_runtime import RuntimeStoreError
from oria_core_state_turn_queue import NATIVE_QUEUE_REQUEST_PREFIX


def desktop_peer(authority, ref, actor):
    """A fresh, authenticated native attachment to this profile and this live session."""
    live = authority.sessions.get(ref.session_id)
    peer = authority.events.get(actor.transport_id) if actor else None
    if (live is None or not getattr(peer, 'oria_vault', False)
            or actor not in live.subscribers.values() or not live.event_stream.fanout.contains(peer)
            or live.source is None or not same_owner(live.source.user_id, actor.subject)):
        raise RuntimeStoreError('desktop_context_unavailable')
    authority.authorize(actor, ref, 'session:control')
    authority.authorize(actor, ref, 'session:submit')
    return peer


async def queue_surface(authority, ref, admission):
    """Only a successful private reply may decorate the in-memory execution copy."""
    request = admission['request_id']
    if not request.startswith(NATIVE_QUEUE_REQUEST_PREFIX):
        return None, None
    sid = ref.session_id
    with authority.db._read_ctx() as conn:
        row = conn.execute(
            'SELECT oria_context FROM session_turn_queue_items '
            "WHERE session_id=? AND dispatch_token=? AND status='dispatching'", (sid, request)
        ).fetchone()
    if row is None:
        raise RuntimeStoreError('desktop_context_unavailable')
    if row['oria_context'] is None:
        return None, None  # Old and non-desktop clients queued plain text.
    from gateway.session_policy import policy_for_source
    from gateway.session_server_requests import ask_vault_host
    actor = authority._desktop_queue_actors.get(sid)
    peer = desktop_peer(authority, ref, actor)
    live = authority.sessions[sid]
    policy = policy_for_source(authority.runner, live.source)
    if (policy is None or policy.source != 'gui' or not policy.cwd
            or not same_owner(admission['principal_id'], actor.subject)):
        raise RuntimeStoreError('desktop_context_unavailable')
    mode = row['oria_context']
    params = {'profile': profile_name_for_home(authority.profile_id) or 'default',
              'admission_id': admission['admission_id'], 'context': mode, 'cwd': str(policy.cwd)}

    hint = live.queue_windows.get(request[len(NATIVE_QUEUE_REQUEST_PREFIX):])
    if hint and hint[0] == actor.transport_id:
        params['window_id'] = hint[1]

    def detached():
        return (authority.sessions.get(sid) is not live or authority._desktop_queue_actors.get(sid) is not actor
                or not live.event_stream.fanout.contains(peer))

    reply = await asyncio.to_thread(ask_vault_host, live.event_stream, peer, sid,
                                    'oria.queue.context', params, detached)
    if (detached() or desktop_peer(authority, ref, actor) is not peer
            or not isinstance(reply, dict) or reply.get('ok') is not True
            or set(reply) - {'ok', 'oria_workbench_context', 'oria_rpe_stdio', 'oria_strict_log_limit'}
            or (mode == 'engineering') != ('oria_strict_log_limit' in reply)
            or mode not in ('engineering', 'workbench')
            or (mode == 'engineering' and (reply.get('oria_strict_log_limit') is None
                                            or 'oria_workbench_context' in reply))):
        raise RuntimeStoreError('desktop_context_unavailable')
    try:
        surface = admit_surface(reply)
    except RuntimeStoreError:
        raise RuntimeStoreError('desktop_context_unavailable') from None
    spec = reply.get('oria_rpe_stdio')
    if spec and os.path.realpath(spec['args'][-1]) != os.path.realpath(policy.cwd):
        raise RuntimeStoreError('desktop_context_unavailable')

    def guard(_conn):
        # The SQLite writer may have been busy since the host replied. Never commit
        # a claim after the supplying attachment was revoked while waiting for it.
        if detached():
            raise RuntimeStoreError('desktop_context_unavailable')

    return surface, guard

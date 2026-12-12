"""Hold already-queued inputs at a Stop boundary on the authority loop."""
from dataclasses import asdict


def holds_head(live, first):
    return first is not None and first['request_id'] in live.held_requests


def queue_held(live, pending):
    return any(row['status'] == 'queued' and row['input_id'] in live.held_requests for row in pending)


def hold(authority, ref):
    """The caller holds the same mutation lock as the FIFO claim."""
    live = authority.sessions[ref.session_id]
    requests = {row['request_id'] for row in authority._pending_rows(ref) if row['status'] == 'queued'}
    if requests:
        live.held_requests.update(requests)
        authority._publish_pending(ref)


def release(authority, ref):
    live = authority.sessions[ref.session_id]
    if live.held_requests:
        live.held_requests.clear()
        authority._publish_pending(ref)
        authority._schedule(ref)


async def resume_queue(connection, ref, params):
    from oria_core_state_runtime import RuntimeStoreError

    if set(params) != {'session_id'} or not isinstance(ref.session_id, str) or not ref.session_id:
        raise RuntimeStoreError('invalid_params')
    authority = connection.authority
    authority.authorize(connection.actor, ref, 'session:control')
    live = authority.sessions[ref.session_id]
    async with live.mutation_lock:
        authority.authorize(connection.actor, ref, 'session:control')
        release(authority, ref)
        return asdict(authority._handle(ref))

"""Ink's session utilities on the shared owner: ``/save`` (``session.save``), ``/reload``
(``reload.env``), ``/agents pause|resume`` (``delegation.pause``) and ``/rollback``
(``rollback.list`` / ``rollback.diff`` / ``rollback.restore``), plus the classic CLI's ``/diff session``
(``rollback.session_diff``).

Main's per-TUI sidecar served these from its own session table, which never holds a shared-gateway
session, so the canonical TUI refused them. Each verb reuses main's helpers rather than re-deriving
them. ``dispatch`` already runs every handler under the owning profile's scope (``owner_scope``) and
``asyncio.to_thread`` carries that context into the worker thread.
"""
import asyncio
from datetime import datetime
import json
import re
import uuid
from functools import partial
from pathlib import Path

from gateway.session_busy_controls import authorize
from gateway.session_tui_reads import context_breakdown
from oria_core_state_runtime import RuntimeStoreError


def handlers(connection):
    return {'session.save': partial(save_session, connection),
            'session.export': partial(export_session, connection),
            'reload.env': partial(reload_env, connection),
            'delegation.pause': partial(pause_delegation, connection),
            'rollback.list': partial(rollback, connection, kind='list'),
            'rollback.diff': partial(rollback, connection, kind='diff'),
            'rollback.restore': partial(rollback, connection, kind='restore'),
            'rollback.session_diff': partial(rollback, connection, kind='session_diff'),
            'session.context_breakdown': partial(context_breakdown, connection),
            'session.history': partial(session_history, connection),
            'session.queue.list': partial(list_session_queue, connection),
            'session.queue.enqueue': partial(update_session_queue, connection, operation='enqueue'),
            'session.queue.edit': partial(update_session_queue, connection, operation='edit'),
            'session.queue.move': partial(update_session_queue, connection, operation='move'),
            'session.queue.remove': partial(update_session_queue, connection, operation='remove'),
            'session.queue.pause': partial(update_session_queue, connection, operation='pause'),
            'session.queue.resume': partial(update_session_queue, connection, operation='resume'),
            'session.queue.send_now': partial(send_session_queue_item, connection),
            'session.activate': partial(activate_session, connection),
            'session.close': partial(close_session, connection),
            'session.delete': partial(delete_session, connection),
            'session.metadata.update': partial(update_session_metadata, connection),
            'session.mode.get': partial(session_permission_mode, connection, write=False),
            'session.mode.set': partial(session_permission_mode, connection, write=True),
            'approval.list': partial(list_desktop_approvals, connection),
            'session.archive': partial(archive_session, connection),
            'session.activity.tree': partial(session_activity_tree, connection),
            'session.compress': partial(compress_session, connection),
            'session.workspace.move': partial(move_workspace, connection),
            'session.branch': partial(session_branch, connection),
            'session.branch.discard': partial(discard_branch, connection),
            'session.semantic_archive.search': partial(search_semantic_archives, connection),
            'session.semantic_archive.commit': partial(update_semantic_archive, connection, operation='commit'),
            'session.semantic_archive.cancel': partial(update_semantic_archive, connection, operation='cancel'),
            'session.semantic_archive.retain_source': partial(update_semantic_archive, connection, operation='retain'),
            'session.semantic_archive.purge_source': partial(purge_semantic_archives, connection, due=False),
            'session.semantic_archive.purge_due': partial(purge_semantic_archives, connection, due=True),
            'session.semantic_archive.export_source': partial(export_semantic_archive, connection),
            'session.semantic_archive.create': partial(create_semantic_archive, connection),
            'session.semantic_archive.get': partial(get_semantic_archive, connection),
            'session.semantic_archive.continue': partial(continue_semantic_archive, connection),
            'session.semantic_archive.continuation.discard': partial(discard_archive_continuation, connection),
            'session.handoff.list': partial(list_handoffs, connection),
            'session.handoff.prepare': partial(prepare_handoff, connection),
            'session.handoff.commit': partial(commit_handoff, connection),
            'session.handoff.cancel': partial(cancel_handoff_preview, connection),
            'session.handoff.tombstone': partial(record_handoff_tombstone, connection),
            'session.handoff.rollback': partial(rollback_handoff, connection),
            'session.handoff.reconcile': partial(reconcile_handoffs, connection),
            'session.handoff.workflow.rename': partial(update_handoff_workflow, connection, field='title'),
            'session.handoff.workflow.archive': partial(update_handoff_workflow, connection, field='archived')}


def _authorize_handoff_catalog(connection, capability):
    if (not connection.native_owner or not connection.host_scoped
            or capability not in connection.actor.capabilities):
        raise RuntimeStoreError('permission_denied')


def _handoff_store(connection):
    from oria_core_constants import get_default_oria_core_root
    from oria_core_profile_handoff import ProfileHandoffStore

    root = get_default_oria_core_root(home=connection.authority.profile_id)
    return ProfileHandoffStore(root)


async def list_handoffs(connection, _ref, params):
    """Read the host-wide handoff ledger without running preview or session recovery."""
    _authorize_handoff_catalog(connection, 'session:read')
    if params:
        raise RuntimeStoreError('invalid_params')
    return await asyncio.to_thread(lambda: _handoff_store(connection).catalog_snapshot())


async def prepare_handoff(connection, _ref, params):
    """Build a preview using the served source and target profile owners."""
    from contextlib import nullcontext
    from types import SimpleNamespace

    from agent.profile_handoff import generate_profile_handoff_package
    from gateway.session_authorities import async_owner_scope
    from gateway.session_runtime_workers import tracked_write
    from oria_core_constants import get_default_oria_core_root
    from oria_core_state_runtime import _epoch
    from tui_gateway.methods_profile_handoff import _ProfileHandoffRuntime

    _authorize_handoff_catalog(connection, 'session:control')
    if set(params) - {'profile', 'source_session_id', 'target_profile', 'goal', 'attachments'}:
        raise RuntimeStoreError('invalid_params')
    normalizer = _ProfileHandoffRuntime(None)
    try:
        source = normalizer._profile(params.get('profile'), field='profile')
        target = normalizer._profile(params.get('target_profile'), field='target_profile')
    except ValueError as exc:
        raise RuntimeStoreError('invalid_params') from exc
    if source == target:
        raise RuntimeStoreError('invalid_params')

    def find_owner(profile):
        sibling = connection._sibling_for(profile or 'default')
        return (sibling or connection).authority

    source_owner, target_owner = find_owner(source), find_owner(target)
    source_owner._require_admission_open()
    target_owner._require_admission_open()
    homes = {source: Path(source_owner.profile_id), target: Path(target_owner.profile_id)}

    def prepare():
        with source_owner.db._read_ctx() as conn:
            _epoch(conn, source_owner.epoch)
        with target_owner.db._read_ctx() as conn:
            _epoch(conn, target_owner.epoch)
        adapter = SimpleNamespace(
            _oria_core_home=get_default_oria_core_root(home=homes[source]),
            _profile_home=homes.get,
            _profile_db=lambda _: nullcontext(source_owner.db),
            generate_profile_handoff_package=generate_profile_handoff_package,
            _ok=lambda _, result: {'result': result},
            _err=lambda _, code, message: {'error': (code, message)},
        )
        runtime = _ProfileHandoffRuntime(adapter, store=_handoff_store(connection),
                                         owner_epochs={source: source_owner.epoch})
        return runtime.prepare(None, {**params, 'profile': source, 'target_profile': target})

    async with async_owner_scope(source_owner):
        reply = await tracked_write(source_owner, prepare)
    if 'error' in reply:
        code, message = reply['error']
        error = RuntimeStoreError('handoff_prepare_refused')
        error.wire_code, error.wire_message = code, message
        raise error
    return reply['result']


async def commit_handoff(connection, _ref, params):
    """Commit a reviewed preview on the served profile; return its durable session ID."""
    import time
    from types import SimpleNamespace

    from gateway.session_authority import keyed_turn
    from gateway.session_runtime_workers import track_mutation
    from oria_core_constants import get_default_oria_core_root
    from oria_core_profile_handoff import HandoffConflictError, HandoffStateError
    from oria_core_state_runtime import _epoch
    from tui_gateway.methods_profile_handoff import _ProfileHandoffRuntime

    _authorize_handoff_catalog(connection, 'session:control')
    token = params.get('preview_token')
    if set(params) != {'preview_token'} or not isinstance(token, str) or not re.fullmatch('[0-9a-f]{32}', token):
        raise RuntimeStoreError('invalid_params')

    def refuse(code, message):
        error = RuntimeStoreError('handoff_commit_refused')
        error.wire_code, error.wire_message = code, message
        return error

    store = await asyncio.to_thread(_handoff_store, connection)
    receipt = await asyncio.to_thread(store.get, token)
    if receipt is None:
        raise refuse(4090, 'handoff not found')

    def owner_for(profile):
        sibling = connection._sibling_for(profile or 'default')
        return (sibling or connection).authority

    source_profile = receipt['source']['profile']
    target_profile = receipt['target_profile']
    source, target = owner_for(source_profile), owner_for(target_profile)
    homes = {source_profile: Path(source.profile_id), target_profile: Path(target.profile_id)}
    runtime = _ProfileHandoffRuntime(SimpleNamespace(
        _oria_core_home=get_default_oria_core_root(home=homes[target_profile]),
        _profile_home=homes.get,
    ), store=store, owner_epochs={target_profile: target.epoch})

    def commit():
        current = store.get(token)
        if current['status'] not in {'prepared', 'committing', 'committed'}:
            raise HandoffStateError('handoff is not committable')
        runtime._validate_receipt_package(current)
        with target.db._read_ctx() as conn:
            _epoch(conn, target.epoch)
        candidate = runtime._target_for_receipt(current)
        if candidate is None:
            if current['status'] == 'committed':
                raise HandoffConflictError('committed target identity is unavailable')
            manifest = runtime._manifest(store, token)
            if manifest is None or float(manifest.get('expires_at') or 0) <= time.time():
                if current['status'] == 'prepared':
                    runtime.cancel_preview(store, token)
                raise refuse(4101, 'Handoff preview expired; regenerate it')
            with source.db._read_ctx() as conn:
                _epoch(conn, source.epoch)
            snapshot = source.db.get_profile_handoff_snapshot(current['source']['stored_session_id'])
            if snapshot is None:
                raise refuse(4007, 'source session not found')
            if snapshot['revision'] != current['source_revision']:
                raise refuse(4091, 'Source conversation changed; regenerate the handoff preview')
            current = store.mark_committing(token)
            candidate = runtime._create_target(store, current)
        elif current['status'] == 'prepared':
            raise HandoffConflictError('target already exists before commit')
        else:
            runtime._validate_existing_target(current, candidate, verify_attachments=False, repair_seed=False,
                                              require_complete_seed=current['status'] == 'committed')
            runtime._move_attachments(store, current, homes[target_profile], candidate.durable_identity)
            if current['status'] == 'committing':
                try:
                    target.db.complete_profile_handoff_seed(
                        candidate.durable_identity.stored_session_id, handoff_id=token,
                        messages=runtime._context_seed(current['package_json']), epoch=target.epoch,
                        title=current['package_json'].get('objective') or current['title'],
                    )
                except RuntimeError as exc:
                    raise HandoffConflictError(str(exc)) from exc
        runtime._validate_existing_target(current, candidate, repair_seed=False, require_complete_seed=True)
        committed = store.commit(token, candidate.durable_identity)
        sid = candidate.durable_identity.stored_session_id
        row = candidate.row
        workflow = next(item for item in store.list_workflows() if item['workflow_id'] == committed['workflow_id'])
        return {'session_id': sid, 'stored_session_id': sid, 'profile': target_profile,
                'workspace_kind': row['workspace_kind'], 'project_id': row['project_id'],
                'cwd': row['cwd'] if row['workspace_kind'] == 'project' else None,
                'info': {'cwd': row['cwd'], 'projectless_output_directory': row['projectless_output_directory']},
                'workflow': {key: workflow[key] for key in ('workflow_id', 'title', 'archived')},
                'handoff': committed, 'context': committed['package_json']}

    turns = getattr(target, '_handoff_recovery_turns', None)
    if turns is None:
        turns = target._handoff_recovery_turns = {}

    async def run():
        async with keyed_turn(turns, token):
            source._require_admission_open()
            target._require_admission_open()
            return await asyncio.to_thread(commit)

    try:
        return await asyncio.shield(track_mutation(target, run()))
    except HandoffConflictError as exc:
        raise refuse(4092, str(exc)) from exc
    except HandoffStateError as exc:
        raise refuse(4090, str(exc)) from exc
    except (OSError, ValueError) as exc:
        raise refuse(5008, 'Handoff commit could not persist the target or attachments') from exc


async def cancel_handoff_preview(connection, _ref, params):
    """Cancel a prepared preview and clean up its staged attachments."""
    from gateway.session_runtime_workers import tracked_write
    from oria_core_profile_handoff import HandoffStateError
    from tui_gateway.methods_profile_handoff import _ProfileHandoffRuntime

    _authorize_handoff_catalog(connection, 'session:control')
    token = params.get('preview_token')
    if set(params) != {'preview_token'} or not isinstance(token, str) or not token:
        raise RuntimeStoreError('invalid_params')
    connection.authority._require_admission_open()

    def cancel():
        return _ProfileHandoffRuntime.cancel_preview(_handoff_store(connection), token)

    try:
        return await tracked_write(connection.authority, cancel)
    except HandoffStateError as exc:
        error = RuntimeStoreError('handoff_not_cancellable')
        error.wire_code, error.wire_message = 4090, str(exc)
        raise error from exc


async def rollback_handoff(connection, _ref, params):
    """Compensate an unpublished seed on its native profile owner."""
    from types import SimpleNamespace

    from gateway.session_authority import keyed_turn
    from gateway.session_runtime_workers import track_mutation
    from oria_core_constants import get_default_oria_core_root
    from oria_core_profile_handoff import HandoffConflictError, HandoffStateError, POST_COMMIT_ROLLBACK_ERROR
    from oria_core_state_runtime import _epoch
    from tui_gateway.methods_profile_handoff import _ProfileHandoffRuntime, _TargetSession

    _authorize_handoff_catalog(connection, 'session:control')
    token = params.get('preview_token')
    if set(params) != {'preview_token'} or not isinstance(token, str) or not re.fullmatch('[0-9a-f]{32}', token):
        raise RuntimeStoreError('invalid_params')

    def refuse(reason, code, message):
        error = RuntimeStoreError(reason)
        error.wire_code, error.wire_message = code, message
        return error

    store = await asyncio.to_thread(_handoff_store, connection)
    receipt = await asyncio.to_thread(store.get, token)
    if receipt is None:
        raise refuse('handoff_not_found', 4090, 'handoff not found')
    if receipt['status'] != 'committed' and not (
        receipt['status'] == 'recovery_required' and receipt['error'] == POST_COMMIT_ROLLBACK_ERROR
    ):
        raise refuse('handoff_rollback_refused', 4090, 'handoff has no committed target to roll back')
    try:
        identity = _ProfileHandoffRuntime._rollback_target_identity(receipt)
    except HandoffConflictError as exc:
        raise refuse('handoff_rollback_conflict', 4092, str(exc)) from exc
    sibling = connection._sibling_for(identity.profile or 'default')
    authority = (sibling or connection).authority
    home = Path(authority.profile_id)
    root = get_default_oria_core_root(home=home)
    runtime = _ProfileHandoffRuntime(SimpleNamespace(
        _oria_core_home=root, _profile_home=lambda profile: home if profile == identity.profile else None,
    ))
    turns = getattr(authority, '_handoff_recovery_turns', None)
    if turns is None:
        turns = authority._handoff_recovery_turns = {}

    async def rollback():
        sid = identity.stored_session_id
        async with keyed_turn(turns, token):
            authority._require_admission_open()
            if sid in authority.sessions:
                raise HandoffConflictError('handoff rollback target is mounted')
            pending = await asyncio.to_thread(store.mark_post_commit_rollback_required, token)
            if runtime._rollback_target_identity(pending) != identity:
                raise HandoffConflictError('handoff rollback target identity changed')

            def verify():
                runtime._validate_receipt_package(pending)
                row = authority.db.get_session(sid)
                if row is not None:
                    runtime._validate_existing_target(pending, _TargetSession(identity, row), repair_seed=False)
                return row is not None

            exists = await asyncio.to_thread(verify)
            authority._require_admission_open()
            # No await between the mount check and the small epoch-fenced write: a
            # native resume cannot mount this seed midway through compensation.
            if sid in authority.sessions:
                raise HandoffConflictError('handoff rollback target is mounted')
            if exists:
                if not authority.db.discard_profile_handoff_seed(
                    sid, handoff_id=token, seed_message_limit=len(runtime._context_seed(pending['package_json'])),
                    epoch=authority.epoch,
                ):
                    raise HandoffConflictError('handoff rollback target changed or already has work')
            else:
                with authority.db._read_ctx() as conn:
                    _epoch(conn, authority.epoch)
                    if conn.execute('SELECT 1 FROM sessions WHERE id = ?', (sid,)).fetchone():
                        raise HandoffConflictError('handoff rollback target changed')
            await asyncio.to_thread(runtime._finish_rollback, store, pending, identity)
            return {'rolled_back': True, 'preview_token': token}

    try:
        return await asyncio.shield(track_mutation(authority, rollback()))
    except HandoffConflictError as exc:
        raise refuse('handoff_rollback_conflict', 4092, str(exc)) from exc
    except HandoffStateError as exc:
        raise refuse('handoff_rollback_refused', 4090, str(exc)) from exc
    except OSError as exc:
        raise refuse('handoff_rollback_failed', 5008, 'handoff rollback could not restore attachments') from exc


async def recover_handoff_commit(connection, store, receipt):
    """Finish an interrupted commit or repair verified historical metadata."""
    from types import SimpleNamespace

    from gateway.session_authority import keyed_turn
    from gateway.session_runtime_workers import track_mutation
    from oria_core_constants import get_default_oria_core_root
    from oria_core_profile_handoff import HandoffConflictError, ProfileSessionIdentity
    from oria_core_state_runtime import _epoch
    from tui_gateway.methods_profile_handoff import _ProfileHandoffRuntime

    token = receipt['handoff_id']
    if not re.fullmatch('[0-9a-f]{32}', token):
        raise HandoffConflictError('invalid handoff token')
    profile = receipt['target_profile']
    historical = receipt['status'] == 'committed'
    if historical:
        source = ProfileSessionIdentity(receipt['source']['profile'], receipt['source']['stored_session_id'])
        target = _ProfileHandoffRuntime._rollback_target_identity(receipt)
        if await asyncio.to_thread(lambda: store.get_tombstone(source) or store.get_tombstone(target)):
            return None
    sibling = connection._sibling_for(profile or 'default')
    authority = (sibling or connection).authority
    home = Path(authority.profile_id)
    root = get_default_oria_core_root(home=home)
    homes = {profile: home}
    epochs = {profile: authority.epoch}
    source_owner = None
    if historical:
        sibling = connection._sibling_for(source.profile or 'default')
        source_owner = (sibling or connection).authority
        homes[source.profile] = Path(source_owner.profile_id)
        epochs[source.profile] = source_owner.epoch
    runtime = _ProfileHandoffRuntime(SimpleNamespace(_oria_core_home=root, _profile_home=homes.get),
                                     store=store, owner_epochs=epochs)
    turns = getattr(authority, '_handoff_recovery_turns', None)
    if turns is None:
        turns = authority._handoff_recovery_turns = {}

    def recover():
        current = store.get(token)
        if current is None or current['status'] != receipt['status'] or current['target_profile'] != profile:
            return None
        runtime._validate_receipt_package(current)
        target = runtime._target_for_receipt(current)
        if target is None:
            return None
        if historical:
            runtime._verify_published_attachments(current, home / 'handoffs' / token, target.durable_identity)
            if not runtime._repair_receipt_metadata(store, current, target):
                return None
            target = runtime._target_for_receipt(current)
            runtime._validate_existing_target(current, target, repair_seed=False, require_complete_seed=True)
            return current
        runtime._validate_existing_target(current, target, verify_attachments=False, repair_seed=False)
        with authority.db._read_ctx() as conn:
            _epoch(conn, authority.epoch)
        runtime._move_attachments(store, current, home, target.durable_identity)
        try:
            authority.db.complete_profile_handoff_seed(
                target.durable_identity.stored_session_id, handoff_id=token,
                messages=runtime._context_seed(current['package_json']), epoch=authority.epoch,
                title=current['package_json'].get('objective') or current['title'],
            )
        except RuntimeError as exc:
            raise HandoffConflictError(str(exc)) from exc
        verified = runtime._target_for_receipt(current)
        if verified is None or verified.durable_identity != target.durable_identity:
            raise HandoffConflictError("target identity changed during recovery")
        runtime._validate_existing_target(current, verified, repair_seed=False, require_complete_seed=True)
        return store.commit(token, target.durable_identity)

    async def run():
        async with keyed_turn(turns, token):
            authority._require_admission_open()
            if source_owner is not None:
                source_owner._require_admission_open()
            return await asyncio.to_thread(recover)

    return await asyncio.shield(track_mutation(authority, run()))


async def reconcile_handoffs(connection, ref, params):
    """Recover durable handoffs through their served profile owners."""
    from gateway.session_runtime_workers import tracked_write
    from oria_core_profile_handoff import HandoffStateError, POST_COMMIT_ROLLBACK_ERROR
    from tui_gateway.methods_profile_handoff import _ProfileHandoffRuntime

    _authorize_handoff_catalog(connection, 'session:control')
    if params:
        raise RuntimeStoreError('invalid_params')
    connection.authority._require_admission_open()
    store = await asyncio.to_thread(_handoff_store, connection)
    await tracked_write(connection.authority, lambda: _ProfileHandoffRuntime._expire_previews(store))
    catalog = await asyncio.to_thread(store.catalog_snapshot)
    repaired, recovery_required = [], []
    for receipt in catalog['handoffs']:
        if receipt['status'] == 'committed':
            try:
                completed = await recover_handoff_commit(connection, store, receipt)
            except (RuntimeStoreError, HandoffStateError, OSError):
                recovery_required.append(receipt)
            else:
                if completed is not None:
                    repaired.append(completed)
            continue
        if receipt['status'] not in {'committing', 'recovery_required'}:
            continue
        if receipt.get('error') != POST_COMMIT_ROLLBACK_ERROR:
            if receipt['status'] == 'committing':
                try:
                    completed = await recover_handoff_commit(connection, store, receipt)
                    if completed is None:
                        result = await commit_handoff(connection, ref, {'preview_token': receipt['handoff_id']})
                        completed = result['handoff']
                except (RuntimeStoreError, HandoffStateError, OSError) as exc:
                    import logging
                    logging.getLogger(__name__).warning("Handoff recovery deferred: %s", getattr(exc, 'wire_message', str(exc)))
                    completed = None
                if completed is not None:
                    repaired.append(completed)
                    continue
            recovery_required.append(receipt)
            continue
        token = receipt['handoff_id']
        try:
            await rollback_handoff(connection, ref, {'preview_token': token})
        except RuntimeStoreError:
            current = await asyncio.to_thread(store.get, token)
            if current and current['status'] in {'committing', 'recovery_required'}:
                recovery_required.append(current)
        else:
            current = await asyncio.to_thread(store.get, token)
            if current and current['status'] == 'prepared':
                repaired.append(current)
    return {'repaired': repaired, 'recovery_required': recovery_required}


async def record_handoff_tombstone(connection, _ref, params):
    """Record the deleted identity against the profile that actually owned the row."""
    from gateway.session_runtime_workers import tracked_write
    from oria_core_profile_handoff import HandoffConflictError, HandoffStateError, ProfileSessionIdentity
    from tui_gateway.methods_profile_handoff import _ProfileHandoffRuntime

    _authorize_handoff_catalog(connection, 'session:control')
    if set(params) != {'profile', 'stored_session_id'} or params['profile'] == 'default':
        raise RuntimeStoreError('invalid_params')
    try:
        identity = ProfileSessionIdentity(params['profile'], params['stored_session_id'])
    except ValueError as exc:
        raise RuntimeStoreError('invalid_params') from exc
    existing = await asyncio.to_thread(lambda: _handoff_store(connection).get_tombstone(identity))
    if existing is not None:
        return {'tombstone': existing}
    sibling = connection._sibling_for(identity.profile or 'default')
    authority = (sibling or connection).authority
    authority._require_admission_open()

    def session_exists(target):
        from oria_core_state_runtime import _epoch
        with authority.db._read_ctx() as conn:
            _epoch(conn, authority.epoch)
            return conn.execute(
                'SELECT 1 FROM sessions WHERE id = ?', (target.stored_session_id,)
            ).fetchone() is not None

    def record():
        return {'tombstone': _ProfileHandoffRuntime.record_deleted_session(
            _handoff_store(connection), identity, session_exists,
        )}

    try:
        return await tracked_write(authority, record)
    except (HandoffStateError, HandoffConflictError, LookupError) as exc:
        code = 4092 if isinstance(exc, HandoffConflictError) else 4090 if isinstance(exc, HandoffStateError) else 4007
        error = RuntimeStoreError('handoff_tombstone_refused')
        error.wire_code, error.wire_message = code, str(exc)
        raise error from exc


async def update_handoff_workflow(connection, _ref, params, *, field):
    """Change only the handoff ledger's workflow title or archive flag."""
    from gateway.session_runtime_workers import tracked_write
    from oria_core_profile_handoff import HandoffStateError

    _authorize_handoff_catalog(connection, 'session:control')
    if set(params) != {'workflow_id', field} or not isinstance(params['workflow_id'], str):
        raise RuntimeStoreError('invalid_params')
    if field == 'archived' and not isinstance(params[field], bool):
        raise RuntimeStoreError('invalid_params')
    connection.authority._require_admission_open()

    def write():
        store = _handoff_store(connection)
        update = store.rename_workflow if field == 'title' else store.set_workflow_archived
        return {'workflow': update(params['workflow_id'], params[field])}

    try:
        return await tracked_write(connection.authority, write)
    except (ValueError, HandoffStateError) as exc:
        error = RuntimeStoreError('invalid_params')
        error.wire_code, error.wire_message = 4006, str(exc)
        raise error from exc


def _profile_home(authority):
    """The owning profile's home (a symbolic test-peer id falls back to the scoped home)."""
    home = Path(str(authority.profile_id))
    if home.is_absolute() and home.is_dir():
        return home
    from oria_core_constants import get_oria_core_home
    return get_oria_core_home()


def _multiplexed(authority):
    """Every turn runs under a per-profile secret scope (``owner_scope``'s own predicate)."""
    return bool(getattr(getattr(authority.runner, 'config', None), 'multiplex_profiles', False))


def _live_ref(connection, ref, params, fields, capability):
    if set(params) - fields or not isinstance(ref.session_id, str) or not ref.session_id:
        raise RuntimeStoreError('invalid_params')
    authorize(connection, ref, params, capability)
    return connection.authority.sessions[ref.session_id]


async def save_session(connection, ref, params):
    """``/save``: main's ``session.save`` — the stored transcript as a ``/save json`` snapshot in the
    profile's ``sessions/saved/``. Reads the conversation's CURRENT physical row (a local session's
    reset/compression child), like main's ``_submit_row_target_key``."""
    _live_ref(connection, ref, params, {'session_id', 'profile'}, 'session:read')
    authority = connection.authority
    from gateway.session_ancillary import physical_target
    target = physical_target(authority, ref)

    def write():
        from oria_core_cli.session_export import load_save_snapshot, render_session_for_save
        from oria_core_state import SessionExportTooLargeError
        try:
            data = load_save_snapshot(authority.db, target, 'json')
        except SessionExportTooLargeError as exc:
            raise RuntimeStoreError('export_too_large') from exc
        if not data:
            raise RuntimeStoreError('not_found')
        path = (_profile_home(authority) / 'sessions' / 'saved'
                / f'hermes_conversation_{datetime.now():%Y%m%d_%H%M%S}.json')
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(render_session_for_save(data, 'json'), encoding='utf-8')
        except OSError as exc:
            raise RuntimeStoreError('storage_unavailable') from exc
        return {'file': str(path)}
    return await asyncio.to_thread(write)


async def export_session(connection, ref, params):
    """``session.export``: the ``/save`` transcript rendered for the CLIENT to write (json/md/html,
    optional force-redaction). Nothing is written on the gateway host, so a remote Desktop and a
    local Ink both save to the user's own disk (T10/T11)."""
    _live_ref(connection, ref, params, {'session_id', 'profile', 'format', 'redact'}, 'session:read')
    fmt, redact = params.get('format', 'json'), params.get('redact', False)
    if not isinstance(fmt, str) or not isinstance(redact, bool):
        raise RuntimeStoreError('invalid_params')
    from oria_core_cli.session_export import default_save_filename, normalize_save_format
    try:
        fmt = normalize_save_format(fmt)
    except ValueError:
        raise RuntimeStoreError('invalid_params') from None
    authority = connection.authority
    from gateway.session_ancillary import physical_target
    target = physical_target(authority, ref)

    def render():
        from oria_core_cli.session_export import load_save_snapshot, render_session_for_save
        from oria_core_state import SessionExportTooLargeError
        try:
            data = load_save_snapshot(authority.db, target, fmt)
        except SessionExportTooLargeError as exc:
            raise RuntimeStoreError('export_too_large') from exc
        if not data:
            raise RuntimeStoreError('not_found')
        if redact:
            from oria_core_cli.session_export_md import redact_session_data
            data = redact_session_data(data)
        return render_session_for_save(data, fmt)
    content = await asyncio.to_thread(render)
    return {'format': fmt, 'filename': default_save_filename(target, fmt), 'content': content}


async def list_session_queue(connection, ref, params):
    """Read the exact authorized conversation's durable desktop queue."""
    from gateway.session_contract import SessionRef
    from oria_core_constants import profile_name_for_home
    from tui_gateway.methods_queue import _turn_queue_project_snapshot

    keys = set(params) - {'profile'}
    if keys not in ({'session_id'}, {'stored_session_id'}):
        raise RuntimeStoreError('invalid_params')
    session_id = params[next(iter(keys))]
    if not isinstance(session_id, str) or not session_id or session_id != session_id.strip():
        raise RuntimeStoreError('invalid_params')
    authority = connection.authority
    queued_ref = SessionRef(ref.profile_id, session_id)
    actor = connection.actor
    if 'session:read' not in actor.capabilities:
        raise RuntimeStoreError('permission_denied')
    from gateway.session_authorities import require_serving
    from gateway.session_local_migration import require_history_claim
    from oria_core_state_mutation_binding import authorize_history
    require_serving(authority)
    with authority.db._read_ctx() as conn:
        require_history_claim(authority, conn, actor, session_id)
        cold_history = authorize_history(conn, actor, session_id)
    if not cold_history:
        authority.authorize(actor, queued_ref, 'session:read')

    def read():
        snapshot = authority.db.read_turn_queue_snapshot(session_id)
        return {'queue': _turn_queue_project_snapshot(snapshot, profile_name_for_home(authority.profile_id))}

    return await asyncio.to_thread(authority.unless_deleted, queued_ref, read)


def _queue_window(connection, params):
    if 'oria_queue_window' not in params:
        return None
    window = params['oria_queue_window']
    if not isinstance(window, str) or not window or len(window) > 64:
        raise RuntimeStoreError('invalid_params')
    if not connection.native_owner or not getattr(connection.transport, 'oria_vault', False):
        raise RuntimeStoreError('permission_denied')
    return connection.actor.transport_id, window


async def update_session_queue(connection, ref, params, *, operation):
    """Edit existing durable queue state under the native session's write fence."""
    from gateway.session_runtime_workers import track_mutation
    from oria_core_constants import profile_name_for_home
    from oria_core_state_turn_queue import TurnQueueMutationRejected, TurnQueueRevisionConflict
    from tui_gateway.methods_queue import _turn_queue_project_snapshot, _turn_queue_validate_params

    required = {'session_id', 'expected_revision'}
    if operation in {'edit', 'move', 'remove'}:
        required.add('queue_item_id')
    if operation in {'edit', 'enqueue'}:
        required.add('text')
    if operation == 'enqueue':
        required.add('idempotency_key')
    if operation == 'move':
        required.add('direction')
    optional = {'profile', 'dispatch_when_idle', 'oria_queue_context'} if operation == 'enqueue' else {'profile'}
    if operation in {'enqueue', 'resume'}:
        optional.add('oria_queue_window')
    window = _queue_window(connection, params)
    if error := _turn_queue_validate_params(None, params, required=required, optional=optional):
        refusal = RuntimeStoreError('turn_queue_invalid_request')
        refusal.wire_code, refusal.wire_message = error['error']['code'], error['error']['message']
        raise refusal

    if 'oria_queue_context' in params:
        if params['oria_queue_context'] not in ('workbench', 'engineering'):
            raise RuntimeStoreError('invalid_params')
        if not connection.native_owner or not getattr(connection.transport, 'oria_vault', False):
            raise RuntimeStoreError('permission_denied')
    if operation in {'enqueue', 'resume'} and 'session:submit' not in connection.actor.capabilities:
        raise RuntimeStoreError('permission_denied')
    live = _live_ref(connection, ref, params, required | optional, 'session:control')
    authority = connection.authority
    profile = profile_name_for_home(authority.profile_id)

    def write():
        db, sid = authority.db, ref.session_id
        fence = {'epoch': authority.epoch, 'expected_revision': params['expected_revision']}
        if operation == 'enqueue':
            return db.enqueue_turn_queue_item(sid, text=params['text'], idempotency_key=params['idempotency_key'],
                                              oria_context=params.get('oria_queue_context'), **fence)
        if operation == 'resume':
            return db.set_turn_queue_state(sid, state='active', pause_reason=None, **fence)
        if operation == 'pause':
            return db.set_turn_queue_state(sid, state='paused-by-stop', pause_reason='user-paused', **fence)
        item = params['queue_item_id']
        if operation == 'edit':
            if not (connection.native_owner and getattr(connection.transport, 'oria_vault', False)):
                with db._read_ctx() as conn:
                    if conn.execute("SELECT 1 FROM session_turn_queue_items WHERE session_id=? AND queue_item_id=? "
                                    "AND oria_context IS NOT NULL", (sid, item)).fetchone():
                        raise RuntimeStoreError('permission_denied')
            return db.edit_turn_queue_item(sid, item, text=params['text'], **fence)
        if operation == 'remove':
            return db.remove_turn_queue_item(sid, item, **fence)
        snapshot = db.read_turn_queue_snapshot(sid)
        if snapshot['revision'] != params['expected_revision']:
            raise TurnQueueRevisionConflict(snapshot)
        queue = [entry['queue_item_id'] for entry in snapshot['items'] if entry['status'] == 'queued']
        if item not in queue:
            raise TurnQueueMutationRejected('queue item does not exist', snapshot)
        position = queue.index(item) + (-1 if params['direction'] == 'up' else 1)
        return db.move_turn_queue_item(sid, item, position=position, **fence)

    async def run():
        async with live.mutation_lock:
            authority._require_admission_open()
            raw = await asyncio.to_thread(write)
            if operation == 'resume':
                from gateway.session_queue_hold import release
                release(authority, ref)
            previous = live.queue_windows
            live.queue_windows = {}
            for entry in raw['items']:
                item = entry['queue_item_id']
                if window and (operation == 'resume' or (operation == 'enqueue' and item not in previous
                        and entry['idempotency_key'] == params['idempotency_key'])):
                    live.queue_windows[item] = window
                elif item in previous:
                    live.queue_windows[item] = previous[item]
            result = _turn_queue_project_snapshot(raw, profile)
            live.event_stream.publish(ref.session_id, result, event_type='session.queue.updated')
            return result

    try:
        snapshot = await asyncio.shield(track_mutation(authority, run()))
    except (TurnQueueRevisionConflict, TurnQueueMutationRejected) as exc:
        conflict = isinstance(exc, TurnQueueRevisionConflict)
        refusal = RuntimeStoreError('turn_queue_revision_conflict' if conflict else 'turn_queue_rejected')
        refusal.wire_code, refusal.wire_message = (4409 if conflict else 4402), str(exc)
        refusal.queue_conflict = _turn_queue_project_snapshot(exc.snapshot, profile)
        raise refusal from exc
    if operation in {'enqueue', 'resume'}:
        authority._desktop_queue_actors[ref.session_id] = connection.actor
        if operation == 'resume' or params.get('dispatch_when_idle') is True:
            # The desktop can still show the previous turn as running after owner settlement.
            # Wake after enqueue too so that a message queued in that window is not stranded.
            authority._wake_desktop_queue(ref)
    return {'queue': snapshot}


async def send_session_queue_item(connection, ref, params):
    """Atomically admit one selected item to the native session runner."""
    from oria_core_state_turn_queue import TurnQueueMutationRejected, TurnQueueRevisionConflict
    from tui_gateway.methods_queue import _turn_queue_project_snapshot, _turn_queue_validate_params
    from oria_core_constants import profile_name_for_home

    required = {'session_id', 'queue_item_id', 'expected_revision'}
    window = _queue_window(connection, params)
    if error := _turn_queue_validate_params(None, params, required=required, optional={'profile', 'oria_queue_window'}):
        refusal = RuntimeStoreError('turn_queue_invalid_request')
        refusal.wire_code, refusal.wire_message = error['error']['code'], error['error']['message']
        raise refusal
    if ref.session_id not in connection.subscriptions:
        raise RuntimeStoreError('permission_denied')
    _live_ref(connection, ref, params, required | {'profile', 'oria_queue_window'}, 'session:control')
    authority = connection.authority
    try:
        snapshot = await submit_desktop_queue_item(
            authority, connection.actor, ref, params['queue_item_id'], params['expected_revision'], window=window,
        )
    except (TurnQueueRevisionConflict, TurnQueueMutationRejected) as exc:
        conflict = isinstance(exc, TurnQueueRevisionConflict)
        refusal = RuntimeStoreError('turn_queue_revision_conflict' if conflict else 'turn_queue_rejected')
        refusal.wire_code, refusal.wire_message = (4409 if conflict else 4402), str(exc)
        refusal.queue_conflict = _turn_queue_project_snapshot(exc.snapshot, profile_name_for_home(authority.profile_id))
        raise refusal from exc
    return {'queue': snapshot}


async def submit_desktop_queue_item(authority, actor, ref, item_id, revision, *, active_only=False, window=None):
    from gateway.session_contract import Submission
    from oria_core_constants import profile_name_for_home
    from oria_core_state_turn_queue import NATIVE_QUEUE_REQUEST_PREFIX, TurnQueueMutationRejected
    from tui_gateway.methods_queue import _turn_queue_project_snapshot

    db, sid = authority.db, ref.session_id
    request_id = NATIVE_QUEUE_REQUEST_PREFIX + item_id

    def read_item():
        with db._read_ctx() as conn:
            return conn.execute(
                "SELECT text, status, dispatch_token, oria_context FROM session_turn_queue_items "
                "WHERE session_id = ? AND queue_item_id = ?",
                (sid, item_id),
            ).fetchone()

    row = await asyncio.to_thread(read_item)
    if row is None or (row['status'] != 'queued' and (active_only or row['dispatch_token'] != request_id)):
        raise TurnQueueMutationRejected('queue item is not claimable',
                                        await asyncio.to_thread(db.read_turn_queue_snapshot, sid))
    text = row['text']
    if row['oria_context'] is not None:
        from gateway.session_queue_context import desktop_peer
        desktop_peer(authority, ref, actor)
        authority._desktop_queue_actors[sid] = actor

    def reserve(conn):
        db.reserve_native_turn_queue_item(conn, sid, queue_item_id=item_id, text=text, request_id=request_id,
                                          expected_revision=revision, active_only=active_only)

    await authority.submit(actor, Submission(request_id, ref, {'text': text}, 'queue'), _authorize_write=reserve)
    if window and (live := authority.sessions.get(sid)) is not None:
        live.queue_windows[item_id] = window
    snapshot = _turn_queue_project_snapshot(await asyncio.to_thread(db.read_turn_queue_snapshot, sid),
                                            profile_name_for_home(authority.profile_id))
    live = authority.sessions.get(sid)
    if live is not None:
        live.event_stream.publish(sid, snapshot, event_type='session.queue.updated')
    return snapshot


async def activate_session(connection, ref, params):
    from tui_gateway.contracts.sessions import SessionActivateResult

    if set(params) - {'session_id', 'profile', 'cols', 'omit_messages'} or not isinstance(ref.session_id, str) or not ref.session_id:
        raise RuntimeStoreError('invalid_params')
    snapshot = await connection.resume(ref, {'omit_messages': params.get('omit_messages') is True})
    return {key: value for key, value in snapshot.items() if key in SessionActivateResult.model_fields}


async def close_session(connection, ref, params):
    """Close this desktop connection's viewer through the session owner."""
    if set(params) - {'session_id', 'profile'} or not isinstance(ref.session_id, str) or not ref.session_id:
        raise RuntimeStoreError('invalid_params')
    subscription = connection.subscriptions.get(ref.session_id)
    if subscription is None:
        return {'closed': False}
    authorize(connection, ref, params, 'session:read')

    try:
        queue = await asyncio.to_thread(connection.authority.db.read_turn_queue_snapshot, ref.session_id)
    except ValueError:
        parked = False  # A fresh live session may not have durable state yet.
    else:
        parked = queue['state'] == 'active' and any(
            item['status'] in {'queued', 'dispatching'} for item in queue['items'])
    receipt = await connection.detach(ref, {
        'session_id': ref.session_id, 'subscription_id': subscription,
        **({} if parked else {'end_reason': 'tui_close'}),
    })
    if parked and receipt['detached']:
        return {'closed': False, 'parked': True}
    return {'closed': receipt['detached']}


async def session_history(connection, ref, params):
    """Main's ``session.history``: the display transcript of the conversation's current physical row (compression tip or local receipt entry), ancestors included, each row with its durable ``row_id``; Desktop's edit resolves its turn by it."""
    _live_ref(connection, ref, params, {'session_id', 'profile', 'page_limit', 'before_row_id'}, 'session:read')
    authority = connection.authority
    from gateway.session_local_recovery import transcript_target
    from tui_gateway.server import durable_history_response

    # On the loop, as resume resolves it: a local restore publishes the live entry.
    target = transcript_target(authority, ref)

    def read():
        response = durable_history_response(
            None, params, db=authority.db, row_session=target, profile_home=authority.profile_id,
        )
        if "error" in response:
            error = response["error"]
            refusal = RuntimeStoreError('invalid_params', detail=error["message"])
            refusal.wire_code, refusal.wire_message = error["code"], error["message"]
            raise refusal
        return response["result"]

    return await asyncio.to_thread(authority.unless_deleted, ref, read)


async def session_branch(connection, ref, params):
    """Desktop branch response backed by the owner's fenced branch mutation."""
    from gateway.session_contract import SessionRef
    from gateway.session_controls import display_projection
    from gateway.session_local import local_session_info
    from gateway.session_local_recovery import transcript_target
    from gateway.session_workspace_projection import public_workspace_fields

    _live_ref(connection, ref, params,
              {'session_id', 'profile', 'anchor_row_id', 'count', 'name', 'idempotency_key'}, 'session:control')
    authority = connection.authority
    handle = await authority.resolve(connection.actor, ref)
    anchor, count = params.get('anchor_row_id'), params.get('count')
    name, key = params.get('name'), params.get('idempotency_key')
    if (anchor is not None and (type(anchor) is not int or anchor <= 0 or count is not None)
            or count is not None and (type(count) is not int or count <= 0)
            or name is not None and not isinstance(name, str)
            or key is not None and (not isinstance(key, str) or not key.strip() or len(key) > 120)):
        raise RuntimeStoreError('invalid_params')

    target = transcript_target(authority, ref)

    def read_history(session_id):
        rows = authority.db.get_messages_as_conversation(
            session_id, include_ancestors=True, include_row_ids=True,
        )
        return display_projection(rows, authority.profile_id)

    visible = [row for row in await asyncio.to_thread(read_history, target)
               if row.get('role') in {'user', 'assistant'} and str(row.get('text') or '').strip()]
    if anchor is not None and not any(row.get('row_id') == anchor for row in visible):
        refusal = RuntimeStoreError('invalid_params')
        refusal.wire_code, refusal.wire_message = 4008, 'branch anchor is no longer in the session history'
        raise refusal
    if not visible:
        raise RuntimeStoreError('invalid_params', detail='nothing to branch')
    if count is not None:
        anchor = visible[min(count, len(visible)) - 1]['row_id']
    payload = {}
    if name:
        payload['title'] = name
    if anchor is not None:
        payload['through_message_id'] = anchor
    request_id = f'desktop-branch:{key or uuid.uuid4().hex}'
    revision, generation = handle.revision, handle.execution_generation
    if key:
        from oria_core_state_runtime import mutation_receipt_key

        def previous_fence():
            receipt_key, _ = mutation_receipt_key(
                connection.actor.subject, ref.session_id, request_id, operation='branch',
                payload=payload, expected_revision=revision, expected_generation=generation,
            )
            with authority.db._read_ctx() as conn:
                saved = conn.execute('SELECT value FROM state_meta WHERE key=?', (receipt_key,)).fetchone()
            if saved is None:
                return revision, generation
            previous = json.loads(saved[0])['result']
            if previous.get('operation') != 'branch':
                raise RuntimeStoreError('admission_conflict')
            # A branch advances only the source revision by one. Replay the exact
            # original fence; mutate still compares the payload to its receipt digest.
            return previous['revision'] - 1, previous['execution_generation']

        revision, generation = await asyncio.to_thread(previous_fence)
    mutation = await connection.mutate(ref, {
        'session_id': ref.session_id, 'request_id': request_id,
        'expected_revision': revision, 'expected_generation': generation,
        'operation': 'branch', 'payload': payload,
    })
    child = mutation['branched_session_id']
    row = await asyncio.to_thread(authority.db.get_session, child)
    if row is None:
        raise RuntimeStoreError('not_found')
    messages = await asyncio.to_thread(read_history, child)
    return {
        'session_id': child, 'stored_session_id': child, 'parent': target, 'title': row['title'],
        'message_count': len(messages), 'messages': messages,
        'info': local_session_info(authority, SessionRef(ref.profile_id, child)),
        **{field: value for field, value in public_workspace_fields(row).items()
           if field in {'workspace_kind', 'project_id', 'cwd'}},
    }


async def delete_session(connection, ref, params):
    """Adapt Desktop's stored-session delete to the owning Gateway transaction."""
    sid = ref.session_id
    if set(params) - {'session_id', 'profile'} or not isinstance(sid, str) or not sid.strip():
        raise RuntimeStoreError('invalid_params')
    if not connection.native_owner or 'session:control' not in connection.actor.capabilities:
        raise RuntimeStoreError('permission_denied')
    authority = connection.authority
    try:
        handle = await asyncio.to_thread(authority._handle, ref)
        result = await connection.mutate(ref, {
            'session_id': sid, 'request_id': f'desktop-delete:{uuid.uuid4().hex}',
            'expected_revision': handle.revision, 'expected_generation': handle.execution_generation,
            'operation': 'delete', 'payload': {},
        }, require_unviewed=True)
    except RuntimeStoreError as exc:
        if exc.reason == 'not_found':
            exc.wire_code, exc.wire_message = 4007, 'session not found'
        elif exc.reason in {'session_busy', 'unknown_execution'}:
            exc.wire_code, exc.wire_message = 4023, 'cannot delete an active session in the logical conversation'
        raise
    sessions_dir = _profile_home(authority) / 'sessions'
    for deleted in result['deleted_ids']:
        # Imported history can contain IDs that are not safe filename components.
        if not any(ch in deleted for ch in ('/', '\\', ':', '\0')):
            await asyncio.to_thread(authority.db._remove_session_files, sessions_dir, deleted)
    return {'deleted': sid}


async def compress_session(connection, ref, params):
    """Run the manual compression command on the owner and project its active transcript."""
    from agent.model_metadata import estimate_request_tokens_rough
    from gateway.session_controls import display_projection
    from gateway.session_local import local_session_info
    from gateway.session_local_recovery import local_history

    _live_ref(connection, ref, params, {'session_id', 'profile', 'focus_topic'}, 'session:control')
    focus = params.get('focus_topic')
    if focus is not None and not isinstance(focus, str):
        raise RuntimeStoreError('invalid_params')
    authority = connection.authority
    handle = await authority.resolve(connection.actor, ref)

    def active_rows():
        return [row for row in local_history(authority, ref) if not row.get('archived')]

    before = await asyncio.to_thread(active_rows)
    try:
        result = await connection.mutate(ref, {
            'session_id': ref.session_id, 'request_id': f'desktop-compress:{uuid.uuid4().hex}',
            'expected_revision': handle.revision, 'expected_generation': handle.execution_generation,
            'operation': 'compress', 'payload': {'focus': (focus or '').strip()},
        })
    except RuntimeStoreError as exc:
        if exc.reason in {'session_busy', 'unknown_execution'}:
            exc.wire_code, exc.wire_message = 4009, 'session busy'
        raise
    if result.get('status') == 'preview':
        return {key: value for key, value in result.items() if key not in {'session_id', 'operation'}}
    after = await asyncio.to_thread(active_rows)
    summary = result.get('summary') or {}
    return {'status': 'aborted' if summary.get('aborted') else 'compressed',
            'removed': max(0, len(before) - len(after)), 'before_messages': len(before),
            'after_messages': len(after), 'before_tokens': estimate_request_tokens_rough(before) if before else 0,
            'after_tokens': estimate_request_tokens_rough(after) if after else 0, 'summary': summary,
            'info': local_session_info(authority, ref), 'messages': display_projection(after, authority.profile_id)}


async def session_activity_tree(connection, ref, params):
    """Report work that would make removal of the desktop worktree unsafe."""
    from gateway.session_contract import SessionRef
    from oria_core_state_mutation_guards import (
        MUTATION_GUARD_REFUSALS, delete_targets, require_desktop_queue_idle, require_idle,
    )
    from tools.async_delegation import has_live_for_session
    from tools.delegate_tool import list_active_subagents

    sid = params.get('stored_session_id')
    if set(params) - {'stored_session_id', 'profile'} or not isinstance(sid, str) or not sid.strip():
        raise RuntimeStoreError('invalid_params')
    if not connection.native_owner:
        raise RuntimeStoreError('permission_denied')
    authority = connection.authority
    target = SessionRef(ref.profile_id, sid)
    authorize(connection, target, params, 'session:read')

    def inspect():
        with authority.db._read_ctx() as conn:
            conn.execute("SAVEPOINT newcc_activity_tree")
            try:
                if not conn.execute('SELECT 1 FROM sessions WHERE id=?', (sid,)).fetchone():
                    raise RuntimeStoreError('not_found')
                targets = delete_targets(conn, sid)
                active = set()
                for candidate in targets:
                    try:
                        require_idle(authority.db, conn, [candidate], reap_stale=False)
                        require_desktop_queue_idle(conn, [candidate])
                    except MUTATION_GUARD_REFUSALS:
                        active.add(candidate)
                    except RuntimeStoreError as exc:
                        if exc.reason not in {'session_busy', 'unknown_execution'}:
                            raise
                        active.add(candidate)
            finally:
                conn.execute("RELEASE newcc_activity_tree")
        return targets, active

    targets, active = await asyncio.to_thread(inspect)
    children = set(targets) - {sid}
    live = {key: record for key in targets if (record := authority.sessions.get(key)) is not None}
    active.update(key for key, record in live.items() if record.settling)
    reasons = set()
    if sid in active:
        reasons.add('root-inflight')
    if active & children:
        reasons.add('live-descendant')
    subagents = list_active_subagents()
    for entry in subagents:
        if entry.get('parent_id') in targets or entry.get('subagent_id') in targets:
            reasons.add('active-subagent')
            if child := entry.get('subagent_id'):
                children.add(child)
    if any(has_live_for_session(session_key=record.route) for record in live.values()):
        reasons.add('active-subagent')
    return {'active': bool(reasons), 'reasons': sorted(reasons),
            'live_session_ids': sorted(live), 'child_session_ids': sorted(children)}


async def update_session_metadata(connection, ref, params):
    """Use one sidebar mutation for a combined title and pin update."""
    patch = {key: params[key] for key in ('title', 'pinned') if key in params}
    if (set(params) - {'session_id', 'profile', 'title', 'pinned'} or not patch
            or not isinstance(ref.session_id, str) or not ref.session_id.strip()
            or 'title' in patch and (not isinstance(patch['title'], str) or not patch['title'].strip())
            or 'pinned' in patch and type(patch['pinned']) is not bool):
        raise RuntimeStoreError('invalid_params')
    if not connection.native_owner or 'session:control' not in connection.actor.capabilities:
        raise RuntimeStoreError('permission_denied')
    authority = connection.authority
    if 'title' in patch:
        patch['title'] = authority.db.sanitize_title(patch['title'])
        if not patch['title']:
            raise RuntimeStoreError('invalid_params', field='title')
    handle = await asyncio.to_thread(authority._handle, ref)
    await connection.mutate(ref, {
        'session_id': ref.session_id, 'request_id': f'desktop-metadata:{uuid.uuid4().hex}',
        'expected_revision': handle.revision, 'operation': 'sidebar', 'payload': patch,
    })
    row = await asyncio.to_thread(authority.db.get_session, ref.session_id)
    if row is None:
        raise RuntimeStoreError('not_found')
    return {'session': {'id': row['id'], 'title': row['title'] or '', 'pinned': bool(row['pinned'])}}


def _install_bot_permission_lease(live, lease, submission_id):
    """An idle lease is dormant until the gateway claims the intended submission."""
    import asyncio
    import time
    from tools.approval import clear_session_bot_permission_lease, set_session_bot_permission_lease

    events = live.event_stream
    route = live.route
    active_admission = None
    timer = None

    def clear():
        with events.lock:
            if getattr(live, 'clear_bot_permission_lease', None) is not clear:
                return
            live.clear_bot_permission_lease = None
            live.activate_bot_permission_lease = None
            events.observers.discard(on_event)
            if timer is not None:
                timer.cancel()
            clear_session_bot_permission_lease(route, lease)

    def on_event(frame):
        params = frame['params']
        if params['type'] == 'message.complete' and params.get('admission_id') == active_admission:
            clear()

    def activate(admission_id, request_id, *, already_running=False):
        nonlocal active_admission
        if active_admission is not None and active_admission != admission_id:
            clear()
        elif submission_id == request_id or (already_running and lease['mode'] == 'ttl'):
            active_admission = admission_id
            set_session_bot_permission_lease(route, lease)
            events.observers.add(on_event)

    with events.lock:
        if lease['mode'] == 'ttl':
            delay = (lease['expires_at'] - time.time() * 1000) / 1000
            if delay <= 0:
                return
            timer = asyncio.get_running_loop().call_later(delay, clear)
        live.clear_bot_permission_lease = clear
        live.activate_bot_permission_lease = activate
        claim = events.execution.get('admission_id')
        if claim and claim not in live.settling:
            activate(claim, getattr(live, 'bot_permission_submission_id', None), already_running=True)


def _validate_bot_permission_lease(lease, execution_policy):
    import time

    if not isinstance(lease, dict) or execution_policy not in ('strict', 'balanced', 'trusted'):
        raise RuntimeStoreError('invalid_params', field='bot_permission_lease')
    mode = lease.get('mode')
    if mode == 'until-task-end' and set(lease) == {'mode'}:
        return
    expires_at = lease.get('expires_at')
    if (mode == 'ttl' and set(lease) == {'mode', 'expires_at'}
            and type(expires_at) is int and 0 < expires_at <= time.time() * 1000 + 4 * 60 * 60 * 1000):
        return
    raise RuntimeStoreError('invalid_params', field='bot_permission_lease')


async def session_permission_mode(connection, ref, params, *, write):
    from gateway.session_busy_controls import yolo_config
    from tools.approval import (
        get_session_approval_mode, is_session_yolo_enabled, set_session_approval_mode,
        get_session_execution_policy, set_session_execution_policy,
    )
    from tui_gateway.methods_newcc_sessions import _SESSION_MODES

    if not connection.native_owner:
        raise RuntimeStoreError('permission_denied')
    allowed = {'session_id', 'profile'} | ({'mode_id', 'execution_policy', 'bot_permission_lease', 'bot_submission_id'} if write else set())
    live = _live_ref(connection, ref, params, allowed, 'session:control' if write else 'session:read')
    mode = params.get('mode_id')
    if write and (not isinstance(mode, str) or mode not in _SESSION_MODES):
        raise RuntimeStoreError('invalid_params', field='mode_id')
    policies = {'default': 'strict', 'accept_edits': 'balanced', 'dont_ask': 'trusted'}
    execution_policy = (params.get('execution_policy') if params.get('execution_policy') is not None else policies.get(mode)) if write else None
    if write and (execution_policy not in ('strict', 'balanced', 'trusted', 'full-auto')
                  or ('dont_ask' if execution_policy in ('trusted', 'full-auto') else
                      'default' if execution_policy == 'strict' else 'accept_edits') != mode):
        raise RuntimeStoreError('invalid_params', field='execution_policy')
    lease = params.get('bot_permission_lease')
    submission_id = params.get('bot_submission_id')
    if 'bot_permission_lease' in params:
        _validate_bot_permission_lease(lease, execution_policy)
        if not isinstance(submission_id, str) or not 0 < len(submission_id) <= 256:
            raise RuntimeStoreError('invalid_params', field='bot_submission_id')
        from gateway.session_managed_worker import managed_policy
        if managed_policy(connection.authority, ref) is not None:
            raise RuntimeStoreError('unsupported_managed_policy')
    if live.source is None:
        raise RuntimeStoreError('session_read_only')
    async with live.mutation_lock:
        if write:
            connection.authority._require_admission_open()
            route = live.route
            clear_lease = getattr(live, 'clear_bot_permission_lease', None)
            if clear_lease is not None:
                clear_lease()
            # Persist both edges through /yolo's shared contract, so a revoked bypass
            # cannot return when a fresh owner restores the route's stored value.
            await yolo_config(connection, ref, {**params, 'value': '1' if mode == 'dont_ask' else '0'}, True)
            set_session_execution_policy(live.route, execution_policy)
            # Full access uses the route's shared YOLO switch. An independent 'off'
            # override would survive a later /yolo off and still bypass approvals.
            set_session_approval_mode(live.route, 'smart' if mode == 'accept_edits' else 'manual')
            if lease is not None and live.route == route:
                _install_bot_permission_lease(live, lease, submission_id)
        else:
            await yolo_config(connection, ref, params, False)
            override = get_session_approval_mode(live.route)
            mode = ('dont_ask' if is_session_yolo_enabled(live.route)
                    else 'accept_edits' if override == 'smart' else 'default')
    execution_policy = get_session_execution_policy(live.route)
    if execution_policy == 'full-auto':
        mode = 'dont_ask'
    return {'current_mode_id': mode, **({'execution_policy': execution_policy} if execution_policy else {}), 'available_modes': [
        {key: entry[key] for key in ('id', 'name', 'description')}
        for entry in _SESSION_MODES.values()
    ]}


async def _desktop_approval_snapshot(connection, ref, params):
    if not connection.native_owner:
        raise RuntimeStoreError('permission_denied')
    live = _live_ref(connection, ref, params, {'session_id', 'profile'}, 'session:approve')
    if connection.actor not in live.subscribers.values():
        raise RuntimeStoreError('permission_denied')
    handle = await asyncio.to_thread(connection.authority._handle, ref)
    return live.controls.desktop_approvals(ref.session_id, handle.execution_generation)


async def list_desktop_approvals(connection, ref, params):
    records = await _desktop_approval_snapshot(connection, ref, params)
    return {'approvals': [{key: value for key, value in item.items()
                           if key not in {'prompt_id', 'execution_generation'}} for item in records]}


async def respond_desktop_approval(connection, ref, params):
    approval_id, choice = params['approval_id'], params['choice']
    if not isinstance(approval_id, str) or not approval_id or choice not in ('once', 'session', 'always', 'deny'):
        raise RuntimeStoreError('invalid_params')
    records = await _desktop_approval_snapshot(connection, ref, {
        key: value for key, value in params.items() if key in {'session_id', 'profile'}
    })
    prompt = next((item for item in records if item['approval_id'] == approval_id), None)
    resolved = 0
    if prompt is not None:
        result = await connection.authority.respond(connection.actor, ref, prompt['execution_generation'],
                                                    prompt['prompt_id'], {'choice': choice})
        resolved = int(result['status'] == 'resolved')
    return {'resolved': resolved, 'approval_id': approval_id, 'choice': choice}


async def archive_session(connection, ref, params):
    """Archive a desktop lineage with the owner's revision fence."""
    from gateway.session_contract import SessionRef

    if set(params) - {'session_id', 'session_key', 'profile', 'archived'}:
        raise RuntimeStoreError('invalid_params')
    sid = params.get('session_id') or params.get('session_key')
    archived = params.get('archived', True)
    if not isinstance(sid, str) or not sid.strip() or type(archived) is not bool:
        raise RuntimeStoreError('invalid_params')
    if not connection.native_owner or 'session:control' not in connection.actor.capabilities:
        raise RuntimeStoreError('permission_denied')
    target = SessionRef(ref.profile_id, sid)
    handle = await asyncio.to_thread(connection.authority._handle, target)
    result = await connection.mutate(target, {
        'session_id': sid, 'request_id': f'desktop-archive:{uuid.uuid4().hex}',
        'expected_revision': handle.revision, 'operation': 'archive', 'payload': {'archived': archived},
    })
    return {'archived': result['archived'], 'session_key': sid}


async def move_workspace(connection, ref, params):
    """Move a stored desktop conversation through its frozen owner policy."""
    from gateway.session_local_adoption import adopt_before_restore
    from gateway.session_local_migration import resolve_local_target
    from oria_core_state_mutations import validate_action

    sid = params.get('session_key')
    fields = {'cwd', 'workspace_kind', 'project_id', 'project_is_auto'}
    if set(params) - fields - {'profile', 'session_key'} or not isinstance(sid, str) or not sid.strip():
        raise RuntimeStoreError('invalid_params')
    if not connection.native_owner or 'session:control' not in connection.actor.capabilities:
        raise RuntimeStoreError('permission_denied')
    payload = {key: value for key, value in params.items() if key in fields}
    validate_action('workspace', payload)
    authority = connection.authority
    await adopt_before_restore(authority, sid)
    target = resolve_local_target(authority, connection.actor, sid)
    handle = await authority.resolve(connection.actor, target)
    result = await connection.mutate(target, {
        'session_id': target.session_id, 'request_id': f'desktop-workspace:{uuid.uuid4().hex}',
        'expected_revision': handle.revision, 'expected_generation': handle.execution_generation,
        'operation': 'workspace', 'payload': payload,
    })
    return {key: value for key, value in result.items() if key in
            {'cwd', 'branch', 'git_repo_root', 'workspace_kind', 'project_id', 'projectless_output_directory'}}


def _authorize_archive_source(connection, ref, params):
    from gateway.session_local_migration import require_history_claim
    from oria_core_state_mutation_binding import authorize_history

    if not connection.native_owner or 'session:read' not in connection.actor.capabilities:
        raise RuntimeStoreError('permission_denied')
    authority = connection.authority
    profile = params.get('profile')
    if profile is not None and not isinstance(profile, str):
        raise RuntimeStoreError('invalid_params')
    with authority.db._read_ctx() as conn:
        require_history_claim(authority, conn, connection.actor, ref.session_id)
        cold = authorize_history(conn, connection.actor, ref.session_id)
    if not cold:
        authorize(connection, ref, params, 'session:read')


def _archive_refusal(code, reason, message):
    refusal = RuntimeStoreError(reason)
    refusal.wire_code, refusal.wire_message = code, message
    return refusal


async def _archive_target(connection, ref, params, token=None):
    from gateway.session_contract import SessionRef

    authority = connection.authority
    if token is None:
        _authorize_archive_source(connection, ref, params)
    read = authority.db.get_semantic_archive_preview if token else authority.db.get_semantic_archive
    record = await asyncio.to_thread(read, token or ref.session_id)
    if record is None:
        message = 'preview expired or not found' if token else 'semantic archive not found'
        raise _archive_refusal(4007, 'not_found', message)
    root = record['logical_session_id']
    if token or root != ref.session_id:
        _authorize_archive_source(connection, SessionRef(ref.profile_id, root), params)
    return record


async def create_semantic_archive(connection, ref, params):
    from agent.semantic_archive import generate_semantic_archive
    from gateway.session_contract import SessionRef
    from gateway.session_llm_oneshot import DeferredReply
    from gateway.session_runtime_workers import tracked_write
    from oria_core_cli.config_effective import load_user_config_effective
    from tui_gateway.newcc_archive import _public_semantic_archive, _semantic_archive_memory_status

    operation_id = params.get('operation_id', uuid.uuid4().hex)
    if (set(params) - {'session_id', 'profile', 'operation_id'}
            or not isinstance(ref.session_id, str) or not ref.session_id
            or not isinstance(operation_id, str) or not operation_id.strip() or len(operation_id) > 128):
        raise RuntimeStoreError('invalid_params')
    if not connection.native_owner or not {'session:read', 'session:control'} <= connection.actor.capabilities:
        raise RuntimeStoreError('permission_denied')
    authority = connection.authority
    authority._require_admission_open()
    _authorize_archive_source(connection, ref, params)
    db = authority.db
    try:
        snapshot = await asyncio.to_thread(db.snapshot_archivable_semantic_source, ref.session_id, epoch=authority.epoch)
    except ValueError as exc:
        raise _archive_refusal(4007, 'not_found', str(exc)) from exc
    root = snapshot['logical_session_id']
    if root != ref.session_id:
        _authorize_archive_source(connection, SessionRef(ref.profile_id, root), params)
    loop = asyncio.get_running_loop()

    def progress(status, **extra):
        frame = {'jsonrpc': '2.0', 'method': 'event', 'params': {
            'type': 'semantic_archive.progress', 'session_id': root,
            'payload': {'operation_id': operation_id, 'status': status, **extra},
        }}
        loop.call_soon_threadsafe(connection.transport.write, frame)

    async def save_preview(generated, state, error, attempted_at):
        authority._require_admission_open()
        return await tracked_write(authority, partial(
            db.save_semantic_archive_preview,
            snapshot=snapshot, content=generated['content'], searchable_text=generated['searchable_text'],
            generator_provider=generated.get('generator_provider'), generator_model=generated.get('generator_model'),
            memory_sync_state=state, memory_sync_error=error, memory_sync_attempted_at=attempted_at,
            epoch=authority.epoch, guard=authority._admission_gate(),
        ))

    def generate():
        authority._require_admission_open()
        progress('started')
        progress('generating')
        try:
            generated = generate_semantic_archive(snapshot)
        except ValueError as exc:
            progress('failed', error_kind='validation_failed')
            raise _archive_refusal(4221, 'validation_failed', str(exc)) from exc
        except Exception as exc:
            progress('failed', error_kind='generation_failed')
            raise _archive_refusal(5037, 'generation_failed', str(exc)) from exc
        progress('validating')
        try:
            authority._require_admission_open()
            config = load_user_config_effective(_profile_home(authority) / 'config.yaml')
            state, error, attempted_at = _semantic_archive_memory_status(config=config)
            preview = asyncio.run_coroutine_threadsafe(
                save_preview(generated, state, error, attempted_at), loop,
            ).result()
        except ValueError as exc:
            progress('failed', error_kind='source_changed')
            raise _archive_refusal(4092, 'source_changed', str(exc)) from exc
        except RuntimeStoreError as exc:
            progress('failed', error_kind=exc.reason)
            raise
        progress('completed')
        return {
            'state': 'preview', 'operation_id': operation_id, 'preview': _public_semantic_archive(preview),
            'warnings': [{'kind': 'memory_sync_warning', 'message': error}] if error else [],
            'diagnostics': generated.get('diagnostics') or {},
        }

    return DeferredReply(generate, preserve_store_errors=True)


async def update_semantic_archive(connection, ref, params, *, operation):
    from gateway.session_runtime_workers import tracked_write
    from tui_gateway.newcc_archive import _public_semantic_archive, _semantic_archive_state

    allowed = {'profile'} | {
        'commit': {'preview_token'},
        'cancel': {'session_id', 'preview_token'},
        'retain': {'session_id', 'retain'},
    }[operation]
    token = params.get('preview_token')
    if (set(params) - allowed or not isinstance(ref.session_id, str)
            or not (ref.session_id or token)
            or token is not None and (not isinstance(token, str) or not token.strip())
            or operation == 'retain' and type(params.get('retain')) is not bool):
        raise RuntimeStoreError('invalid_params')
    if not connection.native_owner or not {'session:read', 'session:control'} <= connection.actor.capabilities:
        raise RuntimeStoreError('permission_denied')
    authority = connection.authority
    authority._require_admission_open()
    record = await _archive_target(connection, ref, params, token)
    root = record['logical_session_id']
    db = authority.db
    if operation == 'commit':
        write = partial(db.commit_semantic_archive_preview, token, epoch=authority.epoch,
                        expected_logical_session_id=root)
    elif operation == 'retain':
        write = partial(db.set_semantic_archive_retain_source, root, params['retain'], epoch=authority.epoch)
    elif token:
        write = partial(db.cancel_semantic_archive_preview, token, epoch=authority.epoch,
                        expected_logical_session_id=root)
    else:
        write = partial(db.cancel_semantic_archive, root, epoch=authority.epoch)
    try:
        result = await tracked_write(authority, write)
    except ValueError as exc:
        if operation == 'commit':
            code = 4092 if 'source changed' in str(exc) else 4007
        else:
            code = 4093
        raise _archive_refusal(code, 'archive_mutation_refused', str(exc)) from exc
    if not result:
        raise _archive_refusal(4007, 'not_found', 'semantic archive or preview not found')
    if operation == 'cancel':
        return {'cancelled': True, 'logical_session_id': root}
    return {'state': _semantic_archive_state(result), 'archive': _public_semantic_archive(result)}


async def purge_semantic_archives(connection, ref, params, *, due):
    import math
    import time

    from gateway.session_contract import SessionRef
    from gateway.session_runtime_workers import tracked_write
    from oria_core_cli.config_effective import load_user_config_effective
    from oria_core_constants import profile_name_for_home
    from tui_gateway.newcc_archive import _retry_semantic_archive_memory_boundary

    allowed = {'profile', 'now'} | ({'batch_size'} if due else {'session_id', 'confirmed'})
    now = params.get('now', time.time())
    batch = params.get('batch_size', 20)
    if (set(params) - allowed or type(now) not in (int, float) or not math.isfinite(now)
            or type(batch) is not int
            or not due and (not isinstance(ref.session_id, str) or not ref.session_id
                            or params.get('confirmed') is not True)):
        raise RuntimeStoreError('invalid_params')
    if not connection.native_owner or not {'session:read', 'session:control'} <= connection.actor.capabilities:
        raise RuntimeStoreError('permission_denied')
    authority = connection.authority
    authority._require_admission_open()
    home = _profile_home(authority)
    db = authority.db

    def purge(record):
        root = record['logical_session_id']
        warnings = []
        with db._semantic_archive_lifecycle_lock:
            current = db.get_semantic_archive(root)
            if (current and current['archive_id'] == record['archive_id']
                    and not current['retain_source'] and not current['stale_at']
                    and current['source_purged_at'] is None and not current['source_cleanup_error']
                    and (not due or current['purge_after'] is not None and current['purge_after'] <= now)):
                try:
                    with db._read_ctx() as conn:
                        db._require_archivable_source(conn, current['source_session_ids'], authority.epoch)
                except RuntimeStoreError as exc:
                    if exc.reason not in {'session_busy', 'unknown_execution', 'not_archived'}:
                        raise
                    current = None
            else:
                current = None
            if current is not None:
                _, warnings = _retry_semantic_archive_memory_boundary(
                    db, current, config=load_user_config_effective(home / 'config.yaml'),
                    home=home, profile_name=profile_name_for_home(home), epoch=authority.epoch,
                )
            result = db.purge_semantic_archive_source(
                root, now=now, bypass_due=not due, sessions_dir=home / 'sessions',
                epoch=authority.epoch, expected_archive_id=record['archive_id'],
            )
        return result, warnings

    if not due:
        record = await _archive_target(connection, ref, params)
        result, warnings = await tracked_write(authority, partial(purge, record))
        if result['status'] == 'blocked':
            reason = result['blocked_reason']
            raise _archive_refusal(4094, reason, f'source purge blocked: {reason}')
        return {'result': result, 'warnings': warnings}

    ids = await asyncio.to_thread(db.semantic_archive_due_ids, now, max(1, min(batch, 100)))
    results, warnings = [], []
    for sid in ids:
        try:
            record = await _archive_target(connection, SessionRef(ref.profile_id, sid), params)
        except RuntimeStoreError as exc:
            if exc.reason not in {'not_found', 'permission_denied'}:
                raise
            continue
        result, item_warnings = await tracked_write(authority, partial(purge, record))
        results.append(result)
        warnings.extend(item_warnings)
    return {'result': {
        'processed': len(results), 'purged': sum(bool(r['purged']) for r in results),
        'cleanup_pending': sum(r['status'] == 'cleanup_pending' for r in results),
        'blocked': sum(r['status'] == 'blocked' for r in results), 'results': results,
    }, 'warnings': warnings}


async def export_semantic_archive(connection, ref, params):
    if (set(params) - {'profile', 'session_id'}
            or not isinstance(ref.session_id, str) or not ref.session_id):
        raise RuntimeStoreError('invalid_params')
    record = await _archive_target(connection, ref, params)
    db = connection.authority.db
    root = record['logical_session_id']

    def export():
        with db._semantic_archive_lifecycle_lock:
            current = db.get_semantic_archive(root)
            if current is None or current['archive_id'] != record['archive_id']:
                raise ValueError('semantic archive changed; open the current archive first')
            return db.export_semantic_archive_source(root)

    try:
        exported = await asyncio.to_thread(export)
    except ValueError as exc:
        raise _archive_refusal(4095, 'source_export_unavailable', str(exc)) from exc
    return {'export': exported}


async def search_semantic_archives(connection, ref, params):
    from gateway.session_contract import SessionRef

    query, limit = params.get('query'), params.get('limit', 200)
    ids = params.get('session_ids')
    if (set(params) - {'profile', 'query', 'limit', 'session_ids'}
            or not isinstance(query, str) or not query.strip() or type(limit) is not int or not 1 <= limit <= 500
            or ids is not None and (not isinstance(ids, list) or not 1 <= len(ids) <= 500
                or any(not isinstance(sid, str) or not sid.strip() for sid in ids)
                or len(set(sid.strip() for sid in ids)) != len(ids))):
        raise RuntimeStoreError('invalid_params')
    if not connection.native_owner or 'session:read' not in connection.actor.capabilities:
        raise RuntimeStoreError('permission_denied')
    matches = await asyncio.to_thread(connection.authority.db.search_semantic_archives,
                                      query, limit=limit, session_ids=[sid.strip() for sid in ids] if ids else None)
    visible = []
    for match in matches:
        try:
            _authorize_archive_source(connection, SessionRef(ref.profile_id, match['logical_session_id']), params)
        except RuntimeStoreError as exc:
            if exc.reason not in {'not_found', 'permission_denied', 'profile_mismatch'}:
                raise
        else:
            visible.append(match)
    return {'matches': visible}


async def get_semantic_archive(connection, ref, params):
    """Read an archive or preview from its owning profile."""
    from gateway.session_contract import SessionRef
    from tui_gateway.newcc_archive import _public_semantic_archive, _semantic_archive_state

    token = params.get('preview_token')
    if (set(params) - {'profile', 'session_id', 'preview_token'}
            or not (ref.session_id or token)
            or not isinstance(ref.session_id, str)
            or token is not None and (not isinstance(token, str) or not token.strip())):
        raise RuntimeStoreError('invalid_params')
    if not connection.native_owner or 'session:read' not in connection.actor.capabilities:
        raise RuntimeStoreError('permission_denied')
    authority = connection.authority
    if not token:
        _authorize_archive_source(connection, ref, params)
    read = authority.db.get_semantic_archive_preview if token else authority.db.get_semantic_archive
    archive = await asyncio.to_thread(read, token or ref.session_id)
    if archive is None:
        refusal = RuntimeStoreError('not_found')
        refusal.wire_code = 4007
        refusal.wire_message = 'preview expired or not found' if token else 'semantic archive not found'
        raise refusal
    if token or archive['logical_session_id'] != ref.session_id:
        _authorize_archive_source(connection, SessionRef(ref.profile_id, archive['logical_session_id']), params)
    public = _public_semantic_archive(archive)
    return ({'state': 'preview', 'preview': public} if token
            else {'state': _semantic_archive_state(archive), 'archive': public})


async def continue_semantic_archive(connection, ref, params):
    """Seed a new Desktop session from this profile's current archive."""
    from gateway.session_contract import SessionRef
    from gateway.session_local import local_session_info
    from gateway.session_runtime_workers import tracked_write
    from gateway.session_workspace_projection import public_workspace_fields

    if (not isinstance(ref.session_id, str) or not ref.session_id or set(params) - {'session_id', 'profile', 'source', 'title', 'model'}
            or params.get('source', 'desktop') != 'desktop'
            or any(key in params and not isinstance(params[key], str) for key in ('title', 'model'))):
        raise RuntimeStoreError('invalid_params')
    if not connection.native_owner:
        raise RuntimeStoreError('permission_denied')
    if not {'session:read', 'session:create', 'session:control'} <= connection.actor.capabilities:
        raise RuntimeStoreError('permission_denied')
    authority = connection.authority
    authority._require_admission_open()
    _authorize_archive_source(connection, ref, params)
    archive = await asyncio.to_thread(authority.db.get_semantic_archive, ref.session_id)
    if archive is None:
        refusal = RuntimeStoreError('not_found')
        refusal.wire_code, refusal.wire_message = 4007, 'semantic archive not found'
        raise refusal
    root = archive['logical_session_id']
    if root != ref.session_id:
        _authorize_archive_source(connection, SessionRef(ref.profile_id, root), params)

    child = SessionRef(ref.profile_id, 'archive-' + uuid.uuid4().hex)

    async def publish(saved):
        try:
            await connection.resume(child, {'session_id': child.session_id, 'omit_messages': True})
            info = local_session_info(authority, child)
            info.update(cwd=saved['cwd'], projectless_output_directory=saved['projectless_output_directory'])
            return {
                'session_id': child.session_id, 'stored_session_id': child.session_id,
                'archive_id': saved['archive_id'], 'continued_from_logical_session_id': saved['logical_session_id'],
                'title': saved['title'], 'info': info, 'messages': [], 'lossy': True, 'restored': False,
                **{key: value for key, value in public_workspace_fields(saved).items()
                   if key in {'workspace_kind', 'project_id', 'cwd'}},
            }
        except Exception:
            await discard_archive_continuation(connection, child, {'session_id': child.session_id})
            raise

    try:
        return await tracked_write(authority, partial(
            authority.db.create_semantic_archive_continuation, ref.session_id,
            new_session_id=child.session_id, source='desktop', epoch=authority.epoch,
            title=params.get('title'), model=params.get('model'), expected_logical_session_id=root,
        ), then=publish)
    except ValueError as exc:
        refusal = RuntimeStoreError('invalid_params', detail=str(exc))
        refusal.wire_code = 4007 if str(exc) == 'semantic archive not found' else 4096
        refusal.wire_message = str(exc)
        raise refusal from exc


async def discard_archive_continuation(connection, ref, params):
    from gateway.session_contract import SessionRef

    fields = set(params)
    if fields in ({'session_id'}, {'session_id', 'profile'}):
        field = 'session_id'
    elif fields == {'stored_session_id', 'profile'}:
        field = 'stored_session_id'
    else:
        raise RuntimeStoreError('invalid_params')
    sid = params[field]
    if not isinstance(sid, str) or not sid.strip():
        raise RuntimeStoreError('invalid_params')
    if not connection.native_owner:
        raise RuntimeStoreError('permission_denied')
    target = SessionRef(ref.profile_id, sid)
    await connection.mutate(target, {
        'session_id': sid, 'request_id': f'desktop-archive-discard:{uuid.uuid4().hex}',
        'expected_revision': 0, 'expected_generation': 0,
        'operation': 'delete', 'payload': {'fresh_archive': True},
    })
    return {'discarded': True, field: sid}


async def discard_branch(connection, ref, params):
    """Roll back a rejected desktop branch response inside the owner transaction."""
    from gateway.session_contract import SessionRef

    fields = set(params)
    if fields == {'session_id'}:
        field = 'session_id'
    elif fields == {'stored_session_id', 'profile'}:
        field = 'stored_session_id'
    else:
        raise RuntimeStoreError('invalid_params')
    child = params[field]
    if not isinstance(child, str) or not child.strip():
        raise RuntimeStoreError('invalid_params')
    ref = SessionRef(ref.profile_id, child)
    authorize(connection, ref, params, 'session:control')
    await connection.mutate(ref, {
        'session_id': child, 'request_id': f'desktop-branch-discard:{uuid.uuid4().hex}',
        'expected_revision': 0, 'expected_generation': 0,
        'operation': 'delete', 'payload': {'fresh_branch': True},
    })
    return {'discarded': True, field: child}


async def reload_env(connection, ref, params):
    """``/reload``: re-read the profile's ``.env`` (main's ``reload.env`` / CLI ``/reload``).

    Single-profile owner: main's ``oria_core_cli.config.reload_env()`` verbatim — the owner's
    ``os.environ`` is what its turns read, exactly as the TUI's own sidecar process was. Built agents
    keep their credential pool until ``/new`` (main's documented behaviour).

    Multiplexed owner: ``os.environ`` is shared by every served profile and turns never read profile
    secrets from it, so it is left alone. Each turn already re-reads ``.env`` into its own scope; what
    can be stale is the profile's external secret-source snapshot, which is re-pulled here. The count
    is the number of keys whose value in this profile's secret scope changed.
    """
    # Addressed at one session the caller controls: a sessionless frame stays refused, as it was
    # before this verb existed (a bare grant must not rewrite the owner's environment).
    _live_ref(connection, ref, params, {'session_id', 'profile'}, 'session:control')
    authority = connection.authority

    def reload():
        if not _multiplexed(authority):
            from oria_core_cli.config import reload_env as reload_process_env
            return reload_process_env()
        from agent.secret_scope import build_profile_secret_scope, invalidate_env_file_cache
        from oria_core_cli.env_loader import hydrate_profile_secret_sources, reset_secret_source_cache
        home = _profile_home(authority)
        before = build_profile_secret_scope(home)
        invalidate_env_file_cache(home / '.env')
        reset_secret_source_cache(home)
        hydrate_profile_secret_sources(home)
        after = build_profile_secret_scope(home)
        return sum(before.get(key) != after.get(key) for key in before.keys() | after.keys())
    return {'updated': int(await asyncio.to_thread(reload))}


async def pause_delegation(connection, ref, params):
    """``/agents pause|resume`` and the overlay's ``p``: main's ``delegation.pause`` — block or
    unblock NEW ``delegate_task`` spawns; running children keep going.

    The gate (``tools.delegate_tool_registry``) is process-wide, as it was in main's sidecar (a
    TUI's sidecar served one TUI, but its gate covered every agent in that process). On the shared
    owner it therefore covers every chat this gateway runs, which is what an operator's kill switch
    is for; ``delegation.status`` reports the same flag to every client."""
    paused = params.get('paused', True)
    if set(params) - {'paused', 'profile', 'session_id'} or type(paused) is not bool:
        raise RuntimeStoreError('invalid_params')
    if ref.session_id:
        authorize(connection, ref, params, 'session:control')
    else:
        if 'session:control' not in connection.actor.capabilities:
            raise RuntimeStoreError('permission_denied')
        profile = params.get('profile')
        if profile is not None and not isinstance(profile, str):
            raise RuntimeStoreError('invalid_params')
        if profile:
            from oria_core_cli.profiles import profile_matches_home
            if not profile_matches_home(profile, Path(connection.authority.profile_id)):
                raise RuntimeStoreError('profile_mismatch')
    from tools.delegate_tool_registry import set_spawn_paused
    return {'paused': set_spawn_paused(paused)}


_ROLLBACK_FIELDS = {'list': {'session_id', 'profile'}, 'diff': {'session_id', 'profile', 'hash'},
                    'restore': {'session_id', 'profile', 'hash', 'file_path', 'all'},
                    'session_diff': {'session_id', 'profile'}}
# ``rollback.session_diff`` stat + body bound, in bytes on the wire: half the 8 MiB frame every client
# accepts (``oria_core_cli/gateway_client.py``). Counted JSON-escaped, since a control character is one
# character but six bytes (``\u0001``); the classic CLI shows 400 lines either way.
_SESSION_DIFF_BYTES = 4 * 1024 * 1024


async def rollback(connection, ref, params, *, kind):
    """``/rollback [list] | diff <n|hash> | <n|hash> [file]`` and ``/diff session``: main's ``rollback.*`` over this
    session's checkpoints (the shared ``<profile>/checkpoints`` store, keyed by the frozen launch cwd).

    The manager is built from the session's frozen ``checkpoints`` policy rather than read off the
    resident agent (main's ``agent._checkpoint_mgr``, built from the same config): it carries no
    per-session state these reads need, and a restarted owner or a just-rewound session has no
    resident agent. A whole-tree restore also rewinds the transcript to before the newest user turn
    (main's ``_rewind_active_session_history``) through the owner's fenced ``rewind`` mutation."""
    fields = _ROLLBACK_FIELDS[kind]
    if any(key in params and (not isinstance(params[key], str) or (key == 'hash' and not params[key]))
           for key in ('hash', 'file_path')) or (kind in ('diff', 'restore') and 'hash' not in params) or (
               params.get('all') is not None and not isinstance(params['all'], bool)):  # nullable: null is omitted
        raise RuntimeStoreError('invalid_params')
    live = _live_ref(connection, ref, params, fields, 'session:read' if kind != 'restore' else 'session:control')
    authority = connection.authority
    from gateway.session_policy import policy_for_source
    policy = policy_for_source(authority.runner, live.source)
    if policy is None:
        raise RuntimeStoreError('permission_denied')
    file_path = params.get('file_path') or ''
    if kind == 'restore' and not file_path and authority._handle(ref).execution_state != 'idle':
        # Main refuses a full-history rollback mid-turn; a file-scoped restore only touches disk.
        raise RuntimeStoreError('session_busy')
    from gateway.session_ancillary import physical_target
    task_id = physical_target(authority, ref)
    from gateway.run import _checkpoint_agent_kwargs
    kwargs = _checkpoint_agent_kwargs(policy.config(authority, secrets=False))
    terminal = json.loads(policy.terminal_json)

    def run() -> dict:
        from tools.checkpoint_manager import CheckpointManager
        from tui_gateway.checkpoints import _resolve_checkpoint_hash
        mgr = CheckpointManager(enabled=bool(kwargs['checkpoints_enabled']), **{
            key[len('checkpoint_'):]: value for key, value in kwargs.items() if key.startswith('checkpoint_')})
        cwd = policy.cwd
        if not mgr.enabled and kind in ('list', 'session_diff'):
            return {'enabled': False, 'checkpoints': []} if kind == 'list' else {'enabled': False}
        if kind == 'list':
            # The TUI renders ``message``; the manager calls it ``reason``.
            return {'enabled': True, 'checkpoints': [
                {'hash': c.get('hash', ''), 'timestamp': c.get('timestamp', ''), 'message': c.get('reason', '')}
                for c in mgr.list_checkpoints(cwd)]}
        # Host checkpoints are not a container-backed session's tree (main's _container_checkpoint_refusal),
        # classified under the session's frozen terminal policy, not the owner's ambient one.
        from tools.terminal_scope import reset_terminal_scope, set_terminal_scope
        token = set_terminal_scope(terminal)
        try:
            refusal = mgr.unsupported_backend_reason(task_id)
        finally:
            reset_terminal_scope(token)
        if kind == 'session_diff':
            return _session_diff(mgr, cwd, refusal)
        try:
            target = _resolve_checkpoint_hash(mgr, cwd, params['hash'])
        except ValueError as exc:
            if kind == 'diff':
                raise RuntimeStoreError('invalid_checkpoint') from exc
            return {'success': False, 'error': str(exc)}
        if kind == 'diff':
            if refusal:
                raise RuntimeStoreError('unsupported_terminal_backend')
            from tui_gateway.render import render_diff
            result = mgr.diff(cwd, target)
            raw = result.get('diff', '')[:4000]
            payload = {'stat': result.get('stat', ''), 'diff': raw}
            if rendered := render_diff(raw, 80):
                payload['rendered'] = rendered
            return payload
        if refusal:
            return {'success': False, 'error': refusal}
        # Main's whole-tree /rollback keeps the user's hand-edits unless ``--all`` (``all``) says otherwise.
        return mgr.restore(cwd, target, file_path=file_path or None,
                           safe=not file_path and not params.get('all'))
    result = await asyncio.to_thread(run)
    if kind == 'restore' and result.get('success') and not file_path:
        result['history_removed'] = await _rewind_last_turn(connection, ref)
    return result


def _session_diff(mgr, cwd, refusal):
    """``/diff session``: main's ``session_diff`` (earliest retained checkpoint vs the tree) as data,
    so the classic CLI renders it with its own terminal renderer instead of chat-sized text."""
    if refusal:
        return {'enabled': True, 'success': False, 'error': refusal}
    result = mgr.session_diff(cwd)
    if not result.get('success'):
        return {'enabled': True, 'success': False, 'error': str(result.get('error') or '')}
    diff = result.get('diff', '')
    stat = _fit_frame(result.get('stat', ''), _SESSION_DIFF_BYTES)
    body = _fit_frame(diff, _SESSION_DIFF_BYTES - _wire_bytes(stat))
    return {'enabled': True, 'success': True, 'stat': stat, 'diff': body,
            'diff_lines': len(diff.splitlines()), 'empty': bool(result.get('empty'))}


def _wire_bytes(text):
    """Bytes ``text`` takes inside a frame: JSON-escaped as ``serialize_frame`` writes it, then UTF-8."""
    return len(json.dumps(text, ensure_ascii=False).encode('utf-8', 'surrogatepass')) - 2


def _fit_frame(text, budget):
    """The longest whole-line prefix of ``text`` whose wire size fits ``budget`` bytes. The caller
    reports the uncut line count, so the client names the cut instead of the frame dropping the socket."""
    if len(text) * 6 <= budget or (len(text) <= budget and _wire_bytes(text) <= budget):
        return text
    kept, used = [], 0
    # Lines end at ``\n`` only (``splitlines`` would also cut at ``\r``, ``\f``, U+2028 inside a diff line).
    for line in re.split(r'(?<=\n)', text[:budget + 1]):  # chars cost >= 1 byte; +1 keeps a cut line over
        used += _wire_bytes(line)
        if used > budget:
            break
        kept.append(line)
    return ''.join(kept).removesuffix('\n')


async def _rewind_last_turn(connection, ref):
    """Drop the newest user turn and everything after it (main's full ``/rollback`` restore) via the
    owner's revision-fenced ``rewind`` mutation; 0 when the transcript has no user turn."""
    authority = connection.authority
    from agent.context_compressor import user_originated_turn_view
    from gateway.session_local_recovery import local_history
    rows = await asyncio.to_thread(local_history, authority, ref)
    target = next((row['row_id'] for row in reversed(rows) if isinstance(row.get('row_id'), int)
                   and not row.get('archived') and user_originated_turn_view(row) is not None), None)
    if target is None:
        return 0
    from gateway.session_mutations import mutate_session
    from oria_core_state_mutation_guards import MUTATION_GUARD_REFUSALS
    handle = authority._handle(ref)
    try:
        result = await mutate_session(authority, connection.actor, ref, {
            'session_id': ref.session_id, 'request_id': f'rollback:{uuid.uuid4().hex}',
            'expected_revision': handle.revision, 'expected_generation': handle.execution_generation,
            'operation': 'rewind', 'payload': {'target_message_id': target}})
    except MUTATION_GUARD_REFUSALS as exc:
        raise RuntimeStoreError('session_busy') from exc
    return int(result.get('rewound_count') or 0)

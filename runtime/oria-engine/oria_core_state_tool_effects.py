"""Durable physical-operation guards for the canonical session owner.

Never run a tool, inspect a file, or retry any external I/O in a SQLite write.
"""
from __future__ import annotations

import json
import re
import uuid

from oria_core_state_runtime import RuntimeStoreError, _admission, _epoch, _session


def _valid_hash(value):
    return isinstance(value, str) and bool(re.fullmatch('[a-f0-9]{64}', value))


def _valid_device(value):
    return isinstance(value, str) and bool(re.fullmatch(r'[a-zA-Z0-9_-]{1,40}(:[a-f0-9]{24})?', value))


def _valid_proof(proof):
    def pair(value):
        return isinstance(value, list) and len(value) == 2 and all(type(n) is int and n >= 0 for n in value)
    return (isinstance(proof, dict)
            and set(proof) == {'directory', 'inode', 'before_size', 'before_sha256', 'size', 'sha256'}
            and pair(proof['directory']) and (proof['inode'] is None or pair(proof['inode']))
            and _valid_hash(proof['sha256']) and _valid_hash(proof['before_sha256'])
            and type(proof['before_size']) is int and type(proof['size']) is int
            and 0 <= proof['before_size'] < proof['size'] <= 8 * 1024 * 1024)


def _intent(conn, admission, payload, old):
    name = payload.get('tool_name')
    siblings = payload.get('concurrent_steps', [])
    if (set(payload) - {'concurrent_steps'} != {'step_id', 'args_digest', 'tool_name', 'target_device'}
            or not isinstance(siblings, list) or not all(_valid_hash(step) for step in siblings)
            or not _valid_device(payload['target_device']) or not isinstance(name, str)
            or not re.fullmatch(r'[\w.:-]{1,256}', name)):
        raise RuntimeStoreError('invalid_params')
    if old:
        conflict = old['args_digest'] != payload['args_digest'] or old['tool_name'] != name
        return {'dispatch': False, 'reason': 'tool_step_conflict' if conflict else 'tool_step_already_claimed'}
    # A lost reply can lead the model to reissue the same operation under a fresh call id.
    aid = admission['admission_id']
    for prior in conn.execute("SELECT step_id,status FROM session_tool_effects WHERE admission_id=? AND args_digest=? "
                              "AND status IN ('pending','unknown')", (aid, payload['args_digest'])):
        if prior['status'] == 'unknown' or prior['step_id'] not in siblings:
            return {'dispatch': False, 'reason': 'tool_result_unknown'}
    key = str(uuid.uuid4())
    conn.execute("""INSERT INTO session_tool_effects
        (admission_id,step_id,owner_epoch,generation,tool_name,args_digest,idempotency_key,target_device,status)
        VALUES(?,?,?,?,?,?,?,?,'pending')""",
        (aid, payload['step_id'], admission['owner_epoch'], admission['generation'], name,
         payload['args_digest'], key, payload['target_device']))
    return {'dispatch': True, 'idempotency_key': key}


def _arm(conn, old, payload):
    target, proof = payload.get('target'), payload.get('proof')
    if (set(payload) != {'step_id', 'args_digest', 'target_device', 'target', 'proof'}
            or old['armed'] or old['tool_name'] != 'terminal' or not _valid_device(payload['target_device'])
            or (target is not None and (not isinstance(target, str) or not re.fullmatch(r'/[\w. /-]{1,1023}', target)
                                       or not payload['target_device'].startswith('local:')))
            or (proof is not None and (not target or not _valid_proof(proof)))):
        raise RuntimeStoreError('invalid_params')
    conn.execute("""UPDATE session_tool_effects SET armed=1, target_device=?,target=?,proof_json=?
                    WHERE admission_id=? AND step_id=?""",
                 (payload['target_device'], target, json.dumps(proof) if proof else None,
                  old['admission_id'], old['step_id']))
    return {'armed': True}


def write_effect(conn, admission_id, epoch, generation, operation, payload, *, session_id):
    _epoch(conn, epoch)
    row = _admission(conn, admission_id)
    if (row['status'] != 'started' or row['owner_epoch'] != epoch or row['generation'] != generation
            or row['target_session_id'] != session_id or _session(conn, session_id)['runtime_generation'] != generation):
        raise RuntimeStoreError('stale_generation')
    if not _valid_hash(payload.get('step_id')) or not _valid_hash(payload.get('args_digest')):
        raise RuntimeStoreError('invalid_params')
    ids = (admission_id, payload['step_id'])
    old = conn.execute('SELECT * FROM session_tool_effects WHERE admission_id=? AND step_id=?', ids).fetchone()
    if operation == 'tool.intent':
        return _intent(conn, row, payload, old)
    if (old is None or old['status'] != 'pending' or old['args_digest'] != payload['args_digest']
            or old['generation'] != generation or old['owner_epoch'] != epoch):
        raise RuntimeStoreError('stale_generation')
    if operation == 'tool.arm':
        return _arm(conn, old, payload)
    if operation == 'tool.check' and set(payload) == {'step_id', 'args_digest'}:
        return {'status': 'pending'}
    if (operation != 'tool.result' or set(payload) != {'step_id', 'args_digest', 'result_digest', 'status'}
            or not _valid_hash(payload.get('result_digest'))
            or payload['status'] not in ('recorded', 'verified', 'unknown')
            or (payload['status'] == 'verified' and not old['proof_json'])):
        raise RuntimeStoreError('invalid_params')
    conn.execute('UPDATE session_tool_effects SET status=?,result_digest=? WHERE admission_id=? AND step_id=?',
                 (payload['status'], payload['result_digest'], *ids))
    return {'status': payload['status']}


def worker_handler(operation, epoch, execution_id, generation):
    def handle(db, conn, sid, payload):
        # apply_worker_receipt has already checked the physical assignment, proof,
        # epoch and sequence. The caller cannot choose an admission in its payload.
        from oria_core_state_runtime import _linked_worker_admission
        row = _linked_worker_admission(conn, sid, generation, epoch, ('started',))
        if row is None or execution_id != 'admission-worker:' + row['admission_id']:
            raise RuntimeStoreError('permission_denied')
        return write_effect(conn, row['admission_id'], epoch, generation, operation, payload,
                            session_id=row['target_session_id'])
    return handle


def _recovered_status(effect):
    # Acknowledged before the gateway lost the rest of the turn. Preserve the
    # original receipt even if a later operation has changed the same artifact.
    if effect['status'] != 'pending':
        return effect['status']
    # Only an unacknowledged launch can be reconciled. A single matching
    # artifact cannot identify which of two competing appends wrote it.
    if not effect['armed'] or effect['tool_name'] != 'terminal' or effect['contested']:
        return 'unknown'
    from agent.tool_effects import device, verify_append
    if effect['target_device'] == device('local') and effect['target'] and effect['proof_json']:
        try:
            proof = json.loads(effect['proof_json'])
        except ValueError:
            return 'unknown'
        if _valid_proof(proof) and verify_append(effect['target'], proof):
            return 'verified'
    return 'unknown'


def _notice(effect, status, chinese):
    label = effect['target'] or (effect['tool_name'] + ' / ' + effect['target_device'].split(':')[0]
                                 + ' / ' + effect['step_id'][:10])
    if status == 'verified':
        if chinese:
            return f'已核实文件追加结果（{label}）。文件长度和内容摘要与预期一致。本轮对话中断，未重复执行。'
        return f'File append verified ({label}). The file size and digest match. The turn was interrupted and was not replayed.'
    if status == 'recorded':
        if chinese:
            return f'本轮对话中断。已收到工具回执（{label}），未独立核实执行效果。再次操作前请核对目标或服务端记录。'
        return (f'The turn was interrupted. A tool reply was received ({label}). Its effect was not independently '
                'verified. Check the target or service activity log before repeating the operation.')
    if chinese:
        return f'执行结果待确认（{label}）。请核对目标文件内容或服务端操作记录。系统未自动重试。'
    return f'Execution result unconfirmed ({label}). Check the target file or service activity log. No automatic retry was made.'


def _notify(db, conn, admission, effects, chinese):
    from gateway.session_results import close_discarded_turn
    lines = [_notice(effect, status, chinese) for effect, status in effects]
    if lines:
        notice = '\n'.join(lines)
        close_discarded_turn(db, conn, admission, notice=notice)
        conn.execute('UPDATE sessions SET runtime_revision=runtime_revision+1 WHERE id=?',
                     (admission['target_session_id'],))
        return notice


def recover_effects(db, epoch, admission_id=None):
    """Reconcile only fenced, lost work. Never mark the overall turn successful."""
    with db._read_ctx() as conn:
        _epoch(conn, epoch)
        # Keep the worker-specific lookup indexable even with many unknown turns.
        scope = " AND a.admission_id=?" if admission_id is not None else ""
        pending = conn.execute("""SELECT e.*,a.payload_json,
                CASE WHEN e.status='pending' AND json_valid(e.proof_json) THEN EXISTS (
                    SELECT 1 FROM session_tool_effects other
                    WHERE other.rowid != e.rowid AND other.owner_epoch=e.owner_epoch
                    AND other.target_device=e.target_device AND other.proof_json IS NOT NULL
                    AND CASE WHEN json_valid(other.proof_json) THEN
                        json_extract(other.proof_json,'$.sha256')=json_extract(e.proof_json,'$.sha256')
                        AND (other.target=e.target OR
                             json_extract(other.proof_json,'$.inode')=json_extract(e.proof_json,'$.inode')) END
                ) END AS contested
                FROM session_tool_effects e
                JOIN session_admissions a USING(admission_id)
                WHERE e.notified=0 AND a.status='unknown'
                AND e.generation=a.generation AND e.owner_epoch=a.owner_epoch"""
                + scope + " ORDER BY a.seq,e.rowid",
                (admission_id,) if admission_id is not None else ()).fetchall()
    by_admission = {}
    for effect in pending:
        by_admission.setdefault(effect['admission_id'], []).append((effect, _recovered_status(effect)))
    for aid, effects in by_admission.items():
        chinese = _chinese(effects[0][0]['payload_json'])

        def settle(conn):
            _epoch(conn, epoch)
            row = _admission(conn, aid)
            if row['status'] != 'unknown':
                return
            notified = []
            for effect, status in effects:
                changed = conn.execute("""UPDATE session_tool_effects SET status=?,notified=1
                    WHERE admission_id=? AND step_id=? AND status=? AND notified=0
                    AND owner_epoch=? AND generation=? AND args_digest=?""",
                    (status, aid, effect['step_id'], effect['status'], row['owner_epoch'], row['generation'],
                     effect['args_digest']))
                if changed.rowcount:
                    notified.append((effect, status))
            _notify(db, conn, row, notified, chinese)
        db._execute_write(settle)


def _chinese(payload_json):
    # This is a startup/worker-loss path. Reading the ambient language settings
    # would leak the launch profile's preferences into a different profile.
    return bool(re.search('[\u3400-\u9fff]', str(json.loads(payload_json).get('text', ''))))


def close_unresolved_effects(db, conn, row):
    """An abandoned tool thread can outlive even a normal settlement."""
    effects = conn.execute("""SELECT * FROM session_tool_effects WHERE admission_id=?
             AND status IN ('pending','unknown') AND notified=0 ORDER BY rowid""", (row['admission_id'],)).fetchall()
    if not effects:
        return None
    conn.execute("""UPDATE session_tool_effects SET status='unknown',notified=1
             WHERE admission_id=? AND status IN ('pending','unknown') AND notified=0""", (row['admission_id'],))
    return _notify(db, conn, row, [(effect, 'unknown') for effect in effects], _chinese(row['payload_json']))

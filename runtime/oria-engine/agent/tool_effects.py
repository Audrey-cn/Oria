"""Admission-bound dispatch. Persistence retries never repeat the external operation."""
from __future__ import annotations

from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass, field
import hashlib
import itertools
import json
import logging
import os
from pathlib import Path
import re
import socket
import stat
import threading
import uuid

from agent.tool_result_classification import GUARDRAIL_REFUSAL_KEY, tool_may_have_side_effect

logger = logging.getLogger(__name__)
_writer = ContextVar('admission_effect_writer', default=None)
_current = ContextVar('tool_effect_step', default=None)


class _TurnEffects:
    """Track granted intents across tool threads, independent of provider call IDs.

    A cut freezes only earlier attempts. New operations on the continuation
    remain independent until another cut. Never keep arguments or replies.
    """

    def __init__(self, write):
        self._write = write
        self._lock = threading.Lock()
        # Keys are attempted name/argument digests. Values are the step IDs
        # still missing an unambiguous reply, including abandoned tool threads.
        self._attempts: dict[str, set[str]] = {}
        self._protected: set[str] = set()

    def freeze(self):
        with self._lock:
            self._protected.update(self._attempts)

    def __call__(self, operation, payload):
        if operation != 'tool.intent':
            receipt = self._write(operation, payload)
            if operation == 'tool.result' and receipt['status'] in ('recorded', 'verified'):
                with self._lock:
                    self._attempts[payload['args_digest']].discard(payload['step_id'])
            return receipt
        # As in ConcurrentEffects, order only registrations, never tool execution.
        # A still-running attempt may become recorded after the interruption.
        digest = payload['args_digest']
        with self._lock:
            if digest in self._protected:
                reason = 'tool_result_unknown' if self._attempts[digest] else 'tool_replay_blocked'
                return {'dispatch': False, 'reason': reason}
            decision = self._write(operation, payload)
            if decision['dispatch']:
                self._attempts.setdefault(digest, set()).add(payload['step_id'])
            return decision


@contextmanager
def turn_effects():
    """Wrap either the owner or worker writer for exactly one conversation turn."""
    write = _writer.get()
    if write is None:
        yield
        return
    token = _writer.set(_TurnEffects(write))
    try:
        yield
    finally:
        _writer.reset(token)


def protect_interrupted_effects():
    writer = _writer.get()
    if isinstance(writer, _TurnEffects):
        writer.freeze()


def _digest(value):
    return hashlib.sha256(json.dumps(value, allow_nan=False, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def device(backend):
    """Only a local process on the same host may verify an artifact after restart."""
    if backend == 'local':
        return 'local:' + _digest(socket.gethostname())[:24]
    if backend == 'ssh':
        from tools.terminal_tool_config import _tenv
        return 'ssh:' + _digest([_tenv(f'TERMINAL_SSH_{k}', '') for k in ('HOST', 'PORT', 'USER')])[:24]
    return backend if re.fullmatch(r'[a-zA-Z0-9_-]{1,40}', backend) else 'external'


@contextmanager
def admission_effects(authority, row):
    from oria_core_state_tool_effects import write_effect

    sid, admission = row['target_session_id'], row['admission_id']
    epoch, generation = row['owner_epoch'], row['generation']
    live = authority.sessions.get(sid)
    db = authority.db

    def write(operation, payload):
        from oria_core_state_runtime import RuntimeStoreError
        if (live is None or authority.sessions.get(sid) is not live
                or authority.executing.get(sid) != generation or authority.epoch != epoch
                or live.event_stream.execution.get('admission_id') != admission):
            raise RuntimeStoreError('stale_generation')
        return db._execute_write(lambda conn: write_effect(
            conn, admission, epoch, generation, operation, payload, session_id=sid))

    token = _writer.set(write)
    try:
        yield
    finally:
        _writer.reset(token)


@contextmanager
def worker_effects(store):
    # The child is not permitted to open the owner's SQLite database. Its
    # assignment and admission are derived and checked again by worker.persist.
    token = _writer.set(store._apply)
    try:
        yield
    finally:
        _writer.reset(token)


def bind_effect_dispatch(dispatch):
    """Carry the admission even when middleware invokes its continuation on a new thread."""
    writer = _writer.get()
    if writer is None:
        return dispatch
    from tools.thread_context import propagate_context_to_thread
    captured = propagate_context_to_thread(dispatch)

    def invoke(*args, **kwargs):
        callback = dispatch if _writer.get() is writer else captured
        return callback(*args, **kwargs)

    return invoke


class ConcurrentEffects:
    """Claims shared only by siblings of one already-authorized tool batch."""

    def __init__(self):
        self._lock = threading.Lock()
        self._steps = []

    def claim(self, write, payload):
        # Release before executing the tool. Only intent registration is ordered.
        with self._lock:
            decision = write('tool.intent', {**payload, 'concurrent_steps': self._steps.copy()})
            if decision['dispatch']:
                self._steps.append(payload['step_id'])
            return decision


@dataclass
class _Step:
    name: str
    identity: dict
    key: str
    proof: dict | None = None
    target: str | None = None
    subcalls: object = field(default_factory=itertools.count)
    ambiguous: bool = False
    terminal_succeeded: bool = False


def connector_key():
    """A connector batch can contain identical, independently intended calls."""
    step = _current.get()
    if step is None:
        return str(uuid.uuid4())
    index = next(step.subcalls)
    return step.key if index == 0 else str(uuid.uuid5(uuid.UUID(step.key), str(index)))


def check_connector_dispatch():
    """Staging files, refreshing authorization and retry backoff may outlive the owner."""
    step = _current.get()
    if step is not None:
        _writer.get()('tool.check', step.identity)


# This is a small, exact subset of the local shell, never a guess at the effects
# of a script, pipeline, expansion, extra redirection, or background command.
_APPEND = re.compile(
    r"""[ \t]*printf[ \t]+(?:'%s\\n'|"%s\\n")[ \t]+(?:'([a-zA-Z0-9_.:-]+)'|"([a-zA-Z0-9_.:-]+)"|([a-zA-Z0-9_.:-]+))"""
    r"""[ \t]*>>[ \t]*(?:'(/[\w. /-]+)'|"(/[\w. /-]+)"|(/[\w./-]+))[ \t]*"""
)
_MAX_BYTES = 8 * 1024 * 1024


def _snapshot(target, *, absent=False):
    """A bounded stable snapshot. Never follow links or block on a FIFO."""
    path = Path(target)
    if (os.name != 'posix' or not path.is_absolute() or os.fspath(target) != str(path)
            or path.resolve(strict=False) != path):
        raise ValueError('not a canonical local file')
    parent = path.parent.stat()
    directory = [parent.st_dev, parent.st_ino]
    try:
        info = path.lstat()
    except FileNotFoundError:
        if absent:
            return b'', directory, None
        raise
    if not stat.S_ISREG(info.st_mode) or info.st_size > _MAX_BYTES:
        raise ValueError('not a bounded regular file')
    fd = os.open(path, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW)
    with os.fdopen(fd, 'rb') as stream:
        opened = os.fstat(fd)
        if not stat.S_ISREG(opened.st_mode) or not os.path.samestat(info, opened):
            raise ValueError('target changed')
        data = stream.read(_MAX_BYTES + 1)
        end = os.fstat(fd)
    # The name can still point at the same inode after a competing append.
    # Compare the final path metadata as well as the open descriptor.
    current = path.lstat()
    if (len(data) != info.st_size or not os.path.samestat(parent, path.parent.stat())
            or any(not os.path.samestat(info, snapshot) or snapshot.st_size != info.st_size
                   or snapshot.st_mtime_ns != info.st_mtime_ns or snapshot.st_ctime_ns != info.st_ctime_ns
                   for snapshot in (end, current))):
        raise ValueError('target changed')
    return data, directory, [info.st_dev, info.st_ino]


def _append_proof(command):
    match = _APPEND.match(command)
    if not match:
        return None, None
    marker, target = [part for part in match.groups() if part is not None]
    # In "printf '%s\\n' 2>>file" the unquoted 2 selects stderr, not an argument.
    if match.group(3) and marker.isdecimal() and command.startswith('>>', match.end(3)):
        return None, None
    from agent.redact import redact_sensitive_text
    if len(target) > 1024 or redact_sensitive_text(target, force=True) != target:
        return None, None
    if match.end() != len(command):
        # A literal redirection before another command identifies a useful
        # inspection target, but can never prove the compound operation.
        if command.startswith(('&&', '||', ';', '|', '\n'), match.end()):
            return target, None
        return None, None
    try:
        before, directory, inode = _snapshot(target, absent=True)
    except (OSError, ValueError, RuntimeError):
        return target, None
    after = before + marker.encode('ascii') + b'\n'
    if len(after) > _MAX_BYTES:
        return target, None
    return target, {'directory': directory, 'inode': inode, 'before_size': len(before),
                    'before_sha256': hashlib.sha256(before).hexdigest(),
                    'size': len(after), 'sha256': hashlib.sha256(after).hexdigest()}


def verify_append(target, proof):
    try:
        data, directory, inode = _snapshot(target)
        return (directory == proof['directory'] and (proof['inode'] is None or inode == proof['inode'])
                and len(data) == proof['size'] and len(data) > proof['before_size']
                and hashlib.sha256(data[:proof['before_size']]).hexdigest() == proof['before_sha256']
                and hashlib.sha256(data).hexdigest() == proof['sha256'])
    except (OSError, ValueError, KeyError, RuntimeError, TypeError):
        return False


def arm_terminal(backend, command, *, foreground):
    """Recheck after Vault, command approval and cwd resolution, immediately before spawn."""
    step = _current.get()
    if step is None or step.name != 'terminal':
        return
    if backend == 'local' and foreground:
        step.target, step.proof = _append_proof(command)
    _writer.get()('tool.arm', {**step.identity, 'target_device': device(backend),
                               'target': step.target, 'proof': step.proof})


def mark_effect_unknown():
    """Preserve ambiguity before a backend translates it into an ordinary tool response."""
    step = _current.get()
    if step is None:
        return False
    step.ambiguous = True
    return True


def terminal_reply(backend, result):
    step = _current.get()
    if step is None or result.get('yielded_session_id'):
        return
    code = result.get('returncode')
    if (result.get('oria_core_timed_out') or result.get('hermes_interrupted')
            or code is None or (backend == 'ssh' and code == 255)):
        mark_effect_unknown()
    elif step.name == 'terminal':
        step.terminal_succeeded = code == 0


def _refusal(reason):
    if reason == 'tool_replay_blocked':
        return json.dumps({
            'error': reason, GUARDRAIL_REFUSAL_KEY: True,
            'message': 'This operation was already attempted before the stream was interrupted. '
                       'The duplicate was skipped. Do not retry or assume the earlier attempt succeeded. '
                       'Check the earlier tool result or verify the target with a read-only tool.',
        })
    return json.dumps({'error': reason, 'message': 'Do not repeat this operation. Check the target and its '
                       'operation history before taking any further action.'})


def _run_step(ref, execute, write, batch):
    parent = _current.get()
    if not isinstance(ref.call_id, str) or not ref.call_id:
        return _refusal('missing_tool_step')
    try:
        identity = {'step_id': _digest([parent.key if parent else None, ref.call_id]),
                    'args_digest': _digest([ref.name, ref.args])}
        backend = 'connector' if ref.name.startswith('connectors__') else 'local'
        payload = {**identity, 'tool_name': ref.name, 'target_device': device(backend)}
        decision = batch.claim(write, payload) if batch is not None else write('tool.intent', payload)
    except Exception as exc:
        logger.warning('Tool intent refused before dispatch (%s)', type(exc).__name__)
        return _refusal('tool_intent_unavailable')
    if not decision['dispatch']:
        return _refusal(decision['reason'])
    step = _Step(ref.name, identity, decision['idempotency_key'])
    token = _current.set(step)
    try:
        result = execute()
    finally:
        _current.reset(token)
    # Store a fingerprint only. The transcript owns the redacted result.
    try:
        status = 'unknown' if step.ambiguous else 'recorded'
        if step.proof and not step.ambiguous:
            if not verify_append(step.target, step.proof):
                status = 'unknown'
            elif step.terminal_succeeded:
                status = 'verified'
        write('tool.result', {**identity, 'status': status, 'result_digest': _digest(result)})
    except Exception as exc:
        logger.warning('Tool result acknowledgment unavailable (%s)', type(exc).__name__)
        return _refusal('tool_result_unknown')
    return _refusal('tool_result_unknown') if status == 'unknown' else result


def dispatch_effect(ref, execute, *, batch=None):
    write = _writer.get()
    if write is None or not tool_may_have_side_effect(ref.name):
        return execute()
    # Nested Vault wrappers recognize the bound lease. A grant can wait for a
    # reconnect, so check the durable generation only after acquiring it.
    from agent.desktop_vault import with_vault_execution
    return with_vault_execution(lambda: _run_step(ref, execute, write, batch))()

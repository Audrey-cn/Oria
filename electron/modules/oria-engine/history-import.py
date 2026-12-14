"""Oria offline history importer. No SQLite connection is ever opened on the source.

Caller MUST stop every target writer/reader and hold the instance maintenance lock
through this operation. This module's lock serializes importers, not Hermes processes.
Kept outside the vendored core and embedded as text in the Electron main bundle.
"""
from contextlib import ExitStack, closing, contextmanager, redirect_stdout
from functools import cache
import hashlib
import json
import os
from pathlib import Path
import shutil
import signal
import sqlite3
import stat
import tempfile
import time
import uuid

SUPPORTED_VERSIONS = (30, 31, 32)
_CANCELLED = False


class HistoryImportError(Exception):
    def __init__(self, code, message):
        self.code = code
        super().__init__(message)


def check_cancelled():
    if _CANCELLED:
        raise HistoryImportError('CANCELLED', 'History import cancelled before activation.')


def windows_reparse(info):
    return bool(getattr(info, 'st_file_attributes', 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT)


def regular_file(path, *, dir_fd=None):
    try:
        info = path.lstat() if dir_fd is None else os.stat(path.name, dir_fd=dir_fd, follow_symlinks=False)
    except FileNotFoundError:
        return None
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or windows_reparse(info):
        raise HistoryImportError('UNSAFE_PATH', 'Database files must be regular files without links.')
    return (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns)


def safe_directory(path):
    """The home leaf must be a real directory, never a symlink; ancestor
    symlinks are legitimate (macOS /var, /tmp, mktemp -d chains). The fully
    resolved chain is re-checked afterwards as a race guard."""
    if path.is_symlink():
        raise HistoryImportError('UNSAFE_PATH', 'Home paths must not be symlinks.')
    if path.exists() and not path.is_dir():
        raise HistoryImportError('UNSAFE_PATH', 'Home path is not a directory.')
    if os.name == 'nt':
        for item in (path, *path.parents):
            try:
                if windows_reparse(item.lstat()):
                    raise HistoryImportError('UNSAFE_PATH', 'Home paths must not contain Windows reparse points.')
            except FileNotFoundError:
                continue
    resolved = path.resolve(strict=False)
    for item in (resolved, *resolved.parents):
        if item.is_symlink():
            raise HistoryImportError('UNSAFE_PATH', 'Home paths must not contain symlinks.')
        if item.exists() and not item.is_dir():
            raise HistoryImportError('UNSAFE_PATH', 'Home path is not a directory.')


def private_dir(path):
    path.mkdir(parents=True, exist_ok=True, mode=0o700)
    path.chmod(0o700)


@cache
def windows_file_api():
    import ctypes
    from ctypes import wintypes

    class AttributeTagInfo(ctypes.Structure):
        _fields_ = [('attributes', wintypes.DWORD), ('tag', wintypes.DWORD)]

    kernel = ctypes.WinDLL('kernel32', use_last_error=True)
    open_handle = kernel.CreateFileW
    open_handle.argtypes = (
        wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, wintypes.LPVOID,
        wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE,
    )
    open_handle.restype = wintypes.HANDLE
    attributes = kernel.GetFileInformationByHandleEx
    attributes.argtypes = (wintypes.HANDLE, ctypes.c_int, wintypes.LPVOID, wintypes.DWORD)
    attributes.restype = wintypes.BOOL
    close = kernel.CloseHandle
    close.argtypes = (wintypes.HANDLE,)
    close.restype = wintypes.BOOL
    return open_handle, attributes, close, AttributeTagInfo


def windows_open_maintenance_handle(path, directory, write=False, delete=False):
    import ctypes

    open_handle, attributes, close, attribute_tag_info = windows_file_api()
    access = 0x0080 if directory else (0x40000000 if write else 0x80000000)
    if delete:
        access |= 0x00010000  # DELETE
    # Prevent new writes during preflight and deletion; all modes omit DELETE sharing.
    share_mode = 0x0001 if delete else 0x0003
    backup_semantics_no_reparse = 0x02000000 | 0x00200000
    handle = open_handle(str(path), access, share_mode, None, 3, backup_semantics_no_reparse, None)
    if handle == ctypes.c_void_p(-1).value:
        raise HistoryImportError('UNSAFE_PATH', 'Unable to secure a Windows maintenance path.')
    info = attribute_tag_info()
    if (not attributes(handle, 9, ctypes.byref(info), ctypes.sizeof(info))
            or bool(info.attributes & stat.FILE_ATTRIBUTE_DIRECTORY) != directory
            or info.attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT):
        close(handle)
        raise HistoryImportError('UNSAFE_PATH', 'Windows maintenance paths must not be reparse points.')
    return handle, close


@contextmanager
def windows_locked_directories(directory_path):
    """Hold directory handles without delete sharing, from the drive to the leaf."""
    path = directory_path.absolute()
    if len(path.drive) != 2 or '..' in path.parts:
        raise HistoryImportError('UNSAFE_PATH', 'Maintenance paths must be on a local Windows drive.')
    with ExitStack() as handles:
        for directory in (*reversed(path.parents), path):
            handle, close = windows_open_maintenance_handle(directory, directory=True)
            handles.callback(close, handle)
        yield


@contextmanager
def windows_file_descriptor(path, write=False):
    import msvcrt

    with windows_locked_directories(path.parent):
        handle, close = windows_open_maintenance_handle(path, directory=False, write=write)
        flags = (os.O_WRONLY if write else os.O_RDONLY) | os.O_BINARY
        try:
            descriptor = msvcrt.open_osfhandle(handle, flags)
        except BaseException:
            close(handle)
            raise
        try:
            yield descriptor
        finally:
            os.close(descriptor)


@contextmanager
def open_digest_source(path, *, dir_fd=None):
    if os.name == 'nt':
        with windows_file_descriptor(path) as descriptor:
            with os.fdopen(descriptor, 'rb', closefd=False) as source:
                yield source
    else:
        flags = os.O_RDONLY | getattr(os, 'O_NOFOLLOW', 0) | getattr(os, 'O_NONBLOCK', 0)
        with os.fdopen(os.open(path if dir_fd is None else path.name, flags, dir_fd=dir_fd), 'rb') as source:
            yield source


def file_digest(path, destination=None, *, dir_fd=None):
    digest = hashlib.sha256()
    with open_digest_source(Path(path), dir_fd=dir_fd) as source:
        opened = os.fstat(source.fileno())
        if not stat.S_ISREG(opened.st_mode) or opened.st_nlink != 1:
            raise HistoryImportError('UNSAFE_PATH', 'Database file changed type.')
        output = os.fdopen(os.open(destination, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), 'wb') if destination else None
        try:
            if output:
                os.chmod(destination, 0o600)
            while chunk := source.read(1024 * 1024):
                check_cancelled()
                digest.update(chunk)
                if output:
                    output.write(chunk)
        finally:
            if output:
                output.close()
    return digest.hexdigest()


@contextmanager
def staging_directory(parent, warnings):
    work = Path(tempfile.mkdtemp(prefix='.history-import-', dir=parent))
    work.chmod(0o700)
    try:
        yield work
    finally:
        try:
            shutil.rmtree(work)
        except OSError:
            # Cleanup cannot undo an atomic commit or falsify its successful report.
            warnings.append('staleStagingDirectory')


def ro_connect(path):
    return sqlite3.connect(path.as_uri() + '?mode=ro', uri=True)


def integrity(conn, *, before_migration=False):
    if conn.execute('PRAGMA quick_check').fetchall() != [('ok',)]:
        raise HistoryImportError('INVALID_DATABASE', 'Database integrity check failed.')
    repairable_fk = None
    for table, _, parent, constraint in conn.execute('PRAGMA foreign_key_check'):
        # A pre-migration snapshot preserves the original bytes. SessionDB prunes
        # this specific historical orphan on its private candidate; verify that
        # candidate strictly before publication.
        if before_migration and (table, parent) == ('session_model_usage', 'sessions'):
            if repairable_fk is None:
                repairable_fk = {row[0] for row in conn.execute('PRAGMA foreign_key_list(session_model_usage)')
                                 if row[1:5] == (0, 'sessions', 'session_id', 'id')}
            if constraint in repairable_fk:
                continue
        raise HistoryImportError('INVALID_DATABASE', 'Database contains broken history references.')


def snapshot(source, work, attempts=3, max_bytes=10 * 1024**3, *, dir_fd=None):
    """Copy a stable main/WAL set without SQLite touching the native directory.

    Two full content passes plus identity/mtime/ctime/size checks bracket the entire
    copy window, including absent/present WAL and rollback journal transitions.
    SQLite recovery happens only on the copy. A busy source is refused, never read
    with immutable=1 and never checkpointed by us.
    """
    files = [source, Path(str(source) + '-wal'), Path(str(source) + '-journal')]
    for attempt in range(attempts):
        check_cancelled()
        raw_dir = work / f'raw-{uuid.uuid4().hex}'
        private_dir(raw_dir)
        try:
            before = [regular_file(p, dir_fd=dir_fd) for p in files]
            if before[0] is None:
                raise HistoryImportError('SOURCE_MISSING', 'No state.db was found in the selected home.')
            if before[2] and before[2][2]:
                raise HistoryImportError('SOURCE_BUSY', 'Pause native Hermes writes or provide an offline export (rollback journal present).')
            total = sum(s[2] for s in before if s)
            if total > max_bytes:
                raise HistoryImportError('SIZE_LIMIT', 'Database snapshot exceeds the configured size limit.')
            # Same capacity policy as the Node-side pre-import estimate: this
            # step writes a raw copy plus a verified copy (2x total), plus the
            # shared headroom max(10% of required, 512 MiB). No secret leftovers.
            required = total * 2
            headroom = max(required // 10, 512 * 1024**2)
            if shutil.disk_usage(work).free < required + headroom:
                raise HistoryImportError('INSUFFICIENT_SPACE', 'Not enough free space for a verified database snapshot.')
            copied = [file_digest(p, raw_dir / p.name, dir_fd=dir_fd) if info else None for p, info in zip(files, before)]
            if before != [regular_file(p, dir_fd=dir_fd) for p in files]:
                continue
            verified = [file_digest(p, dir_fd=dir_fd) if info else None for p, info in zip(files, before)]
            if copied != verified or before != [regular_file(p, dir_fd=dir_fd) for p in files]:
                continue
            raw = raw_dir / source.name
            # A private WAL copy may need recovery/SHM creation. No native path is attached.
            with closing(sqlite3.connect(raw)) as recovered:
                integrity(recovered, before_migration=True)
                result = work / f'snapshot-{uuid.uuid4().hex}.db'
                os.close(os.open(result, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600))
                with closing(sqlite3.connect(result)) as dest:
                    recovered.backup(dest)
            result.chmod(0o600)
            return result
        except FileNotFoundError:
            # A writer reset/deleted a sidecar during the bounded copy window.
            pass
        finally:
            shutil.rmtree(raw_dir)
        time.sleep(0.05 * (attempt + 1))
    raise HistoryImportError('SOURCE_BUSY', 'Native database kept changing. Pause native Hermes writes or export using its matching version.')


def schema_shape(conn):
    return {name: {row[0] for row in conn.execute('SELECT name FROM pragma_table_info(?)', (name,))}
            for (name,) in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}


def bundled_schema(baseline):
    """Build the import and upgrade allowlist using the bundled owners on a private scratch DB."""
    from gateway.delivery_ledger import _initialize_schema as delivery
    from gateway.hosted_room_attachments import HostedRoomAttachmentStore
    from gateway.hosted_room_driver import _initialize_schema as driver
    from gateway.hosted_room_policy_checkpoint import _SCHEMA_DDL
    from gateway.hosted_room_replicas import _initialize_replica_schema as replicas
    from gateway.hosted_room_work_records import SOURCE_TABLE, TARGET_TABLE, initialize as work_records
    from gateway.hosted_rooms_gateway_import import _ensure_handoff_table
    from gateway.hosted_rooms_legacy_import import MARKER_TABLE
    from gateway.hosted_rooms import _initialize_schema as rooms

    conn = baseline._conn
    baseline.apply_telegram_topic_migration()
    rooms(conn)
    driver(conn)
    replicas(conn)
    work_records(conn)
    delivery(conn)
    for statement in _SCHEMA_DDL:
        conn.execute(statement)
    HostedRoomAttachmentStore(baseline.db_path, root=Path(baseline.db_path).parent / 'scratch-attachments')
    _ensure_handoff_table(conn)
    expected = schema_shape(conn)
    # Older peer stores can contain target evidence and the one-time legacy import receipt.
    expected[TARGET_TABLE] = expected[SOURCE_TABLE]
    expected[MARKER_TABLE] = {'source', 'imported_at', 'rooms'}
    return expected, schema_programs(conn)


def schema_programs(conn):
    return {(kind, name): ' '.join(sql.split()) for kind, name, sql in conn.execute(
        "SELECT type, name, sql FROM sqlite_master WHERE type IN ('trigger','view')")}


def probe(path, expected, programs):
    with closing(ro_connect(path)) as conn:
        integrity(conn, before_migration=True)
        try:
            versions = conn.execute('SELECT version FROM schema_version').fetchall()
            if len(versions) != 1 or type(versions[0][0]) is not int or versions[0][0] not in SUPPORTED_VERSIONS:
                raise ValueError()
            version = versions[0][0]
            shape = schema_shape(conn)
            for table, columns in shape.items():
                if table not in expected or columns - expected[table]:
                    raise ValueError()
            for table, required in {'sessions': {'id', 'source', 'started_at'},
                                    'messages': {'id', 'session_id', 'role', 'content', 'timestamp'}}.items():
                if not required <= shape.get(table, set()):
                    raise ValueError()
            if any(programs.get(key) != sql for key, sql in schema_programs(conn).items()):
                raise ValueError()
            # A version stamp is insufficient: independently versioned FTS capabilities matter.
            fts = conn.execute("SELECT value FROM state_meta WHERE key='fts_storage_version'").fetchone() if 'state_meta' in shape else None
            if fts is not None and str(fts[0]) not in ('0', '1', '2', '3'):
                raise ValueError()
            return version
        except (sqlite3.Error, ValueError, TypeError):
            raise HistoryImportError('UNSUPPORTED_SCHEMA',
                'Unsupported Hermes schema or storage capability. Use the matching native Hermes version to export history; do not open it with the bundled core.') from None


# Fields actually restored by Hermes portability. Runtime routing/activity is intentionally excluded.
SESSION_FIELDS = ('source', 'user_id', 'model', 'model_config', 'system_prompt', 'started_at',
    'ended_at', 'end_reason', 'input_tokens', 'output_tokens', 'cache_read_tokens', 'cache_write_tokens',
    'reasoning_tokens', 'cwd', 'workspace_kind', 'project_id', 'projectless_output_directory', 'git_branch',
    'git_repo_root', 'billing_provider', 'billing_base_url', 'billing_mode', 'estimated_cost_usd',
    'actual_cost_usd', 'cost_status', 'cost_source', 'pricing_version', 'title', 'api_call_count',
    'archived', 'auto_archived', 'pinned', 'hidden')
MESSAGE_FIELDS = ('role', 'content', 'tool_call_id', 'tool_calls', 'tool_name', 'effect_disposition',
    'timestamp', 'token_count', 'finish_reason', 'reasoning', 'reasoning_content', 'reasoning_details',
    'codex_reasoning_items', 'codex_message_items', 'platform_message_id', 'observed', '_compressed_summary',
    'active', 'compacted', 'api_content', 'display_kind', 'display_metadata')
JSON_FIELDS = {'model_config', 'tool_calls', 'reasoning_details', 'codex_reasoning_items',
               'codex_message_items', 'display_metadata'}
FLAG_FIELDS = {'archived', 'auto_archived', 'pinned', 'hidden', 'observed', '_compressed_summary', 'compacted'}


def canonical(payload):
    def project(row, fields):
        result = {}
        for field in fields:
            value = row.get(field)
            if field in JSON_FIELDS and isinstance(value, str):
                try:
                    value = json.loads(value)
                except ValueError:
                    pass
            if field in FLAG_FIELDS:
                value = int(bool(value))
            if field == 'active':
                value = int(value is None or bool(value))
            result[field] = value
        return result
    return json.dumps([project(payload, SESSION_FIELDS),
                       [project(m, MESSAGE_FIELDS) for m in payload['messages']]],
                      sort_keys=True, ensure_ascii=True, allow_nan=False)


def fingerprint(payload):
    return hashlib.sha256(json.dumps([canonical(payload), payload.get('parent_session_id')],
                                    ensure_ascii=True).encode()).hexdigest()


def receipt_key(sid):
    return 'newcc.history.v1:' + hashlib.sha256(sid.encode()).hexdigest()


def target_quiet(target):
    if any(os.path.lexists(str(target) + suffix) for suffix in ('-wal', '-shm', '-journal')):
        raise HistoryImportError('INSTANCE_BUSY', 'Close all Oria database connections under the maintenance lock before importing history.')


def fsync_file(path):
    if os.name == 'nt':
        # The Windows CRT requires write access for _commit().
        with windows_file_descriptor(Path(path), write=True) as descriptor:
            os.fsync(descriptor)
    else:
        with open(path, 'rb') as stream:
            os.fsync(stream.fileno())


def fsync_directory(path):
    if os.name != 'nt':
        descriptor = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(descriptor)
        finally:
            os.close(descriptor)


def import_history(source_home, instance_home, *, snapshot_attempts=3, max_source_bytes=10 * 1024**3):
    from oria_core_state import SessionDB
    from oria_core_state_common import SCHEMA_VERSION
    from oria_core_state_mutation_retirement import retired_in

    if SCHEMA_VERSION != 32:
        raise HistoryImportError('UNSUPPORTED_SCHEMA', 'Bundled core compatibility changed; update the history adapter before importing.')
    if not 1 <= snapshot_attempts <= 10 or max_source_bytes < 1:
        raise HistoryImportError('SIZE_LIMIT', 'Invalid snapshot limits.')
    source_home, instance_home = Path(source_home).absolute(), Path(instance_home).absolute()
    safe_directory(source_home)
    safe_directory(instance_home)
    source_home, instance_home = source_home.resolve(), instance_home.resolve()
    if source_home == instance_home or source_home in instance_home.parents or instance_home in source_home.parents:
        raise HistoryImportError('UNSAFE_PATH', 'Source and instance homes must be separate, non-nested directories.')
    source, target = source_home / 'state.db', instance_home / 'state.db'
    regular_file(source)
    private_dir(instance_home)
    lock = instance_home / '.history-import.lock'
    try:
        lock_fd = os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    except FileExistsError:
        raise HistoryImportError('INSTANCE_BUSY', 'Another history import is active; recover a stale import lock only while the instance is stopped.') from None
    # The pid lets Oria's staging sweep distinguish a live helper that outlived
    # its import (keep its stage) from a dead one (stage is stale).
    os.write(lock_fd, str(os.getpid()).encode('ascii'))
    os.close(lock_fd)
    cleanup_warnings = []
    try:
        target_quiet(target)
        target_identity = regular_file(target)
        with staging_directory(instance_home.parent, cleanup_warnings) as work:
            # Derive capabilities from the bundled core, never from a native opener.
            baseline = SessionDB(work / 'baseline.db')
            try:
                expected, programs = bundled_schema(baseline)
            finally:
                baseline.close()
            snapshot_started_at = time.time()
            source_copy = snapshot(source, work, snapshot_attempts, max_source_bytes)
            snapshot_completed_at = time.time()
            source_fingerprint = file_digest(source_copy)
            source_version = probe(source_copy, expected, programs)
            staged = work / 'merged.db'
            if target_identity:
                shutil.copyfile(target, staged)
                staged.chmod(0o600)
                target_version = probe(staged, expected, programs)
            else:
                target_version = 32
            report = {'formatVersion': 1, 'transactionId': uuid.uuid4().hex, 'cleanupWarnings': cleanup_warnings,
                      'sourceFingerprint': source_fingerprint, 'snapshotStartedAt': snapshot_started_at,
                      'snapshotCompletedAt': snapshot_completed_at,
                      'sourceSchema': source_version, 'targetSchemaBefore': target_version, 'targetSchema': 32,
                      'importedSessions': 0, 'importedMessages': 0, 'skippedSessions': 0,
                      'conflictSessions': 0, 'retiredSessions': 0, 'detachedParents': 0,
                      'renamedTitles': 0, 'omittedCategories': [], 'completeness': 'history',
                      'backupRelativePath': None}
            donor = SessionDB(source_copy)  # Known versions ONLY; migrations touch only the private copy.
            receiver = None
            try:
                receiver = SessionDB(staged)
                parents, conflicts, receipts = [], set(), []
                # Bounded per-session payloads; no export_all() or whole-database JSON in RAM.
                for (sid,) in donor._conn.execute('SELECT id FROM sessions ORDER BY id'):
                    check_cancelled()
                    if retired_in(receiver._conn, sid):
                        report['retiredSessions'] += 1
                        conflicts.add(sid)
                        continue
                    count = donor._conn.execute('SELECT COUNT(*) FROM messages WHERE session_id=?', (sid,)).fetchone()[0]
                    byte_columns = ' + '.join(f'COALESCE(length(CAST("{column}" AS BLOB)),0)' for column in expected['messages'])
                    size = donor._conn.execute(f'SELECT COALESCE(SUM({byte_columns}),0) FROM messages WHERE session_id=?', (sid,)).fetchone()[0]
                    if count > donor._IMPORT_MAX_MESSAGES_PER_SESSION or size > donor._IMPORT_MAX_SESSION_BYTES:
                        # SESSION_LIMIT (not SIZE_LIMIT): the shared SIZE_LIMIT code
                        # also covers the 10 GiB snapshot window and instance file
                        # caps; the UI must tell a per-session history cap apart.
                        raise HistoryImportError('SESSION_LIMIT', 'A session exceeds the safe logical import limit; export it separately.')
                    payload = donor.export_session(sid, include_inactive=True)
                    source_fingerprint = fingerprint(payload)
                    existing = receiver.export_session(sid, include_inactive=True)
                    if existing:
                        saved = receiver._conn.execute('SELECT value FROM state_meta WHERE key=?', (receipt_key(sid),)).fetchone()
                        receipt = json.loads(saved[0]) if saved else {}
                        if fingerprint(existing) == source_fingerprint or (receipt.get('source') == source_fingerprint and receipt.get('target') == fingerprint(existing)):
                            report['skippedSessions'] += 1
                        else:
                            report['conflictSessions'] += 1
                            conflicts.add(sid)
                        continue
                    parent = payload.pop('parent_session_id', None)
                    if payload.get('title') and receiver._conn.execute('SELECT 1 FROM sessions WHERE title=?', (payload['title'],)).fetchone():
                        original_title = payload['title']
                        suffix = hashlib.sha256(sid.encode()).hexdigest()[:12]
                        ordinal = 0
                        while receiver._conn.execute('SELECT 1 FROM sessions WHERE title=?', (payload['title'],)).fetchone():
                            ordinal += 1
                            payload['title'] = f'{original_title} (imported {suffix}-{ordinal})'
                        report['renamedTitles'] += 1
                    result = receiver.import_sessions([payload])
                    if not result['ok']:
                        # Upstream import_sessions() enforces the SessionDB caps on
                        # its own JSON measure (session fields the pre-check above
                        # does not sum can still exceed them). Cap-shaped refusals
                        # are the same size-cap class as the pre-check; anything
                        # else is invalid history. Upstream wording changes fall
                        # back to INVALID_HISTORY (fail-safe, never a wrong cap
                        # message).
                        refusals = [str(item.get('error', '')) for item in (result.get('errors') or []) if isinstance(item, dict)]
                        if any('exceeds' in refusal and 'limit' in refusal for refusal in refusals):
                            raise HistoryImportError('SESSION_LIMIT', 'A session exceeds the safe logical import limit; export it separately.')
                        raise HistoryImportError('INVALID_HISTORY', 'History payload validation failed; target was not changed.')
                    receipts.append((sid, source_fingerprint))
                    report['importedSessions'] += 1
                    report['importedMessages'] += len(payload['messages'])
                    if parent:
                        parents.append((sid, parent))
                safe_parents = [(child, parent) for child, parent in parents if parent not in conflicts]
                report['detachedParents'] = len(parents) - len(safe_parents)
                report['detachedParents'] += receiver._execute_write(lambda conn: receiver._attach_import_parents(conn, safe_parents))
                for sid, source_fingerprint in receipts:
                    imported_fingerprint = fingerprint(receiver.export_session(sid, include_inactive=True))
                    receiver._execute_write(lambda conn, sid=sid, original=source_fingerprint, imported=imported_fingerprint: conn.execute(
                        'INSERT OR REPLACE INTO state_meta(key,value) VALUES (?,?)',
                        (receipt_key(sid), json.dumps({'source': original, 'target': imported}))))
                # Non-portable durable data is reported separately from intentionally discarded runtime state.
                for table, category in [('session_semantic_archives', 'semanticArchives'),
                                        ('session_model_usage', 'modelUsageBreakdown')]:
                    if table in expected and donor._conn.execute(f'SELECT 1 FROM {table} LIMIT 1').fetchone():
                        report['omittedCategories'].append(category)
                for field in ('display_name', 'origin_json', 'title_source', 'last_read_at'):
                    if donor._conn.execute(f'SELECT 1 FROM sessions WHERE {field} IS NOT NULL LIMIT 1').fetchone():
                        report['omittedCategories'].append(field)
                if report['omittedCategories'] or report['detachedParents'] or report['conflictSessions'] or report['retiredSessions']:
                    report['completeness'] = 'partial'
            finally:
                donor.close()
                if receiver:
                    receiver.close()
            if target_identity and not report['importedSessions']:
                # A retry with no new rows is a true no-op, including backups and file metadata.
                return report
            # Final file must be standalone: WAL checkpoint exclusively on our staged DB.
            with closing(sqlite3.connect(staged)) as conn:
                conn.execute('PRAGMA wal_checkpoint(TRUNCATE)')
                conn.execute('PRAGMA journal_mode=DELETE')
                integrity(conn)
            staged.chmod(0o600)
            fsync_file(staged)
            check_cancelled()
            target_quiet(target)
            if regular_file(target) != target_identity:
                raise HistoryImportError('INSTANCE_BUSY', 'Target changed during import; retry with all writers stopped.')
            if target_identity:
                backups = instance_home / 'history-import-backups'
                safe_directory(backups)
                private_dir(backups)
                backup = backups / (report['transactionId'] + '.db')
                with open(backup, 'xb') as out, open(target, 'rb') as original:
                    os.chmod(backup, 0o600)
                    shutil.copyfileobj(original, out)
                    out.flush()
                    os.fsync(out.fileno())
                fsync_directory(backups)
                report['backupRelativePath'] = str(backup.relative_to(instance_home))
            check_cancelled()
            # Commit point: a single atomic file replacement; no two-rename directory gap.
            os.replace(staged, target)
            try:
                fsync_directory(instance_home)
            except OSError:
                raise HistoryImportError('COMMIT_UNCERTAIN', 'History was activated, but durability could not be confirmed. Inspect the instance before restoring any backup.') from None
            return report
    except HistoryImportError:
        raise
    except (sqlite3.Error, ValueError, OverflowError):
        raise HistoryImportError('INVALID_DATABASE', 'Database could not be validated or migrated; original history and target were preserved.') from None
    except OSError:
        raise HistoryImportError('IO_ERROR', 'History import I/O failed. Check free space and permissions; retry while the instance is stopped.') from None
    finally:
        try:
            lock.unlink(missing_ok=True)
        except OSError:
            cleanup_warnings.append('staleImportLock')


def main():
    import sys
    global _CANCELLED
    def cancel(_signum, _frame):
        global _CANCELLED
        _CANCELLED = True
    signal.signal(signal.SIGTERM, cancel)
    options = json.loads(sys.stdin.read())
    try:
        with redirect_stdout(sys.stderr):
            report = import_history(options['sourceHome'], options['instanceHome'],
                                    snapshot_attempts=options.get('snapshotAttempts', 3),
                                    max_source_bytes=options.get('maxSourceBytes', 10 * 1024**3))
        print(json.dumps({'ok': True, 'report': report}))
    except HistoryImportError as error:
        print(json.dumps({'ok': False, 'code': error.code, 'message': str(error)}))
    except Exception:
        # Never leak sqlite SQL, message text, source paths or tracebacks through IPC.
        print(json.dumps({'ok': False, 'code': 'IMPORT_FAILED', 'message': 'History import failed before completion. Inspect the offline source with its matching Hermes version.'}))


if __name__ == '__main__':
    main()

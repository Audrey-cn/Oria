"""Quiesce an existing instance state.db between stop and reimport (closeout M1).

After the runtime is stopped, a reader-last close order or an abrupt exit can
leave state.db-wal / state.db-shm / state.db-journal behind; copyTarget's
fail-closed sidecar check then rejects the reimport with INSTANCE_BUSY even
though no process holds the database. This helper proves exclusivity and lets
SQLite do its own recovery/checkpoint so the leftovers are gone. It never
unlinks sidecars by hand, never creates or migrates the database, and fails
closed (INSTANCE_BUSY / INVALID_DATABASE / UNSAFE_PATH) whenever exclusivity
cannot be proven or the database identity changes. Hard-linked DB/WAL/SHM/journal files are rejected with UNSAFE_PATH before any SQLite connection.

Protocol: absolute paths travel on stdin as one JSON request line
({"db": ..., "deadlineMs": ..., "busyTimeoutMs": ...}); one tokens-only JSON
result line comes back on stdout. Nothing else is printed.
"""

import json
import os
import sqlite3
import stat
import sys
import time
from urllib.request import pathname2url

SIDECARS = ('state.db-wal', 'state.db-shm', 'state.db-journal')
LOCK = '.history-import.lock'


def emit(payload):
    sys.stdout.write(json.dumps(payload, sort_keys=True) + '\n')
    sys.stdout.flush()


def fail(code, entry='state.db'):
    emit({'ok': False, 'code': code, 'entry': entry})
    sys.exit(0)


def lstat_or_none(path):
    try:
        return os.lstat(path)
    except OSError:
        return None


def regular_or_none(path, entry):
    """lstat that fails closed on symlinks, non-regular files, and hard links.

    st_nlink != 1 is rejected before any SQLite connection so a checkpoint
    cannot truncate a WAL/DB that is also named outside the instance home.
    """
    info = lstat_or_none(path)
    if info is None:
        return None
    if stat.S_ISLNK(info.st_mode) or not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
        fail('UNSAFE_PATH', entry)
    return info


def locked_message(error):
    message = str(error).lower()
    return 'locked' in message or 'busy' in message


def corrupt_message(error):
    message = str(error).lower()
    return any(token in message for token in ('not a database', 'malformed', 'corrupt', 'encrypted'))


def main():
    try:
        request = json.loads(sys.stdin.readline() or '{}')
    except Exception:
        fail('UNSAFE_PATH')
    if not isinstance(request, dict):
        fail('UNSAFE_PATH')
    db = request.get('db')
    # state.db under one home only: no other basename, no relative paths.
    if not isinstance(db, str) or not os.path.isabs(db) or os.path.basename(db) != 'state.db':
        fail('UNSAFE_PATH')
    home = os.path.dirname(db)
    try:
        deadline_ms = int(request.get('deadlineMs', 5000))
    except Exception:
        deadline_ms = 5000
    try:
        busy_ms = int(request.get('busyTimeoutMs', 250))
    except Exception:
        busy_ms = 250
    deadline_ms = max(500, min(deadline_ms, 60000))
    busy_ms = max(50, min(busy_ms, 5000))
    deadline = time.monotonic() + deadline_ms / 1000.0
    busy_timeout = 'PRAGMA busy_timeout = %d' % busy_ms

    def check_lock():
        if lstat_or_none(os.path.join(home, LOCK)) is not None:
            fail('INSTANCE_BUSY', LOCK)

    def present_sidecars():
        present = []
        for name in SIDECARS:
            if regular_or_none(os.path.join(home, name), name) is not None:
                present.append(name)
        return present

    def check_identity(base):
        now = regular_or_none(db, 'state.db')
        if now is None or (now.st_dev, now.st_ino, now.st_nlink) != base:
            fail('INSTANCE_BUSY', 'state.db')

    info = regular_or_none(db, 'state.db')
    check_lock()
    if info is None:
        # Nothing to quiesce. Stray sidecars without the database are left to
        # copyTarget's fail-closed sidecar check as the last line of defense.
        emit({'ok': True})
        return
    # Sidecar safety before the first SQLite connection: a hard-linked WAL
    # would otherwise be truncated through its other name by checkpoint.
    present_sidecars()
    base = (info.st_dev, info.st_ino, info.st_nlink)
    check_identity(base)
    uri = 'file:' + pathname2url(db) + '?mode=rw'

    # Phase 1: prove exclusivity for real — BEGIN EXCLUSIVE must actually be
    # obtained and ended — then truncate the WAL with no open transaction and
    # check the checkpoint result (busy/log/checkpointed). BEGIN EXCLUSIVE alone
    # in WAL mode is not enough because readers can still hold the database.
    conn = None
    try:
        conn = sqlite3.connect(uri, uri=True, isolation_level=None, timeout=busy_ms / 1000.0)
        conn.execute(busy_timeout)
        conn.execute('PRAGMA locking_mode = EXCLUSIVE')
        while True:
            try:
                conn.execute('BEGIN EXCLUSIVE')
                conn.execute('COMMIT')
                break
            except sqlite3.OperationalError as error:
                if locked_message(error) and time.monotonic() < deadline:
                    time.sleep(0.02)
                    continue
                if locked_message(error):
                    fail('INSTANCE_BUSY', 'state.db')
                raise
        row = conn.execute('PRAGMA wal_checkpoint(TRUNCATE)').fetchone()
        # (busy, log, checkpointed): busy must clear and no frame may remain in
        # the log. log == -1 marks a non-WAL (rollback journal) database — the
        # checkpoint is not applicable there, never a failure.
        if row is not None and (row[0] != 0 or (row[1] >= 0 and row[1] != 0)):
            fail('INSTANCE_BUSY', 'state.db-wal')
    except sqlite3.DatabaseError as error:
        if locked_message(error):
            fail('INSTANCE_BUSY', 'state.db')
        # Corrupt/format errors keep their more specific diagnostic; every
        # other unexpected error fails closed as INSTANCE_BUSY.
        if corrupt_message(error):
            fail('INVALID_DATABASE', 'state.db')
        fail('INSTANCE_BUSY', 'state.db')
    except OSError:
        fail('INSTANCE_BUSY', 'state.db')
    finally:
        if conn is not None:
            try:
                conn.close()
            except Exception:
                pass
    check_identity(base)
    check_lock()

    # Phase 2: the exclusive connection's close can leave state.db-shm (and a
    # hot rollback journal recovers on its own schedule). A bounded loop of
    # normal open/read/close lets SQLite finish its recovery and drop the
    # sidecars; identity, the import lock and the sidecars are re-checked
    # between steps. Nothing is ever unlinked by hand.
    while True:
        check_lock()
        check_identity(base)
        present = present_sidecars()
        if not present:
            check_identity(base)
            check_lock()
            emit({'ok': True})
            return
        if time.monotonic() > deadline:
            fail('INSTANCE_BUSY', present[0])
        conn = None
        try:
            conn = sqlite3.connect(uri, uri=True, isolation_level=None, timeout=busy_ms / 1000.0)
            conn.execute(busy_timeout)
            conn.execute('PRAGMA schema_version').fetchone()
        except sqlite3.OperationalError as error:
            if locked_message(error) and time.monotonic() < deadline:
                time.sleep(0.02)
                continue
            fail('INSTANCE_BUSY', present[0])
        except sqlite3.DatabaseError as error:
            if corrupt_message(error):
                fail('INVALID_DATABASE', 'state.db')
            fail('INSTANCE_BUSY', present[0])
        except OSError:
            fail('INSTANCE_BUSY', present[0])
        finally:
            if conn is not None:
                try:
                    conn.close()
                except Exception:
                    pass
        time.sleep(0.02)


if __name__ == '__main__':
    try:
        main()
    except SystemExit:
        raise
    except Exception:
        # Any unexpected error fails closed without leaking its message.
        fail('INSTANCE_BUSY')

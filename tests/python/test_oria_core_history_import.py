"""Synthetic compatibility fixtures; never open a real user home."""
from contextlib import contextmanager
import hashlib
import importlib.util
import os
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
_test_home = tempfile.TemporaryDirectory(prefix='history-test-home-')
os.environ['ORIA_CORE_HOME'] = _test_home.name
sys.path.insert(0, str(ROOT / 'runtime/oria-engine'))
from oria_core_state import SessionDB
from oria_core_state_common import SCHEMA_SQL

spec = importlib.util.spec_from_file_location('history_import', ROOT / 'electron/modules/oria-engine/history-import.py')
history = importlib.util.module_from_spec(spec)
spec.loader.exec_module(history)


@contextmanager
def connection(path):
    conn = sqlite3.connect(path)
    try:
        with conn:
            yield conn
    finally:
        conn.close()


def tree(root):
    return {str(p.relative_to(root)): (p.stat().st_mode, p.stat().st_mtime_ns,
            hashlib.sha256(p.read_bytes()).hexdigest()) for p in root.rglob('*') if p.is_file()}


def fixture(home, version=32, sessions=None):
    home.mkdir(parents=True, exist_ok=True)
    db = SessionDB(home / 'state.db')
    result = db.import_sessions(sessions if sessions is not None else [
        {'id': 'parent', 'source': 'cli', 'started_at': 100, 'archived': 1,
         'title': 'old title', 'messages': [
             {'role': 'user', 'content': 'visible', 'timestamp': 101},
             {'role': 'assistant', 'content': 'compacted', 'timestamp': 102, 'active': 0, 'compacted': 1},
             {'role': 'assistant', 'content': 'rewound', 'timestamp': 103, 'active': 0, 'compacted': 0}]},
        {'id': 'child', 'source': 'cli', 'started_at': 104, 'parent_session_id': 'parent',
         'messages': [{'role': 'user', 'content': 'child', 'timestamp': 105}]}])
    assert result['ok'], result
    db.close()
    with connection(home / 'state.db') as conn:
        conn.execute('UPDATE schema_version SET version = ?', (version,))
        conn.execute("UPDATE sessions SET session_key = 'channel-owner', last_activity_description = 'working'")
        if version == 30:
            # Exercise actual additive reconciliation, not just a changed version stamp.
            conn.execute('ALTER TABLE sessions DROP COLUMN last_activity_provenance')
        if version == 31:
            conn.execute('ALTER TABLE sessions DROP COLUMN compression_failure_error')
    (home / 'sentinel').write_text('do not modify')


class HistoryTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name).resolve()
        self.source = self.root / 'native'
        self.target = self.root / 'instance'

    def tearDown(self):
        self.temp.cleanup()

    def test_versions_migrate_archive_flags_and_leave_source_unchanged(self):
        for version in (30, 31, 32):
            with self.subTest(version=version):
                source = self.root / f'native-{version}'
                target = self.root / f'instance-{version}'
                fixture(source, version)
                before = tree(source)
                report = history.import_history(source, target)
                self.assertEqual((report['importedSessions'], report['importedMessages']), (2, 4))
                self.assertEqual(tree(source), before)
                db = SessionDB(target / 'state.db')
                try:
                    self.assertEqual(db.get_session('child')['parent_session_id'], 'parent')
                    parent = db.get_session('parent')
                    self.assertEqual(parent['archived'], 1)
                    self.assertIsNone(parent['session_key'])
                    self.assertIsNone(parent['last_activity_description'])
                    messages = db.get_messages('parent', include_inactive=True)
                    self.assertEqual([(m['active'], m['compacted']) for m in messages], [(1, 0), (0, 1), (0, 0)])
                    db.append_message('child', 'assistant', 'continued')
                    self.assertTrue(db.delete_session('child'))
                finally:
                    db.close()

    def test_repeat_conflict_and_existing_history(self):
        fixture(self.source)
        fixture(self.target, sessions=[{'id': 'local', 'source': 'cli', 'started_at': 90,
                                      'messages': [{'role': 'user', 'content': 'keep', 'timestamp': 91}]}])
        first = history.import_history(self.source, self.target)
        self.assertTrue((self.target / first['backupRelativePath']).is_file())
        before_repeat = tree(self.target)
        again = history.import_history(self.source, self.target)
        self.assertEqual(tree(self.target), before_repeat)
        self.assertEqual((again['importedSessions'], again['skippedSessions'], again['conflictSessions']), (0, 2, 0))
        with connection(self.source / 'state.db') as conn:
            conn.execute("UPDATE messages SET content = 'changed' WHERE session_id = 'parent' AND active = 1")
        conflict = history.import_history(self.source, self.target)
        self.assertEqual(conflict['conflictSessions'], 1)
        with connection(self.target / 'state.db') as conn:
            self.assertEqual(conn.execute("SELECT content FROM messages WHERE session_id = 'parent' AND active = 1").fetchone()[0], 'visible')
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM sessions WHERE id = 'local'").fetchone()[0], 1)

    def test_unknown_version_and_same_version_capability_rejected(self):
        for mode in ('future', 'old', 'column', 'fts', 'table'):
            with self.subTest(mode=mode):
                source = self.root / mode
                fixture(source)
                with connection(source / 'state.db') as conn:
                    if mode in ('future', 'old'):
                        conn.execute('UPDATE schema_version SET version = ?', (33 if mode == 'future' else 29,))
                    elif mode == 'column':
                        conn.execute('ALTER TABLE messages ADD COLUMN future_semantics TEXT')
                    elif mode == 'fts':
                        conn.execute("INSERT OR REPLACE INTO state_meta VALUES ('fts_storage_version', '99')")
                    else:
                        conn.execute('CREATE TABLE future_runtime (id TEXT)')
                before = tree(source)
                with self.assertRaises(history.HistoryImportError) as error:
                    history.import_history(source, self.target)
                self.assertEqual(error.exception.code, 'UNSUPPORTED_SCHEMA')
                self.assertEqual(tree(source), before)
                self.assertFalse((self.target / 'state.db').exists())

    def test_failure_after_partial_merge_leaves_existing_db_identical(self):
        fixture(self.source)
        fixture(self.target, sessions=[{'id': 'local', 'source': 'cli', 'started_at': 90, 'messages': []}])
        # Sorted child imports first; malformed parent then fails validation.
        with connection(self.source / 'state.db') as conn:
            conn.execute("UPDATE messages SET role = '' WHERE session_id = 'parent'")
        before = tree(self.target)
        with self.assertRaises(history.HistoryImportError) as error:
            history.import_history(self.source, self.target)
        # Non-cap validation failures must not masquerade as cap refusals.
        self.assertEqual(error.exception.code, 'INVALID_HISTORY')
        self.assertEqual(tree(self.target), before)

    def test_oversized_session_bytes_rejected_with_session_limit(self):
        fixture(self.source)
        with connection(self.source / 'state.db') as conn:
            conn.execute("UPDATE messages SET content = ? WHERE session_id='parent' AND active=1",
                         ('x' * (6 * 1024 * 1024),))
        before = tree(self.source)
        with self.assertRaises(history.HistoryImportError) as error:
            history.import_history(self.source, self.target)
        self.assertEqual(error.exception.code, 'SESSION_LIMIT')
        self.assertFalse((self.target / 'state.db').exists())
        self.assertEqual(tree(self.source), before)

    def test_session_message_count_cap_rejected_with_session_limit(self):
        fixture(self.source)
        rows = [('parent', 'user', f'bulk-{index}', index)
                for index in range(SessionDB._IMPORT_MAX_MESSAGES_PER_SESSION + 1)]
        with connection(self.source / 'state.db') as conn:
            conn.executemany('INSERT INTO messages(session_id, role, content, timestamp) VALUES (?,?,?,?)', rows)
        with self.assertRaises(history.HistoryImportError) as error:
            history.import_history(self.source, self.target)
        self.assertEqual(error.exception.code, 'SESSION_LIMIT')
        self.assertFalse((self.target / 'state.db').exists())

    def test_upstream_session_json_cap_maps_to_session_limit(self):
        # The pre-check only sums message columns; a huge session field
        # (system_prompt) trips upstream's own JSON measure inside
        # import_sessions(). Cap-shaped refusals classify as SESSION_LIMIT,
        # never INVALID_HISTORY and never the shared SIZE_LIMIT code.
        fixture(self.source)
        with connection(self.source / 'state.db') as conn:
            conn.execute("UPDATE sessions SET system_prompt = ? WHERE id='parent'", ('p' * (6 * 1024 * 1024),))
        with self.assertRaises(history.HistoryImportError) as error:
            history.import_history(self.source, self.target)
        self.assertEqual(error.exception.code, 'SESSION_LIMIT')
        self.assertFalse((self.target / 'state.db').exists())

    def test_wal_snapshot_includes_uncheckpointed_messages_without_source_writes(self):
        fixture(self.source)
        writer = sqlite3.connect(self.source / 'state.db')
        try:
            writer.execute('PRAGMA journal_mode=WAL')
            writer.execute("INSERT INTO messages(session_id, role, content, timestamp) VALUES ('child','assistant','wal-only',106)")
            writer.commit()
            before = tree(self.source)
            report = history.import_history(self.source, self.target)
            self.assertEqual(report['importedMessages'], 5)
            self.assertEqual(tree(self.source), before)
        finally:
            writer.close()

    def test_orphans_and_corruption_are_rejected(self):
        fixture(self.source)
        with connection(self.source / 'state.db') as conn:
            conn.execute("INSERT INTO messages(session_id,role,content,timestamp) VALUES ('missing','user','orphan',1)")
        with self.assertRaises(history.HistoryImportError):
            history.import_history(self.source, self.target)
        self.assertFalse((self.target / 'state.db').exists())
        (self.source / 'state.db').write_bytes(b'corrupted')
        with self.assertRaises(history.HistoryImportError):
            history.import_history(self.source, self.target)

    def test_deleted_ids_are_not_resurrected(self):
        fixture(self.source)
        history.import_history(self.source, self.target)
        db = SessionDB(self.target / 'state.db')
        db.delete_session('child')
        db.close()
        result = history.import_history(self.source, self.target)
        self.assertEqual(result['retiredSessions'], 1)
        with connection(self.target / 'state.db') as conn:
            self.assertIsNone(conn.execute("SELECT id FROM sessions WHERE id = 'child'").fetchone())

    def test_title_collision_is_preserved_and_reimport_is_idempotent(self):
        fixture(self.source)
        fixture(self.target, sessions=[{'id': 'local', 'source': 'cli', 'started_at': 1,
                                      'title': 'old title', 'messages': []}])
        report = history.import_history(self.source, self.target)
        self.assertEqual(report['renamedTitles'], 1)
        with connection(self.target / 'state.db') as conn:
            title = conn.execute("SELECT title FROM sessions WHERE id='parent'").fetchone()[0]
            self.assertTrue(title.startswith('old title (imported '))
        again = history.import_history(self.source, self.target)
        self.assertEqual((again['skippedSessions'], again['conflictSessions']), (2, 0))

    def test_unknown_trigger_is_rejected_before_migration(self):
        fixture(self.source)
        with connection(self.source / 'state.db') as conn:
            conn.execute("CREATE TRIGGER future_history AFTER INSERT ON messages BEGIN UPDATE sessions SET title='future'; END")
        before = tree(self.source)
        with self.assertRaises(history.HistoryImportError) as error:
            history.import_history(self.source, self.target)
        self.assertEqual(error.exception.code, 'UNSUPPORTED_SCHEMA')
        self.assertEqual(tree(self.source), before)

    def test_continuously_changing_source_has_bounded_retries(self):
        fixture(self.source)
        original = history.file_digest
        writes = 0
        def moving_file(path, destination=None, **kwargs):
            nonlocal writes
            result = original(path, destination, **kwargs)
            if path == self.source / 'state.db':
                writes += 1
                with connection(path) as conn:
                    conn.execute('UPDATE sessions SET runtime_revision=?', (writes,))
            return result
        with patch.object(history, 'file_digest', side_effect=moving_file):
            with self.assertRaises(history.HistoryImportError) as error:
                history.import_history(self.source, self.target, snapshot_attempts=2)
        self.assertEqual(error.exception.code, 'SOURCE_BUSY')
        # One copy pass per attempt, plus one verify pass when the post-copy
        # mtime/size re-check misses the mutation (filesystem timestamp
        # granularity decides). Assert bounded retries, not an exact count —
        # the exact count was flaky on coarse-timestamp filesystems.
        self.assertGreaterEqual(writes, 2)
        self.assertLessEqual(writes, 4)
        self.assertFalse((self.target / 'state.db').exists())

    def test_cancellation_after_one_session_rolls_back_and_can_retry(self):
        fixture(self.source)
        fixture(self.target, sessions=[])
        before = tree(self.target)
        original = SessionDB.import_sessions
        def cancel_after_write(db, payload):
            result = original(db, payload)
            history._CANCELLED = True
            return result
        try:
            with patch.object(SessionDB, 'import_sessions', cancel_after_write):
                with self.assertRaises(history.HistoryImportError) as error:
                    history.import_history(self.source, self.target)
            self.assertEqual(error.exception.code, 'CANCELLED')
            self.assertEqual(tree(self.target), before)
        finally:
            history._CANCELLED = False
        self.assertEqual(history.import_history(self.source, self.target)['importedSessions'], 2)

    def test_conflicting_parent_is_detached_from_imported_child(self):
        fixture(self.source)
        fixture(self.target, sessions=[{'id': 'parent', 'source': 'cli', 'started_at': 1,
                                      'messages': [{'role': 'user', 'content': 'other parent', 'timestamp': 2}]}])
        report = history.import_history(self.source, self.target)
        self.assertEqual((report['conflictSessions'], report['detachedParents']), (1, 1))
        with connection(self.target / 'state.db') as conn:
            self.assertIsNone(conn.execute("SELECT parent_session_id FROM sessions WHERE id='child'").fetchone()[0])

    def test_publish_failure_preserves_target_and_private_backup(self):
        fixture(self.source)
        fixture(self.target, sessions=[])
        before = (self.target / 'state.db').read_bytes()
        with patch.object(history.os, 'replace', side_effect=OSError('disk fault')):
            with self.assertRaises(history.HistoryImportError) as error:
                history.import_history(self.source, self.target)
        self.assertEqual(error.exception.code, 'IO_ERROR')
        self.assertEqual((self.target / 'state.db').read_bytes(), before)
        backups = list((self.target / 'history-import-backups').glob('*.db'))
        self.assertEqual(len(backups), 1)
        self.assertEqual(backups[0].read_bytes(), before)
        self.assertEqual(backups[0].stat().st_mode & 0o777, 0o600)
        self.assertFalse((self.target / '.history-import.lock').exists())

    def test_imports_more_sessions_than_portability_batch_limit(self):
        fixture(self.source, sessions=[])
        db = SessionDB(self.source / 'state.db')
        try:
            for start, end in [(0, 500), (500, 503)]:
                result = db.import_sessions([{'id': f'batch-{index}', 'source': 'cli',
                                             'started_at': index, 'messages': []} for index in range(start, end)])
                self.assertTrue(result['ok'])
        finally:
            db.close()
        self.assertEqual(history.import_history(self.source, self.target)['importedSessions'], 503)
        self.assertEqual((self.target / 'state.db').stat().st_mode & 0o777, 0o600)
        self.assertEqual(self.target.stat().st_mode & 0o777, 0o700)

    def test_literal_json_text_is_not_deduplicated_with_plain_text(self):
        fixture(self.source)
        history.import_history(self.source, self.target)
        with connection(self.source / 'state.db') as conn:
            conn.execute("UPDATE messages SET content = ? WHERE session_id='parent' AND active=1", ('"visible"',))
        report = history.import_history(self.source, self.target)
        self.assertEqual((report['conflictSessions'], report['skippedSessions']), (1, 1))

    def test_cleanup_failure_after_commit_preserves_success_report(self):
        fixture(self.source)
        original_unlink = Path.unlink
        def fail_lock(path, *args, **kwargs):
            if path.name == '.history-import.lock':
                raise PermissionError('cannot remove lock')
            return original_unlink(path, *args, **kwargs)
        with patch.object(Path, 'unlink', fail_lock):
            report = history.import_history(self.source, self.target)
        self.assertEqual(report['importedSessions'], 2)
        self.assertIn('staleImportLock', report['cleanupWarnings'])
        self.assertTrue((self.target / 'state.db').exists())
        (self.target / '.history-import.lock').unlink()

    def test_temp_cleanup_failure_after_commit_preserves_success_report(self):
        fixture(self.source)
        original_rmtree = history.shutil.rmtree
        def fail_work(path, *args, **kwargs):
            if Path(path).name.startswith('.history-import-'):
                raise PermissionError('cannot clean private work dir')
            return original_rmtree(path, *args, **kwargs)
        with patch.object(history.shutil, 'rmtree', fail_work):
            report = history.import_history(self.source, self.target)
        self.assertEqual(report['importedSessions'], 2)
        self.assertIn('staleStagingDirectory', report['cleanupWarnings'])

    def test_target_open_and_source_symlink_refused(self):
        fixture(self.source)
        fixture(self.target)
        writer = sqlite3.connect(self.target / 'state.db')
        try:
            writer.execute('PRAGMA journal_mode=WAL')
            writer.execute('SELECT * FROM sessions').fetchall()
            with self.assertRaises(history.HistoryImportError) as error:
                history.import_history(self.source, self.target)
            self.assertEqual(error.exception.code, 'INSTANCE_BUSY')
        finally:
            writer.close()
        linked = self.root / 'linked'
        linked.mkdir()
        (linked / 'state.db').symlink_to(self.source / 'state.db')
        with self.assertRaises(history.HistoryImportError):
            history.import_history(linked, self.root / 'other')


if __name__ == '__main__':
    unittest.main()

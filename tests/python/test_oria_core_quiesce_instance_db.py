"""Hard-link refusals for the reimport quiesce helper (closeout M P1)."""
import json
import os
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
HELPER = (ROOT / 'electron/modules/oria-engine/quiesce-instance-db.py').read_text()
PYTHON = sys.executable


def run_helper(db, deadline_ms=500):
    return subprocess.run(
        [PYTHON, '-I', '-B', '-c', "exec(compile(%r, '<newcc-quiesce-instance-db>', 'exec'))" % HELPER],
        input=json.dumps({'db': str(db), 'deadlineMs': deadline_ms, 'busyTimeoutMs': 250}) + '\n',
        text=True,
        capture_output=True,
        timeout=15,
        check=False,
    )


def leave_wal(db):
    script = (
        "import os, sqlite3, sys\n"
        "conn = sqlite3.connect(sys.argv[1])\n"
        "conn.execute('PRAGMA journal_mode=WAL')\n"
        "conn.execute('CREATE TABLE t(x)')\n"
        "conn.execute('INSERT INTO t VALUES (7)')\n"
        "conn.commit()\n"
        "os._exit(0)\n"
    )
    subprocess.check_call([PYTHON, '-I', '-B', '-c', script, str(db)])


class QuiesceHardLinkTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='newcc-quiesce-hardlink-')
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.home = self.root / 'home'
        self.home.mkdir()
        self.db = self.home / 'state.db'

    def test_hard_linked_wal_is_rejected_before_checkpoint_and_bytes_stay(self):
        leave_wal(self.db)
        wal = self.home / 'state.db-wal'
        self.assertTrue(wal.is_file())
        outside = self.root / 'outside-wal'
        os.link(wal, outside)
        before = outside.read_bytes()
        self.assertGreater(len(before), 0)
        self.assertEqual(os.lstat(wal).st_nlink, 2)
        result = run_helper(self.db)
        payload = json.loads(result.stdout.strip().splitlines()[-1])
        self.assertEqual(payload, {'ok': False, 'code': 'UNSAFE_PATH', 'entry': 'state.db-wal'})
        self.assertEqual(outside.read_bytes(), before)
        self.assertEqual(wal.read_bytes(), before)
        self.assertEqual(os.lstat(wal).st_nlink, 2)

    def test_hard_linked_db_is_rejected_and_bytes_stay(self):
        conn = sqlite3.connect(self.db)
        conn.execute('PRAGMA journal_mode=WAL')
        conn.execute('CREATE TABLE t(x)')
        conn.execute('INSERT INTO t VALUES (7)')
        conn.commit()
        conn.close()
        outside = self.root / 'outside-db'
        os.link(self.db, outside)
        before = outside.read_bytes()
        self.assertEqual(os.lstat(self.db).st_nlink, 2)
        result = run_helper(self.db)
        payload = json.loads(result.stdout.strip().splitlines()[-1])
        self.assertEqual(payload, {'ok': False, 'code': 'UNSAFE_PATH', 'entry': 'state.db'})
        self.assertEqual(outside.read_bytes(), before)
        self.assertEqual(self.db.read_bytes(), before)
        self.assertEqual(os.lstat(self.db).st_nlink, 2)


if __name__ == '__main__':
    unittest.main()

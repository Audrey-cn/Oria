"""Real-subprocess gateway fixture for the closeout M1 composition tests.

Speaks the supervisor's NDJSON gateway protocol (one `gateway.ready` event,
then one result line per stdin request) and touches the instance state.db in
WAL mode so its exit order decides which SQLite sidecars a later reimport
finds:

  close       the writer is the only connection and closes last: state.db
              checkpoints cleanly and no sidecar is left behind
  reader-last the writer closes first and a read-only connection closes last,
              leaving state.db-wal / state.db-shm behind (the closeout M1 bug)
  abrupt      os._exit(0) with frames in the WAL, leaving both behind

argv: <home> <mode> [readyDelaySec]
"""

import json
import os
import sqlite3
import sys
import time

home = sys.argv[1]
mode = sys.argv[2]
ready_delay = float(sys.argv[3]) if len(sys.argv) > 3 else 0.3
db_path = os.path.join(home, 'state.db')

writer = sqlite3.connect(db_path, isolation_level=None)
writer.execute('PRAGMA busy_timeout = 5000')
writer.execute('PRAGMA journal_mode = WAL')
try:
    writer.execute('UPDATE schema_version SET version = version')
except sqlite3.Error:
    writer.execute('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER)')
    writer.execute('INSERT INTO schema_version VALUES (1)')
writer.commit()

reader = None
if mode == 'reader-last':
    reader = sqlite3.connect('file:' + db_path + '?mode=ro', uri=True)
    reader.execute('SELECT version FROM schema_version').fetchall()

time.sleep(ready_delay)
print(
    json.dumps(
        {
            'jsonrpc': '2.0',
            'method': 'event',
            'params': {
                'type': 'gateway.ready',
                'payload': {'skin': 'test', 'change_events': True},
            },
        }
    ),
    flush=True,
)
for line in sys.stdin:
    try:
        request = json.loads(line)
        print(json.dumps({'jsonrpc': '2.0', 'id': request.get('id'), 'result': {}}), flush=True)
    except Exception:
        pass

if mode == 'abrupt':
    os._exit(0)
writer.close()
if reader is not None:
    reader.close()

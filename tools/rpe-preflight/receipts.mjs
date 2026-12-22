import { execFileSync } from 'node:child_process';

export function receipts(file, version, basePython = process.env.ORIA_VERIFY_RPE_PYTHON) {
  const code = `import json,sys,sqlite3,pathlib
db=sqlite3.connect(pathlib.Path(sys.argv[1]).as_uri()+'?mode=ro',uri=True)
assert db.execute('PRAGMA user_version').fetchone()[0]==int(sys.argv[2])
assert db.execute('PRAGMA integrity_check').fetchall()==[('ok',)]
assert not db.execute('PRAGMA foreign_key_check').fetchall()
print(json.dumps(db.execute('SELECT operation_id, proposal_id, confirmation_id, run_id FROM rpe_operations ORDER BY operation_id').fetchall()))
db.close()`;
  return JSON.parse(
    execFileSync(basePython, ['-I', '-B', '-c', code, file, String(version)], { encoding: 'utf8' })
  );
}

import { execFile } from 'node:child_process';
import { link, lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { hash, MAX_WHEEL, version as versionSchema } from './component-catalog';
import { assertRpeMcpToolBoundary, buildRpeMcpServerConfig } from './mcp-connector';
import { createRpeHostCliRunner, RPE_PYTHON_FLAGS, rpePythonEnvironment } from './runner';

function check(valid: unknown, stage: string): asserts valid {
  if (!valid) throw new Error('RPE component check failed (' + stage + ').');
}

export function checkProbeDelivery(result: Record<string, unknown>, expected: string): void {
  const status = z
    .enum(['succeeded', 'failed', 'rejected', 'interrupted', 'cancelled', 'running'])
    .nullable()
    .catch(null)
    .parse(result.status);
  const run = result.run as Record<string, unknown> | undefined;
  const execution = result.execution_result as Record<string, unknown> | undefined;
  const error = (run?.error ?? execution?.error) as Record<string, unknown> | undefined;
  const stage = z
    .enum(['validate', 'plan', 'route', 'execute', 'verify', 'publish', 'complete'])
    .safeParse(run?.stage);
  const reportStage = stage.success ? stage.data : 'unknown';
  const code = z
    .enum([
      'harness_worker_error',
      'harness_parent_error',
      'invalid_request',
      'execution_failed',
      'harness_timeout',
      'execution_selection_changed',
    ])
    .safeParse(error?.code);
  const kind = z
    .enum([
      'JSONDecodeError',
      'UnicodeDecodeError',
      'ValueError',
      'RuntimeError',
      'AttributeError',
      'FileNotFoundError',
      'PermissionError',
      'OSError',
      'TypeError',
      'ImportError',
    ])
    .safeParse(error?.type);
  const diagnostic = `stage=${reportStage} code=${code.success ? code.data : 'unknown'} type=${kind.success ? kind.data : 'unknown'}`;
  const published = z.object({ published: z.literal(true) }).safeParse(result.artifact).success;
  const pathMatches = z.object({ path: z.literal(expected) }).safeParse(result.artifact).success;
  check(
    status === 'succeeded' && published && pathMatches,
    `delivery status=${status ?? 'unknown'} published=${published} pathMatches=${pathMatches} ${diagnostic}`
  );
}

function checkPaths(...paths: string[]) {
  check(
    paths.every((p) => path.isAbsolute(p) && !/\p{Cc}/u.test(p)),
    'path'
  );
}

async function inspect(file: string) {
  return lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
}

function run(python: string, cwd: string, args: string[], stage: string, stdin?: Buffer | string) {
  return new Promise<string>((resolve, reject) => {
    const child = execFile(
      python,
      [...RPE_PYTHON_FLAGS, ...args],
      {
        cwd,
        env: {
          ...rpePythonEnvironment(),
          HOME: cwd,
          USERPROFILE: cwd,
          TMPDIR: cwd,
          TEMP: cwd,
          TMP: cwd,
        },
        timeout: 30_000,
        killSignal: 'SIGKILL',
        maxBuffer: 2 * 1024 * 1024,
        windowsHide: true,
        shell: false,
        encoding: 'utf8',
      },
      (error, stdout) => {
        if (error) reject(new Error('RPE component check failed (' + stage + ').'));
        else resolve(stdout.trim());
      }
    );
    child.stdin?.on('error', () => {
      /* execFile handles an early exit. */
    });
    child.stdin?.end(stdin);
  });
}

// Only the caller's authenticated, pure Python artifact is eligible. Extract
// conventionally named source and distribution metadata into the NEW prefix.
// Never invoke a build backend, execute installer hooks or expand arbitrary paths.
const install = String.raw`
import base64, csv, email, hashlib, io, pathlib, re, stat, sys, sysconfig, zipfile
if not __debug__: sys.exit(1)
root, version, digest = sys.argv[1:]
root = pathlib.Path(root).resolve()
site = pathlib.Path(sysconfig.get_path('purelib')).resolve()
assert root == pathlib.Path(sys.prefix).resolve() != pathlib.Path(sys.base_prefix).resolve()
assert site.is_relative_to(root)
data = sys.stdin.buffer.read()
assert hashlib.sha256(data).hexdigest() == digest
dist = 'rpe_harness-' + version + '.dist-info/'
files = {}
seen = set()
with zipfile.ZipFile(io.BytesIO(data)) as archive:
    members = archive.infolist()
    assert len(members) <= 2048 and sum(m.file_size for m in members) <= 32*1024*1024
    for m in members:
        name = m.filename
        assert name == m.orig_filename and len(name) <= 240 and name.lower() not in seen
        seen.add(name.lower())
        assert stat.S_IFMT(m.external_attr >> 16) in (0, stat.S_IFREG)
        assert not m.external_attr & 0x410 and not m.flag_bits & 1
        assert m.compress_type in (zipfile.ZIP_DEFLATED, zipfile.ZIP_STORED)
        assert m.file_size <= 4*1024*1024 and not m.is_dir()
        assert not any(re.fullmatch(r'(?i)(con|prn|aux|nul|com[0-9]|lpt[0-9])', p.split('.')[0])
                       for p in name.split('/'))
        if name.startswith(dist):
            suffix = name[len(dist):]
            assert suffix in ('METADATA', 'RECORD', 'WHEEL', 'entry_points.txt', 'top_level.txt') or \
                re.fullmatch(r'licenses/[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*', suffix)
        else:
            assert re.fullmatch(r'rpe_harness/(?:[a-zA-Z_]\w*/)*[a-zA-Z_]\w*\.py', name, re.ASCII)
        files[name] = archive.read(m)
        assert len(files[name]) == m.file_size
assert {'rpe_harness/__init__.py','rpe_harness/__main__.py','rpe_harness/mcp_server.py'} <= files.keys()
meta = email.message_from_bytes(files[dist+'METADATA'])
whl = email.message_from_bytes(files[dist+'WHEEL'])
assert meta.get_all('Name') == ['rpe-harness'] and meta.get_all('Version') == [version]
assert whl.get_all('Root-Is-Purelib') == ['true'] and whl.get_all('Tag') == ['py3-none-any']
assert whl.get_all('Wheel-Version') == ['1.0']
record = dist+'RECORD'
remaining = set(files)
for name, encoded, size in csv.reader(io.StringIO(files[record].decode('utf-8'))):
    remaining.remove(name)
    if name == record:
        assert not encoded and not size
    else:
        token = base64.urlsafe_b64encode(hashlib.sha256(files[name]).digest()).rstrip(b'=')
        assert encoded == 'sha256=' + token.decode() and size == str(len(files[name]))
assert not remaining
for name, content in files.items():
    target = site / name
    assert target.resolve().is_relative_to(site)
    target.parent.mkdir(parents=True, exist_ok=True)
    with target.open('xb') as f:
        f.write(content)
`;

const verifyImports = String.raw`
import pathlib, sys, sysconfig, importlib.metadata as metadata
if not __debug__: sys.exit(1)
import rpe_harness, rpe_harness.host_api, rpe_harness.mcp_server
site = pathlib.Path(sysconfig.get_path('purelib')).resolve()
assert site.is_relative_to(pathlib.Path(sys.argv[1]).resolve())
for name, module in list(sys.modules.items()):
    if name == 'rpe_harness' or name.startswith('rpe_harness.'):
        assert pathlib.Path(module.__file__).resolve().is_relative_to(site / 'rpe_harness')
dist = metadata.distribution('rpe-harness')
assert pathlib.Path(dist.locate_file('')).resolve() == site
assert rpe_harness.__version__ == dist.version == sys.argv[2]
`;

function checkCapabilities(payload: unknown, version: string) {
  const result = z
    .object({
      schema_version: z.literal('rpe.host/v1'),
      version: z.literal(version),
      methods: z.array(z.string()),
      contracts: z.array(z.string()),
      contract_readiness: z.record(
        z.string(),
        z.object({ status: z.enum(['ready', 'unsupported', 'unavailable']) })
      ),
      automatic_confirmation: z.literal(false),
      automatic_execution: z.literal(false),
      trusted_confirmation_required: z.literal(true),
      mcp_stdio: z.literal(true),
    })
    .safeParse(payload);
  check(result.success, 'capabilities');
  const { methods, contracts, contract_readiness } = result.data;
  check(
    ['start', 'show', 'confirm', 'execute', 'cancel', 'reconcile', 'handoff'].every((m) =>
      methods.includes(m)
    ),
    'methods'
  );
  check(
    contracts.every((c) => contract_readiness[c]?.status) &&
      ['json.normalize', 'tabular.deduplicate'].every(
        (c) => contracts.includes(c) && contract_readiness[c]?.status === 'ready'
      ),
    'contracts'
  );
}

// The receipt is for a fixed synthetic job in an empty workspace only. No live
// ledger, external paths, user drafts or model-provided values enter the probe.
export async function verifyProbeDelivery(
  pythonPath: string,
  workspaceRoot: string,
  version: string,
  dbPath = path.join(workspaceRoot, 'host.sqlite'),
  isolated = false
) {
  const owner = 'oria-component-probe';
  const options = { pythonPath, sourceRoot: null };
  const host = createRpeHostCliRunner({ ...options, managedDbPath: dbPath });
  checkCapabilities(await host.runHostCommand(['capabilities'], { timeoutMs: 60_000 }), version);
  const config = await buildRpeMcpServerConfig({
    ...options,
    dbPath,
    owner,
    sessionId: 'probe',
    workspaceRoot,
  });
  const fixtures = [
    {
      capability: 'json.normalize',
      ext: 'json',
      source: '{"ok":true}\n',
      settings: { style: 'pretty' },
    },
    {
      capability: 'tabular.deduplicate',
      ext: 'csv',
      source: 'id,name\n1,A\n1,B\n2,C\n',
      settings: { key_columns: ['id'], keep: 'first' },
    },
  ];
  const tasks = fixtures.map(({ capability, ext, settings }) => {
    const task = 'Oria probe ' + capability;
    const execution = {
      input_path: path.join(workspaceRoot, 'in.' + ext),
      output_path: path.join(workspaceRoot, 'out.' + ext),
      ...settings,
    };
    const fields = [
      '/capability',
      '/constraints',
      ...Object.keys(execution).map((k) => '/execution/' + k),
    ];
    return {
      task,
      draft: {
        capability,
        constraints: [],
        unresolved: [],
        execution,
        requirements: [{ text: task, quote: task, fields }],
      },
    };
  });
  for (const [i, task] of tasks.entries())
    await writeFile(task.draft.execution.input_path, fixtures[i].source, { flag: 'wx' });
  const requests = [
    {
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: owner, version: '1' },
      },
    },
    { method: 'notifications/initialized' },
    { id: 2, method: 'tools/list' },
    { id: 3, method: 'tools/call', params: { name: 'rpe_capabilities', arguments: {} } },
    ...tasks.map((args, i) => ({
      id: 4 + i,
      method: 'tools/call',
      params: { name: 'rpe_start_task', arguments: args },
    })),
  ];
  const stdin = requests.map((r) => JSON.stringify({ jsonrpc: '2.0', ...r })).join('\n') + '\n';
  const stdout = await run(
    pythonPath,
    workspaceRoot,
    config.args.slice(RPE_PYTHON_FLAGS.length),
    'MCP',
    stdin
  );
  const replies = stdout.split(/\r?\n/).map((line, i) => {
    const response = JSON.parse(line);
    check(
      response.jsonrpc === '2.0' &&
        response.id === i + 1 &&
        response.result &&
        !response.error &&
        !response.result.isError,
      'MCP response'
    );
    return response.result;
  });
  check(
    replies.length === 3 + tasks.length && replies[0].serverInfo.version === version,
    'MCP version'
  );
  const names = z
    .array(z.object({ name: z.string() }))
    .parse(replies[1].tools)
    .map((t) => t.name);
  assertRpeMcpToolBoundary(names);
  check(
    ['rpe_capabilities', 'rpe_start_task', 'rpe_show_task', 'rpe_reconcile_task'].every((name) =>
      names.includes(name)
    ),
    'MCP tools'
  );
  checkCapabilities(replies[2].structuredContent, version);
  for (const [i, task] of tasks.entries()) {
    const { input_path, output_path } = task.draft.execution;
    const op = replies[i + 3].structuredContent;
    check(
      op.status === 'awaiting_confirmation' &&
        typeof op.operation_id === 'string' &&
        /^[0-9a-f]{32}$/.test(op.operation_id),
      'proposal'
    );
    const id = op.operation_id;
    const state = await host.runHostCommand(['show', id, '--owner', owner]);
    check(
      state.status === 'awaiting_confirmation' &&
        state.operation_id === id &&
        state.owner === owner &&
        isDeepStrictEqual(state.draft, task.draft) &&
        state.confirmation_id === null &&
        state.run_id === null &&
        !(await inspect(output_path)) &&
        state.digest === op.digest &&
        state.generation === 1 &&
        typeof state.digest === 'string' &&
        /^[0-9a-f]{64}$/.test(state.digest),
      'approval state'
    );
    const confirmed = await host.runHostCommand([
      'confirm',
      id,
      '--owner',
      owner,
      '--generation',
      '1',
      '--digest',
      state.digest,
      '--trusted-action',
    ]);
    check(
      confirmed.status === 'confirmed' &&
        confirmed.operation_id === id &&
        confirmed.digest === state.digest &&
        typeof confirmed.confirmation_id === 'string' &&
        !(await inspect(output_path)),
      'confirmation'
    );
    const result = await host.runHostCommand([
      'execute',
      id,
      '--owner',
      owner,
      '--confirmation-id',
      confirmed.confirmation_id,
    ]);
    checkProbeDelivery(result, output_path);
    for (const file of [input_path, output_path]) {
      const entry = await inspect(file);
      check(entry?.isFile() && entry.size < 4096, 'probe file');
    }
    const value = (await readFile(output_path, 'utf8')).replaceAll('\r\n', '\n').trim();
    check(
      (await readFile(input_path, 'utf8')) === fixtures[i].source &&
        (fixtures[i].ext === 'json'
          ? /^\{\n\s+"ok": true\n\}$/.test(value)
          : value === 'id,name\n1,A\n2,C'),
      'output'
    );
  }
  check(
    (await snapshotRpeDatabase({
      basePython: pythonPath,
      dbPath,
      backupPath: path.join(workspaceRoot, 'copy.sqlite'),
      isolated,
    })) === 'ready',
    'ledger'
  );
}

export async function prepareRpeComponent(input: {
  basePython: string;
  directory: string;
  wheel: Buffer;
  isolated?: boolean;
  version: string;
  sha256: string;
}): Promise<string> {
  const { basePython, directory, wheel, version, sha256 } = input;
  checkPaths(basePython, directory);
  check(
    versionSchema.safeParse(version).success && wheel.length <= MAX_WHEEL && hash(wheel) === sha256,
    'artifact'
  );
  // Never take ownership of an existing directory, even on cleanup.
  await mkdir(directory, { mode: 0o700 });
  try {
    const probe = await realpath(await mkdtemp(path.join(directory, '.probe-')));
    await run(
      basePython,
      probe,
      ['-m', 'venv', '--without-pip', '--system-site-packages', directory],
      'venv'
    );
    const python = path.join(
      directory,
      process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python'
    );
    await run(python, probe, ['-c', install, directory, version, sha256], 'wheel', wheel);
    await run(python, probe, ['-c', verifyImports, directory, version], 'imports');
    await verifyProbeDelivery(python, probe, version, undefined, input.isolated);
    await rm(probe, { recursive: true, force: true, maxRetries: 3 });
    return python;
  } catch (error) {
    await rm(directory, { recursive: true, force: true, maxRetries: 3 });
    throw error;
  }
}

// HostAPI construction and even show_task() can migrate or repair the ledger.
// Use only SQLite here. Probe and backup share a read transaction, including WAL.
const snapshot = String.raw`
import hashlib, json, pathlib, sqlite3, sys
from contextlib import closing
terminal = {'succeeded','rejected','failed','interrupted','cancelled'}

def receipt(raw, identity, schema):
    data = raw.encode() if isinstance(raw, str) else raw
    if hashlib.sha256(data).hexdigest() != identity:
        raise ValueError()
    doc = json.loads(data)
    if doc['schema_version'] != schema:
        raise ValueError()
    return doc

def inspect_ledger(db, pending):
    expected = int(sys.argv[4])
    if db.execute('PRAGMA user_version').fetchone()[0] != expected:
        return False
    names = [row[1] for row in db.execute('PRAGMA table_info(rpe_proposal_executions)')]
    fields = ['confirmation_id','event_id','result']
    if expected:
        fields += ['claimant','lease','admitted_at']
        if names != fields or db.execute(
            "SELECT 1 FROM rpe_proposal_executions WHERE result IS NULL OR lease IS NOT 'completed' LIMIT 1"
        ).fetchone():
            return False
    elif names != fields:
        return False
    tables = {r[0] for r in db.execute("SELECT name FROM sqlite_schema WHERE type='table'")}
    if not {'runs','events','rpe_operations','rpe_proposals','rpe_confirmations','rpe_proposal_executions'} <= tables:
        return False
    if 'recovery_attempts' in tables and db.execute("""
        SELECT 1 FROM recovery_attempts a LEFT JOIN runs r ON r.run_id=a.retry_run_id
        WHERE r.run_id IS NULL LIMIT 1""").fetchone():
        return False
    for status, in db.execute('SELECT status FROM runs'):
        if status not in terminal:
            return False
    # An orphan may represent a crash between separate durable writes. Neither
    # absence of a link nor a completed run proves that an admitted worker exited.
    for table, field, parent in [
        ('rpe_proposals','proposal_id','rpe_operations'),
        ('rpe_confirmations','proposal_id','rpe_operations'),
        ('rpe_proposal_executions','confirmation_id','rpe_confirmations'),
    ]:
        if db.execute(f'SELECT 1 FROM {table} a LEFT JOIN {parent} b USING({field}) '
                      f'WHERE b.{field} IS NULL LIMIT 1').fetchone():
            return False
    rows = db.execute("""
        SELECT o.cancelled,o.proposal_id,p.document,o.confirmation_id,c.confirmation_id,
               c.document,x.event_id,x.result,o.run_id,r.status,o.operation_id,x.confirmation_id
        FROM rpe_operations o
        LEFT JOIN rpe_proposals p ON p.proposal_id=o.proposal_id
        LEFT JOIN rpe_confirmations c ON c.proposal_id=o.proposal_id
        LEFT JOIN rpe_proposal_executions x ON x.confirmation_id=c.confirmation_id
        LEFT JOIN runs r ON r.run_id=o.run_id
    """)
    for cancelled,pid,doc,link,cid,approval,event,result,run,status,oid,admitted in rows:
        proposal = receipt(doc,pid,'rpe.proposal/v1')
        if cancelled not in (0,1) or cid != link:
            return False
        if cid is None:
            if run is not None or proposal['status'] not in (
                'awaiting_confirmation','needs_context','unsupported'):
                return False
            if not cancelled:
                pending.append(oid)
            continue
        confirmed = receipt(approval,cid,'rpe.confirmation/v1')
        if (proposal['status'] != 'awaiting_confirmation' or confirmed['status'] != 'confirmed'
                or confirmed['proposal_id'] != pid):
            return False
        # Only a confirmation with no admission can be isolated. A NULL worker
        # receipt after admission still blocks the entire runtime.
        if not cancelled and admitted is None and run is None:
            pending.append(oid)
            continue
        if event != 'review-'+cid or not result:
            return False
        outcome = json.loads(result)
        if (outcome['status'] not in terminal or outcome['confirmation_id'] != cid
                or outcome['proposal_id'] != pid or outcome['worker_cleanup']['cleanup_complete'] is not True
                or (cancelled and outcome['status'] != 'cancelled')):
            return False
        if run is not None:
            if outcome.get('run_id') != run or status != outcome['status']:
                return False
        elif outcome.get('run_id') or outcome['status'] == 'succeeded':
            return False
    return True

source, target = map(pathlib.Path, sys.argv[1:3])
pending = []
with closing(sqlite3.connect(source.as_uri()+'?mode=ro', uri=True, timeout=2)) as db:
    db.execute('PRAGMA query_only=ON')
    db.execute('PRAGMA trusted_schema=OFF')
    db.execute('BEGIN')
    try:
        ready = inspect_ledger(db, pending)
    except (sqlite3.Error, KeyError, TypeError, ValueError, RecursionError):
        ready = False
    if not ready or (pending and sys.argv[3] != 'upgrade'):
        print('busy')
        sys.exit(0)
    if pending:
        if db.execute('PRAGMA integrity_check').fetchall() != [('ok',)] or db.execute('PRAGMA foreign_key_check').fetchone():
            raise ValueError()
        print(json.dumps(pending))
        sys.exit(0)
    target.touch(mode=0o600, exist_ok=False)
    with closing(sqlite3.connect(target)) as output:
        db.backup(output)
        output.execute('PRAGMA trusted_schema=OFF')
        if output.execute('PRAGMA integrity_check').fetchall() != [('ok',)] or output.execute('PRAGMA foreign_key_check').fetchone():
            raise ValueError()
print('ready')
`;

export async function snapshotRpeDatabase(input: {
  basePython: string;
  dbPath: string;
  backupPath: string;
  isolated?: boolean;
  // A normal switch always stays busy. Only an app upgrade records idle, unrun proposals.
  onPending?: (ids: string[]) => void;
}): Promise<'empty' | 'ready' | 'busy'> {
  const { basePython, dbPath, backupPath } = input;
  checkPaths(basePython, dbPath, backupPath);
  const source = await inspect(dbPath);
  if (!source) return 'empty';
  if (!source.isFile() || source.size === 0) return 'busy';
  const staging = await mkdtemp(path.join(path.dirname(backupPath), '.snapshot-'));
  try {
    const file = path.join(staging, 'snapshot.sqlite');
    const mode = input.onPending ? 'upgrade' : 'switch';
    const status = await run(
      basePython,
      staging,
      ['-c', snapshot, dbPath, file, mode, input.isolated ? '1' : '0'],
      'snapshot'
    );
    if (input.onPending && status.startsWith('[')) {
      const ids = z
        .array(z.string().regex(/^[0-9a-f]{32}$/))
        .min(1)
        .parse(JSON.parse(status));
      input.onPending(ids);
      return 'busy';
    }
    if (status === 'busy') return 'busy';
    check(status === 'ready', 'snapshot');
    // Publish a finished file exclusively, never replace an existing backup.
    await link(file, backupPath);
    return 'ready';
  } finally {
    await rm(staging, { recursive: true, force: true, maxRetries: 3 });
  }
}

// A structurally valid destination can still be the wrong generation. Compare
// identities inside SQLite read transactions, without returning user rows to JS.
export async function checkCopiedReceipts(
  python: string,
  source: string,
  target: string,
  fromVersion: 0 | 1
) {
  checkPaths(python, source, target);
  check(
    source !== target && (await inspect(source))?.isFile() && (await inspect(target))?.isFile(),
    'ledger pair'
  );
  const compare = String.raw`
import itertools, pathlib, sqlite3, sys
from contextlib import closing
def connect(name, version, sealed=False):
    # Only the closed backup produced by sqlite3.backup has no outstanding WAL.
    # Plain mode=ro would create -wal and -shm beside this archived snapshot.
    uri = pathlib.Path(name).as_uri()+'?mode=ro'
    if sealed:
        uri += '&immutable=1'
    db = sqlite3.connect(uri, uri=True, timeout=2)
    db.execute('PRAGMA query_only=ON')
    db.execute('PRAGMA trusted_schema=OFF')
    db.execute('BEGIN')
    if db.execute('PRAGMA user_version').fetchone()[0] != version:
        raise ValueError()
    return db
query = 'SELECT operation_id,proposal_id,confirmation_id,run_id,cancelled FROM rpe_operations ORDER BY operation_id'
with closing(connect(sys.argv[1], int(sys.argv[3]), sealed=True)) as before, closing(connect(sys.argv[2], 1)) as after:
    for left, right in itertools.zip_longest(before.execute(query), after.execute(query)):
        if left != right:
            raise ValueError()
print('matched')
`;
  check(
    (await run(
      python,
      path.dirname(target),
      ['-c', compare, source, target, String(fromVersion)],
      'ledger continuity'
    )) === 'matched',
    'ledger continuity'
  );
}

// Only the signed candidate can open the new generation. The old interpreter
// remains paired with its original path even when a candidate cannot restart.
export async function prepareLedger(
  python: string,
  source: string | null,
  target: string,
  fromVersion: 0 | 1
) {
  const cwd = path.dirname(target);
  checkPaths(python, target);
  check(!(await inspect(target)), 'ledger destination');
  if (source) {
    checkPaths(source);
    const receipt = JSON.parse(
      await run(
        python,
        cwd,
        ['-m', 'rpe_harness', 'snapshot', '--db', source, '--out', target, '--upgrade-copy'],
        'migration'
      )
    );
    check(
      receipt.status === 'ok' && receipt.from_version === fromVersion && receipt.user_version === 1,
      'migration'
    );
  } else {
    await run(
      python,
      cwd,
      ['-c', 'import sys; from rpe_harness.host_api import HostAPI; HostAPI(sys.argv[1])', target],
      'initialize'
    );
  }
  await checkGeneration(python, target);
  if (source) await checkCopiedReceipts(python, source, target, fromVersion);
}

export async function checkGeneration(python: string, target: string) {
  checkPaths(python, target);
  check((await inspect(target))?.isFile(), 'missing generation');
  const report = JSON.parse(
    await run(
      python,
      path.dirname(target),
      ['-m', 'rpe_harness', 'doctor', '--db', target],
      'generation'
    )
  );
  check(
    report.status === 'ok' &&
      report.integrity === 'ok' &&
      report.execution_layout === 'current' &&
      report.user_version === 1,
    'generation'
  );
}

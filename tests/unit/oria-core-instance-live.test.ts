import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, lstat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { OriaCoreRuntimeSupervisor } from '../../electron/modules/oria-engine/supervisor';
import { OriaCoreRestSidecar } from '../../electron/modules/oria-engine/rest-sidecar';
import { OriaCoreOpsRunner } from '../../electron/modules/oria-engine/ops-runner';
import { resolveNewCCOriaCoreInstance } from '../../electron/modules/oria-engine/instance';
import { sanitizeOriaCorePythonEnvironment } from '../../electron/modules/oria-engine/python-env';
import type { OriaCoreProcessFactory } from '../../electron/modules/oria-engine/process-factory';
import { hostPythonExecutable, hostRuntimeAvailable } from './helpers/oria-core-host-python';

const sourceRoot = path.resolve('runtime/oria-engine');
const pythonExecutable = hostPythonExecutable!;
// The suite runs two cold gateways and REST alongside other Python integration files.
// The canonical bridge has its own 45 s deadline, inside the supervisor's timeout;
// raising only readinessTimeoutMs leaves `Gateway starting: deadline` unchanged.
// Adapt that deadline in this test's child only, preserving the real launch/handshake.
const startupTimeoutMs = 180_000;
const gatewayProcessFactory: OriaCoreProcessFactory = {
  spawn(command, args, options) {
    const childArgs = args.includes('oria_desktop_gateway')
      ? [
          '-I',
          '-c',
          [
            'import runpy',
            'import oria_core_cli.gateway_runtime as runtime',
            'ensure = runtime.ensure_gateway_runtime',
            `runtime.ensure_gateway_runtime = lambda *a, **kw: ensure(*a, **(kw | {"timeout": ${startupTimeoutMs / 1000}}))`,
            'runpy.run_module("oria_desktop_gateway", run_name="__main__")',
          ].join('; '),
          ...args.slice(args.indexOf('oria_desktop_gateway') + 1),
        ]
      : args;
    return spawn(command, childArgs, { ...options, stdio: ['pipe', 'pipe', 'pipe'] });
  },
};
async function snapshot(root: string): Promise<Record<string, unknown>> {
  const result: Record<string, unknown> = {};
  async function visit(dir: string) {
    for (const name of (await readdir(dir)).sort()) {
      const file = path.join(dir, name);
      const stat = await lstat(file);
      result[path.relative(root, file)] = {
        mode: stat.mode,
        mtime: stat.mtimeMs,
        size: stat.size,
        hash: stat.isFile()
          ? createHash('sha256')
              .update(await readFile(file))
              .digest('hex')
          : null,
      };
      if (stat.isDirectory()) await visit(file);
    }
  }
  await visit(root);
  return result;
}

async function exited(child: ChildProcessWithoutNullStreams): Promise<number | null> {
  if (child.exitCode !== null || child.signalCode !== null) return child.exitCode;
  const [code] = (await once(child, 'exit')) as [number | null];
  return code;
}

/** Line-based JSON reader for a child's stdout; fails with the child's stderr if it dies early. */
function attachJsonLines(child: ChildProcessWithoutNullStreams) {
  const ready: string[] = [];
  const waiters: Array<(line: string) => void> = [];
  let outBuffer = '';
  let errText = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    outBuffer += chunk;
    for (;;) {
      const newline = outBuffer.indexOf('\n');
      if (newline < 0) break;
      const line = outBuffer.slice(0, newline);
      outBuffer = outBuffer.slice(newline + 1);
      const waiter = waiters.shift();
      if (waiter) waiter(line);
      else if (line.trim()) ready.push(line);
    }
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk: string) => {
    errText += chunk;
  });
  const nextLine = (): Promise<string> =>
    ready.length > 0
      ? Promise.resolve(ready.shift()!)
      : new Promise<string>((resolve, reject) => {
          waiters.push(resolve);
          void exited(child).then((code) =>
            reject(new Error(`child exited ${code} before emitting a line; stderr: ${errText}`))
          );
        });
  const nextJson = async (): Promise<Record<string, unknown>> => JSON.parse(await nextLine());
  return { nextJson, stderr: () => errText };
}

describe.skipIf(!hostRuntimeAvailable)('real Hermes instance sentinel', () => {
  it('boots gateway and REST, writes backup, and leaves simulated native source unchanged', async () => {
    await mkdir(path.resolve('test-results/stage1'), { recursive: true });
    const root = await mkdtemp(path.resolve('test-results/stage1/sentinel-'));
    const native = path.join(root, 'account', '.hermes');
    await mkdir(path.join(native, 'locks'), { recursive: true });
    await writeFile(path.join(native, 'sentinel.txt'), 'native-do-not-touch');
    await writeFile(path.join(native, 'config.yaml'), 'model:\n  default: synthetic-sentinel\n');
    const before = await snapshot(native);
    const instance = resolveNewCCOriaCoreInstance({
      environment: {},
      userDataPath: path.join(root, 'userData'),
    });
    const paths = {
      sourceRoot,
      pythonExecutable,
      workingDirectory: sourceRoot,
      manifestPath: path.resolve('runtime/engine-manifest.json'),
    };
    const environment = {
      PATH: process.env.PATH,
      HOME: path.join(root, 'account'),
      XDG_CONFIG_HOME: path.join(root, 'config'),
      XDG_CACHE_HOME: path.join(root, 'cache'),
      ORIA_CORE_HOME: native,
      ORIA_CORE_GATEWAY_LOCK_DIR: path.join(native, 'locks'),
      ORIA_CORE_SHARED_AUTH_DIR: native,
    };
    const supervisor = new OriaCoreRuntimeSupervisor({
      paths,
      instance,
      environment,
      identity: { version: 'sentinel', commit: 'sentinel' },
      processFactory: gatewayProcessFactory,
      autoRestart: false,
      readinessTimeoutMs: startupTimeoutMs + 30_000,
    });
    const sidecar = new OriaCoreRestSidecar({
      paths,
      instance,
      environment,
      readinessTimeoutMs: startupTimeoutMs + 30_000,
    });
    const ops = new OriaCoreOpsRunner({ paths, instance, environment });
    const secondInstance = resolveNewCCOriaCoreInstance({
      environment: {},
      userDataPath: path.join(root, 'second-userData'),
    });
    const second = new OriaCoreRuntimeSupervisor({
      paths,
      instance: secondInstance,
      environment,
      identity: { version: 'sentinel', commit: 'sentinel' },
      processFactory: gatewayProcessFactory,
      autoRestart: false,
      readinessTimeoutMs: startupTimeoutMs + 30_000,
    });

    try {
      expect((await supervisor.start()).state).toBe('ready');
      await supervisor.request('session.list', {});
      expect((await second.start()).state).toBe('ready');
      await second.request('session.list', {});
      expect(secondInstance.gatewayLockDir).not.toBe(instance.gatewayLockDir);
      expect((await sidecar.getEndpoint()).baseUrl).toMatch(/^http:\/\/127\.0\.0\.1:/);
      const status = ops.start('backup');
      expect(status.archive?.startsWith(instance.backupDir + path.sep)).toBe(true);
      await vi.waitFor(() => expect(ops.status('backup').running).toBe(false), { timeout: 90_000 });
      expect(ops.status('backup').exitCode).toBe(0);
      expect(existsSync(status.archive!)).toBe(true);
      expect(existsSync(path.join(instance.home, 'state.db'))).toBe(true);
    } finally {
      await ops.stop();
      await sidecar.stop();
      await supervisor.stop();
      if (second.getStatus().state === 'ready') await second.request('session.list', {});
      await second.stop();
      // Both bridges have disconnected. Reap only this sentinel's detached owners.
      await Promise.all(
        [instance, secondInstance].map((owned) =>
          promisify(execFile)(pythonExecutable, ['-I', '-m', 'oria_desktop_gateway', '--drain'], {
            cwd: sourceRoot,
            env: sanitizeOriaCorePythonEnvironment(environment, owned),
            timeout: 47_000,
          })
        )
      );
    }
    expect(await snapshot(native)).toEqual(before);
    await writeFile(
      path.join(root, 'PASS.json'),
      JSON.stringify({ gateway: 'ready', backup: 'created', native: 'unchanged' })
    );
    // Keep evidence until the next explicit test-results cleanup.
  }, 720_000);
});

describe.skipIf(!hostRuntimeAvailable)('real Hermes Python launch isolation', () => {
  it('creates child temp files in the instance scratch even when TMPDIR points at the native sentinel', async () => {
    await mkdir(path.resolve('test-results/stage1'), { recursive: true });
    const root = await mkdtemp(path.resolve('test-results/stage1/tmproute-'));
    const native = path.join(root, 'account', '.hermes');
    const nativeScratch = path.join(native, 'cache', 'scratch');
    await mkdir(nativeScratch, { recursive: true });
    await writeFile(path.join(native, 'sentinel.txt'), 'native-do-not-touch');
    const before = await snapshot(native);
    const instance = resolveNewCCOriaCoreInstance({
      environment: {},
      userDataPath: path.join(root, 'userData'),
    });
    // 模拟原生 Hermes 会话继承的环境：临时目录与 marker 都指向原生哨兵 scratch。
    const environment = sanitizeOriaCorePythonEnvironment(
      {
        PATH: process.env.PATH,
        HOME: path.join(root, 'account'),
        ORIA_CORE_HOME: native,
        ORIA_CORE_GATEWAY_LOCK_DIR: path.join(native, 'locks'),
        ORIA_CORE_SCRATCH_DIR: nativeScratch,
        TMPDIR: nativeScratch,
        TMP: nativeScratch,
        TEMP: nativeScratch,
      },
      instance
    );
    const probe = [
      'import json, sys, tempfile',
      'out = {}',
      'out["gettempdir"] = tempfile.gettempdir()',
      'first = tempfile.NamedTemporaryFile(delete=False)',
      'out["named"] = first.name',
      'first.close()',
      'out["mkdtemp"] = tempfile.mkdtemp()',
      'sys.path.insert(0, sys.argv[1])',
      'import oria_core_constants',
      'out["bootHook"] = oria_core_constants.export_scratch_tmp_env()',
      'second = tempfile.NamedTemporaryFile(delete=False)',
      'out["afterBoot"] = second.name',
      'second.close()',
      'print(json.dumps(out))',
    ].join('\n');
    const child = spawn(pythonExecutable, ['-c', probe, sourceRoot], {
      env: environment,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const io = attachJsonLines(child);
    try {
      const out = await io.nextJson();
      expect(out.gettempdir).toBe(instance.scratchDir);
      for (const key of ['named', 'mkdtemp', 'afterBoot']) {
        expect(String(out[key]).startsWith(instance.scratchDir + path.sep)).toBe(true);
        expect(String(out[key]).startsWith(native)).toBe(false);
      }
      expect(out.bootHook).toBe(true);
      await exited(child);
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }
    expect(await snapshot(native)).toEqual(before);
  }, 120_000);

  it('lets two instances hold the same logical lock while rejecting a second holder and isolating releases', async () => {
    await mkdir(path.resolve('test-results/stage1'), { recursive: true });
    const root = await mkdtemp(path.resolve('test-results/stage1/locks-'));
    const native = path.join(root, 'account', '.hermes');
    const nativeLocks = path.join(native, 'locks');
    await mkdir(nativeLocks, { recursive: true });
    await writeFile(path.join(native, 'sentinel.txt'), 'native-do-not-touch');
    await writeFile(path.join(nativeLocks, 'sentinel.lock'), 'native-lock-do-not-touch');
    const before = await snapshot(native);
    const hostile = {
      PATH: process.env.PATH,
      HOME: path.join(root, 'account'),
      ORIA_CORE_HOME: native,
      ORIA_CORE_GATEWAY_LOCK_DIR: nativeLocks,
    };
    const instanceA = resolveNewCCOriaCoreInstance({
      environment: {},
      userDataPath: path.join(root, 'userData'),
    });
    const instanceB = resolveNewCCOriaCoreInstance({
      environment: {},
      userDataPath: path.join(root, 'second-userData'),
    });
    const envA = sanitizeOriaCorePythonEnvironment(hostile, instanceA);
    const envB = sanitizeOriaCorePythonEnvironment(hostile, instanceB);
    // 真实 host 锁竞争：claim_host_lock 走 flock，锁文件为 <lockDir>/host-gateway.lock。
    const driver = [
      'import json, sys',
      'sys.path.insert(0, sys.argv[1])',
      'from gateway.host_rendezvous import claim_host_lock, release_host_lock, owns_host_lock',
      'action = sys.argv[2]',
      'outcome, error = claim_host_lock("gateway")',
      'print(json.dumps({"event": "claim", "outcome": outcome.value, "owns": owns_host_lock("gateway")}), flush=True)',
      'if action == "hold":',
      '    sys.stdin.readline()',
      '    release_host_lock("gateway")',
      '    print(json.dumps({"event": "release", "owns": owns_host_lock("gateway")}), flush=True)',
    ].join('\n');
    const spawnDriver = (env: NodeJS.ProcessEnv, action: 'hold' | 'once') => {
      const child = spawn(pythonExecutable, ['-c', driver, sourceRoot, action], {
        env,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      return { child, io: attachJsonLines(child) };
    };
    const children: ChildProcessWithoutNullStreams[] = [];
    const spawnHold = (env: NodeJS.ProcessEnv) => {
      const handle = spawnDriver(env, 'hold');
      children.push(handle.child);
      return handle;
    };
    const claimOnce = async (env: NodeJS.ProcessEnv) => {
      const handle = spawnDriver(env, 'once');
      children.push(handle.child);
      const claim = await handle.io.nextJson();
      await exited(handle.child);
      return claim;
    };
    try {
      const a = spawnHold(envA);
      const aClaim = await a.io.nextJson();
      expect(aClaim).toEqual({ event: 'claim', outcome: 'acquired', owns: true });
      // 实际锁位置在实例锁目录，原生锁目录始终不产生 host 锁文件。
      expect(existsSync(path.join(instanceA.gatewayLockDir, 'host-gateway.lock'))).toBe(true);
      expect(existsSync(path.join(nativeLocks, 'host-gateway.lock'))).toBe(false);

      const b = spawnHold(envB);
      const bClaim = await b.io.nextJson();
      expect(bClaim).toEqual({ event: 'claim', outcome: 'acquired', owns: true });
      expect(existsSync(path.join(instanceB.gatewayLockDir, 'host-gateway.lock'))).toBe(true);

      // 同实例第二个持有者被拒。
      const cClaim = await claimOnce(envA);
      expect(cClaim).toEqual({ event: 'claim', outcome: 'held-by-other', owns: false });

      // 释放实例 A 不影响实例 B。
      a.child.stdin.write('\n');
      const aRelease = await a.io.nextJson();
      expect(aRelease).toEqual({ event: 'release', owns: false });
      await exited(a.child);
      const dClaim = await claimOnce(envA);
      expect(dClaim.outcome).toBe('acquired');
      const eClaim = await claimOnce(envB);
      expect(eClaim).toEqual({ event: 'claim', outcome: 'held-by-other', owns: false });

      b.child.stdin.write('\n');
      const bRelease = await b.io.nextJson();
      expect(bRelease).toEqual({ event: 'release', owns: false });
      await exited(b.child);
      const fClaim = await claimOnce(envB);
      expect(fClaim.outcome).toBe('acquired');
      expect(existsSync(path.join(nativeLocks, 'host-gateway.lock'))).toBe(false);
    } finally {
      for (const child of children) {
        if (child.exitCode === null && child.signalCode === null) {
          child.stdin.end();
          child.kill('SIGKILL');
        }
      }
    }
    expect(await snapshot(native)).toEqual(before);
  }, 120_000);
});

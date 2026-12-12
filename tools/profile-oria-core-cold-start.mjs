#!/usr/bin/env node
// Real supervisor -> private bridge -> canonical owner -> authenticated gateway.ready.
import { createServer } from 'vite';
import { execFile, spawn } from 'node:child_process';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const output = await mkdtemp(path.join(tmpdir(), 'oria-core-cold-start-'));
const vite = await createServer({
  configFile: false,
  // This runner only loads supervisor modules through SSR. Scanning the UI
  // entry points would compete with the kernel and require renderer aliases.
  optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  resolve: { alias: { '@oria/agent-core': path.join(root, 'packages/agent-core/src') } },
});
let supervisor;
let stderr = '';
let started = performance.now();
let childEnvironment;
const sourceRoot = path.join(root, 'runtime/oria-engine');
const pythonExecutable = path.join(
  root,
  `runtime/python/${process.platform}-${process.arch}/python/${process.platform === 'win32' ? 'python.exe' : 'bin/python3.14'}`
);
const transport = process.argv.includes('--stdio') ? 'stdio' : 'canonical';
const sample = process.argv.includes('--sample');
try {
  const { OriaCoreRuntimeSupervisor } = await vite.ssrLoadModule(
    path.join(root, 'electron/modules/oria-engine/supervisor.ts')
  );
  const { resolveNewCCOriaCoreInstance } = await vite.ssrLoadModule(
    path.join(root, 'electron/modules/oria-engine/instance.ts')
  );
  const instance = resolveNewCCOriaCoreInstance({ userDataPath: path.join(output, 'userData') });
  let spawnAt;

  supervisor = new OriaCoreRuntimeSupervisor({
    paths: {
      sourceRoot,
      pythonExecutable,
      workingDirectory: sourceRoot,
      manifestPath: path.join(root, 'runtime/engine-manifest.json'),
    },
    instance,
    identity: { version: 'profile', commit: 'profile' },
    autoRestart: false,
    environment: {
      PATH: process.env.PATH,
      HOME: output,
      XDG_CACHE_HOME: path.join(output, 'cache'),
      NEW_CC_ORIA_CORE_GATEWAY_TRANSPORT: transport,
      NEW_CC_STARTUP_PROFILE_DIR: sample ? output : undefined,
    },
    processFactory: {
      spawn(command, args, options) {
        spawnAt = performance.now();
        childEnvironment = options.env;
        if (sample && args.includes('oria_desktop_gateway')) {
          const sampler = path.join(root, 'tools/oria-core-startup-profiler.py');
          args = [
            '-I',
            '-c',
            `import runpy; runpy.run_path(${JSON.stringify(sampler)}); runpy.run_module("oria_desktop_gateway", run_name="__main__")`,
            ...args.slice(args.indexOf('oria_desktop_gateway') + 1),
          ];
        }
        const child = spawn(command, args, { ...options, stdio: ['pipe', 'pipe', 'pipe'] });
        child.stderr.on('data', (data) => {
          stderr += data.toString();
        });
        return child;
      },
    },
  });
  started = performance.now();
  const status = await supervisor.start();
  const ready = performance.now();
  const result = {
    output,
    transport,
    state: status.state,
    supervisor_to_ready_ms: +(ready - started).toFixed(2),
    spawn_to_ready_ms: +(ready - spawnAt).toFixed(2),
    sampled: sample,
  };
  // Verify immediate RPC availability; readiness must retain the real authority contract.
  await supervisor.request('session.list', {});
  result.session_list = 'ok';
  await writeFile(path.join(output, 'result.json'), JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result));
} catch (error) {
  const result = {
    output,
    transport,
    state: 'failed',
    elapsed_ms: +(performance.now() - started).toFixed(2),
    error: String(error),
  };
  await writeFile(path.join(output, 'result.json'), JSON.stringify(result, null, 2));
  console.error(JSON.stringify(result));
  process.exitCode = 1;
} finally {
  await supervisor?.stop({ graceMs: 2000 });
  // The canonical owner is detached. Drain only this benchmark's private home.
  if (transport === 'canonical' && childEnvironment) {
    try {
      await promisify(execFile)(
        pythonExecutable,
        [
          '-I',
          '-B',
          '-c',
          [
            'from oria_core_constants import get_oria_core_home',
            'from gateway.control_socket import identify_gateway, pause_gateway_for_update',
            'home = get_oria_core_home().resolve()',
            'if identify_gateway(home, timeout=1) is not None: pause_gateway_for_update(home, timeout=5)',
          ].join('\n'),
        ],
        { cwd: sourceRoot, env: childEnvironment, timeout: 10_000 }
      );
    } catch (error) {
      console.error(`Benchmark owner cleanup failed: ${error.message}`);
      process.exitCode = 1;
    }
  }
  await writeFile(path.join(output, 'bridge-stderr.log'), stderr);
  await vite.close();
}

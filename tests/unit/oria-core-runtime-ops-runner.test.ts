import { resolveNewCCOriaCoreInstance } from '../../electron/modules/oria-engine/instance';
import { resolve as resolveInstancePath } from 'node:path';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import type { OriaCoreRuntimePaths } from '../../electron/modules/oria-engine';
import { OriaCoreOpsRunner, type OriaCoreProcessFactory } from '../../electron/modules/oria-engine';

const paths: OriaCoreRuntimePaths = {
  manifestPath: '/runtime/engine-manifest.json',
  sourceRoot: '/runtime/oria-engine',
  pythonExecutable: '/runtime/python/bin/python3.13',
  workingDirectory: '/runtime/oria-engine',
};

class FakeChild extends EventEmitter {
  readonly stdout = new EventEmitter();
  readonly stderr = new EventEmitter();
  readonly stdin = { end: vi.fn() };
  readonly pid = 4321;
  exitCode: number | null = null;
  killed = false;
  signals: string[] = [];

  kill(signal?: string): boolean {
    this.killed = true;
    this.signals.push(signal ?? 'SIGTERM');
    this.exitCode = 0;
    this.emit('exit', 0);
    return true;
  }
}

function factory(child: FakeChild) {
  const calls: Array<{ command: string; args: string[]; options: Record<string, unknown> }> = [];
  const processFactory: OriaCoreProcessFactory = {
    spawn(command, args, options) {
      calls.push({ command, args, options: options as Record<string, unknown> });
      return child as never;
    },
  };
  return { processFactory, calls };
}

describe('OriaCoreOpsRunner', () => {
  it.each(['doctor', 'security-audit', 'backup'] as const)(
    'pins %s to the explicit instance despite hostile shell paths',
    (action) => {
      const child = new FakeChild();
      const { processFactory, calls } = factory(child);
      const instance = resolveNewCCOriaCoreInstance({
        userDataPath: resolveInstancePath(
          'test-results/stage1/ops-contract',
          String(process.pid),
          action
        ),
      });
      const runner = new OriaCoreOpsRunner({
        paths,
        instance,
        processFactory,
        environment: { ORIA_CORE_HOME: '/native', ORIA_CORE_GATEWAY_LOCK_DIR: '/native/locks' },
      });
      runner.start(action);
      expect(calls[0].options.env).toMatchObject({
        ORIA_CORE_HOME: instance.home,
        ORIA_CORE_GATEWAY_LOCK_DIR: instance.gatewayLockDir,
      });
    }
  );

  it('spawns doctor through the bundled runtime with a sanitized environment', () => {
    const child = new FakeChild();
    const { processFactory, calls } = factory(child);
    const runner = new OriaCoreOpsRunner({
      instance: resolveNewCCOriaCoreInstance({
        userDataPath: resolveInstancePath('test-results/stage1/unit', String(process.pid)),
      }),
      paths,
      processFactory,
      environment: {
        ORIA_CORE_DESKTOP: '1',
        _ORIA_CORE_GATEWAY: '1',
        PYTHONPATH: '/bad',
        ORIA_CORE_HOME: '/native-sentinel',
        ORIA_CORE_GATEWAY_LOCK_DIR: '/native-sentinel/locks',
        KEEP_ME: 'yes',
      },
    });

    const status = runner.start('doctor');
    expect(status.running).toBe(true);
    expect(status.pid).toBe(4321);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      command: paths.pythonExecutable,
      options: { cwd: paths.workingDirectory, shell: false },
    });
    expect(calls[0].args).toEqual(['-I', '-B', '-m', 'oria_core_cli.main', 'doctor']);
    const env = calls[0].options.env as Record<string, string | undefined>;
    expect(env.ORIA_CORE_DESKTOP).toBeUndefined();
    expect(env._ORIA_CORE_GATEWAY).toBeUndefined();
    expect(env.PYTHONPATH).toBeUndefined();
    expect(env.NEW_CC_ORIA_CORE_RUNTIME_EXTRAS).toBe(
      resolveInstancePath(
        'test-results/stage1/unit',
        String(process.pid),
        'oria-core',
        'runtime-extras'
      )
    );
    expect(env.ORIA_CORE_HOME).toBe(
      resolveInstancePath('test-results/stage1/unit', String(process.pid), 'oria-core')
    );
    expect(env.ORIA_CORE_GATEWAY_LOCK_DIR).toBe(
      resolveInstancePath(
        'test-results/stage1/unit',
        String(process.pid),
        'oria-core-control/gateway-locks'
      )
    );
    expect(env.ORIA_CORE_NONINTERACTIVE).toBe('1');
    expect(env.ORIA_CORE_PYTHON_SRC_ROOT).toBe(paths.sourceRoot);
    expect(env.KEEP_ME).toBe('yes');
  });

  it('maps security-audit to the two-word subcommand', () => {
    const child = new FakeChild();
    const { processFactory, calls } = factory(child);
    const runner = new OriaCoreOpsRunner({
      instance: resolveNewCCOriaCoreInstance({
        userDataPath: resolveInstancePath('test-results/stage1/unit', String(process.pid)),
      }),
      paths,
      processFactory,
      environment: {},
    });

    runner.start('security-audit');
    expect(calls[0].args).toEqual(['-I', '-B', '-m', 'oria_core_cli.main', 'security', 'audit']);
  });

  it('targets a fresh archive under the NewCC sibling backups dir for backup', () => {
    const child = new FakeChild();
    const { processFactory, calls } = factory(child);
    const home = join(tmpdir(), `ops-runner-test-${process.pid}`);
    const runner = new OriaCoreOpsRunner({
      instance: resolveNewCCOriaCoreInstance({ userDataPath: home }),
      paths,
      processFactory,
      environment: { ORIA_CORE_HOME: join(home, 'hermes-home') },
    });

    const status = runner.start('backup');
    const args = calls[0].args;
    expect(args.slice(0, 5)).toEqual(['-I', '-B', '-m', 'oria_core_cli.main', 'backup']);
    expect(args[5]).toBe('-o');
    const archive = args[6]!;
    expect(archive).toMatch(
      /^.*oria-core-backups[/\\]oria-core-backup-\d{4}-\d{2}-\d{2}-\d{6}-[0-9a-f]{8}\.zip$/
    );
    expect(status.archive).toBe(archive);
    expect(existsSync(join(home, 'oria-core-backups'))).toBe(true);
  });

  it('uses NewCC when ORIA_CORE_HOME is unset', () => {
    const child = new FakeChild();
    const { processFactory, calls } = factory(child);
    const home = join(tmpdir(), `ops-runner-home-${process.pid}`);
    const runner = new OriaCoreOpsRunner({
      instance: resolveNewCCOriaCoreInstance({ userDataPath: home }),
      paths,
      processFactory,
      environment: {},
    });

    runner.start('backup');
    const archive = calls[0].args[6]!;
    expect(archive.startsWith(join(home, 'oria-core-backups'))).toBe(true);
    expect(archive).toMatch(/oria-core-backup-.*\.zip$/);
  });

  it('refuses to start a second instance of a running action', () => {
    const child = new FakeChild();
    const { processFactory } = factory(child);
    const runner = new OriaCoreOpsRunner({
      instance: resolveNewCCOriaCoreInstance({
        userDataPath: resolveInstancePath('test-results/stage1/unit', String(process.pid)),
      }),
      paths,
      processFactory,
      environment: {},
    });

    runner.start('doctor');
    expect(() => runner.start('doctor')).toThrow(/already running/);
    // Other actions stay idle and unaffected.
    expect(runner.status('backup').running).toBe(false);
  });

  it('tails combined output across chunk boundaries and caps the buffer', () => {
    const child = new FakeChild();
    const { processFactory } = factory(child);
    const runner = new OriaCoreOpsRunner({
      instance: resolveNewCCOriaCoreInstance({
        userDataPath: resolveInstancePath('test-results/stage1/unit', String(process.pid)),
      }),
      paths,
      processFactory,
      environment: {},
      maxLines: 5,
    });

    runner.start('doctor');
    child.stdout.emit('data', Buffer.from('first\nsec'));
    child.stderr.emit('data', Buffer.from('ond\nthird\n'));
    const running = runner.status('doctor');
    // First entry is the start banner; the tail stitches split chunks.
    expect(running.lines.slice(-3)).toEqual(['first', 'second', 'third']);

    for (let index = 0; index < 10; index += 1) {
      child.stdout.emit('data', Buffer.from(`line-${index}\n`));
    }
    const capped = runner.status('doctor', 50);
    expect(capped.lines).toHaveLength(5);
    expect(capped.lines.at(-1)).toBe('line-9');
  });

  it('records the exit code and keeps the tail queryable afterwards', () => {
    const child = new FakeChild();
    const { processFactory } = factory(child);
    const runner = new OriaCoreOpsRunner({
      instance: resolveNewCCOriaCoreInstance({
        userDataPath: resolveInstancePath('test-results/stage1/unit', String(process.pid)),
      }),
      paths,
      processFactory,
      environment: {},
    });

    runner.start('doctor');
    child.stdout.emit('data', Buffer.from('all good\n'));
    child.exitCode = 0;
    child.emit('exit', 0);

    const status = runner.status('doctor');
    expect(status.running).toBe(false);
    expect(status.exitCode).toBe(0);
    expect(status.lines.join('\n')).toContain('all good');
    // Restarting after completion is allowed.
    expect(() => runner.start('doctor')).not.toThrow();
  });

  it('reports a spawn failure without marking the action running', () => {
    const processFactory: OriaCoreProcessFactory = {
      spawn() {
        throw new Error('ENOENT: no python');
      },
    };
    const runner = new OriaCoreOpsRunner({
      instance: resolveNewCCOriaCoreInstance({
        userDataPath: resolveInstancePath('test-results/stage1/unit', String(process.pid)),
      }),
      paths,
      processFactory,
      environment: {},
    });

    const status = runner.start('doctor');
    expect(status.running).toBe(false);
    expect(status.error).toMatch(/ENOENT/);
    expect(runner.status('doctor').error).toMatch(/ENOENT/);
  });

  it('terminates running actions on stop', async () => {
    const child = new FakeChild();
    const { processFactory } = factory(child);
    const runner = new OriaCoreOpsRunner({
      instance: resolveNewCCOriaCoreInstance({
        userDataPath: resolveInstancePath('test-results/stage1/unit', String(process.pid)),
      }),
      paths,
      processFactory,
      environment: {},
    });

    runner.start('doctor');
    await runner.stop();
    expect(child.killed).toBe(true);
    expect(child.signals[0]).toBe('SIGTERM');
  });

  it('returns an idle snapshot for an action that never ran', () => {
    const runner = new OriaCoreOpsRunner({
      instance: resolveNewCCOriaCoreInstance({
        userDataPath: resolveInstancePath('test-results/stage1/unit', String(process.pid)),
      }),
      paths,
      processFactory: factory(new FakeChild()).processFactory,
      environment: {},
    });
    const status = runner.status('security-audit');
    expect(status).toMatchObject({
      action: 'security-audit',
      running: false,
      pid: null,
      exitCode: null,
      error: null,
      archive: null,
      lines: [],
    });
  });
});

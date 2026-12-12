import { spawn } from 'node:child_process';
import { lstat } from 'node:fs/promises';
import path from 'node:path';

import { readOriaEnv } from '../../shared/oria-env';
import { recoveredId } from './instance-layout';
import { resolveNewCCOriaCoreInstance, type NewCCOriaCoreInstance } from './instance';
import { sanitizeOriaCorePythonEnvironment } from './python-env';
import type { OriaCoreRuntimePaths } from './types';

export interface OriaCoreMessagingSdkStatus {
  ready: boolean;
  missingPackages: string[];
  extraName: string | null;
}

export const MESSAGING_SDK_PLATFORMS = [
  'telegram',
  'discord',
  'slack',
  'feishu',
  'dingtalk',
  'wecom',
  'wecom_callback',
  'weixin',
  'wechat',
] as const;
const PLATFORM_IDS = new Set<string>(MESSAGING_SDK_PLATFORMS);
export const unmanagedMessagingSdk = (): OriaCoreMessagingSdkStatus => ({
  ready: true,
  missingPackages: [],
  extraName: null,
});
// All manager instances targeting the same home share one queue. The helper also
// holds an OS file lock, covering other Electron processes and interrupted calls.
const queues = new Map<string, Promise<unknown>>();
const installs = new Map<string, Promise<OriaCoreMessagingSdkStatus>>();

export class OriaCoreMessagingSdkManager {
  private readonly detections = new Map<
    string,
    {
      overlay: string;
      expiresAt: number;
      pending: Promise<Record<string, OriaCoreMessagingSdkStatus>>;
    }
  >();

  constructor(
    private readonly input: {
      paths: OriaCoreRuntimePaths;
      instance: NewCCOriaCoreInstance;
      environment?: NodeJS.ProcessEnv;
    }
  ) {}

  async detect(platformIds: string[]): Promise<Record<string, OriaCoreMessagingSdkStatus>> {
    const ids = [...new Set(platformIds)].filter((id) => PLATFORM_IDS.has(id)).sort();
    const result: Record<string, OriaCoreMessagingSdkStatus> = Object.fromEntries(
      platformIds.map((id) => [id, unmanagedMessagingSdk()])
    );
    if (!ids.length) return result;
    // Installs publish an entire directory by rename. Also notice removals and
    // changes made by another manager/process during the five-minute TTL.
    const extras = path.join(this.input.instance.home, 'runtime-extras');
    let overlay = 'absent';
    try {
      const info = await lstat(extras, { bigint: true });
      if (!info.isDirectory()) throw new Error('SDK detection failed');
      overlay = `${info.dev}:${info.ino}:${info.ctimeNs}`;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        throw new Error('SDK detection failed');
    }
    const key = JSON.stringify([this.input.paths.pythonExecutable, ids]);
    let entry = this.detections.get(key);
    if (!entry || entry.overlay !== overlay || entry.expiresAt <= Date.now()) {
      entry = { overlay, expiresAt: Date.now() + 5 * 60_000, pending: this.run('detect', ids) };
      this.detections.set(key, entry);
    }
    try {
      Object.assign(result, structuredClone(await entry.pending));
    } catch (error) {
      if (this.detections.get(key) === entry) this.detections.delete(key);
      throw error;
    }
    return result;
  }

  install(platformId: string): Promise<OriaCoreMessagingSdkStatus> {
    if (!PLATFORM_IDS.has(platformId))
      return Promise.reject(new Error('Unsupported messaging platform'));
    const home = path.resolve(this.input.instance.home);
    const key = `${home}\0${platformId === 'wechat' ? 'weixin' : platformId}`;
    const active = installs.get(key);
    if (active) return active;
    const previous = queues.get(home) ?? Promise.resolve();
    const pending = previous
      .catch(() => {})
      .then(async () => {
        try {
          const result = await this.run('install', [platformId]);
          return result[platformId];
        } finally {
          this.detections.clear();
        }
      });
    queues.set(home, pending);
    installs.set(key, pending);
    void pending
      .finally(() => {
        if (installs.get(key) === pending) installs.delete(key);
        if (queues.get(home) === pending) queues.delete(home);
      })
      .catch(() => {});
    return pending;
  }

  private async run(
    operation: 'detect' | 'install',
    platformIds: string[]
  ): Promise<Record<string, OriaCoreMessagingSdkStatus>> {
    const failure = () =>
      new Error(operation === 'install' ? 'SDK installation failed' : 'SDK detection failed');
    const instance = this.input.instance;
    try {
      // Recovered homes are selected by the main process and are direct
      // children of the same userData root, just like the original home.
      const configuredHome = readOriaEnv('ENGINE_HOME', this.input.environment)?.trim();
      const original = resolveNewCCOriaCoreInstance({
        userDataPath: instance.userDataPath,
        environment: this.input.environment,
      });
      const relativeHome = path.relative(
        path.resolve(instance.userDataPath),
        path.resolve(instance.home)
      );
      if (path.resolve(instance.home) !== original.home && !recoveredId(relativeHome))
        throw failure();
      if (path.resolve(instance.scratchDir) !== path.resolve(instance.home, 'cache', 'scratch'))
        throw failure();
      // The shared sanitizer creates scratch directories. Validate their
      // ancestors before calling it, so a symlink cannot redirect that write.
      for (const directory of [
        instance.home,
        path.join(instance.home, 'cache'),
        instance.scratchDir,
      ]) {
        try {
          const info = await lstat(directory);
          if (info.isSymbolicLink() || !info.isDirectory()) throw failure();
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw failure();
        }
      }
      const environment = sanitizeOriaCorePythonEnvironment(
        this.input.environment ?? process.env,
        instance
      );
      const output = await new Promise<string>((resolve, reject) => {
        const child = spawn(
          this.input.paths.pythonExecutable,
          ['-I', '-B', path.join(this.input.paths.sourceRoot, 'oria_messaging_sdk.py'), operation],
          {
            cwd: this.input.paths.sourceRoot,
            env: environment,
            stdio: ['pipe', 'pipe', 'pipe'],
            windowsHide: true,
            detached: process.platform !== 'win32',
          }
        );
        let stdout = '';
        let bytes = 0;
        let ended = false;
        const stop = () => {
          try {
            if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, 'SIGKILL');
            else child.kill('SIGKILL');
          } catch {
            /* already exited */
          }
        };
        const finish = (error?: Error) => {
          if (ended) return;
          ended = true;
          clearTimeout(timer);
          if (error) {
            stop();
            reject(error);
          } else resolve(stdout);
        };
        const timer = setTimeout(
          () => finish(failure()),
          operation === 'install' ? 600_000 : 30_000
        );
        child.stdout.on('data', (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > 128 * 1024) finish(failure());
          else stdout += chunk.toString('utf8');
        });
        child.stderr.on('data', (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > 128 * 1024) finish(failure());
        });
        child.once('error', () => finish(failure()));
        child.once('close', (code) => finish(code === 0 ? undefined : failure()));
        child.stdin.on('error', () => {});
        child.stdin.end(
          JSON.stringify({
            operation,
            platformIds,
            sourceRoot: this.input.paths.sourceRoot,
            userDataPath: instance.userDataPath,
            home: instance.home,
            ...(configuredHome && { configuredHome: original.home }),
          })
        );
      });
      const result: unknown = JSON.parse(output);
      if (!result || typeof result !== 'object') throw failure();
      for (const id of platformIds) {
        const status = (result as Record<string, OriaCoreMessagingSdkStatus>)[id];
        if (
          !status ||
          typeof status.ready !== 'boolean' ||
          !Array.isArray(status.missingPackages) ||
          status.missingPackages.some(
            (name) => typeof name !== 'string' || !/^[a-zA-Z0-9_.-]+$/.test(name)
          ) ||
          (status.extraName !== null && typeof status.extraName !== 'string')
        )
          throw failure();
      }
      return result as Record<string, OriaCoreMessagingSdkStatus>;
    } catch {
      throw failure();
    }
  }
}

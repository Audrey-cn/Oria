import { access, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

const temporaryRoots: string[] = [];

async function snapshot(filePath: string) {
  const metadata = await stat(filePath, { bigint: true });
  return {
    bytes: await readFile(filePath),
    mtimeNs: metadata.mtimeNs,
  };
}

afterEach(async () => {
  await Promise.all(
    temporaryRoots.splice(0).map((root) => rm(root, { recursive: true, force: true }))
  );
});

describe('Oria Core verifier isolation', () => {
  it.each([{ outcome: 'success' }, { outcome: 'failure' }])(
    'protects ambient homes and cleans the temporary root on $outcome',
    async ({ outcome }) => {
      const ambientRoot = await mkdtemp(path.join(os.tmpdir(), 'newcc-ambient-home-'));
      temporaryRoots.push(ambientRoot);
      const ambientHome = path.join(ambientRoot, 'home');
      const ambientOriaCoreHome = path.join(ambientRoot, 'oria-core');
      await mkdir(ambientHome);
      await mkdir(ambientOriaCoreHome);
      const homeSentinel = path.join(ambientHome, 'sentinel');
      const oriaCoreSentinel = path.join(ambientOriaCoreHome, 'sentinel');
      await writeFile(homeSentinel, 'home-sentinel', 'utf8');
      await writeFile(oriaCoreSentinel, 'oria-core-sentinel', 'utf8');
      const beforeHome = await snapshot(homeSentinel);
      const beforeOriaCore = await snapshot(oriaCoreSentinel);
      let isolatedRoot = '';

      const isolation = await import('../../tools/oria-core-verification-isolation.mjs');
      const run = isolation.withOriaCoreVerificationIsolation(
        async (environment: NodeJS.ProcessEnv, paths: { root: string }) => {
          isolatedRoot = paths.root;
          expect(environment.HOME).not.toBe(ambientHome);
          expect(environment.ORIA_CORE_HOME).not.toBe(ambientOriaCoreHome);
          expect(environment.ORIA_CORE_SAFE_MODE).toBe('1');
          expect(environment.ORIA_CORE_ENABLE_PROJECT_PLUGINS).toBe('0');
          await writeFile(path.join(environment.HOME!, 'probe'), 'isolated-home', 'utf8');
          await writeFile(
            path.join(environment.ORIA_CORE_HOME!, 'probe'),
            'isolated-oria-core',
            'utf8'
          );
          if (outcome === 'failure') throw new Error('injected verification failure');
        },
        {
          environment: {
            ...process.env,
            HOME: ambientHome,
            ORIA_CORE_HOME: ambientOriaCoreHome,
          },
        }
      );

      if (outcome === 'failure') {
        await expect(run).rejects.toThrow('injected verification failure');
      } else {
        await expect(run).resolves.toBeUndefined();
      }
      await expect(access(isolatedRoot)).rejects.toThrow();
      expect(await snapshot(homeSentinel)).toEqual(beforeHome);
      expect(await snapshot(oriaCoreSentinel)).toEqual(beforeOriaCore);
    }
  );

  it('cleans the new isolation root when child-directory setup fails', async () => {
    const setupError = new Error('SETUP_FAILURE_MARKER');
    let isolatedRoot = '';
    let callbackCalled = false;
    let setupCalls = 0;
    const isolation = await import('../../tools/oria-core-verification-isolation.mjs');

    const run = isolation.withOriaCoreVerificationIsolation(
      async () => {
        callbackCalled = true;
      },
      {
        fileSystem: {
          mkdtemp: async (prefix: string) => {
            isolatedRoot = await mkdtemp(prefix);
            return isolatedRoot;
          },
          mkdir: async (directory: string, options: { recursive: boolean; mode: number }) => {
            setupCalls += 1;
            if (setupCalls === 2) throw setupError;
            await mkdir(directory, options);
          },
          rm,
        },
      }
    );

    await expect(run).rejects.toBe(setupError);
    expect(callbackCalled).toBe(false);
    expect(setupCalls).toBe(2);
    expect(isolatedRoot).not.toBe('');
    await expect(access(isolatedRoot)).rejects.toThrow();
  });

  it('retains callback and cleanup failures with the callback failure first', async () => {
    const callbackError = new Error('CALLBACK_FAILURE_MARKER');
    const cleanupError = new Error('CLEANUP_FAILURE_MARKER');
    let isolatedRoot = '';
    const isolation = await import('../../tools/oria-core-verification-isolation.mjs');

    const run = isolation.withOriaCoreVerificationIsolation(
      async (_environment: NodeJS.ProcessEnv, paths: { root: string }) => {
        isolatedRoot = paths.root;
        throw callbackError;
      },
      {
        fileSystem: {
          rm: async (root: string, options: { recursive: boolean; force: boolean }) => {
            await rm(root, options);
            throw cleanupError;
          },
        },
      }
    );
    let received: unknown;
    try {
      await run;
    } catch (error) {
      received = error;
    }

    expect(received).toBeInstanceOf(AggregateError);
    expect((received as AggregateError).errors).toEqual([callbackError, cleanupError]);
    expect((received as Error & { cause?: unknown }).cause).toBe(callbackError);
    await expect(access(isolatedRoot)).rejects.toThrow();
  });

  it('reports cleanup failure after a successful callback', async () => {
    const cleanupError = new Error('CLEANUP_ONLY_FAILURE_MARKER');
    let isolatedRoot = '';
    const isolation = await import('../../tools/oria-core-verification-isolation.mjs');

    const run = isolation.withOriaCoreVerificationIsolation(
      async (_environment: NodeJS.ProcessEnv, paths: { root: string }) => {
        isolatedRoot = paths.root;
        return 'verified';
      },
      {
        fileSystem: {
          rm: async (root: string, options: { recursive: boolean; force: boolean }) => {
            await rm(root, options);
            throw cleanupError;
          },
        },
      }
    );

    await expect(run).rejects.toBe(cleanupError);
    await expect(access(isolatedRoot)).rejects.toThrow();
  });

  it('is applied inside every Oria Core preparation and verification tool', async () => {
    for (const script of [
      'tools/prepare-oria-core-python.mjs',
      'tools/verify-oria-core-python.mjs',
      'tools/verify-packaged-oria-core-runtime.mjs',
    ]) {
      const source = await readFile(script, 'utf8');
      expect(source, script).toContain('withOriaCoreVerificationIsolation');
    }
  });
});

import { spawn } from 'node:child_process';
import { access } from 'node:fs/promises';
import { join } from 'node:path';

import { resolveNewCCOriaCoreInstance } from './instance';
import { loadOriaCoreInstanceSelection } from './instance-selection';
import { resolveOriaCoreRuntimePaths } from './paths';
import { sanitizeOriaCorePythonEnvironment } from './python-env';
import type { SkillDescriptionEntry } from './skill-description-localization';

/** null means Hermes has no selected main model, so legacy settings may be used. */
export async function translateSkillDescriptionsWithOriaCoreModel(
  entries: SkillDescriptionEntry[]
): Promise<string | null> {
  const { app } = await import('electron');
  const instance = await loadOriaCoreInstanceSelection(
    resolveNewCCOriaCoreInstance({ userDataPath: app.getPath('userData') })
  );
  try {
    await access(join(instance.home, 'config.yaml'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    try {
      // A named Profile may own a model even before the default Profile has a config.
      await access(join(instance.home, 'active_profile'));
    } catch (activeError) {
      if ((activeError as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw activeError;
    }
  }
  const paths = resolveOriaCoreRuntimePaths({
    appPath: app.getAppPath(),
    resourcesPath: process.resourcesPath,
    isPackaged: app.isPackaged,
    platform: process.platform,
    arch: process.arch,
  });
  const failure = () => new Error('Configured Oria Core skill-description translation failed');
  const output = await new Promise<string>((resolve, reject) => {
    const child = spawn(
      paths.pythonExecutable,
      ['-I', '-B', join(paths.sourceRoot, 'oria_skill_descriptions.py')],
      {
        cwd: paths.sourceRoot,
        env: {
          ...sanitizeOriaCorePythonEnvironment(process.env, instance),
          ORIA_CORE_PYTHON_SRC_ROOT: paths.sourceRoot,
          NEW_CC_GLOBAL_MODEL_LIBRARY: '1',
        },
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        detached: process.platform !== 'win32',
      }
    );
    const stdout: Buffer[] = [];
    let bytes = 0;
    let ended = false;
    const finish = (error?: Error) => {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      if (error) {
        try {
          if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, 'SIGKILL');
          else child.kill('SIGKILL');
        } catch {
          // The helper may already have exited.
        }
        reject(error);
      } else resolve(Buffer.concat(stdout).toString('utf8'));
    };
    const timer = setTimeout(() => finish(failure()), 35_000);
    child.stdout.on('data', (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > 256 * 1024) finish(failure());
      else stdout.push(chunk);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > 256 * 1024) finish(failure());
    });
    child.once('error', () => finish(failure()));
    child.once('close', (code) => finish(code === 0 ? undefined : failure()));
    child.stdin.on('error', () => finish(failure()));
    child.stdin.end(JSON.stringify({ entries }));
  });
  const payload: unknown = JSON.parse(output);
  if (!payload || typeof payload !== 'object' || !('response' in payload)) throw failure();
  const response = payload.response;
  if (response !== null && (typeof response !== 'string' || !response.trim())) throw failure();
  return response;
}

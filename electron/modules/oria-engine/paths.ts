import { existsSync } from 'node:fs';
import path from 'node:path';

import type { OriaCoreRuntimePaths, OriaCoreRuntimeTarget } from './types';

export function resolveOriaCoreRuntimeTarget(
  platform: NodeJS.Platform,
  arch: NodeJS.Architecture
): OriaCoreRuntimeTarget {
  if (platform === 'darwin' && arch === 'arm64') return 'darwin-arm64';
  if (platform === 'darwin' && arch === 'x64') return 'darwin-x64';
  if (platform === 'linux' && arch === 'x64') return 'linux-x64';
  if (platform === 'win32' && arch === 'arm64') return 'win32-arm64';
  if (platform === 'win32' && arch === 'x64') return 'win32-x64';
  throw new Error(`Unsupported Oria Engine platform: ${platform}-${arch}`);
}

function resolveDevelopmentRoot(appPath: string): string {
  const normalized = path.normalize(appPath);
  if (path.basename(normalized) === 'main' && path.basename(path.dirname(normalized)) === 'out') {
    return path.dirname(path.dirname(normalized));
  }
  return normalized;
}

export function resolveOriaCoreRuntimePaths(input: {
  appPath: string;
  resourcesPath: string;
  isPackaged: boolean;
  platform: NodeJS.Platform;
  arch: NodeJS.Architecture;
}): OriaCoreRuntimePaths {
  const target = resolveOriaCoreRuntimeTarget(input.platform, input.arch);
  const windows = input.platform === 'win32';
  const pythonEntry = windows ? 'python.exe' : 'bin/python3.14';
  const aliasEntry = windows ? 'oria-engine.exe' : 'bin/oria-engine';
  if (input.isPackaged) {
    const root = path.join(input.resourcesPath, 'oria-engine');
    const sourceRoot = path.join(root, 'core');
    const pythonRoot = path.join(root, 'python');
    const alias = path.join(pythonRoot, aliasEntry);
    const python3 = path.join(pythonRoot, 'bin/python3');
    const fallback = !windows && existsSync(python3) ? python3 : path.join(pythonRoot, pythonEntry);
    return {
      manifestPath: path.join(root, 'engine-manifest.json'),
      sourceRoot,
      pythonExecutable: existsSync(alias) ? alias : fallback,
      workingDirectory: sourceRoot,
    };
  }

  const developmentRoot = resolveDevelopmentRoot(input.appPath);
  const sourceRoot = path.join(developmentRoot, 'runtime/oria-engine');
  const pythonRoot = path.join(developmentRoot, 'runtime/python', target, 'python');
  const alias = path.join(pythonRoot, aliasEntry);
  return {
    manifestPath: path.join(developmentRoot, 'runtime/engine-manifest.json'),
    sourceRoot,
    pythonExecutable: existsSync(alias) ? alias : path.join(pythonRoot, pythonEntry),
    workingDirectory: sourceRoot,
  };
}

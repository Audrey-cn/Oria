import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  resolveOriaCoreRuntimePaths,
  resolveOriaCoreRuntimeTarget,
} from '../../electron/modules/oria-engine/paths';

describe('Hermes runtime paths', () => {
  it('maps supported desktop architectures without consulting PATH', () => {
    expect(resolveOriaCoreRuntimeTarget('darwin', 'arm64')).toBe('darwin-arm64');
    expect(resolveOriaCoreRuntimeTarget('darwin', 'x64')).toBe('darwin-x64');
    expect(resolveOriaCoreRuntimeTarget('linux', 'x64')).toBe('linux-x64');
    expect(resolveOriaCoreRuntimeTarget('win32', 'arm64')).toBe('win32-arm64');
    expect(resolveOriaCoreRuntimeTarget('win32', 'x64')).toBe('win32-x64');
    expect(() => resolveOriaCoreRuntimeTarget('win32', 'ia32')).toThrow(/unsupported/i);

    const paths = resolveOriaCoreRuntimePaths({
      appPath: '/repo',
      resourcesPath: '/App/Contents/Resources',
      isPackaged: true,
      platform: 'darwin',
      arch: 'arm64',
    });

    expect(paths.pythonExecutable).toBe(
      '/App/Contents/Resources/oria-engine/python/bin/python3.14'
    );
    expect(paths.sourceRoot).toBe('/App/Contents/Resources/oria-engine/core');
    expect(paths.manifestPath).toBe('/App/Contents/Resources/oria-engine/engine-manifest.json');
  });

  it('resolves packaged Windows ARM64 Python inside the runtime bundle', () => {
    const paths = resolveOriaCoreRuntimePaths({
      appPath: '/repo',
      resourcesPath: '/application/resources',
      isPackaged: true,
      platform: 'win32',
      arch: 'arm64',
    });
    expect(paths.pythonExecutable).toBe('/application/resources/oria-engine/python/python.exe');
    expect(paths.sourceRoot).toBe('/application/resources/oria-engine/core');
  });

  it.each([
    ['darwin', 'arm64', 'bin/python3', 'bin/oria-engine'],
    ['linux', 'x64', 'bin/python3', 'bin/oria-engine'],
    ['win32', 'arm64', 'python.exe', 'oria-engine.exe'],
  ] as const)(
    'prefers the process alias over the packaged Python on %s',
    (platform, arch, fallback, alias) => {
      const resourcesPath = mkdtempSync(path.join(tmpdir(), 'oria-engine-paths-'));
      try {
        const input = { appPath: '/repo', resourcesPath, isPackaged: true, platform, arch };
        const python = path.join(resourcesPath, 'oria-engine', 'python');
        const pythonExecutable = path.join(python, fallback);
        const aliasExecutable = path.join(python, alias);
        mkdirSync(path.dirname(pythonExecutable), { recursive: true });
        writeFileSync(pythonExecutable, '');
        expect(resolveOriaCoreRuntimePaths(input).pythonExecutable).toBe(pythonExecutable);
        writeFileSync(aliasExecutable, '');
        expect(resolveOriaCoreRuntimePaths(input).pythonExecutable).toBe(aliasExecutable);
      } finally {
        rmSync(resourcesPath, { recursive: true, force: true });
      }
    }
  );

  it.each([
    ['darwin', 'arm64', 'bin/python3.14', 'bin/oria-engine'],
    ['linux', 'x64', 'bin/python3.14', 'bin/oria-engine'],
    ['win32', 'arm64', 'python.exe', 'oria-engine.exe'],
  ] as const)(
    'prefers the process alias over development Python on %s',
    (platform, arch, fallback, alias) => {
      const projectRoot = mkdtempSync(path.join(tmpdir(), 'oria-engine-dev-paths-'));
      try {
        const input = {
          appPath: path.join(projectRoot, 'out/main'),
          resourcesPath: '/unused',
          isPackaged: false,
          platform,
          arch,
        };
        const python = path.join(projectRoot, 'runtime/python', `${platform}-${arch}`, 'python');
        const pythonExecutable = path.join(python, fallback);
        const aliasExecutable = path.join(python, alias);
        mkdirSync(path.dirname(pythonExecutable), { recursive: true });
        writeFileSync(pythonExecutable, '');
        expect(resolveOriaCoreRuntimePaths(input).pythonExecutable).toBe(pythonExecutable);
        writeFileSync(aliasExecutable, '');
        expect(resolveOriaCoreRuntimePaths(input).pythonExecutable).toBe(aliasExecutable);
      } finally {
        rmSync(projectRoot, { recursive: true, force: true });
      }
    }
  );

  it('uses the Linux x64 ignored runtime during development', () => {
    const paths = resolveOriaCoreRuntimePaths({
      appPath: '/repo/out/main',
      resourcesPath: '/unused',
      isPackaged: false,
      platform: 'linux',
      arch: 'x64',
    });

    expect(paths.pythonExecutable).toBe('/repo/runtime/python/linux-x64/python/bin/python3.14');
    expect(paths.sourceRoot).toBe('/repo/runtime/oria-engine');
    expect(paths.manifestPath).toBe('/repo/runtime/engine-manifest.json');
  });

  it('uses the architecture-specific ignored runtime during development', () => {
    const paths = resolveOriaCoreRuntimePaths({
      appPath: '/repo',
      resourcesPath: '/unused',
      isPackaged: false,
      platform: 'darwin',
      arch: 'x64',
    });

    expect(paths.pythonExecutable).toBe('/repo/runtime/python/darwin-x64/python/bin/python3.14');
    expect(paths.sourceRoot).toBe('/repo/runtime/oria-engine');
    expect(paths.workingDirectory).toBe('/repo/runtime/oria-engine');
  });

  it('maps electron-vite out/main app paths back to the development project root', () => {
    const paths = resolveOriaCoreRuntimePaths({
      appPath: '/repo/out/main',
      resourcesPath: '/unused',
      isPackaged: false,
      platform: 'darwin',
      arch: 'arm64',
    });

    expect(paths.manifestPath).toBe('/repo/runtime/engine-manifest.json');
    expect(paths.sourceRoot).toBe('/repo/runtime/oria-engine');
    expect(paths.pythonExecutable).toBe('/repo/runtime/python/darwin-arm64/python/bin/python3.14');
  });
});

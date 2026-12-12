import { readFile } from 'node:fs/promises';

import { describe, expect, it } from 'vitest';
import {
  selectLockedOverrides,
  validateDependencyReport,
  pythonRuntimeIdentity,
  oriaCoreDependencyExportArgs,
} from '../../tools/prepare-oria-core-python.mjs';

describe('Oria Core Python preparation script', () => {
  it('exports locked MCP and messaging dependencies for runtime preparation and lock verification', () => {
    expect(
      oriaCoreDependencyExportArgs({
        sourceRoot: '/source/oria-engine',
        python: '/runtime/python3.14',
        outputFile: '/staging/requirements.txt',
      })
    ).toEqual([
      'export',
      '--default-index',
      'https://pypi.org/simple',
      '--project',
      '/source/oria-engine',
      '--python',
      '/runtime/python3.14',
      '--locked',
      '--no-dev',
      '--extra',
      'mcp',
      '--extra',
      'messaging',
      '--extra',
      'feishu',
      '--extra',
      'dingtalk',
      '--extra',
      'wecom',
      '--no-emit-project',
      '--format',
      'requirements.txt',
      '--output-file',
      '/staging/requirements.txt',
    ]);
  });

  it.each([
    ['3.13.15', '3.13', '3, 13, 15'],
    ['3.14.9', '3.14', '3, 14, 9'],
  ])('resolves executable and interpreter identity for %s', (version, minor, tuple) => {
    expect(pythonRuntimeIdentity(version)).toEqual({
      pythonMinor: minor,
      pythonVersionTuple: tuple,
    });
  });

  it.each(['3.14', '3.14.9; print(1)', '4.0.0', undefined])(
    'rejects invalid runtime version %s',
    (version) => {
      expect(() => pythonRuntimeIdentity(version)).toThrow(/exact Python 3 release/);
    }
  );

  it('verifies downloads and installs from the pinned lock into the standalone interpreter', async () => {
    const source = await readFile('tools/prepare-oria-core-python.mjs', 'utf8');

    expect(source).toContain("createHash('sha256')");
    expect(source).toContain('uv export');
    expect(source).toContain('--locked');
    expect(source).toContain('uv pip install');
    expect(source).toContain('--system');
    expect(source).toContain('oria_core_source.pth');
    const { oriaCoreSourcePathEntry } = await import('../../tools/prepare-oria-core-python.mjs');
    expect(
      oriaCoreSourcePathEntry('/runtime/python/lib/python3.14/site-packages', '/runtime')
    ).toBe('../../../../oria-engine');
    expect(oriaCoreSourcePathEntry('/runtime/python/Lib/site-packages', '/runtime')).toBe(
      '../../../oria-engine'
    );
    expect(source).not.toContain("'ORIA_CORE_NIX_BUILD'");
    expect(source).not.toContain("'build', '--wheel'");
    expect(source).toContain("'-I'");
    expect(source).not.toContain("sys.version == '3.13.15'");
    expect(source).not.toMatch(/spawnSync\(['"]python(?:3)?['"]/);
  });

  it('sanitizes Python environment variables instead of mutating PATH', async () => {
    const source = await readFile('tools/prepare-oria-core-python.mjs', 'utf8');

    for (const name of [
      'PYTHONHOME',
      'PYTHONPATH',
      'PYTHONUSERBASE',
      'VIRTUAL_ENV',
      'CONDA_PREFIX',
      'UV_PROJECT_ENVIRONMENT',
    ]) {
      expect(source).toContain(name);
    }
    expect(source).not.toMatch(/delete\s+env\.PATH|env\.PATH\s*=/);
  });

  it('captures the protocol stdout stream before importing the Gateway', async () => {
    const source = await readFile('tools/verify-oria-core-python.mjs', 'utf8');

    expect(source).toContain('out = sys.stdout');
    expect(source).toContain('out.write');
    expect(source).toContain('out.flush()');
  });
});

describe('locked dependency validation', () => {
  const python = 'python3';
  const sourceRoot = 'runtime/oria-engine';
  it('permits only the exact override version recorded by upstream', () => {
    expect(() =>
      validateDependencyReport({
        python,
        sourceRoot,
        report:
          'Found 1 incompatibility\nThe package `browser-harness` requires `pillow==12.3.0`, but `13.0.0` is installed',
      })
    ).not.toThrow();
  });
  it.each([
    'Found 1 incompatibility\nThe package `browser-harness` requires `pillow==12.3.0`, but `12.0.0` is installed',
    'Found 1 incompatibility\nThe package `test` requires `unknown>=1`, but `0.1` is installed',
    'The package `browser-harness` requires `pillow==12.3.0`, but `13.0.0` is installed',
    'Found 2 incompatibilities\nThe package `browser-harness` requires `pillow==12.3.0`, but `13.0.0` is installed',
    "Found 1 incompatibility\nThe package `test` requires `missing>=1`, but it's not installed",
    'command failed',
  ])('fails closed for unexpected or unreadable check output %s', (report) => {
    expect(() => validateDependencyReport({ python, sourceRoot, report })).toThrow();
  });
});

describe('hashed lock overrides', () => {
  it('retains locked pins, markers and hashes instead of unhashed override specifiers', () => {
    const requirements =
      'cryptography==50.0.2 ; python_version >= "3.14" \\n    --hash=sha256:abc\npillow==13.0.0 --hash=sha256:def\nother==1 --hash=sha256:123\n'.replace(
        '\\n',
        '\\\n'
      );
    expect(
      selectLockedOverrides(requirements, ['cryptography>=50', 'pillow>=13', 'unused>=1'])
    ).toBe(requirements.slice(0, requirements.indexOf('other==')));
  });
  it.each(['pillow>=13 --hash=sha256:abc', 'pillow==13.0.0'])(
    'rejects an unpinned or unhashed lock export %s',
    (requirements) => {
      expect(() => selectLockedOverrides(requirements, ['pillow>=13'])).toThrow();
    }
  );
});

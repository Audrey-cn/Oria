import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const repoRoot = resolve(__dirname, '../..');
const checker = join(repoRoot, 'tools/check-boundaries.mjs');
const fixtureRoots: string[] = [];

type BoundaryBaseline = {
  rendererDeepImports?: string[];
  rendererLayerViolations?: string[];
  electronRuntimeSccs?: string[];
};

function createFixture(
  files: Record<string, string>,
  baseline: BoundaryBaseline = {
    rendererDeepImports: [],
    rendererLayerViolations: [],
    electronRuntimeSccs: [],
  }
) {
  const root = mkdtempSync(join(tmpdir(), 'new-cc-boundaries-'));
  fixtureRoots.push(root);

  for (const directory of ['src', 'electron', 'packages', 'tools']) {
    mkdirSync(join(root, directory), { recursive: true });
  }
  writeFileSync(join(root, 'package.json'), '{"dependencies":{}}\n', 'utf8');
  writeFileSync(join(root, 'package-lock.json'), '{"packages":{}}\n', 'utf8');
  writeFileSync(
    join(root, 'tools/check-boundaries-baseline.json'),
    `${JSON.stringify(
      {
        rendererDeepImports: [],
        rendererLayerViolations: [],
        electronRuntimeSccs: [],
        ...baseline,
      },
      null,
      2
    )}\n`,
    'utf8'
  );

  for (const [relativePath, content] of Object.entries(files)) {
    const filePath = join(root, relativePath);
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(filePath, content, 'utf8');
  }

  return root;
}

function runChecker(root: string) {
  return spawnSync(process.execPath, [checker], {
    cwd: root,
    encoding: 'utf8',
  });
}

afterEach(() => {
  for (const root of fixtureRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe('module boundary checker', () => {
  it('allows a renderer slice to consume another slice through its public entry', () => {
    const root = createFixture({
      'src/features/alpha/ui/view.ts': "import { beta } from '@/features/beta';\nvoid beta;\n",
      'src/features/beta/index.ts': "export const beta = 'beta';\n",
    });

    const result = runChecker(root);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('All module boundaries are respected');
  });

  it('treats shared folders as layer segments rather than peer slices', () => {
    const root = createFixture({
      'src/features/alpha/ui/view.ts':
        "import { useSharedHook } from '@/shared/hooks/useSharedHook';\nvoid useSharedHook;\n",
      'src/shared/hooks/useSharedHook.ts': 'export const useSharedHook = () => undefined;\n',
    });

    const result = runChecker(root);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('All module boundaries are respected');
  });

  it('rejects same-layer renderer imports that bypass another slice public entry', () => {
    const root = createFixture({
      'src/features/alpha/ui/view.ts':
        "import { beta } from '@/features/beta/model/private';\nvoid beta;\n",
      'src/features/beta/model/private.ts': "export const beta = 'beta';\n",
    });

    const result = runChecker(root);

    expect(result.status).toBe(1);
    expect(result.stdout).toContain('Renderer cross-slice deep import');
    expect(result.stdout).toContain('src/features/alpha/ui/view.ts');
  });

  it('rejects dynamic renderer imports that bypass a transitional slice public entry', () => {
    const root = createFixture({
      'src/features/alpha/ui/view.ts':
        "export async function load() { return import('@/modules/task-shell/hooks/private'); }\n",
      'src/modules/task-shell/hooks/private.ts': "export const value = 'private';\n",
    });

    const result = runChecker(root);

    expect(result.status).toBe(1);
    expect(result.stdout).toContain('Renderer cross-slice deep import');
    expect(result.stdout).toContain('@/modules/task-shell/hooks/private');
  });

  it('rejects lower renderer layers importing a higher slice even through its public entry', () => {
    const root = createFixture({
      'src/widgets/settings/ui/panel.ts':
        "import { desktop } from '@/modules/desktop-bridge';\nvoid desktop;\n",
      'src/modules/desktop-bridge/index.ts': "export const desktop = 'desktop';\n",
    });

    const result = runChecker(root);

    expect(result.status).toBe(1);
    expect(result.stdout).toContain('widgets must not depend on the higher modules layer');
  });

  it('rejects Electron runtime strongly connected components', () => {
    const root = createFixture({
      'electron/modules/alpha/service.ts':
        "export async function alpha() { return import('../beta/service'); }\n",
      'electron/modules/beta/service.ts':
        "import { alpha } from '../alpha/service';\nexport const beta = alpha;\n",
    });

    const result = runChecker(root);

    expect(result.status).toBe(1);
    expect(result.stdout).toContain('Electron runtime cycle');
    expect(result.stdout).toContain('electron/modules/alpha/service.ts');
    expect(result.stdout).toContain('electron/modules/beta/service.ts');
  });

  it('does not classify type-only Electron dependencies as runtime cycles', () => {
    const root = createFixture({
      'electron/modules/alpha/types.ts':
        "import type { Beta } from '../beta/types';\nexport type Alpha = Beta;\n",
      'electron/modules/beta/types.ts':
        "import type { Alpha } from '../alpha/types';\nexport type Beta = { alpha?: Alpha };\n",
    });

    const result = runChecker(root);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('All module boundaries are respected');
  });

  it('reports explicitly baselined renderer debt and Electron cycles without failing', () => {
    const root = createFixture(
      {
        'src/features/alpha/ui/view.ts':
          "import { beta } from '@/features/beta/model/private';\nvoid beta;\n",
        'src/features/beta/model/private.ts': "export const beta = 'beta';\n",
        'electron/modules/alpha/service.ts':
          "import { beta } from '../beta/service';\nexport const alpha = beta;\n",
        'electron/modules/beta/service.ts':
          "import { alpha } from '../alpha/service';\nexport const beta = alpha;\n",
      },
      {
        rendererDeepImports: [
          'src/features/alpha/ui/view.ts -> src/features/beta/model/private.ts',
        ],
        electronRuntimeSccs: [
          'electron/modules/alpha/service.ts <-> electron/modules/beta/service.ts',
        ],
      }
    );

    const result = runChecker(root);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Known baseline violations: 2');
    expect(result.stdout).toContain('All new module boundaries are respected');
  });

  it('fails when a new violation appears beyond the explicit baseline', () => {
    const root = createFixture(
      {
        'src/features/alpha/ui/view.ts':
          "import { beta } from '@/features/beta/model/private';\nvoid beta;\n",
        'src/features/alpha/ui/lazy.ts':
          "export async function load() { return import('@/features/gamma/lib/private'); }\n",
        'src/features/beta/model/private.ts': "export const beta = 'beta';\n",
        'src/features/gamma/lib/private.ts': "export const gamma = 'gamma';\n",
      },
      {
        rendererDeepImports: [
          'src/features/alpha/ui/view.ts -> src/features/beta/model/private.ts',
        ],
        electronRuntimeSccs: [],
      }
    );

    const result = runChecker(root);

    expect(result.status).toBe(1);
    expect(result.stdout).toContain('src/features/alpha/ui/lazy.ts');
    expect(result.stdout).toContain('@/features/gamma/lib/private');
  });
});

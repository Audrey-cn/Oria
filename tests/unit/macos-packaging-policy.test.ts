import { describe, expect, it } from 'vitest';
import { statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { FileMatcher } from 'app-builder-lib/out/fileMatcher.js';

const pkg = JSON.parse(await readFile('package.json', 'utf8'));

describe('release payload boundaries', () => {
  it('omits development trees while retaining Hermes runtime assets', () => {
    const resources = pkg.build.extraResources as Array<{
      from: string;
      to: string;
      filter?: string[];
    }>;
    const source = resources.find((resource) => resource.from === 'runtime/oria-engine')!;
    const filter = new FileMatcher(
      source.from,
      source.to,
      (value) => value,
      source.filter
    ).createFilter();
    const fileStat = statSync('package.json');
    const directoryStat = statSync('.');
    function included(file: string, directory = false) {
      return filter(join(source.from, file), directory ? directoryStat : fileStat);
    }
    for (const file of [
      'tests/test_agent.py',
      'apps/desktop/src/index.ts',
      'website/docs/index.md',
      'evals/fixture.json',
      'web/src/main.ts',
      'ui-tui/src/index.ts',
      'nix/default.nix',
      'contributors/emails/jane.doe@example.com',
      'contributors/emails/.gitkeep',
      'contributors/README.md',
      'contributors/reattributed.tsv',
      'acp_adapter/entry.py',
      'acp_adapter/server.py',
      'batch_runner.py',
      'mini_swe_runner.py',
      'trajectory_compressor.py',
    ]) {
      expect(included(file), file).toBe(false);
    }
    expect(resources.filter(({ from }) => from.startsWith(`${source.from}/`))).toEqual([]);
    expect(included('acp_adapter', true)).toBe(true);
    for (const file of [
      'oria_core_cli/main.py',
      'tui_gateway/entry.py',
      'agent/trajectory.py',
      'gateway/session_policy.py',
      'tools/file_tools.py',
      'cron/scheduler.py',
      'skills/foo/SKILL.md',
      'plugins/a/main.py',
      'pm/pip_check.py',
      'uv.lock',
      'acp_adapter/__init__.py',
      'acp_adapter/edit_approval.py',
    ]) {
      expect(included(file), file).toBe(true);
    }
  });
  it('excludes renderer-only motion but ships the main process PDF reader', () => {
    expect(pkg.dependencies.motion).toBeUndefined();
    expect(pkg.dependencies['pdfjs-dist']).toMatch(/^\d+\.\d+\.\d+$/);
    expect(pkg.devDependencies['pdfjs-dist']).toBeUndefined();
  });
});

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const repoRoot = resolve(__dirname, '../..');
const scriptPath = join(repoRoot, 'tools/core-upgrade-release-slice-audit.mjs');
const node = process.execPath;

function runGit(root: string, args: string[]) {
  execFileSync('git', args, { cwd: root, stdio: 'pipe' });
}

function createGitRepo() {
  const root = mkdtempSync(join(tmpdir(), 'new-cc-release-slice-audit-'));
  runGit(root, ['init']);
  runGit(root, ['config', 'user.email', 'release-slice-audit@example.test']);
  runGit(root, ['config', 'user.name', 'Release Slice Audit']);
  writeFileSync(join(root, 'README.md'), '# fixture\n', 'utf8');
  runGit(root, ['add', 'README.md']);
  runGit(root, ['commit', '-m', 'init']);
  return root;
}

function writeFixtureFile(root: string, path: string, contents = 'fixture\n') {
  const target = join(root, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, contents, 'utf8');
}

function runAudit(root: string, args: string[]) {
  return execFileSync(node, [scriptPath, ...args], {
    cwd: root,
    encoding: 'utf8',
    stdio: 'pipe',
  });
}

describe('core upgrade release slice audit', () => {
  it('accepts staged release-slice files under strict classification', () => {
    const root = createGitRepo();
    writeFixtureFile(root, 'docs/PRODUCT-POSITIONING.md');
    runGit(root, ['add', 'docs/PRODUCT-POSITIONING.md']);

    const output = runAudit(root, ['--strict']);

    expect(output).toContain('Dirty entries: 1');
    expect(output).toContain('Matched to at least one release slice: 1');
    expect(output).toContain('Unmatched entries requiring owner review: 0');
    expect(output).toContain('| slice-1 | 1 | Product positioning and architecture decision |');
  });

  it('classifies project guidance identity with product positioning', () => {
    const root = createGitRepo();
    writeFixtureFile(root, 'project-meta/root/AGENTS.md');
    runGit(root, ['add', 'project-meta/root/AGENTS.md']);

    const output = runAudit(root, ['--slice', 'slice-1', '--paths-only']);

    expect(output.trim()).toBe('project-meta/root/AGENTS.md');
  });

  it('fails strict classification for staged paths that match no slice or exclusion', () => {
    const root = createGitRepo();
    writeFixtureFile(root, 'mystery/unknown.txt');
    runGit(root, ['add', 'mystery/unknown.txt']);

    expect(() => runAudit(root, ['--strict'])).toThrowError(
      expect.objectContaining({
        status: 1,
        stdout: expect.stringContaining('Unmatched entries requiring owner review: 1'),
      })
    );
  });

  it('blocks staged candidate exclusions before release commits', () => {
    const root = createGitRepo();
    writeFixtureFile(root, 'src/shared/hooks/useDatabase.ts', 'export {};\n');
    runGit(root, ['add', 'src/shared/hooks/useDatabase.ts']);

    expect(() => runAudit(root, ['--check-index', '--staged-only'])).toThrowError(
      expect.objectContaining({
        status: 1,
        stdout: expect.stringContaining('Staged candidate exclusions: 1'),
      })
    );
  });

  it('prints path-only output for a selected release slice', () => {
    const root = createGitRepo();
    writeFixtureFile(root, 'docs/PRODUCT-POSITIONING.md');
    writeFixtureFile(root, 'docs/ROADMAP.md');
    writeFixtureFile(root, 'src/shared/hooks/useDatabase.ts', 'export {};\n');
    runGit(root, ['add', 'docs/PRODUCT-POSITIONING.md', 'docs/ROADMAP.md']);
    runGit(root, ['add', 'src/shared/hooks/useDatabase.ts']);

    const output = runAudit(root, ['--slice', 'slice-1', '--paths-only']);

    expect(output.trim().split('\n')).toEqual(['docs/PRODUCT-POSITIONING.md', 'docs/ROADMAP.md']);
  });

  it('can print only summary counts without long candidate-exclusion lists', () => {
    const root = createGitRepo();
    writeFixtureFile(root, 'docs/PRODUCT-POSITIONING.md');
    writeFixtureFile(root, 'src/shared/hooks/useDatabase.ts', 'export {};\n');
    runGit(root, ['add', 'docs/PRODUCT-POSITIONING.md']);
    runGit(root, ['add', 'src/shared/hooks/useDatabase.ts']);

    const output = runAudit(root, ['--summary-only']);

    expect(output).toContain('Dirty entries: 2');
    expect(output).toContain('Candidate exclusions: 1');
    expect(output).not.toContain('## Candidate exclusions');
  });

  it('prints candidate-exclusion paths without release-slice entries', () => {
    const root = createGitRepo();
    writeFixtureFile(root, 'docs/PRODUCT-POSITIONING.md');
    writeFixtureFile(root, 'src/shared/hooks/useDatabase.ts', 'export {};\n');
    runGit(root, ['add', 'docs/PRODUCT-POSITIONING.md']);
    runGit(root, ['add', 'src/shared/hooks/useDatabase.ts']);

    const output = runAudit(root, ['--candidate-exclusions-only', '--paths-only']);

    expect(output.trim()).toBe('src/shared/hooks/useDatabase.ts');
  });

  it('prints multi-slice paths that require patch staging', () => {
    const root = createGitRepo();
    writeFixtureFile(root, 'docs/ROADMAP.md');
    runGit(root, ['add', 'docs/ROADMAP.md']);

    const output = runAudit(root, ['--multi-slice-only', '--paths-only']);

    expect(output.trim()).toBe('docs/ROADMAP.md');
  });

  it('classifies the external adviser consolidation regression surface', () => {
    const root = createGitRepo();
    writeFixtureFile(root, 'tests/unit/advisory-binding-store.test.ts');
    writeFixtureFile(root, 'tests/unit/advisory-consent-dialog.test.tsx');
    writeFixtureFile(root, 'tests/unit/advisory-dogfood-metrics.test.ts');
    writeFixtureFile(root, 'tests/unit/advisory-dogfood-store.test.ts');
    writeFixtureFile(root, 'tests/unit/advisory-report.test.ts');
    runGit(root, [
      'add',
      'tests/unit/advisory-binding-store.test.ts',
      'tests/unit/advisory-consent-dialog.test.tsx',
      'tests/unit/advisory-dogfood-metrics.test.ts',
      'tests/unit/advisory-dogfood-store.test.ts',
      'tests/unit/advisory-report.test.ts',
    ]);

    const output = runAudit(root, ['--slice', 'slice-11', '--paths-only']);

    expect(output.trim().split('\n')).toEqual([
      'tests/unit/advisory-binding-store.test.ts',
      'tests/unit/advisory-consent-dialog.test.tsx',
      'tests/unit/advisory-dogfood-metrics.test.ts',
      'tests/unit/advisory-dogfood-store.test.ts',
      'tests/unit/advisory-report.test.ts',
    ]);
  });

  it('classifies current advisory guidance with external adviser consolidation', () => {
    const root = createGitRepo();
    writeFixtureFile(root, 'docs/superpowers/plans/2026-07-22-read-only-subagent-advisory.md');
    writeFixtureFile(
      root,
      'docs/superpowers/specs/2026-07-22-read-only-subagent-advisory-design.md'
    );
    runGit(root, [
      'add',
      'docs/superpowers/plans/2026-07-22-read-only-subagent-advisory.md',
      'docs/superpowers/specs/2026-07-22-read-only-subagent-advisory-design.md',
    ]);

    const output = runAudit(root, ['--slice', 'slice-11', '--paths-only']);

    expect(output.trim().split('\n')).toEqual([
      'docs/superpowers/plans/2026-07-22-read-only-subagent-advisory.md',
      'docs/superpowers/specs/2026-07-22-read-only-subagent-advisory-design.md',
    ]);
  });

  it('classifies the no-cost LLM wire verifier with owned model transport', () => {
    const root = createGitRepo();
    writeFixtureFile(root, 'tools/verify-llm-e2e.mjs');
    runGit(root, ['add', 'tools/verify-llm-e2e.mjs']);

    const output = runAudit(root, ['--slice', 'slice-4', '--paths-only']);

    expect(output.trim()).toBe('tools/verify-llm-e2e.mjs');
  });

  it('classifies core multimodal request support with owned model transport', () => {
    const root = createGitRepo();
    const paths = [
      'packages/agent-core/src/contracts/items.ts',
      'packages/agent-core/src/contracts/turns.ts',
      'packages/agent-core/src/loop/context-estimator.test.ts',
      'packages/agent-core/src/loop/context-estimator.ts',
    ];
    for (const path of paths) writeFixtureFile(root, path);
    runGit(root, ['add', ...paths]);

    const output = runAudit(root, ['--slice', 'slice-4', '--paths-only']);

    expect(output.trim().split('\n')).toEqual(paths);
  });

  it('classifies browser tool-result vision coverage with the desktop browser harness', () => {
    const root = createGitRepo();
    writeFixtureFile(root, 'tests/unit/browser-tool-result-image.test.ts');
    runGit(root, ['add', 'tests/unit/browser-tool-result-image.test.ts']);

    const output = runAudit(root, ['--slice', 'slice-12', '--paths-only']);

    expect(output.trim()).toBe('tests/unit/browser-tool-result-image.test.ts');
  });

  it('classifies retired Hermes ACP runtime adapters and smokes with runtime identity', () => {
    const root = createGitRepo();
    const paths = [
      'electron/modules/agent-bridge/kernel/acp-kernel-protocol.ts',
      'electron/modules/agent-bridge/kernel/cli-kernel-adapter.ts',
      'electron/modules/agent-bridge/kernel/cli-kernel-protocol.ts',
      'electron/modules/agent-bridge/kernel/cli-message-parser.ts',
      'electron/modules/agent-bridge/kernel/cli-protocol-handler.ts',
      'tests/unit/agent-kernel-acp-protocol.test.ts',
      'tests/unit/agent-kernel-cli-adapter.test.ts',
      'tests/unit/agent-kernel-cli-protocol.test.ts',
      'tests/unit/hermes-acp-newcc-jsonl-wrapper.test.ts',
      'tools/hermes-acp-newcc-jsonl-wrapper.mjs',
      'tools/hermes-acp-smoke-utils.mjs',
      'tools/verify-hermes-acp-all.mjs',
      'tools/verify-hermes-acp-smoke.mjs',
    ];
    for (const path of paths) writeFixtureFile(root, path);
    runGit(root, ['add', ...paths]);

    const output = runAudit(root, ['--slice', 'slice-5', '--paths-only']);

    expect(output.trim().split('\n')).toEqual(paths);
  });

  it('classifies durable sub-agent session storage with Agent teams', () => {
    const root = createGitRepo();
    const paths = [
      'electron/preload-api/database.ts',
      'electron/services/database-file-backend.ts',
      'electron/services/database-subagents.ts',
      'electron/services/database-types.ts',
      'tests/unit/database-subagent-migration.test.ts',
    ];
    for (const path of paths) writeFixtureFile(root, path);
    runGit(root, ['add', ...paths]);

    const output = runAudit(root, ['--slice', 'slice-9', '--paths-only']);

    expect(output.trim().split('\n')).toEqual(paths);
  });

  it('classifies command executor documentation with host integration support', () => {
    const root = createGitRepo();
    writeFixtureFile(root, 'electron/modules/command-executor/README.md');
    runGit(root, ['add', 'electron/modules/command-executor/README.md']);

    const output = runAudit(root, ['--slice', 'slice-13', '--paths-only']);

    expect(output.trim()).toBe('electron/modules/command-executor/README.md');
  });

  it('classifies context engine service regressions with host integration support', () => {
    const root = createGitRepo();
    writeFixtureFile(root, 'tests/unit/context-engine-service.test.ts');
    runGit(root, ['add', 'tests/unit/context-engine-service.test.ts']);

    const output = runAudit(root, ['--slice', 'slice-13', '--paths-only']);

    expect(output.trim()).toBe('tests/unit/context-engine-service.test.ts');
  });

  it('classifies local attachment store with host integration support', () => {
    const root = createGitRepo();
    writeFixtureFile(root, 'electron/core/adapters/local-attachment-store.ts');
    writeFixtureFile(root, 'electron/modules/attachments/service.ts');
    writeFixtureFile(root, 'tests/unit/browser-attachment-ipc.test.ts');
    writeFixtureFile(root, 'tests/unit/filesystem-attachment-ipc.test.ts');
    writeFixtureFile(root, 'tests/unit/local-attachment-store.test.ts');
    runGit(root, [
      'add',
      'electron/core/adapters/local-attachment-store.ts',
      'electron/modules/attachments/service.ts',
      'tests/unit/browser-attachment-ipc.test.ts',
      'tests/unit/filesystem-attachment-ipc.test.ts',
      'tests/unit/local-attachment-store.test.ts',
    ]);

    const output = runAudit(root, ['--slice', 'slice-13', '--paths-only']);

    expect(output.trim().split('\n')).toEqual([
      'electron/core/adapters/local-attachment-store.ts',
      'electron/modules/attachments/service.ts',
      'tests/unit/browser-attachment-ipc.test.ts',
      'tests/unit/filesystem-attachment-ipc.test.ts',
      'tests/unit/local-attachment-store.test.ts',
    ]);
  });

  it('optionally blocks staged multi-slice files in index checks', () => {
    const root = createGitRepo();
    writeFixtureFile(root, 'docs/ROADMAP.md');
    runGit(root, ['add', 'docs/ROADMAP.md']);

    expect(() =>
      runAudit(root, ['--check-index', '--fail-on-staged-multi-slice', '--staged-only'])
    ).toThrowError(
      expect.objectContaining({
        status: 1,
        stdout: expect.stringContaining('Staged multi-slice entries: 1'),
      })
    );
  });

  it('prints owner decisions and can fail release-index checks', () => {
    const root = createGitRepo();
    writeFixtureFile(root, 'docs/ROADMAP.md');
    writeFixtureFile(root, 'src/shared/hooks/useDatabase.ts', 'export {};\n');
    runGit(root, ['add', 'docs/ROADMAP.md', 'src/shared/hooks/useDatabase.ts']);

    expect(() =>
      runAudit(root, ['--owner-decisions', '--check-index', '--fail-on-staged-multi-slice'])
    ).toThrowError(
      expect.objectContaining({
        status: 1,
        stdout: expect.stringContaining('Release index blocked: yes'),
      })
    );

    const output = runAudit(root, ['--owner-decisions']);

    expect(output).toContain('Patch-stage review required: yes');
    expect(output).toContain('src/shared/hooks/useDatabase.ts [ui-ux-implementation]');
    expect(output).toContain('docs/ROADMAP.md [slice-0, slice-1]');
    expect(output).toContain('| ui-ux-implementation | 1 |');
  });

  it('prints external gates and can fail when they remain open', () => {
    const root = createGitRepo();

    const output = runAudit(root, ['--external-gates']);

    expect(output).toContain('# Core upgrade external gates');
    expect(output).toContain('Open external gates: 6');
    expect(output).toContain('P4 New CC/Hermes live parity');
    expect(output).toContain('External adviser 30-day retention/action decision');
    expect(output).toContain('| Longer scheduler soak | closed |');

    expect(() =>
      runAudit(root, ['--external-gates', '--fail-on-open-external-gates'])
    ).toThrowError(
      expect.objectContaining({
        status: 1,
        stdout: expect.stringContaining('Open external gates: 6'),
      })
    );

    expect(() => runAudit(root, ['--fail-on-open-external-gates'])).toThrowError(
      expect.objectContaining({
        status: 1,
        stdout: expect.stringContaining('Open external gates: 6'),
      })
    );
  });
});

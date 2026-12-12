import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendWorkspaceMemory } from '@electron/modules/memory';
import { buildMemorySearchTool } from '@electron/modules/tool-registry/state-tools';
import {
  createTools,
  unavailableToolBuilderPorts,
} from '@electron/modules/tool-registry/tool-builder';
import { buildWorkspaceContract } from '@electron/shared/contracts/workspace-contract-builder';

vi.mock('@electron/modules/plugins/builtin-plugins', () => ({
  isBuiltinToolGroupEnabled: () => false,
  listBuiltinPlugins: () => [],
}));

const roots: string[] = [];

function registeredToolNames(
  root: string,
  workspaceContract: ReturnType<typeof buildWorkspaceContract> | null
): string[] {
  return createTools(
    {
      pluginCapabilities: new Map(),
      pluginPaths: new Map(),
      workspaceContract,
      skillRootDir: root,
      commandsDir: join(root, 'commands'),
      proposalLedgerRootPath: root,
      desktopToolProviders: { buildBrowserTools: () => [], buildComputerUseTools: () => [] },
      toolBuilderPorts: unavailableToolBuilderPorts,
    },
    root
  ).map((tool) => tool.name);
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('model-visible project memory retrieval', () => {
  it('returns only matching approved workspace memory with explicit evidence metadata', async () => {
    const root = mkdtempSync(join(tmpdir(), 'newcc-memory-search-'));
    roots.push(root);
    appendWorkspaceMemory(
      root,
      '## Approved project notes\n\n- Release codename is ORCHID-27.\n- The renderer uses React.'
    );
    const tool = buildMemorySearchTool({ workspaceRoot: root });

    expect(tool.name).toBe('memory.search');
    await expect(
      tool.execute(
        { query: 'What is the release codename?' },
        { agentId: 'agent', iteration: 1, cwd: root }
      )
    ).resolves.toEqual({
      source: '.oria/memory.md',
      matches: ['- Release codename is ORCHID-27.'],
      truncated: false,
    });
  });

  it('cites the legacy memory file when only primary rules exist', async () => {
    const root = mkdtempSync(join(tmpdir(), 'oria-memory-search-'));
    roots.push(root);
    mkdirSync(join(root, '.oria', 'rules'), { recursive: true });
    mkdirSync(join(root, '.newcc'));
    writeFileSync(join(root, '.newcc', 'memory.md'), '- Release codename is ORCHID-27.');
    const tool = buildMemorySearchTool({ workspaceRoot: root });
    await expect(
      tool.execute({ query: 'codename' }, { agentId: 'agent', iteration: 1, cwd: root })
    ).resolves.toEqual({
      source: '.newcc/memory.md',
      matches: ['- Release codename is ORCHID-27.'],
      truncated: false,
    });
  });

  it('reports an evidence-backed miss instead of guessing', async () => {
    const root = mkdtempSync(join(tmpdir(), 'newcc-memory-search-empty-'));
    roots.push(root);
    const tool = buildMemorySearchTool({ workspaceRoot: root });

    await expect(
      tool.execute({ query: 'release codename' }, { agentId: 'agent', iteration: 1, cwd: root })
    ).resolves.toEqual({
      source: '.oria/memory.md',
      matches: [],
      truncated: false,
    });
  });

  it('binds lookup to the configured workspace instead of caller-supplied cwd', async () => {
    const approvedRoot = mkdtempSync(join(tmpdir(), 'newcc-memory-approved-'));
    const otherRoot = mkdtempSync(join(tmpdir(), 'newcc-memory-other-'));
    roots.push(approvedRoot, otherRoot);
    appendWorkspaceMemory(approvedRoot, '- Release codename is ORCHID-27.');
    appendWorkspaceMemory(otherRoot, '- Release codename is WRONG-WORKSPACE.');
    const tool = buildMemorySearchTool({ workspaceRoot: approvedRoot });

    await expect(
      tool.execute(
        { query: 'release codename' },
        { agentId: 'agent', iteration: 1, cwd: otherRoot }
      )
    ).resolves.toEqual({
      source: '.oria/memory.md',
      matches: ['- Release codename is ORCHID-27.'],
      truncated: false,
    });
  });

  it('does not mutate workspace memory while searching', async () => {
    const root = mkdtempSync(join(tmpdir(), 'newcc-memory-readonly-'));
    roots.push(root);
    appendWorkspaceMemory(root, '- Release codename is ORCHID-27.');
    const memoryPath = join(root, '.oria', 'memory.md');
    const before = readFileSync(memoryPath, 'utf8');
    const beforeEntries = readdirSync(join(root, '.oria')).sort();
    const tool = buildMemorySearchTool({ workspaceRoot: root });

    await tool.execute(
      { query: 'release codename' },
      { agentId: 'agent', iteration: 1, cwd: root }
    );

    expect(readFileSync(memoryPath, 'utf8')).toBe(before);
    expect(readdirSync(join(root, '.oria')).sort()).toEqual(beforeEntries);
  });

  it('bounds a single matching line and reports truncated evidence', async () => {
    const root = mkdtempSync(join(tmpdir(), 'newcc-memory-bounded-'));
    roots.push(root);
    appendWorkspaceMemory(root, `- marker ${'x'.repeat(5_000)}`);
    const tool = buildMemorySearchTool({ workspaceRoot: root });

    const result = (await tool.execute(
      { query: 'marker' },
      { agentId: 'agent', iteration: 1, cwd: root }
    )) as { matches: string[]; truncated: boolean };

    expect(result.matches).toHaveLength(1);
    expect(result.matches[0]?.length).toBeLessThanOrEqual(4_000);
    expect(result.truncated).toBe(true);
  });

  it('registers memory lookup only for an explicit workspace with memory enabled', () => {
    const root = mkdtempSync(join(tmpdir(), 'newcc-memory-tools-'));
    roots.push(root);
    const enabledTools = registeredToolNames(root, buildWorkspaceContract(root));
    const strictTools = registeredToolNames(root, buildWorkspaceContract(root, 'strict'));
    const unscopedTools = registeredToolNames(root, null);

    expect(enabledTools).toContain('memory.search');
    expect(strictTools).not.toContain('memory.search');
    expect(unscopedTools).not.toContain('memory.search');
  });

  it('registers skill discovery without disclosing a memory capability', () => {
    const root = mkdtempSync(join(tmpdir(), 'newcc-skill-tools-'));
    roots.push(root);
    const strictTools = registeredToolNames(root, buildWorkspaceContract(root, 'strict'));
    const unscopedTools = registeredToolNames(root, null);

    expect(strictTools).toContain('skill.search');
    expect(unscopedTools).toContain('skill.search');
    expect(strictTools).not.toContain('memory.search');
    expect(unscopedTools).not.toContain('memory.search');
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildSkillLoadTool,
  buildSkillSearchTool,
} from '@electron/modules/tool-registry/skill-tools';
import { buildSkillInstruction as buildAgentSkillInstruction } from '@electron/modules/agent-bridge/instructions';
import { clearSkillCache, scanDeclaredPluginSkills } from '@electron/modules/skill-injector';
import { partitionSkillsBySecurity } from '@electron/modules/skill-security';

const electronMock = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  userDataPath: '',
  homePath: '',
  pluginSources: [] as Array<{ pluginId: string; rootPath: string }>,
  skillRecords: [] as Array<{
    slug: string;
    path: string;
    enabled: boolean;
    [key: string]: unknown;
  }>,
}));

vi.mock('electron', () => ({
  app: {
    getPath: (name: string) =>
      name === 'home' ? electronMock.homePath : electronMock.userDataPath,
  },
  dialog: { showOpenDialog: vi.fn() },
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
      electronMock.handlers.set(channel, handler);
    },
  },
}));

vi.mock('@electron/modules/plugins', () => ({
  pluginRegistryService: {
    getEnabledSkillSources: async () => electronMock.pluginSources,
  },
}));

vi.mock('@electron/modules/window-registry', () => ({
  windowRegistryService: {
    getByWebContentsId: vi.fn((id: number) => (id === 1 ? { type: 'main' } : undefined)),
  },
}));

vi.mock('@electron/modules/skill-marketplace', () => ({
  skillMarketplaceService: {
    listInstalled: () => electronMock.skillRecords,
  },
}));

const roots: string[] = [];
const mainWindowEvent = { sender: { id: 1, isDestroyed: () => false } };

function temporaryRoot(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  roots.push(root);
  return root;
}

function writePluginSkill(
  pluginRoot: string,
  name: string,
  body: string,
  skillsPath = 'skills'
): void {
  mkdirSync(join(pluginRoot, '.codex-plugin'), { recursive: true });
  mkdirSync(join(pluginRoot, skillsPath, name), { recursive: true });
  writeFileSync(
    join(pluginRoot, '.codex-plugin', 'plugin.json'),
    JSON.stringify({ name: 'test-plugin', skills: skillsPath }),
    'utf-8'
  );
  writeFileSync(
    join(pluginRoot, skillsPath, name, 'SKILL.md'),
    `---\nname: ${name}\ndescription: Plugin skill\ntriggers: ${name}\n---\n${body}`,
    'utf-8'
  );
}

beforeEach(() => {
  electronMock.handlers.clear();
  electronMock.pluginSources = [];
  electronMock.skillRecords = [];
  electronMock.userDataPath = temporaryRoot('newcc-plugin-skill-user-data-');
  electronMock.homePath = temporaryRoot('newcc-plugin-skill-home-');
});

afterEach(() => {
  clearSkillCache();
  vi.resetModules();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('declared plugin skill runtime', () => {
  it('loads a real SKILL.md declared by an enabled plugin source', async () => {
    const pluginRoot = temporaryRoot('newcc-declared-plugin-skill-');
    writePluginSkill(pluginRoot, 'plugin-helper', 'PLUGIN_HELPER_BODY');

    const tool = buildSkillLoadTool({
      rootDir: electronMock.userDataPath,
      commandsDir: join(electronMock.homePath, '.claude', 'commands'),
      pluginSources: async () => [{ pluginId: 'test-plugin', rootPath: pluginRoot }],
    });

    await expect(
      tool.execute(
        { name: 'plugin-helper' },
        { agentId: 'agent', iteration: 1, runId: 'plugin-skill-turn' }
      )
    ).resolves.toContain('PLUGIN_HELPER_BODY');
  });

  it('includes operational plugin skills in the renderer skill:list contract', async () => {
    const pluginRoot = temporaryRoot('newcc-listed-plugin-skill-');
    writePluginSkill(pluginRoot, 'listed-helper', 'LISTED_HELPER_BODY');
    electronMock.pluginSources = [{ pluginId: 'test-plugin', rootPath: pluginRoot }];

    const { registerSkillHandlers } = await import('@electron/ipc/handlers/skillHandlers');
    registerSkillHandlers();
    const list = electronMock.handlers.get('skill:list');

    await expect(list?.(mainWindowEvent)).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'listed-helper',
          name: 'listed-helper',
          filePath: realpathSync(join(pluginRoot, 'skills', 'listed-helper', 'SKILL.md')),
        }),
      ])
    );
  });

  it('does not discover a disabled plugin skill merely because its files live under userData', async () => {
    const pluginRoot = join(electronMock.userDataPath, 'plugins', 'disabled-plugin');
    writePluginSkill(pluginRoot, 'disabled-helper', 'DISABLED_HELPER_BODY');
    electronMock.pluginSources = [];

    const { registerSkillHandlers } = await import('@electron/ipc/handlers/skillHandlers');
    registerSkillHandlers();
    const list = electronMock.handlers.get('skill:list');

    await expect(list?.(mainWindowEvent)).resolves.not.toEqual(
      expect.arrayContaining([expect.objectContaining({ name: 'disabled-helper' })])
    );
  });

  it('keeps a disabled standalone skill visible to management but excludes it from match and injection', async () => {
    const skillRoot = join(electronMock.userDataPath, 'skills', 'standalone-helper');
    mkdirSync(skillRoot, { recursive: true });
    writeFileSync(
      join(skillRoot, 'SKILL.md'),
      '---\nname: standalone-helper\ndescription: Use for standalone checks.\ntriggers: standalone-helper\n---\nSTANDALONE_BODY',
      'utf-8'
    );
    writeFileSync(join(skillRoot, '.newcc-disabled'), 'disabled', 'utf-8');
    electronMock.skillRecords = [
      {
        slug: 'standalone-helper',
        path: skillRoot,
        enabled: false,
      },
    ];

    const { registerSkillHandlers } = await import('@electron/ipc/handlers/skillHandlers');
    registerSkillHandlers();
    const list = electronMock.handlers.get('skill:list');
    const match = electronMock.handlers.get('skill:match');
    const injection = electronMock.handlers.get('skill:build-injection');

    await expect(list?.(mainWindowEvent)).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'standalone-helper', enabled: false }),
      ])
    );
    await expect(match?.(mainWindowEvent, 'use standalone-helper')).resolves.toEqual([]);
    await expect(injection?.(mainWindowEvent, 'use standalone-helper')).resolves.toBe('');
  });

  it('advertises only operational plugin skills to the agent before skill.load', async () => {
    const pluginRoot = temporaryRoot('newcc-advertised-plugin-skill-');
    writePluginSkill(pluginRoot, 'advertised-helper', 'ADVERTISED_HELPER_BODY');
    electronMock.pluginSources = [{ pluginId: 'test-plugin', rootPath: pluginRoot }];

    await expect(buildAgentSkillInstruction()).resolves.toContain('advertised-helper');
  });

  it('rejects a manifest skills path that escapes the plugin root', () => {
    const root = temporaryRoot('newcc-plugin-skill-escape-');
    const pluginRoot = join(root, 'plugin');
    const outsideRoot = join(root, 'outside-skills');
    mkdirSync(join(pluginRoot, '.codex-plugin'), { recursive: true });
    mkdirSync(join(outsideRoot, 'escaped'), { recursive: true });
    writeFileSync(
      join(pluginRoot, '.codex-plugin', 'plugin.json'),
      JSON.stringify({ name: 'escape-plugin', skills: '../outside-skills' }),
      'utf-8'
    );
    writeFileSync(
      join(outsideRoot, 'escaped', 'SKILL.md'),
      '---\nname: escaped\n---\nESCAPED_BODY',
      'utf-8'
    );

    expect(scanDeclaredPluginSkills([{ pluginId: 'escape-plugin', rootPath: pluginRoot }])).toEqual(
      []
    );
  });

  it('rejects symlink escapes, oversized files, and invalid UTF-8 skill bodies', () => {
    const root = temporaryRoot('newcc-plugin-skill-file-safety-');
    const pluginRoot = join(root, 'plugin');
    const skillsRoot = join(pluginRoot, 'skills');
    mkdirSync(join(pluginRoot, '.codex-plugin'), { recursive: true });
    mkdirSync(skillsRoot, { recursive: true });
    writeFileSync(
      join(pluginRoot, '.codex-plugin', 'plugin.json'),
      JSON.stringify({ name: 'unsafe-files-plugin', skills: 'skills' }),
      'utf-8'
    );

    const outsideSkill = join(root, 'outside-skill');
    mkdirSync(outsideSkill, { recursive: true });
    writeFileSync(join(outsideSkill, 'SKILL.md'), '---\nname: escaped-link\n---\nLINK_BODY');
    symlinkSync(
      outsideSkill,
      join(skillsRoot, 'escaped-link'),
      process.platform === 'win32' ? 'junction' : 'dir'
    );

    mkdirSync(join(skillsRoot, 'oversized'), { recursive: true });
    writeFileSync(
      join(skillsRoot, 'oversized', 'SKILL.md'),
      `---\nname: oversized\n---\n${'x'.repeat(300_000)}`,
      'utf-8'
    );

    mkdirSync(join(skillsRoot, 'invalid-text'), { recursive: true });
    writeFileSync(join(skillsRoot, 'invalid-text', 'SKILL.md'), Buffer.from([0xff, 0xfe, 0xfd]));

    expect(
      scanDeclaredPluginSkills([{ pluginId: 'unsafe-files-plugin', rootPath: pluginRoot }])
    ).toEqual([]);
  });

  it('does not bypass an unsafe canonical manifest through a fallback manifest', () => {
    const pluginRoot = temporaryRoot('newcc-plugin-skill-manifest-precedence-');
    mkdirSync(join(pluginRoot, '.codex-plugin'), { recursive: true });
    mkdirSync(join(pluginRoot, 'skills', 'fallback'), { recursive: true });
    writeFileSync(join(pluginRoot, '.codex-plugin', 'plugin.json'), 'x'.repeat(300_000));
    writeFileSync(
      join(pluginRoot, 'plugin.json'),
      JSON.stringify({ name: 'fallback-plugin', skills: 'skills' }),
      'utf-8'
    );
    writeFileSync(
      join(pluginRoot, 'skills', 'fallback', 'SKILL.md'),
      '---\nname: fallback\n---\nFALLBACK_BODY',
      'utf-8'
    );

    expect(
      scanDeclaredPluginSkills([{ pluginId: 'fallback-plugin', rootPath: pluginRoot }])
    ).toEqual([]);
  });

  it('ignores SKILL.md files outside the manifest-declared skills directory', () => {
    const pluginRoot = temporaryRoot('newcc-undeclared-plugin-skill-');
    writePluginSkill(pluginRoot, 'declared', 'DECLARED_BODY');
    mkdirSync(join(pluginRoot, 'private', 'undeclared'), { recursive: true });
    writeFileSync(
      join(pluginRoot, 'private', 'undeclared', 'SKILL.md'),
      '---\nname: undeclared\n---\nUNDECLARED_BODY',
      'utf-8'
    );

    expect(
      scanDeclaredPluginSkills([{ pluginId: 'test-plugin', rootPath: pluginRoot }]).map(
        (skill) => skill.name
      )
    ).toEqual(['declared']);
  });

  it('loads the real bundled Skills Collection payload from its manifest', () => {
    const bundleRoot = join(
      process.cwd(),
      'resources',
      'plugins',
      'builtin',
      'skills-collection',
      '1.0.0'
    );

    const skills = scanDeclaredPluginSkills([
      { pluginId: 'skills-collection', rootPath: bundleRoot },
    ]);
    const reviewer = skills.find((skill) => skill.name === 'code-reviewer');

    expect(skills.length).toBeGreaterThan(40);
    expect(reviewer).toMatchObject({ name: 'code-reviewer' });
    expect(reviewer?.filePath.endsWith(join('claude-agent-code-reviewer', 'SKILL.md'))).toBe(true);
  });

  it('loads every core Superpowers workflow from the offline bundled manifest', () => {
    const bundleRoot = join(
      process.cwd(),
      'resources',
      'plugins',
      'builtin',
      'superpowers',
      '6.2.0'
    );

    const skills = scanDeclaredPluginSkills([{ pluginId: 'superpowers', rootPath: bundleRoot }]);

    expect(skills.map((skill) => skill.name)).toEqual([
      'brainstorming',
      'dispatching-parallel-agents',
      'executing-plans',
      'finishing-a-development-branch',
      'receiving-code-review',
      'requesting-code-review',
      'subagent-driven-development',
      'systematic-debugging',
      'test-driven-development',
      'using-git-worktrees',
      'using-superpowers',
      'verification-before-completion',
      'writing-plans',
      'writing-skills',
    ]);
    expect(partitionSkillsBySecurity(skills).blocked).toEqual([]);
  });

  it('finds a debugging workflow by symptom before loading its instructions once', async () => {
    const sources = [
      ['superpowers', '6.2.0'],
      ['excalidraw', '1.0.0'],
      ['github-code-review', '2.0.0'],
      ['skills-collection', '1.0.0'],
    ].map(([pluginId, version]) => ({
      pluginId,
      rootPath: join(process.cwd(), 'resources', 'plugins', 'builtin', pluginId, version),
    }));
    const options = {
      rootDir: electronMock.userDataPath,
      commandsDir: join(electronMock.homePath, 'commands'),
      pluginSources: () => sources,
    };
    const context = { agentId: 'agent', iteration: 1, runId: 'debug-ci' };
    const results = await buildSkillSearchTool(options).execute({ query: 'test failure' }, context);
    const name = 'systematic-debugging';
    expect(results).toMatchObject({
      skills: expect.arrayContaining([expect.objectContaining({ name })]),
    });
    expect(JSON.stringify(results)).not.toContain('# Systematic Debugging');
    const load = buildSkillLoadTool(options);
    expect(await load.execute({ name }, context)).toContain('# Systematic Debugging');
    expect(await load.execute({ name }, context)).toContain('already loaded this turn');
  });

  it('progressively loads an oversized bundled workflow without truncating its instructions', async () => {
    const bundleRoot = join(
      process.cwd(),
      'resources',
      'plugins',
      'builtin',
      'superpowers',
      '6.2.0'
    );
    const tool = buildSkillLoadTool({
      rootDir: electronMock.userDataPath,
      commandsDir: join(electronMock.homePath, '.claude', 'commands'),
      pluginSources: async () => [{ pluginId: 'superpowers', rootPath: bundleRoot }],
    });
    const outputs: string[] = [];
    let cursor: number | undefined;

    for (let part = 0; part < 10; part += 1) {
      const output = await tool.execute(
        cursor === undefined
          ? { name: 'subagent-driven-development' }
          : { name: 'subagent-driven-development', cursor },
        { agentId: 'agent', iteration: 1, runId: 'bundled-superpowers-turn' }
      );
      expect(output).not.toContain('exceeds the remaining per-turn skill budget');
      outputs.push(output);
      const continuation = output.match(/"cursor":\s*(\d+)/);
      if (!continuation) break;
      cursor = Number(continuation[1]);
    }

    expect(outputs.length).toBeGreaterThan(1);
    expect(outputs.join('\n')).toContain(
      'Execute plan by dispatching a fresh implementer subagent'
    );
    expect(outputs.join('\n')).toContain('Using superpowers:finishing-a-development-branch.');
  });
});

import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { oriaCoreSessionPreloadedSkills } from '../../electron/modules/oria-engine/workbench-style';
import { createSessionSchema } from '../../electron/modules/oria-engine/ipc-schemas';

const roots: string[] = [];
async function home() {
  const root = await mkdtemp(path.join(tmpdir(), 'newcc-workbench-style-'));
  roots.push(root);
  return root;
}
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('Oria Workbench skill publication', () => {
  it('accepts the explicit Workbench marker and existing skills through strict IPC validation', () => {
    expect(
      createSessionSchema.parse({
        workspaceKind: 'projectless',
        workbenchStyle: true,
        skills: ['research'],
      })
    ).toEqual({ workspaceKind: 'projectless', workbenchStyle: true, skills: ['research'] });
  });

  it('publishes complete guidance for overlapping Workbench session creation', async () => {
    const root = await home();
    const results = await Promise.all(
      Array.from({ length: 30 }, () =>
        oriaCoreSessionPreloadedSkills({ workbenchStyle: true }, root)
      )
    );
    expect(
      results.every(
        (skills) => skills.join(',') === 'oria-workbench-formatting-v2,oria-web-tool-routing-v1'
      )
    ).toBe(true);
    expect(
      await readFile(path.join(root, 'skills', 'oria-workbench-formatting-v2', 'SKILL.md'), 'utf8')
    ).toContain('one reference per line');
  });

  it('preserves existing skills without publishing the retired chat hygiene guidance', async () => {
    const root = await home();
    expect(
      await oriaCoreSessionPreloadedSkills({ workbenchStyle: true, skills: ['research'] }, root)
    ).toEqual(['research', 'oria-workbench-formatting-v2', 'oria-web-tool-routing-v1']);
    await expect(
      readFile(path.join(root, 'skills', 'newcc-context-hygiene-v1', 'SKILL.md'))
    ).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('upgrades only the preload list while leaving an installed v1 untouched', async () => {
    const root = await home();
    const old = path.join(root, 'skills', 'oria-workbench-formatting-v1');
    await mkdir(old, { recursive: true });
    await writeFile(path.join(old, 'SKILL.md'), 'existing v1 with a local edit');
    const skills = ['research', 'oria-workbench-formatting-v1'];
    expect(await oriaCoreSessionPreloadedSkills({ workbenchStyle: true, skills }, root)).toEqual([
      'research',
      'oria-workbench-formatting-v2',
      'oria-web-tool-routing-v1',
    ]);
    expect(await readFile(path.join(old, 'SKILL.md'), 'utf8')).toBe(
      'existing v1 with a local edit'
    );
    expect(await oriaCoreSessionPreloadedSkills({ skills }, root)).toEqual(skills);
  });

  it('adds curated creation guidance only when selected and can switch back to native auto', async () => {
    const root = await home();
    const parsed = createSessionSchema.parse({
      workspaceKind: 'projectless',
      workbenchStyle: true,
      skillCreationMode: 'curated',
    });
    const curated = await oriaCoreSessionPreloadedSkills(parsed, root);
    expect(curated).toEqual([
      'oria-workbench-formatting-v2',
      'oria-web-tool-routing-v1',
      'oria-curated-skill-creation-v1',
    ]);
    const content = await readFile(
      path.join(root, 'skills', 'oria-curated-skill-creation-v1', 'SKILL.md'),
      'utf8'
    );
    expect(content).toContain('at least 3 times');
    expect(content).toContain('high-value and reusable');
    expect(content).toContain('proposal card');
    expect(
      await oriaCoreSessionPreloadedSkills(
        { workbenchStyle: true, skillCreationMode: 'auto' },
        root
      )
    ).toEqual(['oria-workbench-formatting-v2', 'oria-web-tool-routing-v1']);
    expect(
      await oriaCoreSessionPreloadedSkills(
        { workbenchStyle: true, title: 'Bot Chat', skillCreationMode: 'curated' },
        root
      )
    ).toEqual([]);
  });

  it('preserves an existing user file at the reserved skill path', async () => {
    const root = await home();
    const directory = path.join(root, 'skills', 'oria-workbench-formatting-v2');
    await mkdir(directory, { recursive: true });
    const file = path.join(directory, 'SKILL.md');
    await writeFile(file, 'User-owned skill');
    await expect(oriaCoreSessionPreloadedSkills({ workbenchStyle: true }, root)).rejects.toThrow(
      /occupied/
    );
    expect(await readFile(file, 'utf8')).toBe('User-owned skill');
  });

  it('refuses a symlinked skill directory without writing outside the profile', async () => {
    const root = await home();
    const outside = await home();
    await symlink(outside, path.join(root, 'skills'), 'dir');
    await expect(oriaCoreSessionPreloadedSkills({ workbenchStyle: true }, root)).rejects.toThrow(
      /directory/
    );
    await expect(
      readFile(path.join(outside, 'oria-workbench-formatting-v2', 'SKILL.md'))
    ).rejects.toMatchObject({ code: 'ENOENT' });
  });
});

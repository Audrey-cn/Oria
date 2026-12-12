import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { parse } from 'yaml';
import { extractPreviewPaths } from '../../src/shared/lib/previewDirectives';
import { oriaCoreSessionPreloadedSkills } from '../../electron/modules/oria-engine/workbench-style';

const manuals = ['oria-ui-cards', 'oria-settings-and-surface', 'oria-workflow-guide'];
const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

it.each([
  { profile: 'default', workbenchStyle: true },
  { profile: 'writer', title: 'Bot Chat' },
])(
  'publishes discoverable manuals without preloading their bodies for $profile',
  async (options) => {
    const root = await mkdtemp(path.join(tmpdir(), 'oria-manuals-'));
    roots.push(root);
    const profile =
      options.profile === 'default' ? root : path.join(root, 'profiles', options.profile);
    for (const name of manuals) {
      const directory = path.join(profile, 'skills', name);
      await mkdir(directory, { recursive: true });
      await writeFile(path.join(directory, 'SKILL.md'), 'Outdated built-in manual');
    }
    const preload = await oriaCoreSessionPreloadedSkills(options, root);
    for (const name of manuals) {
      const source = await readFile(
        path.resolve('resources', 'oria-core-skills', name, 'SKILL.md'),
        'utf8'
      );
      const header = /^---\r?\n([\s\S]+?)\r?\n---\r?\n/.exec(source);
      expect(header).not.toBeNull();
      expect(parse(header![1])).toMatchObject({ name, description: expect.stringMatching(/\S/) });
      expect(await readFile(path.join(profile, 'skills', name, 'SKILL.md'), 'utf8')).toBe(source);
      expect(preload).not.toContain(name);
    }
  }
);

it('shows a local file card for the documented preview example', async () => {
  const doc = await readFile('resources/oria-core-skills/oria-ui-cards/SKILL.md', 'utf8');
  const example = doc.match(/^```text\n(::preview.*)\n```$/m);
  expect(example).not.toBeNull();
  expect(extractPreviewPaths(example![1])).toEqual(['/workspace/reports/weekly brief.html']);
});

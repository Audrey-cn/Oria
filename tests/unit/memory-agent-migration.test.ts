import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as memory from '../../electron/modules/memory';
import {
  deleteVaultNote,
  listVaultNotes,
  saveVaultNote,
} from '../../electron/modules/memory/vault';

let root: string;
let homeDir: string;
let userDataDir: string;
let vaultDir: string;

vi.mock('electron', () => ({ app: { getPath: () => userDataDir } }));

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'oria-agent-migration-'));
  homeDir = join(root, 'home');
  userDataDir = join(root, 'app-data');
  vaultDir = join(root, 'vault');
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function fixture(file: string, text: string) {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, text);
}

describe('multi-agent memory migration', () => {
  it('returns zero sources and creates no files when agents are absent', async () => {
    expect(memory.scanAgentMemories).toBeTypeOf('function');
    expect(await memory.scanAgentMemories({ homeDir, userDataDir })).toEqual([]);
    expect(await memory.importAgentMemories(vaultDir, { homeDir, userDataDir })).toEqual({
      imported: 0,
      duplicates: 0,
    });
    expect(await readdir(root)).toEqual([]);
  });

  it('scans the supported files and returns counts without exposing any source text or paths', async () => {
    const claude = join(homeDir, '.claude/CLAUDE.md');
    const text = '# Personal preferences\n\n- I prefer precise headings.\n- Hello!\n';
    await fixture(claude, text);
    await fixture(
      join(homeDir, '.claude/projects/project/memory/notes.md'),
      'We decided to use SQLite.'
    );
    await fixture(join(homeDir, '.codex/memories/MEMORY.md'), 'The project uses Electron.');
    await fixture(join(homeDir, '.codex/AGENTS.md'), 'Always verify release receipts.');
    await fixture(
      join(homeDir, '.cursor/rules/editor.mdc'),
      '---\ndescription: I prefer text from frontmatter.\n---\nAlways use readable names.'
    );
    await fixture(join(homeDir, '.cursor/rules/format.md'), 'Always format code on save.');
    await fixture(join(homeDir, '.hermes/memories/USER.md'), '我偏好简洁回复。');
    await fixture(join(userDataDir, 'MEMORY.md'), '发布流程：构建后签名。');

    expect(await memory.scanAgentMemories({ homeDir, userDataDir })).toEqual([
      { id: 'claude-code', label: 'Claude Code', candidateCount: 2 },
      { id: 'codex', label: 'Codex', candidateCount: 2 },
      { id: 'cursor', label: 'Cursor', candidateCount: 2 },
      { id: 'local-legacy', label: 'Local legacy memory', candidateCount: 2 },
    ]);
    expect(await readFile(claude, 'utf8')).toBe(text);
    expect(await readdir(root)).not.toContain('vault');
  });

  it('writes distilled notes, skips credentials, diagnostics and fluff, and deduplicates retries', async () => {
    const input = [
      '# Project memories',
      '- I prefer short release notes.',
      '- I prefer storing the password: fake-secret-value.',
      '- [DEBUG] I prefer verbose output for this test.',
      '- Thanks for your help.',
      '',
      'We decided to use SQLite. The task ran at 9 AM.',
      '',
      '```text',
      'Always use this sample output.',
      '```',
    ].join('\n');
    const claude = join(homeDir, '.claude/CLAUDE.md');
    await fixture(claude, input);
    await fixture(join(homeDir, '.codex/AGENTS.md'), 'I prefer short release notes.\r\n');
    await fixture(join(userDataDir, 'MEMORY.md'), 'The task was completed this afternoon.');

    const results = await Promise.all([
      memory.importAgentMemories(vaultDir, { homeDir, userDataDir }),
      memory.importAgentMemories(vaultDir, { homeDir, userDataDir }),
    ]);
    expect(results.reduce((sum, result) => sum + result.imported, 0)).toBe(2);
    expect(await memory.importAgentMemories(vaultDir, { homeDir, userDataDir })).toEqual({
      imported: 0,
      duplicates: 2,
    });

    const { notes } = await listVaultNotes(vaultDir);
    expect(notes.map((note) => note.body.trim()).sort()).toEqual([
      'I prefer short release notes.',
      'We decided to use SQLite.',
    ]);
    expect(
      notes.every(
        (note) =>
          note.classifier_rule.startsWith('durable-') || note.classifier_rule === 'project-decision'
      )
    ).toBe(true);
    expect(new Set(notes.map((note) => note.content_hash)).size).toBe(2);
    expect(await readFile(claude, 'utf8')).toBe(input);

    await deleteVaultNote(vaultDir, notes[0].id);
    expect((await memory.importAgentMemories(vaultDir, { homeDir, userDataDir })).imported).toBe(0);
    expect((await listVaultNotes(vaultDir)).notes).toHaveLength(1);
  });

  it('reuses content already in the vault and ignores linked source files and directories', async () => {
    await saveVaultNote(vaultDir, { body: 'Always use UTF-8.' });
    await fixture(join(homeDir, '.claude/CLAUDE.md'), 'Always use UTF-8.');
    await fixture(join(root, 'other/notes.md'), 'We decided to use an external file.');
    await mkdir(join(homeDir, '.claude/projects/linked'), { recursive: true });
    await symlink(join(root, 'other'), join(homeDir, '.claude/projects/linked/memory'), 'dir');
    await mkdir(join(homeDir, '.cursor/rules'), { recursive: true });
    await symlink(join(root, 'other/notes.md'), join(homeDir, '.cursor/rules/linked.md'));

    expect(await memory.scanAgentMemories({ homeDir, userDataDir })).toEqual([
      { id: 'claude-code', label: 'Claude Code', candidateCount: 1 },
    ]);
    expect(await memory.importAgentMemories(vaultDir, { homeDir, userDataDir })).toEqual({
      imported: 0,
      duplicates: 1,
    });
  });
});

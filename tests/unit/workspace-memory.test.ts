import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  appendWorkspaceMemory,
  migrateLegacyMemory,
  readWorkspaceMemory,
  workspaceMemoryPath,
} from '@electron/modules/memory/workspace-store';

const roots: string[] = [];

function tempRoot(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  roots.push(root);
  return root;
}

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe('workspace memory authority', () => {
  it('creates new memory under .oria even when a legacy workspace directory exists', () => {
    const root = tempRoot('oria-memory-');
    mkdirSync(join(root, '.newcc'));
    expect(readWorkspaceMemory(root)).toBe('');
    expect(existsSync(join(root, '.oria'))).toBe(false);
    const primary = join(root, '.oria', 'memory.md');
    expect(appendWorkspaceMemory(root, 'First note')).toBe(primary);
    expect(readFileSync(primary, 'utf8')).toBe('First note\n');
    expect(existsSync(join(root, '.newcc', 'memory.md'))).toBe(false);
  });

  it('continues editing legacy memory until a primary memory file exists', () => {
    const root = tempRoot('oria-memory-');
    mkdirSync(join(root, '.newcc'));
    mkdirSync(join(root, '.oria', 'rules'), { recursive: true });
    const primary = join(root, '.oria', 'memory.md');
    const legacy = join(root, '.newcc', 'memory.md');
    writeFileSync(legacy, 'Original note');
    expect(readWorkspaceMemory(root)).toBe('Original note');
    expect(appendWorkspaceMemory(root, 'Second note')).toBe(legacy);
    expect(existsSync(primary)).toBe(false);
    const preserved = 'Original note\n\nSecond note\n';
    expect(readFileSync(legacy, 'utf8')).toBe(preserved);

    writeFileSync(primary, '');
    expect(readWorkspaceMemory(root)).toBe('');
    expect(appendWorkspaceMemory(root, 'Primary note')).toBe(primary);
    expect(readWorkspaceMemory(root)).toBe('Primary note\n');
    expect(readFileSync(legacy, 'utf8')).toBe(preserved);
  });

  it('migrates matching legacy JSON items into workspace memory and removes migrated truth', () => {
    const workspaceRoot = tempRoot('new-cc-workspace-memory-');
    const userDataRoot = tempRoot('new-cc-legacy-memory-');
    const legacyPath = join(userDataRoot, 'memory', 'memories.json');
    mkdirSync(join(userDataRoot, 'memory'), { recursive: true });
    writeFileSync(
      legacyPath,
      JSON.stringify({
        version: 3,
        items: [
          {
            id: 'global-preference',
            scope: 'global',
            kind: 'preference',
            text: 'Always explain risky changes first.',
            source: 'extracted',
            salience: 0.9,
            createdAt: 1,
            updatedAt: 1,
          },
          {
            id: 'this-project',
            scope: 'project',
            projectId: workspaceRoot,
            kind: 'convention',
            text: 'Use pnpm in this workspace.',
            source: 'extracted',
            salience: 0.9,
            createdAt: 1,
            updatedAt: 1,
          },
          {
            id: 'other-project',
            scope: 'project',
            projectId: '/workspace/elsewhere',
            kind: 'fact',
            text: 'Keep this for the other workspace migration.',
            source: 'extracted',
            salience: 0.9,
            createdAt: 1,
            updatedAt: 1,
          },
        ],
      })
    );

    expect(migrateLegacyMemory(workspaceRoot, legacyPath)).toMatchObject({
      migratedCount: 1,
      unassignedGlobalCount: 1,
    });

    const canonicalPath = workspaceMemoryPath(workspaceRoot);
    const canonical = readFileSync(canonicalPath, 'utf-8');
    expect(canonical).not.toContain('Always explain risky changes first.');
    expect(canonical).toContain('Use pnpm in this workspace.');
    expect(canonical).not.toContain('Keep this for the other workspace migration.');

    const legacy = JSON.parse(readFileSync(legacyPath, 'utf-8')) as {
      items: Array<{ id: string }>;
    };
    expect(legacy.items.map((item) => item.id)).toEqual(['global-preference', 'other-project']);
  });

  it('keeps legacy global memory inert instead of assigning it to the first workspace', () => {
    const firstWorkspace = tempRoot('new-cc-workspace-memory-first-');
    const secondWorkspace = tempRoot('new-cc-workspace-memory-second-');
    const userDataRoot = tempRoot('new-cc-legacy-memory-');
    const legacyPath = join(userDataRoot, 'memory', 'memories.json');
    mkdirSync(join(userDataRoot, 'memory'), { recursive: true });
    writeFileSync(
      legacyPath,
      JSON.stringify({
        version: 3,
        items: [
          {
            id: 'unassigned-global',
            scope: 'global',
            kind: 'preference',
            text: 'Do not guess which workspace owns this.',
            source: 'extracted',
            salience: 0.9,
            createdAt: 1,
            updatedAt: 1,
          },
        ],
      })
    );

    expect(migrateLegacyMemory(firstWorkspace, legacyPath)).toMatchObject({
      migratedCount: 0,
      unassignedGlobalCount: 1,
    });
    expect(migrateLegacyMemory(secondWorkspace, legacyPath)).toMatchObject({
      migratedCount: 0,
      unassignedGlobalCount: 1,
    });
    expect(readWorkspaceMemory(firstWorkspace)).toBe('');
    expect(readWorkspaceMemory(secondWorkspace)).toBe('');
    expect(readFileSync(legacyPath, 'utf-8')).toContain('unassigned-global');
  });

  it('makes migration idempotent and deletes the legacy file once all items move', () => {
    const workspaceRoot = tempRoot('new-cc-workspace-memory-');
    const userDataRoot = tempRoot('new-cc-legacy-memory-');
    const legacyPath = join(userDataRoot, 'memory', 'memories.json');
    mkdirSync(join(userDataRoot, 'memory'), { recursive: true });
    writeFileSync(
      legacyPath,
      JSON.stringify({
        version: 3,
        items: [
          {
            id: 'legacy-once',
            scope: 'project',
            projectId: workspaceRoot,
            kind: 'decision',
            text: 'Keep one canonical memory copy.',
            source: 'extracted',
            salience: 0.9,
            createdAt: 1,
            updatedAt: 1,
          },
        ],
      })
    );

    migrateLegacyMemory(workspaceRoot, legacyPath);
    expect(existsSync(legacyPath)).toBe(false);

    const first = readWorkspaceMemory(workspaceRoot);
    expect(first.match(/Keep one canonical memory copy\./g)).toHaveLength(1);
    expect(migrateLegacyMemory(workspaceRoot, legacyPath)).toMatchObject({ migratedCount: 0 });
    expect(readWorkspaceMemory(workspaceRoot)).toBe(first);
  });

  it('keeps legacy truth intact when the canonical workspace write cannot complete', () => {
    const workspaceRoot = tempRoot('new-cc-workspace-memory-');
    const userDataRoot = tempRoot('new-cc-legacy-memory-');
    const legacyPath = join(userDataRoot, 'memory', 'memories.json');
    mkdirSync(join(userDataRoot, 'memory'), { recursive: true });
    writeFileSync(join(workspaceRoot, '.oria'), 'blocks the memory directory');
    writeFileSync(
      legacyPath,
      JSON.stringify({
        version: 3,
        items: [
          {
            id: 'preserve-on-failure',
            scope: 'project',
            projectId: workspaceRoot,
            kind: 'fact',
            text: 'Do not lose this memory on migration failure.',
            source: 'extracted',
            salience: 0.9,
            createdAt: 1,
            updatedAt: 1,
          },
        ],
      })
    );

    expect(() => migrateLegacyMemory(workspaceRoot, legacyPath)).toThrow();
    expect(readWorkspaceMemory(workspaceRoot, legacyPath)).toBe('');
    expect(readFileSync(legacyPath, 'utf-8')).toContain('preserve-on-failure');
  });
});

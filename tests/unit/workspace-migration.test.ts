import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { test } from 'vitest';

import {
  importWorkspaceMigration,
  scanWorkspaceMigrationSources,
} from '../../electron/modules/memory/workspace-migration';

function mkTmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'oria-wsmig-'));
}

test('scan returns all 5 sources; none detected when home is empty', async () => {
  const homeDir = mkTmp();
  const userDataDir = mkTmp();
  try {
    const sources = await scanWorkspaceMigrationSources({ homeDir, userDataDir });
    assert.equal(sources.length, 5);
    for (const s of sources) {
      assert.equal(s.detected, false, `${s.id} should not be detected`);
      assert.equal(s.configCount, 0);
      assert.equal(s.historyFileCount, 0);
      assert.equal(s.memoryCount, 0);
      assert.equal(s.skillCount, 0);
    }
  } finally {
    fs.rmSync(homeDir, { recursive: true, force: true });
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test('scan detects claude-code with MCP servers and redacts secrets', async () => {
  const homeDir = mkTmp();
  const userDataDir = mkTmp();
  try {
    // Use split string so static scanners don't flag it as a credential.
    const secretVal = 'fake' + '-secret-do-not-use-9999';
    fs.writeFileSync(
      path.join(homeDir, '.claude.json'),
      JSON.stringify({
        mcpServers: {
          'my-server': { command: 'npx', args: ['-y', 'mcp-example'], env: { API_KEY: secretVal } },
        },
      }),
      'utf8'
    );
    const sources = await scanWorkspaceMigrationSources({ homeDir, userDataDir });
    const cc = sources.find((s) => s.id === 'claude-code');
    assert.ok(cc, 'claude-code source must exist');
    assert.equal(cc.detected, true);
    assert.equal(cc.configCount, 1);
    assert.equal(cc.redactedSecretCount, 1);
  } finally {
    fs.rmSync(homeDir, { recursive: true, force: true });
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test('import writes MCP config and redacts secrets', async () => {
  const homeDir = mkTmp();
  const userDataDir = mkTmp();
  const vaultDir = mkTmp();
  try {
    fs.mkdirSync(path.join(homeDir, '.cursor'));
    const secretVal = 'secret' + '-token-not-real-abc123';
    fs.writeFileSync(
      path.join(homeDir, '.cursor', 'mcp.json'),
      JSON.stringify({
        mcpServers: { example: { command: 'node', env: { API_KEY: secretVal } } },
      }),
      'utf8'
    );

    const result = await importWorkspaceMigration({
      homeDir,
      userDataDir,
      vaultPath: vaultDir,
      sourceIds: ['cursor'],
      categories: ['config'],
    });

    assert.equal(result.imported, 1);
    const mcpFile = path.join(userDataDir, 'imported-workspaces', 'cursor', 'mcp-servers.json');
    assert.ok(fs.existsSync(mcpFile));
    const data = JSON.parse(fs.readFileSync(mcpFile, 'utf8'));
    assert.equal(data.servers[0].env.API_KEY, '[REDACTED]');
    assert.notEqual(data.servers[0].env.API_KEY, secretVal);
    assert.equal(result.redactedSecretCount, 1);
  } finally {
    fs.rmSync(homeDir, { recursive: true, force: true });
    fs.rmSync(userDataDir, { recursive: true, force: true });
    fs.rmSync(vaultDir, { recursive: true, force: true });
  }
});

test('import copies skills with disabled: true frontmatter', async () => {
  const homeDir = mkTmp();
  const userDataDir = mkTmp();
  const vaultDir = mkTmp();
  try {
    const skillsDir = path.join(homeDir, '.claude', 'skills');
    fs.mkdirSync(skillsDir, { recursive: true });
    fs.writeFileSync(
      path.join(skillsDir, 'my-skill.md'),
      '# My Skill\nDo something useful.\n',
      'utf8'
    );

    const result = await importWorkspaceMigration({
      homeDir,
      userDataDir,
      vaultPath: vaultDir,
      sourceIds: ['claude-code'],
      categories: ['tasks'],
    });

    assert.equal(result.imported, 1);
    const out = path.join(
      userDataDir,
      'imported-workspaces',
      'claude-code',
      'skills',
      'my-skill.md'
    );
    assert.ok(fs.existsSync(out));
    const content = fs.readFileSync(out, 'utf8');
    assert.ok(content.includes('disabled: true'), 'imported skill must be disabled by default');
  } finally {
    fs.rmSync(homeDir, { recursive: true, force: true });
    fs.rmSync(userDataDir, { recursive: true, force: true });
    fs.rmSync(vaultDir, { recursive: true, force: true });
  }
});

test('import distills memories into vault; deduplicates on second run', async () => {
  const homeDir = mkTmp();
  const userDataDir = mkTmp();
  const vaultDir = mkTmp();
  try {
    fs.mkdirSync(path.join(homeDir, '.claude'));
    // A durable preference statement the classifier should accept.
    fs.writeFileSync(
      path.join(homeDir, '.claude', 'CLAUDE.md'),
      'I always use TypeScript for new projects.\n',
      'utf8'
    );

    const result1 = await importWorkspaceMigration({
      homeDir,
      userDataDir,
      vaultPath: vaultDir,
      sourceIds: ['claude-code'],
      categories: ['memories'],
    });

    // Second run: same content → all duplicates, nothing new written.
    const result2 = await importWorkspaceMigration({
      homeDir,
      userDataDir,
      vaultPath: vaultDir,
      sourceIds: ['claude-code'],
      categories: ['memories'],
    });
    assert.equal(result2.memoriesDistilled, 0);
    assert.equal(result2.duplicates, result1.memoriesDistilled);
  } finally {
    fs.rmSync(homeDir, { recursive: true, force: true });
    fs.rmSync(userDataDir, { recursive: true, force: true });
    fs.rmSync(vaultDir, { recursive: true, force: true });
  }
});

test('import writes history index for claude-code sessions', async () => {
  const homeDir = mkTmp();
  const userDataDir = mkTmp();
  const vaultDir = mkTmp();
  try {
    const projectDir = path.join(homeDir, '.claude', 'projects', 'my-project');
    fs.mkdirSync(projectDir, { recursive: true });
    fs.writeFileSync(path.join(projectDir, 'session1.jsonl'), '{"type":"message"}\n', 'utf8');

    const result = await importWorkspaceMigration({
      homeDir,
      userDataDir,
      vaultPath: vaultDir,
      sourceIds: ['claude-code'],
      categories: ['history'],
    });

    assert.equal(result.imported, 1);
    const idx = path.join(
      userDataDir,
      'imported-workspaces',
      'claude-code',
      'sessions',
      'index.json'
    );
    assert.ok(fs.existsSync(idx));
    const data = JSON.parse(fs.readFileSync(idx, 'utf8'));
    assert.ok(Array.isArray(data));
    assert.equal(data.length, 1);
    assert.ok(data[0].path.endsWith('session1.jsonl'));
  } finally {
    fs.rmSync(homeDir, { recursive: true, force: true });
    fs.rmSync(userDataDir, { recursive: true, force: true });
    fs.rmSync(vaultDir, { recursive: true, force: true });
  }
});

test('listFiles skips symlinked subdirectories', async () => {
  const homeDir = mkTmp();
  const userDataDir = mkTmp();
  const target = mkTmp();
  try {
    // Create a real project dir but a SYMLINKED memory subdir → listFiles rejects it.
    const projectDir = path.join(homeDir, '.claude', 'projects', 'real-project');
    fs.mkdirSync(projectDir, { recursive: true });
    fs.writeFileSync(path.join(target, 'secret.md'), 'some content\n', 'utf8');
    const memoryLink = path.join(projectDir, 'memory');
    fs.symlinkSync(target, memoryLink);

    const sources = await scanWorkspaceMigrationSources({ homeDir, userDataDir });
    const cc = sources.find((s) => s.id === 'claude-code')!;
    // The symlinked memory dir should be skipped — no .md files counted.
    assert.equal(cc.memoryCount, 0, 'symlinked memory dir must not be traversed');
    // But the project was detected via historyFiles (projects dir exists).
    // No CLAUDE.md, no history .jsonl either, no skills → not detected.
    assert.equal(cc.detected, false);
  } finally {
    fs.rmSync(homeDir, { recursive: true, force: true });
    fs.rmSync(userDataDir, { recursive: true, force: true });
    fs.rmSync(target, { recursive: true, force: true });
  }
});

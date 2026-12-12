import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { readMcpSettingsFile } from '../../electron/modules/mcp/settings-store';

const tempRoots: string[] = [];

describe('MCP settings corruption handling', () => {
  afterEach(() => {
    for (const root of tempRoots.splice(0)) {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('rejects malformed existing JSON without replacing its contents', () => {
    const root = mkdtempSync(join(tmpdir(), 'newcc-mcp-corrupt-'));
    tempRoots.push(root);
    const settingsPath = join(root, 'mcp-settings.json');
    const malformed = '{"mcpServers":{"server-a":';
    writeFileSync(settingsPath, malformed, 'utf8');

    expect(() => readMcpSettingsFile(settingsPath)).toThrow(/MCP settings/i);
    expect(readFileSync(settingsPath, 'utf8')).toBe(malformed);
  });

  it('still treats a missing settings file as an empty configuration', () => {
    const root = mkdtempSync(join(tmpdir(), 'newcc-mcp-missing-'));
    tempRoots.push(root);

    expect(readMcpSettingsFile(join(root, 'mcp-settings.json'))).toEqual({ mcpServers: {} });
  });

  it.each([
    [{ mcpServers: { broken: null } }, /broken/i],
    [{ mcpServers: { broken: { type: 'unknown', url: 'https://example.test' } } }, /broken/i],
    [{ mcpServers: { broken: { type: 'stdio', command: '' } } }, /broken/i],
  ])(
    'rejects a structurally invalid server entry as a settings read error',
    (contents, pattern) => {
      const root = mkdtempSync(join(tmpdir(), 'newcc-mcp-invalid-entry-'));
      tempRoots.push(root);
      const settingsPath = join(root, 'mcp-settings.json');
      writeFileSync(settingsPath, JSON.stringify(contents), 'utf8');

      expect(() => readMcpSettingsFile(settingsPath)).toThrow(pattern);
    }
  );
});

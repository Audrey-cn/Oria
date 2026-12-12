import { mkdtemp, rm, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  normalizeConnectorSlug,
  scaffoldOriaConnector,
  validateOriaConnector,
} from '../../tools/create-oria-connector.mjs';

describe('create-oria-connector scaffold & validator', () => {
  it('normalizes slugs and rejects invalid connector names', () => {
    expect(normalizeConnectorSlug('My Demo Connector')).toBe('my-demo-connector');
    expect(() => normalizeConnectorSlug('a')).toThrow(/Invalid connector name/);
  });

  it('scaffolds a valid Oria connector package and detects missing executables', async () => {
    const parentDir = await mkdtemp(join(tmpdir(), 'oria-connector-scaffold-'));
    try {
      const created = await scaffoldOriaConnector({ name: 'demo-bridge', parentDir });
      expect(created.slug).toBe('demo-bridge');
      expect(created.toolName).toBe('demo_bridge_ping');

      const valid = await validateOriaConnector(created.root);
      expect(valid).toEqual({ ok: true, root: created.root, errors: [] });

      await unlink(join(created.root, 'bin', 'connector'));
      const broken = await validateOriaConnector(created.root);
      expect(broken.ok).toBe(false);
      expect(broken.errors.join('\n')).toContain('executable not found');
    } finally {
      await rm(parentDir, { recursive: true, force: true });
    }
  });
});

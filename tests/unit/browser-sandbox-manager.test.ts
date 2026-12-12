import { describe, it, expect, afterEach } from 'vitest';
import { mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  assertSingleSegmentFilename,
  BrowserSandboxManager,
} from '../../electron/modules/browser/sandbox-manager';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'oria-browser-sandbox-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

describe('BrowserSandboxManager isolation', () => {
  it('enforces strict single-segment filenames and blocks path traversal', () => {
    expect(assertSingleSegmentFilename('mockup-v2.png')).toBe('mockup-v2.png');
    expect(() => assertSingleSegmentFilename('../secret.env')).toThrow(/Invalid sandbox filename/);
    expect(() => assertSingleSegmentFilename('sub/file.png')).toThrow(/Invalid sandbox filename/);
    expect(() => assertSingleSegmentFilename('a\\b.png')).toThrow(/Invalid sandbox filename/);
    expect(() => assertSingleSegmentFilename('')).toThrow(/Invalid sandbox filename/);
  });

  it('isolates references/ from uploads/ and blocks symlink escapes', async () => {
    const root = await makeTempDir();
    const outsideFile = path.join(root, 'secret.txt');
    await writeFile(outsideFile, 'TOP_SECRET', 'utf8');

    const sandbox = new BrowserSandboxManager(path.join(root, 'sandbox'), 'bs-sandbox-1');
    await sandbox.stageReferenceBuffer('design.txt', 'design spec');
    await sandbox.stageUploadBuffer('resume.pdf', 'pdf-bytes');

    const ref = await sandbox.readReference('design.txt');
    expect(ref.buffer.toString('utf8')).toBe('design spec');

    // uploads/ cannot be read via readReference
    await expect(sandbox.readReference('resume.pdf')).rejects.toThrow();

    // Symlink pointing outside referencesDir must be blocked
    const linkPath = path.join(sandbox.referencesDir, 'escape.txt');
    await symlink(outsideFile, linkPath);
    await expect(sandbox.readReference('escape.txt')).rejects.toThrow(/Sandbox escape blocked/);

    // Uploads wipe clears uploads/ while keeping references/ intact
    const wipe = await sandbox.wipeUploads('cross_origin_navigation');
    expect(wipe.removedFiles).toBe(1);
    expect(await readdir(sandbox.uploadsDir)).toEqual([]);
    expect(await sandbox.listReferences()).toContain('design.txt');

    await sandbox.dispose();
  });
});

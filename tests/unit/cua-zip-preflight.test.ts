import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32 } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';

import { preflightCuaZipArchive } from '../../electron/modules/computer-use/cua-driver-installer';
import { safeExtractZip } from '../../electron/shared/safe-zip-extract';

interface TestEntry {
  name: string;
  data: string;
  mode?: number;
}

/** Minimal STORE-only ZIP writer with Unix mode bits in the external attributes. */
function buildZip(entries: TestEntry[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name);
    const data = Buffer.from(entry.data);
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc >>> 0, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE((3 << 8) | 20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc >>> 0, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(((entry.mode ?? 0o100644) << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, data);
    centrals.push(central, name);
    offset += local.length + name.length + data.length;
  }
  const centralBuffer = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuffer.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralBuffer, end]);
}

describe('preflightCuaZipArchive', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function archive(entries: TestEntry[]): string {
    const dir = mkdtempSync(join(tmpdir(), 'cua-zip-preflight-'));
    dirs.push(dir);
    const path = join(dir, 'driver.zip');
    writeFileSync(path, buildZip(entries));
    return path;
  }

  it('accepts a plain archive', async () => {
    await expect(
      preflightCuaZipArchive(archive([{ name: 'cua-driver.exe', data: 'binary' }]))
    ).resolves.toBeUndefined();
  });

  it('rejects an archive containing a symbolic link before extraction', async () => {
    await expect(
      preflightCuaZipArchive(
        archive([{ name: 'cua-driver.exe', data: '../../etc/passwd', mode: 0o120777 }])
      )
    ).rejects.toMatchObject({ code: 'unsafe-archive' });
  });

  it('rejects path traversal entries', async () => {
    await expect(
      preflightCuaZipArchive(archive([{ name: '../escape.txt', data: 'x' }]))
    ).rejects.toBeDefined();
  });

  it('safeExtractZip extracts nested files and blocks symlinks', async () => {
    const outDir = mkdtempSync(join(tmpdir(), 'safe-zip-out-'));
    dirs.push(outDir);
    await safeExtractZip(archive([{ name: 'nested/hello.txt', data: 'oria' }]), { dir: outDir });
    expect(readFileSync(join(outDir, 'nested/hello.txt'), 'utf8')).toBe('oria');

    const badOut = mkdtempSync(join(tmpdir(), 'safe-zip-bad-'));
    dirs.push(badOut);
    await expect(
      safeExtractZip(archive([{ name: 'link', data: '/etc/passwd', mode: 0o120777 }]), {
        dir: badOut,
      })
    ).rejects.toThrow(/symbolic links/i);
    expect(existsSync(join(badOut, 'link'))).toBe(false);
  });
});

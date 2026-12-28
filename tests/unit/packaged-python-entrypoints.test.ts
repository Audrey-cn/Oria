import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const windows = process.platform === 'win32';
const python = windows ? 'python' : 'python3';
const flags = ['-I', '-B', '-S'];
const tool = resolve('tools/relocate-python-entrypoints.py');
const body = `# 原始脚本
import json, os, sys
print(json.dumps([sys.flags.isolated, sys.flags.dont_write_bytecode, os.getenv("VIA_BIN"), sys.argv[1:]]))
`;
const staging = '/tmp/oria-core-build/linux-x64-staging-fake/extract/python';
const original = `#!${staging}/bin/python3.14\n${body}`;
const self = 'alpha-1.dist-info/RECORD,,';

function row(script: string | Buffer, path = '../../../bin/alpha') {
  const digest = createHash('sha256').update(script).digest('base64url');
  return `${path},sha256=${digest},${Buffer.byteLength(script)}`;
}

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'oria-entrypoints-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function runTool(site: string, home: string, target: string) {
  const args = [...flags, tool, site, home, target, '3.14'];
  const result = spawnSync(python, args, { cwd: root, encoding: 'utf8', timeout: 5000 });
  if (result.error) throw result.error;
  return expect(result.status, result.stderr);
}

function fixture() {
  const home = join(root, '打包 目录', 'python');
  const site = join(home, 'lib', 'python3.14', 'site-packages');
  const bin = join(home, 'bin');
  const script = join(bin, 'alpha');
  const interpreter = join(bin, 'python3.14');
  const record = join(site, 'alpha-1.dist-info', 'RECORD');
  mkdirSync(bin, { recursive: true });
  mkdirSync(join(site, 'alpha-1.dist-info'), { recursive: true });
  writeFileSync(interpreter, '#!/bin/sh\nexport VIA_BIN=yes\nexec "$TEST_PYTHON" "$@"\n', {
    mode: 0o755,
  });
  writeFileSync(script, original, { mode: 0o755 });
  writeFileSync(record, `${row(original)}\n${self}\n`);
  const relocate = () => runTool(site, home, 'linux-x64');
  return { home, script, interpreter, record, relocate };
}

const winPath = '../../Scripts/alpha.exe';
const stub = 'MZ-distlib';

function windowsFixture(extraMember = false, arch = 'x64') {
  const home = join(root, 'python');
  const site = join(home, 'Lib', 'site-packages');
  const distlib = join(site, 'pip', '_vendor', 'distlib');
  const script = join(home, 'Scripts', 'alpha.exe');
  const record = join(site, 'alpha-1.dist-info', 'RECORD');
  mkdirSync(distlib, { recursive: true });
  mkdirSync(join(site, 'alpha-1.dist-info'), { recursive: true });
  mkdirSync(join(home, 'Scripts'));
  writeFileSync(join(home, 'python.exe'), 'MZ-python');
  writeFileSync(join(distlib, arch === 'x64' ? 't64.exe' : 't64-arm.exe'), stub);

  // The staging interpreter occurs in both the uv stub and its embedded script.
  const exe = String.raw`C:\A B\oria-core-build\win32-${arch}-staging-fake\extract\python\python.exe`;
  // A subprocess pipe is not a seekable file on every host.
  const makeZip = `import io, sys, zipfile
archive = io.BytesIO()
source = sys.stdin.buffer.read()
with zipfile.ZipFile(archive, "w") as z:
    z.writestr("__main__.py", source)
    if sys.argv[1] == "extra":
        z.writestr("extra.py", "")
with zipfile.ZipFile(archive) as z:
    assert z.read("__main__.py") == source
sys.stdout.buffer.write(archive.getvalue())
`;
  const zip = execFileSync(python, [...flags, '-c', makeZip, extraMember ? 'extra' : 'normal'], {
    input: `#!"${exe}"\n${body}`,
  });
  const raw = Buffer.concat([Buffer.from(`MZ-uv\0${exe}\0`), zip]);
  writeFileSync(script, raw);
  writeFileSync(record, `${row(raw, winPath)}\r\n${self}\r\n`);
  return { home, script, record, raw, relocate: () => runTool(site, home, `win32-${arch}`) };
}

describe('packaged Python entry points', () => {
  it.each(['x64', 'arm64'])('relocates Windows %s while retaining the original body', (arch) => {
    const { script, record, relocate } = windowsFixture(false, arch);
    relocate().toBe(0);
    const updated = readFileSync(script);
    const header = Buffer.from(`${stub}#!<launcher_dir>\\..\\python.exe -I -B -X utf8\n`);
    expect(updated.subarray(0, header.length)).toEqual(header);
    expect(updated.includes('MZ-uv')).toBe(false);
    expect(updated.includes('oria-core-build')).toBe(false);
    const extract = `import sys, zipfile
with zipfile.ZipFile(sys.argv[1]) as z:
    assert z.namelist() == ["__main__.py"]
    sys.stdout.buffer.write(z.read("__main__.py"))
`;
    expect(execFileSync(python, [...flags, '-c', extract, script])).toEqual(Buffer.from(body));
    expect(readFileSync(record, 'utf8')).toBe(`${row(updated, winPath)}\r\n${self}\r\n`);
  });

  it('keeps Windows extensionless commands on the same UTF-8 interpreter as PE launchers', () => {
    const { home, record, relocate } = windowsFixture();
    const script = join(home, 'Scripts', 'text');
    const path = '../../Scripts/text';
    const src =
      '#!C:\\A\\oria-core-build\\win32-x64-staging-1\\extract\\python\\python.exe\r\n' + body;
    writeFileSync(script, src);
    writeFileSync(record, row(src, path) + '\r\n' + readFileSync(record, 'utf8'));
    relocate().toBe(0);
    const current = readFileSync(script, 'utf8');
    expect(current).toContain('/../python.exe" -I -B -X utf8 "$0" "$@"\n');
    expect(current.endsWith(body)).toBe(true);
    expect(current).not.toContain('oria-core-build');
    expect(readFileSync(record, 'utf8').split('\r\n')[0]).toBe(row(current, path));
  });

  it('rejects extra Windows archive members before changing the launcher or RECORD', () => {
    const { script, record, raw, relocate } = windowsFixture(true);
    relocate().toBeGreaterThan(0);
    expect(readFileSync(script)).toEqual(raw);
    expect(readFileSync(record, 'utf8')).toBe(`${row(raw, winPath)}\r\n${self}\r\n`);
  });

  it('preserves the body, updates RECORD once and leaves hard-linked originals intact', () => {
    const { script, record, relocate } = fixture();
    const oldScript = join(root, 'old-script');
    const oldRecord = join(root, 'old-record');
    linkSync(script, oldScript);
    linkSync(record, oldRecord);
    relocate().toBe(0);
    const updated = readFileSync(script, 'utf8');
    const metadata = readFileSync(record, 'utf8');
    expect(updated).not.toContain(staging);
    expect(updated).toContain('/python3.14" -I -B "$0" "$@"\n');
    expect(updated.endsWith(body)).toBe(true);
    expect(metadata.trimEnd().split(/\r?\n/)).toEqual([row(updated), self]);
    relocate().toBe(0);
    expect(readFileSync(script, 'utf8')).toBe(updated);
    expect(readFileSync(record, 'utf8')).toBe(metadata);
    expect(readFileSync(oldScript, 'utf8')).toBe(original);
    expect(readFileSync(oldRecord, 'utf8')).toBe(`${row(original)}\n${self}\n`);
  });

  it.skipIf(windows)('runs the adjacent isolated Python after moving to another path', () => {
    const { home, relocate } = fixture();
    const exe = execFileSync(python, [...flags, '-c', 'import sys; print(sys.executable)'], {
      encoding: 'utf8',
    }).trim();
    relocate().toBe(0);
    const moved = join(root, '应用 安装目录');
    renameSync(home, moved);
    const args = ['中文 空格', '', '--raw', '$HOME', '*', 'a"b'];
    const output = execFileSync(join(moved, 'bin', 'alpha'), args, {
      cwd: root,
      env: { ...process.env, TEST_PYTHON: exe },
      encoding: 'utf8',
      timeout: 5000,
    });
    expect(JSON.parse(output)).toEqual([1, 1, 'yes', args]);
  });

  it.each(['stale', 'missing'])('rejects a %s RECORD entry before modifying files', (kind) => {
    const { script, record, relocate } = fixture();
    const stale = row(original.replace('json', 'Json'));
    const metadata = kind === 'stale' ? `${stale}\n${self}\n` : `${self}\n`;
    writeFileSync(record, metadata);
    relocate().toBeGreaterThan(0);
    expect(readFileSync(script, 'utf8')).toBe(original);
    expect(readFileSync(record, 'utf8')).toBe(metadata);
  });

  it.skipIf(windows).each(['script', 'record', 'interpreter'] as const)(
    'rejects a %s symlink outside the Python tree',
    (key) => {
      const files = fixture();
      const outside = join(root, 'outside');
      const before = readFileSync(files[key]);
      renameSync(files[key], outside);
      symlinkSync(outside, files[key]);
      files.relocate().toBeGreaterThan(0);
      expect(readFileSync(outside)).toEqual(before);
      expect(readFileSync(files.script, 'utf8')).toBe(original);
    }
  );
});

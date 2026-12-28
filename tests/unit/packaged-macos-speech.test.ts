import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { stageMacSpeechHelper } from '../../tools/stage-macos-speech-helper.mjs';

describe('packaged macOS speech helper', () => {
  let directory: string;
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'oria-stage-speech-'));
  });
  afterEach(() => rmSync(directory, { force: true, recursive: true }));

  it.each([
    ['x64', 'x86_64'],
    ['arm64', 'arm64'],
  ])('builds the %s app for the target with the original usage descriptions', async (arch, cpu) => {
    const calls: string[] = [];
    const run = (file: string, args: string[]) => {
      calls.push(file);
      if (args[0] === '-help-hidden') return '  -explicit-module-build  Prebuild modules';
      if (file === '/usr/bin/lipo') {
        expect(args[0]).toBe('-archs');
        expect(existsSync(args[1])).toBe(true);
        return cpu + '\n';
      }
      expect(args.slice(0, 2)).toEqual(['-target', cpu + '-apple-macosx13.0']);
      expect(args.some((arg) => arg.endsWith('macos-speech-helper.swift'))).toBe(true);
      expect(args).toContain('__info_plist');
      expect(args.slice(4, 7)).toEqual(['-explicit-module-build', '-j', '3']);
      writeFileSync(args[args.indexOf('-o') + 1], 'fixture', { mode: 0o755 });
      return '';
    };
    await stageMacSpeechHelper(join(directory, 'Resources'), arch, run);
    expect(calls).toEqual(['/usr/bin/swiftc', '/usr/bin/swiftc', '/usr/bin/lipo']);
    const contents = join(directory, 'Helpers', 'OriaVoiceInput.app', 'Contents');
    expect(readFileSync(join(contents, 'MacOS', 'speech-helper'), 'utf8')).toBe('fixture');
    expect(readFileSync(join(contents, 'Info.plist'), 'utf8')).toBe(
      readFileSync('electron/modules/voice-input/macos-speech-helper.plist', 'utf8')
    );
  });

  it('rejects unsupported targets before staging', async () => {
    await expect(stageMacSpeechHelper(join(directory, 'Resources'), 'ia32')).rejects.toThrow(
      'Unsupported macOS speech helper architecture'
    );
    expect(readdirSync(directory)).toEqual([]);
  });

  it('removes incomplete helpers after compiler failure or an architecture mismatch', async () => {
    const resources = join(directory, 'Resources');
    await expect(
      stageMacSpeechHelper(resources, 'arm64', (_file: string, args: string[]) => {
        if (args[0] === '-help-hidden') return '-explicit-module-build  Supported';
        writeFileSync(args[args.indexOf('-o') + 1], 'partial');
        throw new Error('SDK failure');
      })
    ).rejects.toThrow('SDK failure');
    await expect(
      stageMacSpeechHelper(resources, 'arm64', (file: string, args: string[]) => {
        if (args[0] === '-help-hidden') return 'old swiftc';
        if (file === '/usr/bin/lipo') return 'x86_64';
        expect(args).not.toContain('-explicit-module-build');
        writeFileSync(args[args.indexOf('-o') + 1], 'fixture', { mode: 0o755 });
        return '';
      })
    ).rejects.toThrow('Expected arm64 speech helper, found x86_64');
    expect(readdirSync(join(directory, 'Helpers'))).toEqual([]);
  });
});

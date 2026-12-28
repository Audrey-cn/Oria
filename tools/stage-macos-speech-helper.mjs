import { execFileSync } from 'node:child_process';
import { constants } from 'node:fs';
import { access, copyFile, mkdir, mkdtemp, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, URL } from 'node:url';

const source = fileURLToPath(new URL('../electron/modules/voice-input/', import.meta.url));

// Build before @electron/osx-sign walks the outer app. Use the target architecture,
// not the builder host (both Intel and Apple Silicon packages can share one host).
export async function stageMacSpeechHelper(resources, arch, run = execFileSync) {
  const cpu = arch === 'x64' ? 'x86_64' : arch === 'arm64' ? 'arm64' : undefined;
  if (!cpu) throw new Error(`Unsupported macOS speech helper architecture: ${arch}`);
  const helpers = path.join(resources, '..', 'Helpers');
  await mkdir(helpers, { recursive: true });
  const work = await mkdtemp(path.join(helpers, '.speech-'));
  try {
    const bundle = path.join(work, 'OriaVoiceInput.app');
    const contents = path.join(bundle, 'Contents');
    const plist = path.join(contents, 'Info.plist');
    const binary = path.join(contents, 'MacOS', 'speech-helper');
    await mkdir(path.dirname(binary), { recursive: true });
    await copyFile(path.join(source, 'macos-speech-helper.plist'), plist);
    // Cold implicit builds can compile the same Swift standard library twice.
    // Probe once before building so older drivers work without a second attempt.
    const help = run('/usr/bin/swiftc', ['-help-hidden'], { encoding: 'utf8', timeout: 30_000 });
    const explicit = /^\s*-explicit-module-build\s/m.test(help);
    run(
      '/usr/bin/swiftc',
      [
        '-target',
        `${cpu}-apple-macosx13.0`,
        '-module-cache-path',
        path.join(work, 'modules'),
        ...(explicit ? ['-explicit-module-build', '-j', '3'] : []),
        '-framework',
        'Foundation',
        '-framework',
        'AVFoundation',
        '-framework',
        'Speech',
        path.join(source, 'macos-speech-helper.swift'),
        '-Xlinker',
        '-sectcreate',
        '-Xlinker',
        '__TEXT',
        '-Xlinker',
        '__info_plist',
        '-Xlinker',
        plist,
        '-o',
        binary,
      ],
      { timeout: 600_000, killSignal: 'SIGINT' }
    );
    await access(binary, constants.X_OK);
    const actual = run('/usr/bin/lipo', ['-archs', binary], { encoding: 'utf8' }).trim();
    if (actual !== cpu) throw new Error(`Expected ${cpu} speech helper, found ${actual}`);
    await rename(bundle, path.join(helpers, 'OriaVoiceInput.app'));
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

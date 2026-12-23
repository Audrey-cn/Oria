import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  isVoiceRecognitionAvailable,
  startVoiceRecognition,
} from '../../electron/modules/voice-input/service';

const launchServices = vi.hoisted(() => ({ executable: '', pidGate: '', noPid: false }));
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  const patched = {
    ...actual,
    execFile: ((...args: Parameters<typeof actual.execFile>) => {
      if (args[0] === '/usr/bin/open' && launchServices.executable) {
        args[0] = launchServices.executable;
      }
      return actual.execFile(...args);
    }) as typeof actual.execFile,
  };
  return { ...patched, default: patched };
});

const hostPlatform = process.platform;
const hostTemporaryDirectory = tmpdir();
let swiftModuleCache: string | undefined;
function sdkModuleCache(): string {
  swiftModuleCache ??= mkdtempSync(join(hostTemporaryDirectory, 'new-cc-swift-test-cache-'));
  return swiftModuleCache;
}
afterAll(() => {
  if (swiftModuleCache) rmSync(swiftModuleCache, { recursive: true, force: true });
});
const platformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform')!;
let directory: string;

function platform(value: string): void {
  Object.defineProperty(process, 'platform', { ...platformDescriptor, value });
}

function executable(name: string, source: string): string {
  const path = join(directory, name);
  writeFileSync(path, `#!${process.execPath}\n${source}\n`, { mode: 0o700 });
  return path;
}

function helper(source: string): string {
  const path = executable('speech-helper', source);
  vi.stubEnv('NEW_CC_MACOS_SPEECH_HELPER', path);
  return path;
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'new-cc-voice-test-'));
  platform('darwin');
  launchServices.executable = '';
  launchServices.pidGate = '';
  launchServices.noPid = false;
  vi.stubEnv('NEW_CC_MACOS_SPEECH_HELPER', '');
  vi.stubEnv('TMPDIR', directory);
});

afterEach(() => {
  Object.defineProperty(process, 'platform', platformDescriptor);
  vi.unstubAllEnvs();
  vi.useRealTimers();
  rmSync(directory, { recursive: true, force: true });
});

// These process fixtures use Unix shebang executables; they also run on Linux CI.
describe.skipIf(hostPlatform === 'win32')('macOS native JSON-lines recognition', () => {
  it('finalizes spoken text on graceful stop without aborting the direct helper', async () => {
    helper(`
      process.on('SIGUSR1', () => {
        console.log(JSON.stringify({kind:'final',text:'spoken before stop'}));
        process.exit(0);
      });
      console.log(JSON.stringify({kind:'preview',text:'spoken before'}));
      setInterval(() => {}, 1000);
    `);
    const cancel = new AbortController();
    const stop = new AbortController();
    let previewReady!: () => void;
    const ready = new Promise<void>((resolve) => {
      previewReady = resolve;
    });
    const preview = vi.fn((text: string) => {
      if (text === 'spoken before') previewReady();
    });
    const result = startVoiceRecognition(cancel.signal, preview, stop.signal);
    try {
      // Synchronize with the real child instead of imposing a 1s startup deadline
      // that depends on how many other Vitest workers are spawning processes.
      await Promise.race([
        ready,
        result.then((receipt) => {
          throw new Error(`Helper exited before its preview: ${JSON.stringify(receipt)}`);
        }),
      ]);
      expect(preview).toHaveBeenCalledWith('spoken before');
      stop.abort();
      await expect(result).resolves.toEqual({
        ok: true,
        transcript: 'spoken before stop',
      });
      expect(cancel.signal.aborted).toBe(false);
    } finally {
      cancel.abort();
      await result;
    }
  });

  it('streams fragmented Unicode lines, dedupes previews, and accepts only the first final', async () => {
    const release = join(directory, 'finish-recording');
    helper(`
      process.stdout.write('not-json\\nnull\\n{"kind":"preview","text":42}\\n');
      process.stdout.write('{"kind":"pre');
      setTimeout(() => {
        process.stdout.write('view","text":"你好"}\\r\\n');
        process.stdout.write('{"kind":"preview","text":"你好"}\\n');
        process.stdout.write('{"kind":"preview","text":"你好 世界"}\\n');
      }, 10);
      const finish = setInterval(() => {
        if (!require('node:fs').existsSync(${JSON.stringify(release)})) return;
        clearInterval(finish);
        process.stdout.write('{"kind":"final","text":"  你好 世界。  "}\\n');
        process.stdout.write('{"kind":"preview","text":"late"}\\n');
        process.stdout.write('{"kind":"final","text":"duplicate final"}');
      }, 10);
    `);
    const previews: string[] = [];
    const result = startVoiceRecognition(undefined, (text) => previews.push(text));
    await vi.waitFor(() => expect(previews).toEqual(['你好', '你好 世界']), { timeout: 5000 });
    writeFileSync(release, 'finish');
    await expect(result).resolves.toEqual({ ok: true, transcript: '你好 世界。' });
  });

  it.each([
    ['speech denied', 'Speech recognition authorization denied.'],
    ['microphone denied', 'Microphone access denied.'],
    ['unavailable', 'Speech recognition is unavailable.'],
  ])('surfaces structured errors: %s', async (_name, error) => {
    helper(`console.log(JSON.stringify({kind:'error',error:${JSON.stringify(error)}}));`);
    await expect(startVoiceRecognition()).resolves.toEqual({ ok: false, error });
  });

  it('preserves the structured error on a nonzero exit and suppresses later previews', async () => {
    helper(`
      console.log(JSON.stringify({kind:'error',error:'Speech recognition restricted.'}));
      console.log(JSON.stringify({kind:'preview',text:'late'}));
      process.exitCode = 1;
    `);
    const preview = vi.fn();
    await expect(startVoiceRecognition(undefined, preview)).resolves.toEqual({
      ok: false,
      error: 'Speech recognition restricted.',
    });
    expect(preview).not.toHaveBeenCalled();
  });

  it('tears down a stalled helper once it reports a terminal structured error', async () => {
    const pidFile = join(directory, 'capture-pid');
    helper(`
      require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
      process.on('SIGTERM', () => {});
      console.log(JSON.stringify({kind:'error',error:'Speech capture timed out while waiting for permission.'}));
      setInterval(() => {}, 1000);
    `);
    const controller = new AbortController();
    const result = startVoiceRecognition(controller.signal);
    try {
      await vi.waitFor(() => expect(existsSync(pidFile)).toBe(true), { timeout: 5000 });
      const receipt = await Promise.race([
        result,
        new Promise((resolve) =>
          setTimeout(() => resolve('still waiting after terminal error'), 1000)
        ),
      ]);
      expect(receipt).toEqual({
        ok: false,
        error: 'Speech capture timed out while waiting for permission.',
      });
      expect(() => process.kill(Number(readFileSync(pidFile, 'utf8')), 0)).toThrow(
        expect.objectContaining({ code: 'ESRCH' })
      );
    } finally {
      controller.abort();
      await result;
    }
  });

  it('reports stderr when the helper fails even after emitting a final', async () => {
    helper(`
      console.log(JSON.stringify({kind:'final',text:'discard me'}));
      console.error('Audio engine failed to start.');
      process.exitCode = 2;
    `);
    await expect(startVoiceRecognition()).resolves.toMatchObject({
      ok: false,
      error: expect.stringContaining('Audio engine failed to start.'),
    });
  });

  it.each(['', '{"kind":"final","text":"  "}', '{"kind":"preview","text":"unfinished"}'])(
    'rejects missing or empty final speech: %s',
    async (output) => {
      helper(`process.stdout.write(${JSON.stringify(output)});`);
      await expect(startVoiceRecognition()).resolves.toEqual({
        ok: false,
        error: 'No speech detected',
      });
    }
  );

  it('terminates on abort, discards late output, and permits a subsequent capture', async () => {
    const stopped = join(directory, 'stopped');
    helper(`
      const fs = require('node:fs');
      process.on('SIGTERM', () => {
        setTimeout(() => {
          fs.writeFileSync(${JSON.stringify(stopped)}, 'stopped');
          console.log(JSON.stringify({kind:'preview',text:'late preview'}));
          console.log(JSON.stringify({kind:'final',text:'late final'}));
          process.exit(0);
        }, 60);
      });
      console.log(JSON.stringify({kind:'preview',text:'listening'}));
      setInterval(() => {}, 1000);
    `);
    const controller = new AbortController();
    const previews: string[] = [];
    const result = startVoiceRecognition(controller.signal, (text) => previews.push(text));
    await vi.waitFor(() => expect(previews).toEqual(['listening']), { timeout: 5000 });
    controller.abort();
    await expect(result).resolves.toMatchObject({
      ok: false,
      error: expect.stringMatching(/cancel|abort/i),
    });
    expect(existsSync(stopped)).toBe(true);
    expect(previews).toEqual(['listening']);
    helper(`console.log(JSON.stringify({kind:'final',text:'next capture'}));`);
    await expect(startVoiceRecognition()).resolves.toEqual({
      ok: true,
      transcript: 'next capture',
    });
  });

  it('does not start the helper when the signal was already aborted', async () => {
    const started = join(directory, 'started');
    helper(`require('node:fs').writeFileSync(${JSON.stringify(started)}, 'started');`);
    const controller = new AbortController();
    controller.abort();
    await expect(startVoiceRecognition(controller.signal)).resolves.toMatchObject({ ok: false });
    expect(existsSync(started)).toBe(false);
  });

  it('kills a noncooperative helper at the hard 30-second deadline', async () => {
    const pidFile = join(directory, 'capture-pid');
    helper(`
      require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
      process.on('SIGTERM', () => {});
      console.log(JSON.stringify({kind:'preview',text:'ready'}));
      setInterval(() => {}, 1000);
    `);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const preview = vi.fn();
    const result = startVoiceRecognition(undefined, preview);
    await vi.waitFor(() => expect(preview).toHaveBeenCalledWith('ready'), { timeout: 5000 });
    await vi.advanceTimersByTimeAsync(30_000);
    await expect(result).resolves.toMatchObject({
      ok: false,
      error: expect.stringMatching(/timed out/i),
    });
    const pid = Number(readFileSync(pidFile, 'utf8'));
    expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }));
  });

  it('keeps Windows preview and final recognition on the same protocol', async () => {
    executable(
      'powershell.exe',
      `
      console.log(JSON.stringify({kind:'preview',text:'Windows preview'}));
      console.log(JSON.stringify({kind:'preview',text:'Windows preview'}));
      console.log(JSON.stringify({kind:'final',text:'Windows final'}));
    `
    );
    platform('win32');
    vi.stubEnv('PATH', directory);
    const previews: string[] = [];
    await expect(startVoiceRecognition(undefined, (text) => previews.push(text))).resolves.toEqual({
      ok: true,
      transcript: 'Windows final',
    });
    expect(previews).toEqual(['Windows preview']);
  });

  it('forces termination before returning cancellation when the helper ignores SIGTERM', async () => {
    const pidFile = join(directory, 'capture-pid');
    helper(`
      require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
      process.on('SIGTERM', () => {});
      console.log(JSON.stringify({kind:'preview',text:'ready'}));
      setInterval(() => {}, 1000);
    `);
    const controller = new AbortController();
    const preview = vi.fn();
    const result = startVoiceRecognition(controller.signal, preview);
    await vi.waitFor(() => expect(preview).toHaveBeenCalledWith('ready'), { timeout: 5000 });
    controller.abort();
    await expect(result).resolves.toMatchObject({
      ok: false,
      error: expect.stringMatching(/cancel|abort/i),
    });
    const pid = Number(readFileSync(pidFile, 'utf8'));
    expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }));
  });

  it('completes cancellation when an exited helper leaves inherited output pipes open', async () => {
    const descendantPid = join(directory, 'descendant-pid');
    helper(`
      const child = require('node:child_process').spawn(process.execPath,
        ['-e', 'setInterval(() => {}, 1000)'], {stdio: ['ignore', 1, 2]});
      require('node:fs').writeFileSync(${JSON.stringify(descendantPid)}, String(child.pid));
      process.on('SIGTERM', () => process.exit(0));
      console.log(JSON.stringify({kind:'preview',text:'ready'}));
      setInterval(() => {}, 1000);
    `);
    const controller = new AbortController();
    const preview = vi.fn();
    const result = startVoiceRecognition(controller.signal, preview);
    try {
      await vi.waitFor(() => expect(preview).toHaveBeenCalledWith('ready'), { timeout: 5000 });
      controller.abort();
      const receipt = await Promise.race([
        result,
        new Promise((resolve) =>
          setTimeout(() => resolve('still waiting for inherited pipes'), 1000)
        ),
      ]);
      expect(receipt).toEqual({ ok: false, error: 'Voice recognition cancelled.' });
    } finally {
      controller.abort();
      if (existsSync(descendantPid)) {
        try {
          process.kill(Number(readFileSync(descendantPid, 'utf8')), 'SIGKILL');
        } catch {
          /* Already exited. */
        }
      }
      await result;
    }
  });
});

describe('native recognition availability', () => {
  it.skipIf(hostPlatform === 'win32')(
    'accepts executable overrides and rejects missing, non-executable, or directory overrides',
    () => {
      const path = helper('');
      vi.stubEnv('PATH', directory);
      expect(isVoiceRecognitionAvailable()).toBe(true);
      chmodSync(path, 0o600);
      expect(isVoiceRecognitionAvailable()).toBe(false);
      vi.stubEnv('NEW_CC_MACOS_SPEECH_HELPER', directory);
      expect(isVoiceRecognitionAvailable()).toBe(false);
      vi.stubEnv('NEW_CC_MACOS_SPEECH_HELPER', join(directory, 'missing'));
      expect(isVoiceRecognitionAvailable()).toBe(false);
    }
  );

  it.skipIf(hostPlatform === 'win32')(
    'finds swiftc on PATH without running it, and notices PATH changes',
    () => {
      const compiler = executable('swiftc', 'process.exit(99);');
      vi.stubEnv('PATH', directory);
      expect(isVoiceRecognitionAvailable()).toBe(true);
      chmodSync(compiler, 0o600);
      expect(isVoiceRecognitionAvailable()).toBe(false);
      vi.stubEnv('PATH', join(directory, 'missing'));
      expect(isVoiceRecognitionAvailable()).toBe(false);
    }
  );

  it('reports Windows available and Linux unavailable regardless of the macOS helper', () => {
    helper('');
    platform('win32');
    expect(isVoiceRecognitionAvailable()).toBe(true);
    platform('linux');
    expect(isVoiceRecognitionAvailable()).toBe(false);
  });

  it('returns a descriptive error for an invalid override', async () => {
    vi.stubEnv('NEW_CC_MACOS_SPEECH_HELPER', join(directory, 'missing'));
    await expect(startVoiceRecognition()).resolves.toMatchObject({
      ok: false,
      error: expect.stringContaining('NEW_CC_MACOS_SPEECH_HELPER'),
    });
  });

  it('returns a descriptive error when swiftc is unavailable', async () => {
    vi.stubEnv('PATH', directory);
    await expect(startVoiceRecognition()).resolves.toMatchObject({
      ok: false,
      error: expect.stringMatching(/swiftc.*(unavailable|not found|install)/i),
    });
  });
});

describe.skipIf(hostPlatform === 'win32')('macOS Swift compilation cache', () => {
  function compiler(source: string): string {
    vi.stubEnv('PATH', directory);
    // LaunchServices is the external seam: run the actual cached executable,
    // with file redirection and a separate helper PID, while open waits for it.
    launchServices.executable = executable(
      'open-fixture',
      `
      const fs = require('node:fs');
      const args = process.argv.slice(2);
      fs.appendFileSync(${JSON.stringify(join(directory, 'launches'))}, JSON.stringify(args) + '\\n');
      const app = args[args.indexOf('--args') - 1];
      const childArgs = args.slice(args.indexOf('--args') + 1);
      const stdout = fs.openSync(args[args.indexOf('--stdout') + 1], 'w');
      const stderr = fs.openSync(args[args.indexOf('--stderr') + 1], 'w');
      const child = require('node:child_process').spawn(
        require('node:path').join(app, 'Contents/MacOS/speech-helper'), childArgs,
        {stdio: ['ignore', stdout, stderr]});
      fs.closeSync(stdout);
      fs.closeSync(stderr);
      const publishPid = () => fs.writeFileSync(childArgs[childArgs.indexOf('--pid-file') + 1], String(child.pid));
      if (!${launchServices.noPid}) {
        const gate = ${JSON.stringify(launchServices.pidGate)};
        if (gate) {
          const wait = setInterval(() => {
            if (!fs.existsSync(gate)) return;
            clearInterval(wait);
            publishPid();
          }, 10);
        } else publishPid();
      }
      child.once('exit', () => process.exit(0));
    `
    );
    return executable('swiftc', source);
  }

  it('compiles once for concurrent requests and reuses only an atomically completed executable', async () => {
    const log = join(directory, 'compiles');
    compiler(`
      const fs = require('node:fs');
      const args = process.argv.slice(2);
      const output = args[args.indexOf('-o') + 1];
      fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + '\\n');
      setTimeout(() => fs.writeFileSync(output,
        ${JSON.stringify(`#!${process.execPath}\nconsole.log(JSON.stringify({kind:'final',text:'cached transcript'}));\n`)},
        {mode:0o700}), 80);
    `);
    const first = startVoiceRecognition();
    const second = startVoiceRecognition();
    const want = { ok: true, transcript: 'cached transcript' };
    await expect(first).resolves.toEqual(want);
    await expect(second).resolves.toEqual(want);
    await expect(startVoiceRecognition()).resolves.toEqual(want);
    const calls = readFileSync(log, 'utf8').trim().split('\n');
    expect(calls).toHaveLength(1);
    const args = JSON.parse(calls[0]) as string[];
    expect(args.slice(0, 6)).toEqual([
      '-framework',
      'Foundation',
      '-framework',
      'AVFoundation',
      '-framework',
      'Speech',
    ]);
    const cache = join(directory, `new-cc-macos-speech-${process.getuid?.() ?? 'user'}`);
    expect(args[args.indexOf('-module-cache-path') + 1]).toBe(join(cache, 'module-cache'));
    expect(readdirSync(cache).filter((name) => name !== 'module-cache')).toEqual([
      expect.stringMatching(/^OriaVoiceInput-[a-f0-9]{64}\.app$/u),
    ]);
    const launches = readFileSync(join(directory, 'launches'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as string[]);
    expect(launches).toHaveLength(3);
    const launch = launches[0];
    expect(launch.slice(0, 5)).toEqual(['-W', '-n', '-g', '--stdout', expect.any(String)]);
    expect(launch[5]).toBe('--stderr');
    expect(launch.slice(-3, -1)).toEqual(['--args', '--pid-file']);
    const app = launch[7];
    const plist = readFileSync(join(app, 'Contents/Info.plist'), 'utf8');
    for (const key of [
      'CFBundleIdentifier',
      'CFBundleName',
      'CFBundleExecutable',
      'CFBundlePackageType',
      'LSUIElement',
      'NSSpeechRecognitionUsageDescription',
      'NSMicrophoneUsageDescription',
    ])
      expect(plist).toContain(`<key>${key}</key>`);
    expect(plist).toContain('<string>speech-helper</string>');
    expect(plist).toContain('<string>APPL</string>');
    expect(plist).toContain('<string>ai.oria.speech-helper</string>');
    expect(plist).toContain('<string>Oria Voice Input</string>');
    expect(plist).toContain('<key>LSUIElement</key><true/>');
    for (const launch of launches) {
      for (const index of [4, 6, 10]) expect(existsSync(launch[index])).toBe(false);
    }
  });

  function compiledFixture(source: string): void {
    compiler(`
      const fs = require('node:fs');
      const args = process.argv.slice(2);
      fs.mkdirSync(args[args.indexOf('-module-cache-path') + 1], {recursive: true});
      fs.writeFileSync(args[args.indexOf('-o') + 1],
        ${JSON.stringify(`#!${process.execPath}\n${source}\n`)}, {mode:0o700});
    `);
  }

  function launchFiles(): { stdout: string; stderr: string; pid: string } {
    const launches = readFileSync(join(directory, 'launches'), 'utf8').trim().split('\n');
    const args = JSON.parse(launches[launches.length - 1]) as string[];
    return { stdout: args[4], stderr: args[6], pid: args[10] };
  }

  function expectSessionCleaned(): void {
    for (const file of Object.values(launchFiles())) expect(existsSync(file)).toBe(false);
  }

  it('streams file previews before open exits and finalizes the helper PID on stop', async () => {
    compiledFixture(`
      process.on('SIGUSR1', () => {
        process.stdout.write(JSON.stringify({kind:'final',text:'你好 世界。'}));
        process.exit(0);
      });
      const bytes = Buffer.from(JSON.stringify({kind:'preview',text:'你好 世界'}) + '\\n');
      const cut = bytes.indexOf(Buffer.from('你')) + 1;
      process.stdout.write(bytes.subarray(0, cut));
      setTimeout(() => process.stdout.write(bytes.subarray(cut)), 120);
      setInterval(() => {}, 1000);
    `);
    const cancel = new AbortController();
    const stop = new AbortController();
    const preview = vi.fn();
    const result = startVoiceRecognition(cancel.signal, preview, stop.signal);
    let receipt: unknown;
    void result.then((value) => {
      receipt = value;
    });
    let pid: number | undefined;
    try {
      await vi.waitFor(
        () => {
          expect(receipt).toBeUndefined();
          expect(preview).toHaveBeenCalledExactlyOnceWith('你好 世界');
        },
        { timeout: 5000 }
      );
      pid = Number(readFileSync(launchFiles().pid, 'utf8'));
      stop.abort();
      await expect(result).resolves.toEqual({ ok: true, transcript: '你好 世界。' });
      expect(cancel.signal.aborted).toBe(false);
      expectSessionCleaned();
      expect(() => process.kill(pid!, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }));
    } finally {
      cancel.abort();
      await result;
      if (pid) {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {
          /* Already exited. */
        }
      }
    }
  });

  it.each([false, true])(
    'cancels the actual helper and cleans files (ignore SIGTERM: %s)',
    async (ignoreTerm) => {
      const stopped = join(directory, 'received-term');
      compiledFixture(`
      process.on('SIGTERM', () => {
        require('node:fs').writeFileSync(${JSON.stringify(stopped)}, 'received');
        if (!${ignoreTerm}) process.exit(0);
      });
      console.log(JSON.stringify({kind:'preview',text:'ready'}));
      setInterval(() => {}, 1000);
    `);
      const cancel = new AbortController();
      const preview = vi.fn();
      const result = startVoiceRecognition(cancel.signal, preview);
      let pid: number | undefined;
      try {
        await vi.waitFor(() => expect(preview).toHaveBeenCalledWith('ready'), { timeout: 5000 });
        pid = Number(readFileSync(launchFiles().pid, 'utf8'));
        cancel.abort();
        await expect(result).resolves.toEqual({ ok: false, error: 'Voice recognition cancelled.' });
        expect(existsSync(stopped)).toBe(true);
        expectSessionCleaned();
        expect(() => process.kill(pid!, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }));
      } finally {
        cancel.abort();
        await result;
        if (pid) {
          try {
            process.kill(pid, 'SIGKILL');
          } catch {
            /* Already exited. */
          }
        }
      }
    }
  );

  it('queues cancellation until the helper publishes its PID', async () => {
    // Publish only after abort, even on a slow test machine.
    launchServices.pidGate = join(directory, 'publish-pid');
    const stopped = join(directory, 'received-term');
    compiledFixture(`
      process.on('SIGTERM', () => {
        require('node:fs').writeFileSync(${JSON.stringify(stopped)}, String(process.pid));
        process.exit(0);
      });
      console.log(JSON.stringify({kind:'preview',text:'ready before PID'}));
      setInterval(() => {}, 1000);
    `);
    const cancel = new AbortController();
    const preview = vi.fn();
    const result = startVoiceRecognition(cancel.signal, preview);
    try {
      await vi.waitFor(() => expect(preview).toHaveBeenCalledWith('ready before PID'), {
        timeout: 5000,
      });
      expect(existsSync(launchFiles().pid)).toBe(false);
      cancel.abort();
      writeFileSync(launchServices.pidGate, 'release');
      await expect(result).resolves.toEqual({ ok: false, error: 'Voice recognition cancelled.' });
      expectSessionCleaned();
      expect(() => process.kill(Number(readFileSync(stopped, 'utf8')), 0)).toThrow(
        expect.objectContaining({ code: 'ESRCH' })
      );
    } finally {
      cancel.abort();
      writeFileSync(launchServices.pidGate, 'release');
      await result;
    }
  });

  it('finishes cancellation when LaunchServices exits without publishing a PID', async () => {
    launchServices.noPid = true;
    compiledFixture(`console.log(JSON.stringify({kind:'preview',text:'no PID'}));`);
    const cancel = new AbortController();
    const cancelled = new Promise<void>((resolve) => {
      cancel.signal.addEventListener('abort', () => resolve(), { once: true });
    });
    const result = startVoiceRecognition(cancel.signal, () => cancel.abort());
    // The cancellation deadline starts at the preview, after the helper launches.
    await cancelled;
    const receipt = await Promise.race([
      result,
      new Promise((resolve) => setTimeout(() => resolve('cancellation stayed pending'), 3500)),
    ]);
    expect(receipt).toEqual({ ok: false, error: 'Voice recognition cancelled.' });
    expectSessionCleaned();
    await result;
  });

  it.each([
    ["console.error('Audio capture failed');", 'Audio capture failed'],
    [
      "process.stdout.write(JSON.stringify({kind:'error',error:'Speech permission denied'}));",
      'Speech permission denied',
    ],
  ])('reports file diagnostics when open itself exits successfully: %s', async (source, error) => {
    compiledFixture(source);
    await expect(startVoiceRecognition()).resolves.toEqual({ ok: false, error });
    expectSessionCleaned();
  });

  it('kills a helper that reports a terminal error then stalls', async () => {
    compiledFixture(`
      process.on('SIGTERM', () => {});
      console.log(JSON.stringify({kind:'error',error:'permission timeout'}));
      setInterval(() => {}, 1000);
    `);
    await expect(startVoiceRecognition()).resolves.toEqual({
      ok: false,
      error: 'permission timeout',
    });
    expectSessionCleaned();
  });

  it('bounds redirected output and terminates a noisy helper', async () => {
    compiledFixture(`
      process.on('SIGTERM', () => {});
      process.stdout.write('x'.repeat(129 * 1024));
      setInterval(() => {}, 1000);
    `);
    await expect(startVoiceRecognition()).resolves.toMatchObject({
      ok: false,
      error: expect.stringContaining('128 KiB limit'),
    });
    expectSessionCleaned();
  });

  it('gives capture its full timeout after cold compilation exceeds the capture budget', async () => {
    const compileStarted = join(directory, 'compiler-started');
    const compileRelease = join(directory, 'finish-compilation');
    compiler(`
      const fs = require('node:fs');
      const args = process.argv.slice(2);
      fs.writeFileSync(${JSON.stringify(compileStarted)}, 'started');
      const wait = setInterval(() => {
        if (!fs.existsSync(${JSON.stringify(compileRelease)})) return;
        clearInterval(wait);
        fs.writeFileSync(args[args.indexOf('-o') + 1],
          ${JSON.stringify(`#!${process.execPath}\nconsole.log(JSON.stringify({kind:'preview',text:'ready after compile'}));\nsetInterval(() => {}, 1000);\n`)}, {mode:0o700});
      }, 10);
    `);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const controller = new AbortController();
    const preview = vi.fn();
    const result = startVoiceRecognition(controller.signal, preview);
    try {
      await vi.waitFor(() => expect(existsSync(compileStarted)).toBe(true), { timeout: 5000 });
      await vi.advanceTimersByTimeAsync(31_000);
      expect(preview).not.toHaveBeenCalled();
      writeFileSync(compileRelease, 'finish');
      await vi.waitFor(() => expect(preview).toHaveBeenCalledWith('ready after compile'), {
        timeout: 5000,
      });
      let settled = false;
      void result.then(() => {
        settled = true;
      });
      await vi.advanceTimersByTimeAsync(29_000);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1000);
      await expect(result).resolves.toMatchObject({
        ok: false,
        error: expect.stringMatching(/timed out/i),
      });
    } finally {
      controller.abort();
      await vi.advanceTimersByTimeAsync(250);
      await result;
    }
  });

  it('surfaces compiler diagnostics and removes incomplete artifacts', async () => {
    compiler(`console.error('SDK is missing Speech.framework'); process.exitCode = 1;`);
    await expect(startVoiceRecognition()).resolves.toMatchObject({
      ok: false,
      error: expect.stringMatching(/compilation failed:.*SDK is missing Speech.framework/su),
    });
    const cache = join(directory, `new-cc-macos-speech-${process.getuid?.() ?? 'user'}`);
    expect(readdirSync(cache).filter((name) => name !== 'module-cache')).toEqual([]);
  });

  it('rejects a compiler that exits successfully without producing an executable', async () => {
    compiler('');
    await expect(startVoiceRecognition()).resolves.toMatchObject({
      ok: false,
      error: expect.stringContaining('did not produce an executable'),
    });
  });

  it('cancels during compilation without launching capture or publishing an unfinished binary', async () => {
    const started = join(directory, 'compiler-started');
    compiler(`
      require('node:fs').writeFileSync(${JSON.stringify(started)}, 'started');
      setInterval(() => {}, 1000);
    `);
    const controller = new AbortController();
    const result = startVoiceRecognition(controller.signal);
    await vi.waitFor(() => expect(existsSync(started)).toBe(true), { timeout: 5000 });
    controller.abort();
    await expect(result).resolves.toMatchObject({
      ok: false,
      error: expect.stringMatching(/cancel|abort/i),
    });
    const cache = join(directory, `new-cc-macos-speech-${process.getuid?.() ?? 'user'}`);
    expect(readdirSync(cache).filter((name) => name !== 'module-cache')).toEqual([]);
  });

  it('cancels compiler descendants instead of leaving a cold compilation running in the background', async () => {
    const descendantPid = join(directory, 'compiler-descendant-pid');
    compiler(`
      const child = require('node:child_process').spawn(process.execPath,
        ['-e', 'setInterval(() => {}, 1000)'], {stdio: 'ignore'});
      require('node:fs').writeFileSync(${JSON.stringify(descendantPid)}, String(child.pid));
      setInterval(() => {}, 1000);
    `);
    const controller = new AbortController();
    const result = startVoiceRecognition(controller.signal);
    try {
      await vi.waitFor(() => expect(existsSync(descendantPid)).toBe(true), { timeout: 5000 });
      controller.abort();
      await expect(result).resolves.toEqual({ ok: false, error: 'Voice recognition cancelled.' });
      const pid = Number(readFileSync(descendantPid, 'utf8'));
      await vi.waitFor(
        () =>
          expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' })),
        { timeout: 1000 }
      );
    } finally {
      controller.abort();
      if (existsSync(descendantPid)) {
        try {
          process.kill(Number(readFileSync(descendantPid, 'utf8')), 'SIGKILL');
        } catch {
          /* Already exited. */
        }
      }
      await result;
    }
  });

  it('cancels a waiting request without aborting the active compiler', async () => {
    const started = join(directory, 'compiler-started');
    const release = join(directory, 'finish-compilation');
    compiler(`
      const fs = require('node:fs');
      const args = process.argv.slice(2);
      fs.writeFileSync(${JSON.stringify(started)}, 'started');
      const wait = setInterval(() => {
        if (!fs.existsSync(${JSON.stringify(release)})) return;
        clearInterval(wait);
        fs.writeFileSync(args[args.indexOf('-o') + 1],
          ${JSON.stringify(`#!${process.execPath}\nconsole.log(JSON.stringify({kind:'final',text:'owner result'}));\n`)}, {mode:0o700});
      }, 10);
    `);
    const owner = startVoiceRecognition();
    await vi.waitFor(() => expect(existsSync(started)).toBe(true), { timeout: 5000 });
    const controller = new AbortController();
    const waiter = startVoiceRecognition(controller.signal);
    controller.abort();
    await expect(waiter).resolves.toMatchObject({
      ok: false,
      error: expect.stringMatching(/cancel|abort/i),
    });
    writeFileSync(release, 'finish');
    await expect(owner).resolves.toEqual({ ok: true, transcript: 'owner result' });
  });
});

it.skipIf(hostPlatform !== 'darwin')(
  'pumps the helper main RunLoop so first-start authorization callbacks can run',
  () => {
    // Exercise the real entrypoint with a Foundation timer in place of the
    // permission request. No Speech or microphone authorization is invoked.
    const source = readFileSync(
      resolve('electron/modules/voice-input/macos-speech-helper.swift'),
      'utf8'
    );
    const bootstrap = source.slice(source.indexOf('private let capture = SpeechCapture()'));
    const harness = join(directory, 'runloop.swift');
    const binary = join(directory, 'runloop-check');
    writeFileSync(
      harness,
      `
      import Foundation
      import Darwin
      final class SpeechCapture: @unchecked Sendable {
        func start() {
          let timer = Timer(timeInterval: 0.02, repeats: false) { _ in
            print("authorization callback delivered")
            exit(0)
          }
          RunLoop.main.add(timer, forMode: .default)
        }
      }
      ${bootstrap}
    `
    );
    execFileSync(
      '/usr/bin/swiftc',
      ['-module-cache-path', sdkModuleCache(), harness, '-o', binary],
      { timeout: 120_000, stdio: 'pipe' }
    );
    let output = '';
    try {
      output = execFileSync(binary, [], { timeout: 1500, encoding: 'utf8' });
    } catch (error) {
      output = String((error as { stdout?: string }).stdout ?? '');
    }
    expect(output).toContain('authorization callback delivered');
  },
  120_000
);

it.skipIf(hostPlatform !== 'darwin')(
  'compiles the real Swift helper using the macOS SDK without opening the microphone',
  () => {
    platform(hostPlatform);
    execFileSync(
      '/usr/bin/swiftc',
      [
        '-module-cache-path',
        sdkModuleCache(),
        '-framework',
        'Foundation',
        '-framework',
        'AVFoundation',
        '-framework',
        'Speech',
        resolve('electron/modules/voice-input/macos-speech-helper.swift'),
        '-o',
        join(directory, 'compiled-helper'),
      ],
      { timeout: 120_000, stdio: 'pipe' }
    );
    expect(readFileSync(join(directory, 'compiled-helper')).length).toBeGreaterThan(0);
  },
  120_000
);

it.skipIf(hostPlatform !== 'darwin')(
  'writes its own PID and handles SIGUSR1 in capturing and authorizing phases',
  async () => {
    const { runBundledRecognition, runNativeRecognition } =
      await import('../../electron/modules/voice-input/native-recognition');
    const source = readFileSync(
      resolve('electron/modules/voice-input/macos-speech-helper.swift'),
      'utf8'
    );
    const request = `SFSpeechRecognizer.requestAuthorization { [weak self] status in
            DispatchQueue.main.async {
                self?.speechAuthorizationCompleted(status)
            }
        }`;
    expect(source).toContain(request);
    const harness = join(directory, 'signal-helper.swift');
    const appBundle = join(directory, 'SignalHelper.app');
    const contents = join(appBundle, 'Contents');
    mkdirSync(join(contents, 'MacOS'), { recursive: true });
    const binary = join(contents, 'MacOS', 'speech-helper');
    writeFileSync(
      join(contents, 'Info.plist'),
      `<?xml version="1.0" encoding="UTF-8"?>
      <plist version="1.0"><dict>
      <key>CFBundleIdentifier</key><string>ai.oria.speech-helper.test</string>
      <key>CFBundleName</key><string>Oria Speech Signal Test</string>
      <key>CFBundleExecutable</key><string>speech-helper</string>
      <key>CFBundlePackageType</key><string>APPL</string>
      <key>LSUIElement</key><true/>
      </dict></plist>`
    );
    writeFileSync(
      harness,
      source.replace(
        request,
        `
        if (try? String(contentsOfFile: ${JSON.stringify(join(directory, 'capture-mode'))}, encoding: .utf8)) == "1" {
            phase = .capturing
            captureDeadline = now + 20
            latestText = "spoken text survives stop"
        }
        emit(["kind": "preview", "text": "signal handlers ready"])
    `
      )
    );
    execFileSync(
      '/usr/bin/swiftc',
      [
        '-module-cache-path',
        sdkModuleCache(),
        '-framework',
        'Foundation',
        '-framework',
        'AVFoundation',
        '-framework',
        'Speech',
        harness,
        '-o',
        binary,
      ],
      { timeout: 120_000, stdio: 'pipe' }
    );
    expect(statSync(binary).mode & 0o111).not.toBe(0);
    expect(execFileSync('/usr/bin/file', [binary], { encoding: 'utf8' })).toContain('Mach-O');
    expect(
      execFileSync('/usr/bin/plutil', ['-lint', join(contents, 'Info.plist')], { encoding: 'utf8' })
    ).toContain('OK');
    for (const capturing of [true, false]) {
      writeFileSync(join(directory, 'capture-mode'), capturing ? '1' : '0');
      const cancel = new AbortController();
      const stop = new AbortController();
      const pidFile = join(directory, 'own-pid');
      const preview = vi.fn();
      // The real Swift state/signal handlers always run without asking for consent.
      // Opt into the GUI LaunchServices smoke outside a sandbox. In this seatbelt
      // runner open returned -10827 even for a valid executable and plist.
      // The file transport and separate helper PID are covered above on all Unix hosts.
      const files = {
        stdout: join(directory, 'signal-stdout'),
        stderr: join(directory, 'signal-stderr'),
        pid: pidFile,
      };
      writeFileSync(files.stdout, '');
      writeFileSync(files.stderr, '');
      const result =
        process.env.NEW_CC_TEST_LAUNCHSERVICES === '1'
          ? runBundledRecognition(appBundle, files, cancel.signal, preview, stop.signal)
          : runNativeRecognition(
              binary,
              ['--pid-file', pidFile],
              cancel.signal,
              preview,
              stop.signal
            );
      let receipt: unknown;
      void result.then((value) => {
        receipt = value;
      });
      try {
        await vi.waitFor(
          () => {
            expect(receipt).toBeUndefined();
            expect(preview).toHaveBeenCalledWith('signal handlers ready');
          },
          { timeout: 5000 }
        );
        const pid = Number(readFileSync(pidFile, 'utf8'));
        expect(() => process.kill(pid, 0)).not.toThrow();
        stop.abort();
        if (capturing)
          await expect(result).resolves.toEqual({
            ok: true,
            transcript: 'spoken text survives stop',
          });
        else
          await expect(result).resolves.toMatchObject({
            ok: false,
            error: expect.stringMatching(/cancelled.*permission/),
          });
        expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }));
      } finally {
        cancel.abort();
        await result;
      }
    }
  },
  120_000
);

import { execFile, execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { clearTimeout as clearRealTimeout, setTimeout as setRealTimeout } from 'node:timers';
import { promisify } from 'node:util';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { compileSpeechHelper } from '../../electron/modules/voice-input/macos-speech';
import { RECOGNITION_TIMEOUT_MS } from '../../electron/modules/voice-input/native-recognition';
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

// A preview can follow multiple cold process launches. Synchronize with the
// protocol and surface an early exit before checking stop or cancellation.
function firstPreview() {
  const { promise, resolve } = Promise.withResolvers<string>();
  async function wait(result: ReturnType<typeof startVoiceRecognition>) {
    // Keep a real deadline even when capture timers are simulated. Leave time
    // for the caller's finally block to release the PID gate and reap the child.
    const deadline = Promise.withResolvers<never>();
    const timer = setRealTimeout(
      () => deadline.reject(new Error('No first preview from the speech fixture')),
      10_000
    );
    try {
      return await Promise.race([promise, result, deadline.promise]);
    } finally {
      clearRealTimeout(timer);
    }
  }
  return { preview: vi.fn(resolve), wait };
}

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
    const { preview, wait } = firstPreview();
    const result = startVoiceRecognition(cancel.signal, preview, stop.signal);
    try {
      expect(await wait(result)).toBe('spoken before');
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
      console.log(JSON.stringify({kind:'preview',text:'reporting terminal error'}));
      console.log(JSON.stringify({kind:'error',error:'Speech capture timed out while waiting for permission.'}));
      setInterval(() => {}, 1000);
    `);
    const controller = new AbortController();
    const { preview, wait } = firstPreview();
    const result = startVoiceRecognition(controller.signal, preview);
    try {
      expect(await wait(result)).toBe('reporting terminal error');
      expect(existsSync(pidFile)).toBe(true);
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

  function packagedApp() {
    const contents = join(directory, '测试 Oria.app', 'Contents');
    const bundle = join(contents, 'Helpers', 'OriaVoiceInput.app');
    const helper = join(bundle, 'Contents', 'MacOS');
    mkdirSync(helper, { recursive: true });
    mkdirSync(join(contents, 'Resources'));
    return { bundle, helper, resourcesPath: join(contents, 'Resources') };
  }

  it('keeps development builds on the compiler even when Electron sets resourcesPath', () => {
    compiler('throw new Error("availability must not run the compiler")');
    const { resourcesPath } = packagedApp();
    Object.defineProperty(process, 'resourcesPath', { value: resourcesPath, configurable: true });
    Object.defineProperty(process, 'defaultApp', { value: true, configurable: true });
    try {
      expect(isVoiceRecognitionAvailable()).toBe(true);
      vi.stubEnv('PATH', join(directory, 'missing'));
      expect(isVoiceRecognitionAvailable()).toBe(false);
      expect(existsSync(join(directory, 'launches'))).toBe(false);
    } finally {
      Reflect.deleteProperty(process, 'resourcesPath');
      Reflect.deleteProperty(process, 'defaultApp');
    }
  });

  it('uses the installed helper without swiftc or a warm cache', async () => {
    rmSync(compiler('throw new Error("compiler must not run")'));
    const { bundle, helper, resourcesPath } = packagedApp();
    writeFileSync(join(helper, '..', 'Info.plist'), '<plist/>');
    renameSync(
      executable('installed', "console.log(JSON.stringify({kind:'final',text:'packaged'}))"),
      join(helper, 'speech-helper')
    );
    Object.defineProperty(process, 'resourcesPath', { value: resourcesPath, configurable: true });
    try {
      expect(isVoiceRecognitionAvailable()).toBe(true);
      await expect(startVoiceRecognition()).resolves.toEqual({ ok: true, transcript: 'packaged' });
      const launch = JSON.parse(readFileSync(join(directory, 'launches'), 'utf8'));
      expect(launch[7]).toBe(bundle);
      expect(readdirSync(directory).some((name) => name.startsWith('new-cc-macos-speech-'))).toBe(
        false
      );
    } finally {
      Reflect.deleteProperty(process, 'resourcesPath');
    }
  });

  it('rejects an incomplete installed helper without invoking PATH, preserving overrides', async () => {
    const marker = join(directory, 'unexpected-compile');
    compiler(`require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'unexpected');`);
    const { helper: macOS, resourcesPath } = packagedApp();
    Object.defineProperty(process, 'resourcesPath', { value: resourcesPath, configurable: true });
    try {
      expect(isVoiceRecognitionAvailable()).toBe(false);
      renameSync(executable('no-plist', ''), join(macOS, 'speech-helper'));
      expect(isVoiceRecognitionAvailable()).toBe(false);
      await expect(startVoiceRecognition()).resolves.toMatchObject({
        ok: false,
        error: expect.stringContaining('Reinstall Oria'),
      });
      expect(existsSync(marker)).toBe(false);
      helper("console.log(JSON.stringify({kind:'final',text:'override'}))");
      expect(isVoiceRecognitionAvailable()).toBe(true);
      await expect(startVoiceRecognition()).resolves.toEqual({ ok: true, transcript: 'override' });
    } finally {
      Reflect.deleteProperty(process, 'resourcesPath');
    }
  });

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
    if (process.arch === 'x64') {
      expect(args.slice(-3)).toEqual(['-explicit-module-build', '-j', '3']);
    } else {
      expect(args).not.toContain('-explicit-module-build');
    }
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
    const { preview, wait } = firstPreview();
    const result = startVoiceRecognition(cancel.signal, preview, stop.signal);
    let receipt: unknown;
    void result.then((value) => {
      receipt = value;
    });
    let pid: number | undefined;
    try {
      expect(await wait(result)).toBe('你好 世界');
      expect(receipt).toBeUndefined();
      expect(preview).toHaveBeenCalledExactlyOnceWith('你好 世界');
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
      const { preview, wait } = firstPreview();
      const result = startVoiceRecognition(cancel.signal, preview);
      let pid: number | undefined;
      try {
        expect(await wait(result)).toBe('ready');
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
    const { preview, wait } = firstPreview();
    const result = startVoiceRecognition(cancel.signal, preview);
    try {
      expect(await wait(result)).toBe('ready before PID');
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
    const { preview, wait } = firstPreview();
    const result = startVoiceRecognition(controller.signal, preview);
    try {
      await vi.waitFor(() => expect(existsSync(compileStarted)).toBe(true), { timeout: 5000 });
      await vi.advanceTimersByTimeAsync(31_000);
      expect(preview).not.toHaveBeenCalled();
      writeFileSync(compileRelease, 'finish');
      expect(await wait(result)).toBe('ready after compile');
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

  it('enforces the 120 s development compiler deadline and reaps the driver', async () => {
    const marker = join(directory, 'driver-pid');
    const driver = compiler(`
      require('node:fs').writeFileSync(${JSON.stringify(marker)}, String(process.pid));
      setInterval(() => {}, 1000);
    `);
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    const controller = new AbortController();
    const started = Date.now();
    const result = compileSpeechHelper(driver, ['example.swift'], controller.signal);
    const observed = result.catch((error: unknown) => error);
    try {
      await vi.waitFor(() => expect(existsSync(marker)).toBe(true), { timeout: 5000 });
      const pid = Number(readFileSync(marker, 'utf8'));
      await vi.advanceTimersByTimeAsync(119_999 - (Date.now() - started));
      expect(() => process.kill(pid, 0)).not.toThrow();
      await vi.advanceTimersByTimeAsync(1);
      expect(await observed).toEqual(new Error('Swift compilation timed out.'));
      expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }));
    } finally {
      controller.abort();
      await vi.advanceTimersByTimeAsync(1000);
      await observed;
    }
  });

  it.skipIf(process.arch !== 'x64')(
    'uses legacy arguments only for an unknown build flag',
    async () => {
      const log = join(directory, 'driver-args');
      const driver = executable(
        'swiftc',
        `
      const args = process.argv.slice(2);
      require('node:fs').appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + '\\n');
      if (args.includes('-explicit-module-build')) {
        console.error("error: unknown argument: '-explicit-module-build'");
        process.exit(1);
      }
    `
      );
      await compileSpeechHelper(driver, ['example.swift']);
      expect(
        readFileSync(log, 'utf8')
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line))
      ).toEqual([['example.swift', '-explicit-module-build', '-j', '3'], ['example.swift']]);
    }
  );

  it('surfaces compiler diagnostics and removes incomplete artifacts', async () => {
    const marker = join(directory, 'invocations');
    compiler(`
      require('node:fs').appendFileSync(${JSON.stringify(marker)}, 'x');
      console.error('SDK is missing Speech.framework');
      process.exitCode = 1;
    `);
    await expect(startVoiceRecognition()).resolves.toMatchObject({
      ok: false,
      error: expect.stringMatching(/compilation failed:.*SDK is missing Speech.framework/su),
    });
    expect(readFileSync(marker, 'utf8')).toBe('x');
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

  it('lets the compiler stop a frontend in its own process group', async () => {
    const started = join(directory, 'frontend-pid');
    const reaped = join(directory, 'frontend-stopped');
    compiler(`
      const fs = require('node:fs');
      const child = require('node:child_process').spawn(process.execPath,
        ['-e', 'setTimeout(() => {}, 10000)'], {detached: true, stdio: 'ignore'});
      process.on('SIGINT', () => child.kill('SIGTERM'));
      child.once('exit', (_, signal) => {
        fs.writeFileSync(${JSON.stringify(reaped)}, String(signal));
        process.exit(1);
      });
      fs.writeFileSync(${JSON.stringify(started)}, String(child.pid));
    `);
    const controller = new AbortController();
    const result = startVoiceRecognition(controller.signal);
    try {
      await vi.waitFor(() => expect(existsSync(started)).toBe(true), { timeout: 5000 });
      controller.abort();
      await expect(result).resolves.toEqual({ ok: false, error: 'Voice recognition cancelled.' });
      expect(readFileSync(reaped, 'utf8')).toBe('SIGTERM');
    } finally {
      controller.abort();
      await result;
    }
  });

  it('forces a compiler that ignores interrupts to exit', async () => {
    const started = join(directory, 'compiler-started');
    compiler(`
      process.on('SIGINT', () => {});
      require('node:fs').writeFileSync(${JSON.stringify(started)}, String(process.pid));
      setInterval(() => {}, 1000);
    `);
    const controller = new AbortController();
    const result = startVoiceRecognition(controller.signal);
    await vi.waitFor(() => expect(existsSync(started)).toBe(true), { timeout: 5000 });
    controller.abort();
    await expect(result).resolves.toEqual({ ok: false, error: 'Voice recognition cancelled.' });
    const pid = Number(readFileSync(started, 'utf8'));
    expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }));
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

// These SDK fixtures are build inputs. Use the packaging budget and module
// strategy, independently of the development compiler and capture deadlines.
const fixtureCompilerMs = 600_000;
const swiftBuildAndCleanupMs = 30_000 + fixtureCompilerMs + 5_000;

async function compileFixture(args: string[]): Promise<void> {
  const run = promisify(execFile);
  const stdout = execFileSync('/usr/bin/swiftc', ['-help-hidden'], {
    encoding: 'utf8',
    timeout: 30_000,
  });
  const flags = /^\s*-explicit-module-build\s/m.test(stdout)
    ? ['-explicit-module-build', '-j', '3']
    : [];
  await run('/usr/bin/swiftc', [...flags, ...args], {
    timeout: fixtureCompilerMs,
    killSignal: 'SIGINT',
  });
}

it.skipIf(hostPlatform !== 'darwin')(
  'pumps the helper main RunLoop so first-start authorization callbacks can run',
  async () => {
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
      let entered = DispatchTime.now().uptimeNanoseconds
      FileHandle.standardError.write(Data("entered helper\\n".utf8))
      final class SpeechCapture: @unchecked Sendable {
        func start() {
          let timer = Timer(timeInterval: 0.02, repeats: false) { _ in
            let elapsed = DispatchTime.now().uptimeNanoseconds - entered
            print("authorization callback delivered: \\(elapsed)")
            exit(0)
          }
          RunLoop.main.add(timer, forMode: .default)
        }
      }
      ${bootstrap}
    `
    );
    await compileFixture(['-module-cache-path', sdkModuleCache(), harness, '-o', binary]);
    // On a loaded Mac a freshly linked executable can spend >1.5 s before
    // entering Swift. Bound the process as in production, and measure the
    // callback from entry, including main-queue dispatch and RunLoop startup.
    const result = spawnSync(binary, [], { timeout: RECOGNITION_TIMEOUT_MS, encoding: 'utf8' });
    const phase = result.stderr?.includes('entered helper') ? 'RunLoop callback' : 'helper launch';
    if (result.error) throw new Error(`${phase}: ${result.error.message}`, { cause: result.error });
    expect(result.status, `${phase}: ${result.signal ?? result.stderr}`).toBe(0);
    const match = /^authorization callback delivered: (\d+)$/.exec(result.stdout.trim());
    expect(match, `${phase}: ${result.stdout}`).not.toBeNull();
    expect(Number(match?.[1]), 'entry to callback (ns)').toBeLessThan(1_500_000_000);
  },
  swiftBuildAndCleanupMs + RECOGNITION_TIMEOUT_MS
);

it.skipIf(hostPlatform !== 'darwin')(
  'compiles the real Swift helper using the macOS SDK without opening the microphone',
  async () => {
    platform(hostPlatform);
    await compileFixture([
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
    ]);
    expect(readFileSync(join(directory, 'compiled-helper')).length).toBeGreaterThan(0);
  },
  swiftBuildAndCleanupMs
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
    await compileFixture([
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
    ]);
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
  swiftBuildAndCleanupMs + 2 * RECOGNITION_TIMEOUT_MS
);

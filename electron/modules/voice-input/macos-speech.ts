import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { accessSync, constants, statSync } from 'node:fs';
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import process from 'node:process';
import swiftSource from './macos-speech-helper.swift?raw';
import {
  CANCELLED_ERROR,
  runBundledRecognition,
  runNativeRecognition,
  type RecognitionResult,
} from './native-recognition';

// A cold SDK/module cache can take longer than a complete dictation. This
// preparation deadline is independent of runNativeRecognition's capture timer.
const COMPILATION_TIMEOUT_MS = 120_000;
const frameworks = [
  '-framework',
  'Foundation',
  '-framework',
  'AVFoundation',
  '-framework',
  'Speech',
];
// LaunchServices must launch this bundle so TCC attributes consent to the helper,
// rather than the Electron/IDE process that happened to spawn a bare executable.
const helperPlist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>ai.oria.speech-helper</string>
<key>CFBundleName</key><string>Oria Voice Input</string>
<key>CFBundleExecutable</key><string>speech-helper</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>LSUIElement</key><true/>
<key>NSSpeechRecognitionUsageDescription</key><string>Oria converts your speech into text when you start dictation.</string>
<key>NSMicrophoneUsageDescription</key><string>Oria records your microphone when you start dictation.</string>
</dict></plist>`;
const compilations = new Map<string, Promise<void>>();

function isExecutable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function findSwiftCompiler(): string | undefined {
  for (const directory of (process.env.PATH ?? '/usr/bin:/bin').split(delimiter)) {
    const path = resolve(directory, 'swiftc');
    if (isExecutable(path)) return path;
  }
  return undefined;
}

/** Only filesystem probes: no compiler launch or permission prompt during render checks. */
export function isMacOSSpeechAvailable(): boolean {
  const override = process.env.NEW_CC_MACOS_SPEECH_HELPER;
  return override ? isExecutable(override) : findSwiftCompiler() !== undefined;
}

function checkCancellation(signal?: AbortSignal): void {
  if (signal?.aborted) throw new Error(CANCELLED_ERROR);
}

async function waitForCompilation(job: Promise<void>, signal?: AbortSignal): Promise<void> {
  checkCancellation(signal);
  if (!signal) return job;
  await new Promise<void>((resolve, reject) => {
    const abort = () => reject(new Error(CANCELLED_ERROR));
    signal.addEventListener('abort', abort, { once: true });
    job.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

function runCompiler(compiler: string, args: string[], signal?: AbortSignal): Promise<void> {
  checkCancellation(signal);
  return new Promise((resolve, reject) => {
    // execFile does not forward detached to spawn. Use spawn directly so swiftc
    // and its frontend/linker children really do share a dedicated process group.
    const child = spawn(compiler, args, { detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let failure: Error | undefined;
    let stderr = '';
    let outputBytes = 0;
    const stopCompiler = () => {
      if (!child.pid) return;
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        // The group may already be gone. Still stop the driver if necessary.
        child.kill('SIGKILL');
      }
    };
    const timeout = setTimeout(() => {
      failure = new Error('Swift compilation timed out.');
      stopCompiler();
    }, COMPILATION_TIMEOUT_MS);
    const captureOutput = (text: string, isError: boolean) => {
      outputBytes += Buffer.byteLength(text);
      if (outputBytes > 128 * 1024) {
        failure ??= new Error('Swift compiler output exceeded the 128 KiB limit.');
        stopCompiler();
      } else if (isError) {
        stderr += text;
      }
    };
    child.stdout.setEncoding('utf8').on('data', (text: string) => captureOutput(text, false));
    child.stderr.setEncoding('utf8').on('data', (text: string) => captureOutput(text, true));
    child.once('error', (error) => {
      failure = error;
    });
    child.once('close', (code, terminationSignal) => {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', stopCompiler);
      if (signal?.aborted) reject(new Error(CANCELLED_ERROR));
      else if (failure) reject(failure);
      else if (code !== 0) {
        reject(new Error(stderr.trim() || `swiftc exited with ${terminationSignal ?? code}.`));
      } else resolve();
    });
    signal?.addEventListener('abort', stopCompiler, { once: true });
    if (signal?.aborted) stopCompiler();
  });
}

async function compiledHelper(signal?: AbortSignal): Promise<string> {
  checkCancellation(signal);
  const compiler = findSwiftCompiler();
  if (!compiler)
    throw new Error(
      'macOS speech helper: swiftc not found. Install Xcode Command Line Tools or set NEW_CC_MACOS_SPEECH_HELPER to an executable.'
    );
  const hash = createHash('sha256')
    .update(JSON.stringify([swiftSource, helperPlist, process.arch, frameworks]))
    .digest('hex');
  const cacheDirectory = join(tmpdir(), `new-cc-macos-speech-${process.getuid?.() ?? 'user'}`);
  const appBundle = join(cacheDirectory, `OriaVoiceInput-${hash}.app`);
  const binary = join(appBundle, 'Contents', 'MacOS', 'speech-helper');
  if (isExecutable(binary)) return appBundle;

  const previous = compilations.get(binary);
  if (previous) {
    // A cancelled compiling caller does not cancel other requests waiting for the cache.
    await waitForCompilation(
      previous.catch(() => {}),
      signal
    );
    return compiledHelper(signal);
  }

  const compilation = (async () => {
    await mkdir(cacheDirectory, { recursive: true, mode: 0o700 });
    const work = await mkdtemp(join(cacheDirectory, '.compile-'));
    try {
      checkCancellation(signal);
      const source = join(work, 'speech.swift');
      const bundle = join(work, 'VoiceInput.app');
      const contents = join(bundle, 'Contents');
      await mkdir(join(contents, 'MacOS'), { recursive: true });
      const plist = join(contents, 'Info.plist');
      const output = join(contents, 'MacOS', 'speech-helper');
      await Promise.all([writeFile(source, swiftSource), writeFile(plist, helperPlist)]);
      await runCompiler(
        compiler,
        [
          ...frameworks,
          '-module-cache-path',
          join(cacheDirectory, 'module-cache'),
          source,
          '-Xlinker',
          '-sectcreate',
          '-Xlinker',
          '__TEXT',
          '-Xlinker',
          '__info_plist',
          '-Xlinker',
          plist,
          '-o',
          output,
        ],
        signal
      );
      checkCancellation(signal);
      if (!isExecutable(output)) throw new Error('swiftc did not produce an executable helper.');
      // Publish the plist and executable together, including across Electron instances.
      try {
        await rename(bundle, appBundle);
      } catch (error) {
        if (!isExecutable(binary)) throw error;
      }
    } catch (error) {
      checkCancellation(signal);
      throw new Error(
        `macOS speech helper compilation failed: ${error instanceof Error ? error.message : String(error)}`
      );
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  })();
  compilations.set(binary, compilation);
  try {
    await compilation;
    return appBundle;
  } finally {
    compilations.delete(binary);
  }
}

export async function recognizeMacOS(
  signal?: AbortSignal,
  onPreview?: (text: string) => void,
  stopSignal?: AbortSignal
): Promise<RecognitionResult> {
  try {
    checkCancellation(signal);
    const override = process.env.NEW_CC_MACOS_SPEECH_HELPER;
    if (override && !isExecutable(override)) {
      throw new Error('NEW_CC_MACOS_SPEECH_HELPER must point to an executable file.');
    }
    if (override) {
      return await runNativeRecognition(resolve(override), [], signal, onPreview, stopSignal);
    }
    const appBundle = await compiledHelper(signal);
    checkCancellation(signal);
    // Each launch gets private output and PID files, including concurrent callers.
    const work = await mkdtemp(join(tmpdir(), 'new-cc-speech-session-'));
    try {
      const files = {
        stdout: join(work, 'stdout'),
        stderr: join(work, 'stderr'),
        pid: join(work, 'pid'),
      };
      await Promise.all(
        [files.stdout, files.stderr].map((file) => writeFile(file, '', { mode: 0o600 }))
      );
      // Start the speech budget only after cold compilation has completed.
      return await runBundledRecognition(appBundle, files, signal, onPreview, stopSignal);
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  } catch (error) {
    return {
      ok: false,
      error: signal?.aborted
        ? CANCELLED_ERROR
        : error instanceof Error
          ? error.message
          : String(error),
    };
  }
}

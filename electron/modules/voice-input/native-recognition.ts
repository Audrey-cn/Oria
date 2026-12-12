import { execFile } from 'node:child_process';
import { closeSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { StringDecoder } from 'node:string_decoder';

export type RecognitionResult = { ok: true; transcript: string } | { ok: false; error: string };

export const RECOGNITION_TIMEOUT_MS = 30_000;
export const CANCELLED_ERROR = 'Voice recognition cancelled.';

type RecognitionLine =
  { kind: 'preview' | 'final'; text: string } | { kind: 'error'; error: string };

function recognitionLine(line: string): RecognitionLine | undefined {
  try {
    const value = JSON.parse(line) as { kind?: unknown; text?: unknown; error?: unknown } | null;
    if ((value?.kind === 'preview' || value?.kind === 'final') && typeof value.text === 'string') {
      return { kind: value.kind, text: value.text };
    }
    if (value?.kind === 'error' && typeof value.error === 'string' && value.error.trim()) {
      return { kind: 'error', error: value.error.trim() };
    }
  } catch {
    // OS diagnostics and incomplete/unknown protocol records are not transcripts.
  }
  return undefined;
}

/** Both native helpers speak the same bounded JSON-lines protocol. */
export function runNativeRecognition(
  executable: string,
  args: string[],
  signal?: AbortSignal,
  onPreview?: (text: string) => void,
  stopSignal?: AbortSignal
): Promise<RecognitionResult> {
  if (signal?.aborted) return Promise.resolve({ ok: false, error: CANCELLED_ERROR });
  return new Promise((resolve) => {
    let settled = false;
    let timedOut = false;
    let finalText: string | undefined;
    let protocolError: string | undefined;
    let lastPreview: string | undefined;
    let stopping = false;
    let forceKill: ReturnType<typeof setTimeout> | undefined;
    const child = execFile(
      executable,
      args,
      { windowsHide: true, maxBuffer: 128 * 1024, encoding: 'utf8', killSignal: 'SIGKILL' },
      (error, _stdout, stderr) => {
        if (signal?.aborted) finish({ ok: false, error: CANCELLED_ERROR });
        else if (protocolError) finish({ ok: false, error: protocolError });
        else if (timedOut) finish({ ok: false, error: 'Voice recognition timed out.' });
        else if (error) finish({ ok: false, error: stderr.trim() || error.message });
        else {
          const transcript = finalText?.trim();
          finish(
            transcript ? { ok: true, transcript } : { ok: false, error: 'No speech detected' }
          );
        }
      }
    );
    const lines = child.stdout ? createInterface({ input: child.stdout }) : undefined;
    lines?.on('line', (line) => {
      if (settled || signal?.aborted || protocolError) return;
      const value = recognitionLine(line);
      if (value?.kind === 'error') {
        protocolError = value.error;
        stopChild();
      } else if (value?.kind === 'final' && finalText === undefined) finalText = value.text;
      else if (
        value?.kind === 'preview' &&
        finalText === undefined &&
        value.text.trim() &&
        value.text !== lastPreview
      ) {
        lastPreview = value.text;
        onPreview?.(value.text);
      }
    });

    // A process that ignores SIGTERM must not outlive cancellation or the deadline.
    const timeout = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
      // Close inherited output pipes too, so a descendant cannot hold close open.
      lines?.close();
      child.stdout?.destroy();
      child.stderr?.destroy();
    }, RECOGNITION_TIMEOUT_MS);
    function stopChild(): void {
      if (stopping) return;
      stopping = true;
      child.kill('SIGTERM');
      forceKill = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
        child.stdout?.destroy();
        child.stderr?.destroy();
      }, 250);
      forceKill.unref();
      const closePipes = () => {
        clearTimeout(forceKill);
        // Descendants can inherit stdout/stderr after the helper has exited.
        // Their pipes must not keep the execFile close callback (and IPC owner)
        // pending after cancellation has already stopped the helper.
        child.stdout?.destroy();
        child.stderr?.destroy();
      };
      child.once('exit', closePipes);
      if (child.exitCode !== null || child.signalCode !== null) closePipes();
      // Keep IPC ownership until the child's close callback confirms teardown.
      lines?.close();
    }
    const abort = () => stopChild();
    const stop = () => {
      if (!settled && !stopping && !signal?.aborted) child.kill('SIGUSR1');
    };
    function finish(result: RecognitionResult): void {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      clearTimeout(forceKill);
      signal?.removeEventListener('abort', abort);
      stopSignal?.removeEventListener('abort', stop);
      lines?.close();
      resolve(result);
    }
    signal?.addEventListener('abort', abort, { once: true });
    stopSignal?.addEventListener('abort', stop, { once: true });
    if (signal?.aborted) abort();
    else if (stopSignal?.aborted) stop();
  });
}

export type RecognitionFiles = { stdout: string; stderr: string; pid: string };

/** LaunchServices owns the helper; open's PID and output pipes belong to its waiter. */
export function runBundledRecognition(
  appBundle: string,
  files: RecognitionFiles,
  signal?: AbortSignal,
  onPreview?: (text: string) => void,
  stopSignal?: AbortSignal
): Promise<RecognitionResult> {
  if (signal?.aborted) return Promise.resolve({ ok: false, error: CANCELLED_ERROR });
  return new Promise((resolve) => {
    let settled = false;
    let closed = false;
    let helperPid: number | undefined;
    let stopSent = false;
    let terminating = false;
    let terminationSent = false;
    let startupExpired = false;
    let failure: string | undefined;
    let finalText: string | undefined;
    let lastPreview: string | undefined;
    let offset = 0;
    let pending = '';
    let stderr = '';
    let stderrOffset = 0;
    let forceKill: ReturnType<typeof setTimeout> | undefined;
    let startupDeadline: ReturnType<typeof setTimeout> | undefined;
    const decoder = new StringDecoder('utf8');
    const stderrDecoder = new StringDecoder('utf8');
    const outputLimit = 128 * 1024;
    const child = execFile(
      '/usr/bin/open',
      [
        '-W',
        '-n',
        '-g',
        '--stdout',
        files.stdout,
        '--stderr',
        files.stderr,
        appBundle,
        '--args',
        '--pid-file',
        files.pid,
      ],
      { windowsHide: true, maxBuffer: outputLimit, encoding: 'utf8', killSignal: 'SIGKILL' },
      (error, _stdout, openStderr) => {
        poll();
        consume(decoder.end(), true);
        stderr += stderrDecoder.end();
        if (error) failure ??= stderr.trim() || openStderr.trim() || error.message;
        closed = true;
        maybeFinish();
      }
    );

    function readPid(): void {
      if (helperPid !== undefined) return;
      try {
        const text = readFileSync(files.pid, 'utf8').trim();
        const pid = Number(text);
        if (
          /^[1-9]\d*$/u.test(text) &&
          Number.isSafeInteger(pid) &&
          pid > 1 &&
          pid !== process.pid
        ) {
          helperPid = pid;
        }
      } catch {
        // The helper writes its PID before requesting permissions; startup can race polling.
      }
    }

    function signalHelper(value: NodeJS.Signals | 0): boolean {
      readPid();
      if (helperPid === undefined) return false;
      try {
        process.kill(helperPid, value);
        return true;
      } catch {
        return false;
      }
    }

    function helperAlive(): boolean {
      return signalHelper(0);
    }

    function stop(): void {
      if (!settled && !terminating && stopSignal?.aborted && !stopSent) {
        stopSent = signalHelper('SIGUSR1');
      }
    }

    function terminate(): void {
      if (settled) return;
      terminating = true;
      readPid();
      if (helperPid !== undefined && !terminationSent) {
        terminationSent = true;
        clearTimeout(startupDeadline);
        signalHelper('SIGTERM');
        forceKill = setTimeout(() => {
          signalHelper('SIGKILL');
          child.kill('SIGKILL');
          maybeFinish();
        }, 250);
      } else if (helperPid === undefined && !startupDeadline) {
        // Keep polling for the actual helper rather than killing only open and
        // leaving a just-launched authorization/capture process behind.
        startupDeadline = setTimeout(() => {
          startupExpired = true;
          readPid();
          signalHelper('SIGKILL');
          child.kill('SIGKILL');
          // A later launch cannot authorize: cleanup removes its PID directory,
          // and the Swift helper requires a successful PID write before consent.
          maybeFinish();
        }, 2000);
      }
    }

    function consume(text: string, end = false): void {
      pending += text;
      const lines = pending.split('\n');
      pending = lines.pop() ?? '';
      if (end && pending) {
        lines.push(pending);
        pending = '';
      }
      for (const line of lines) {
        if (signal?.aborted || failure || settled) return;
        const value = recognitionLine(line);
        if (value?.kind === 'error') {
          failure = value.error;
          terminate();
        } else if (value?.kind === 'final' && finalText === undefined) finalText = value.text;
        else if (
          value?.kind === 'preview' &&
          finalText === undefined &&
          value.text.trim() &&
          value.text !== lastPreview
        ) {
          lastPreview = value.text;
          onPreview?.(value.text);
        }
      }
    }

    function readIncrement(path: string, position: number): Buffer {
      let fd: number | undefined;
      try {
        const size = statSync(path).size;
        if (size > outputLimit) {
          failure ??= 'Voice recognition output exceeded the 128 KiB limit.';
          terminate();
          return Buffer.alloc(0);
        }
        if (size <= position) return Buffer.alloc(0);
        fd = openSync(path, 'r');
        const buffer = Buffer.alloc(size - position);
        const count = readSync(fd, buffer, 0, buffer.length, position);
        return buffer.subarray(0, count);
      } catch {
        return Buffer.alloc(0);
      } finally {
        if (fd !== undefined) closeSync(fd);
      }
    }

    function poll(): void {
      if (settled) return;
      const output = readIncrement(files.stdout, offset);
      offset += output.length;
      consume(decoder.write(output));
      const errors = readIncrement(files.stderr, stderrOffset);
      stderrOffset += errors.length;
      stderr += stderrDecoder.write(errors);
      if (signal?.aborted || terminating) terminate();
      else stop();
      maybeFinish();
    }

    function maybeFinish(): void {
      if (!closed || settled) return;
      if (terminating && (helperPid === undefined ? !startupExpired : helperAlive())) return;
      finish();
    }

    function finish(): void {
      if (settled) return;
      settled = true;
      clearInterval(polling);
      clearTimeout(timeout);
      clearTimeout(forceKill);
      clearTimeout(startupDeadline);
      signal?.removeEventListener('abort', terminate);
      stopSignal?.removeEventListener('abort', stop);
      const transcript = finalText?.trim();
      resolve(
        signal?.aborted
          ? { ok: false, error: CANCELLED_ERROR }
          : failure
            ? { ok: false, error: failure }
            : transcript
              ? { ok: true, transcript }
              : { ok: false, error: stderr.trim() || 'No speech detected' }
      );
    }

    const polling = setInterval(poll, 80);
    const timeout = setTimeout(() => {
      failure ??= 'Voice recognition timed out.';
      terminate();
      signalHelper('SIGKILL');
      child.kill('SIGKILL');
    }, RECOGNITION_TIMEOUT_MS);
    signal?.addEventListener('abort', terminate, { once: true });
    stopSignal?.addEventListener('abort', stop, { once: true });
    poll();
  });
}

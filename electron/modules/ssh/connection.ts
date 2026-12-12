import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';

import { resolveSshRoute, wslCommand } from './target';
import { buildSshDestinationArgs, classifySshFailure, sshPipe, type SshProbeTarget } from './probe';
import type { SshErrorClass, SshWorkspaceCommandResult, SshWorkspaceListing } from './types';

export class SshConnectionError extends Error {
  constructor(
    readonly errorClass: SshErrorClass,
    message: string
  ) {
    super(message);
    this.name = 'SshConnectionError';
  }
}

export interface SshTransport {
  /** Settles when OpenSSH has actually closed, including after a local shutdown. */
  readonly closed: Promise<{ errorClass?: SshErrorClass }>;
  readonly remoteDirectory?: string;
  listWorkspace(): Promise<SshWorkspaceListing>;
  readWorkspaceText(name: string): Promise<string>;
  createWorkspaceText(name: string, text: string): Promise<void>;
  updateWorkspaceText(name: string, original: string, text: string): Promise<void>;
  runWorkspaceCommand(command: string): Promise<SshWorkspaceCommandResult>;
  close(): Promise<void>;
}

export function normalizeRemoteDirectory(value: string | undefined): string | undefined {
  const directory = value?.trim();
  if (!directory) return undefined;
  // eslint-disable-next-line no-control-regex -- Control characters are invalid in the directory frame.
  if (!directory.startsWith('/') || /[\x00-\x1f\x7f]/u.test(directory)) {
    throw new Error('Remote work directory must be an absolute POSIX path.');
  }
  return directory;
}

export function quotePosix(value: string): string {
  return "'" + value.replaceAll("'", "'\"'\"'") + "'";
}

function encodeWorkspaceName(name: string): string {
  const bytes = Buffer.from(name, 'utf8');
  if (
    !name ||
    name === '.' ||
    name === '..' ||
    name.includes('\0') ||
    name.includes('/') ||
    bytes.length > 1024
  ) {
    throw new Error('Invalid SSH workspace file name.');
  }
  return bytes.toString('hex');
}

export async function openSshTransport(
  target: SshProbeTarget & { remoteDirectory?: string },
  options: { signal?: AbortSignal; spawn?: typeof spawn; timeoutMs?: number } = {}
): Promise<SshTransport> {
  if (target.authMethod === 'password') {
    throw new SshConnectionError('auth-failed', 'Use an SSH key or SSH agent.');
  }
  const signal = options.signal;
  signal?.throwIfAborted();
  const marker = `newcc-ssh-${randomBytes(16).toString('hex')}`;
  const args = buildSshDestinationArgs(target, [
    '-T',
    '-o',
    'ServerAliveInterval=10',
    '-o',
    'ServerAliveCountMax=3',
    '-o',
    'ClearAllForwardings=yes',
    '-o',
    'ControlMaster=no',
    '-o',
    'ControlPath=none',
  ]);
  const route = await resolveSshRoute(args, signal).catch(() => {
    throw new SshConnectionError(
      'workspace-unavailable',
      'Could not verify the SSH route or WSL distribution.'
    );
  });
  signal?.throwIfAborted();
  args.unshift(
    '-o',
    'RemoteCommand=none',
    '-o',
    'ForwardAgent=no',
    '-o',
    'ForwardX11=no',
    '-o',
    'PermitLocalCommand=no'
  );
  const directory = normalizeRemoteDirectory(target.remoteDirectory);
  const readTextScript = [
    'import os, stat, sys',
    'try:',
    '    name = bytes.fromhex(sys.argv[1])',
    '    if not name or b"/" in name or name in (b".", b".."):',
    '        sys.exit(1)',
    '    if not stat.S_ISREG(os.stat(name, follow_symlinks=False).st_mode):',
    '        sys.exit(1)',
    '    fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)',
    '    with os.fdopen(fd, "rb") as file:',
    '        if not stat.S_ISREG(os.fstat(file.fileno()).st_mode):',
    '            sys.exit(1)',
    '        data = file.read(65537)',
    '    if len(data) > 65536 or bytes([0]) in data:',
    '        sys.exit(1)',
    '    data.decode("utf-8")',
    '    print(data.hex(), end="")',
    'except (OSError, ValueError):',
    '    sys.exit(1)',
  ].join('\n');
  const writeTextScript = [
    'import fcntl, hashlib, os, stat, sys, tempfile',
    'try:',
    '    raw_name, expected, raw_data = sys.stdin.readline(134144).rstrip("\\n").split(":", 2)',
    '    name, data = bytes.fromhex(raw_name), bytes.fromhex(raw_data)',
    '    if not name or b"/" in name or name in (b".", b"..") or len(data) > 65536 or bytes([0]) in data:',
    '        sys.exit(1)',
    '    data.decode("utf-8")',
    '    with tempfile.TemporaryDirectory(prefix=b".newcc-", dir=b".") as staging:',
    '        source = os.path.join(staging, b"text")',
    '        with open(source, "xb") as file:',
    '            file.write(data)',
    '            file.flush()',
    '            os.fsync(file.fileno())',
    '        if not expected:',
    '            os.link(source, name, follow_symlinks=False)',
    '        else:',
    '            if not stat.S_ISREG(os.stat(name, follow_symlinks=False).st_mode):',
    '                sys.exit(1)',
    '            fd = os.open(name, os.O_RDWR | os.O_NOFOLLOW | os.O_NONBLOCK)',
    '            with os.fdopen(fd, "rb") as current:',
    '                fcntl.flock(current.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)',
    '                old = os.fstat(current.fileno())',
    '                original = current.read(65537)',
    '                if (not stat.S_ISREG(old.st_mode) or old.st_uid != os.geteuid()',
    '                    or len(original) > 65536 or old.st_mode & 0o7000',
    '                    or hashlib.sha256(original).hexdigest() != expected):',
    '                    sys.exit(1)',
    '                os.chown(source, old.st_uid, old.st_gid)',
    '                os.chmod(source, stat.S_IMODE(old.st_mode))',
    '                latest = os.stat(name, follow_symlinks=False)',
    '                if (old.st_dev, old.st_ino, old.st_ctime_ns, old.st_mtime_ns) != (latest.st_dev, latest.st_ino, latest.st_ctime_ns, latest.st_mtime_ns):',
    '                    sys.exit(1)',
    '                os.replace(source, name)',
    'except (OSError, ValueError):',
    '    sys.exit(1)',
  ].join('\n');
  const runCommandScript = [
    'import json, os, selectors, signal, subprocess, sys, time',
    'command = bytes.fromhex(sys.argv[1]).decode("utf-8")',
    'def interrupted(signum, frame):',
    '    raise subprocess.TimeoutExpired(command, 8)',
    'for stop_signal in (signal.SIGHUP, signal.SIGINT, signal.SIGTERM):',
    '    signal.signal(stop_signal, interrupted)',
    'process = subprocess.Popen(["/bin/sh", "-c", command], stdin=subprocess.DEVNULL,',
    '                           stdout=subprocess.PIPE, stderr=subprocess.STDOUT, start_new_session=True)',
    'deadline = time.monotonic() + 8',
    'outcome, output = "exited", bytearray()',
    'try:',
    '    with selectors.DefaultSelector() as selector:',
    '        selector.register(process.stdout, selectors.EVENT_READ)',
    '        while True:',
    '            if not selector.select(max(0, deadline - time.monotonic())):',
    '                raise subprocess.TimeoutExpired(command, 8)',
    '            chunk = os.read(process.stdout.fileno(), min(8192, 65537 - len(output)))',
    '            if not chunk:',
    '                break',
    '            output.extend(chunk)',
    '            if len(output) > 65536:',
    '                outcome = "output-limit"',
    '                break',
    '    if outcome == "exited":',
    '        process.wait(timeout=max(0, deadline - time.monotonic()))',
    'except subprocess.TimeoutExpired:',
    '    outcome = "timeout"',
    'finally:',
    '    if process.returncode is None:',
    '        try:',
    '            os.killpg(process.pid, signal.SIGKILL)',
    '        except ProcessLookupError:',
    '            pass',
    '        process.wait()',
    'print(json.dumps([process.returncode, outcome, output[:65536].hex()]), end="")',
  ].join('\n');
  const listCommand = [
    'while IFS= read -r request; do',
    '  case "$request" in run:*)',
    `    if receipt=$(command python3 -I -B -c ${quotePosix(runCommandScript)} "\${request#run:}" 2>/dev/null); then`,
    `      printf '%s\\000%s\\000' "/$receipt" '${marker}-listed';`,
    `    else printf '%s\\000' '${marker}-command-failed'; fi; continue;; create:*)`,
    `    if printf '%s\\n' "\${request#create:}" | command python3 -I -B -c ${quotePosix(writeTextScript)} 2>/dev/null; then`,
    `      printf '%s\\000%s\\000' '/created' '${marker}-listed';`,
    `    else printf '%s\\000' '${marker}-create-failed'; fi; continue;; preview:*)`,
    `    if text=$(command python3 -I -B -c ${quotePosix(readTextScript)} "\${request#preview:}" 2>/dev/null); then`,
    `      printf '%s\\000%s\\000' "/$text" '${marker}-listed';`,
    `    else printf '%s\\000' '${marker}-unreadable'; fi; continue;; esac;`,
    '  [ "$request" = list ] || continue;',
    `  if [ ! -r . ] || [ ! -x . ]; then printf '%s\\000' '${marker}-unreadable'; continue; fi;`,
    '  count=0;',
    '  for entry in ./* ./.[!.]* ./..?*; do',
    '    [ -e "$entry" ] || [ -L "$entry" ] || continue;',
    '    if [ "$count" -ge 256 ]; then count=257; break; fi;',
    '    printf "%s\\000" "/${entry#./}";',
    '    count=$((count + 1));',
    '  done;',
    `  if [ "$count" -gt 256 ]; then printf '%s\\000' '${marker}-truncated'; else printf '%s\\000' '${marker}-listed'; fi;`,
    'done',
  ].join(' ');
  const command = directory
    ? `cd ${quotePosix(directory)} || exit 75; printf '%s\\n' '${marker}'; pwd -P || exit 75; printf '%s\\n' '${marker}-end'; exec /bin/sh -c ${quotePosix(listCommand)}`
    : `printf '%s\\n' '${marker}'; exec cat >/dev/null`;
  // Keep the authenticated POSIX shell open in the verified directory until stdin closes.
  const child = (options.spawn ?? spawn)(
    'ssh',
    [...args, route ? wslCommand(route, command) : command],
    {
      stdio: [sshPipe, sshPipe, sshPipe],
      shell: false,
      windowsHide: true,
    }
  );

  let resolveReady!: () => void;
  let rejectReady!: (reason: unknown) => void;
  const ready = new Promise<void>((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });
  let resolveClosed!: (status: { errorClass?: SshErrorClass }) => void;
  const closed = new Promise<{ errorClass?: SshErrorClass }>((resolve) => {
    resolveClosed = resolve;
  });
  let stdoutTail = '';
  let stderrTail = '';
  let locallyClosed = false;
  let authenticated = false;
  let directoryLines: string[] | undefined;
  let remoteDirectory: string | undefined;
  let closingTimer: NodeJS.Timeout | undefined;
  let listing:
    | {
        resolve(result: SshWorkspaceListing): void;
        reject(error: Error): void;
        timer: NodeJS.Timeout;
        entries: string[];
        tail: string;
        bytes: number;
      }
    | undefined;

  const failListing = (message: string) => {
    if (!listing) return;
    clearTimeout(listing.timer);
    listing.reject(new Error(message));
    listing = undefined;
  };

  const shutdown = () => {
    if (locallyClosed || child.exitCode !== null || child.signalCode !== null) return;
    locallyClosed = true;
    failListing('SSH connection was closed.');
    child.stdin.end();
    closingTimer = setTimeout(() => child.kill('SIGKILL'), 2_000);
    closingTimer.unref();
  };
  const abort = () => {
    rejectReady(signal?.reason);
    shutdown();
  };
  const timer = setTimeout(() => {
    rejectReady(new SshConnectionError('timeout', 'SSH connection did not become ready.'));
    shutdown();
  }, options.timeoutMs ?? 15_000);
  timer.unref();

  child.stdin.on('error', () => {});
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    if (authenticated) {
      if (!listing) return;
      listing.bytes += Buffer.byteLength(chunk);
      if (listing.bytes > 256 * 1024) {
        failListing('SSH directory response exceeded its size limit.');
        shutdown();
        return;
      }
      const records = (listing.tail + chunk).split('\0');
      listing.tail = records.pop() ?? '';
      for (const record of records) {
        if (record === `${marker}-command-failed`) {
          failListing('SSH command result was not confirmed.');
          break;
        }
        if (record === `${marker}-create-failed`) {
          failListing('SSH file creation was not confirmed.');
          break;
        }
        if (record === `${marker}-unreadable`) {
          failListing('SSH work directory is not readable.');
          break;
        }
        if (record === `${marker}-listed` || record === `${marker}-truncated`) {
          const result = {
            directory: remoteDirectory!,
            entries: listing.entries,
            truncated: record === `${marker}-truncated`,
          };
          clearTimeout(listing.timer);
          listing.resolve(result);
          listing = undefined;
          break;
        }
        if (!record.startsWith('/') || listing.entries.length >= 256) {
          failListing('SSH returned an invalid directory response.');
          shutdown();
          break;
        }
        listing.entries.push(record.slice(1));
      }
      return;
    }
    const text = stdoutTail + chunk;
    const lines = text.split(/\r?\n/);
    stdoutTail = (lines.pop() ?? '').slice(-4096);
    for (const line of lines) {
      if (authenticated) break;
      if (line === marker) {
        if (directory) directoryLines = [];
        else authenticated = true;
      } else if (directoryLines) {
        if (line === `${marker}-end`) {
          const [path] = directoryLines;
          if (
            directoryLines.length !== 1 ||
            !path?.startsWith('/') ||
            // eslint-disable-next-line no-control-regex -- Reject control characters from the peer.
            /[\x00-\x1f\x7f]/u.test(path)
          ) {
            rejectReady(
              new SshConnectionError(
                'workspace-unavailable',
                'SSH reported an invalid work directory.'
              )
            );
            shutdown();
            break;
          }
          remoteDirectory = path;
          authenticated = true;
        } else if (directoryLines.length < 2) {
          directoryLines.push(line);
        }
      }
      if (authenticated) resolveReady();
    }
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk: string) => {
    stderrTail = (stderrTail + chunk).slice(-8192);
  });
  child.once('error', () => {
    rejectReady(new SshConnectionError('unknown', 'OpenSSH could not be started.'));
  });
  child.once('close', (code) => {
    clearTimeout(timer);
    clearTimeout(closingTimer);
    failListing('SSH connection was closed.');
    signal?.removeEventListener('abort', abort);
    let errorClass = classifySshFailure(stderrTail);
    if (authenticated && errorClass === 'unknown') {
      if (/timeout, server .* not responding/i.test(stderrTail)) errorClass = 'timeout';
      else if (
        /connection (?:reset by (?:peer|[^\r\n]+ port \d+)|to .* closed by remote host)|broken pipe/i.test(
          stderrTail
        )
      ) {
        errorClass = 'unreachable';
      }
    }
    rejectReady(
      new SshConnectionError(
        directory && code === 75 ? 'workspace-unavailable' : errorClass,
        directory && code === 75
          ? 'The SSH work directory could not be opened.'
          : 'SSH connection closed before it was ready.'
      )
    );
    resolveClosed(locallyClosed ? {} : { errorClass });
  });

  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) abort();
  try {
    await ready;
  } finally {
    clearTimeout(timer);
  }

  // Probes, file operations and explicit commands share one untagged response
  // stream. Serialize on this transport only. Never replay work on a replacement
  // connection or retain an unbounded backlog of commands after a slow probe.
  let workspaceTail: Promise<void> | undefined;
  let workspaceRequests = 0;
  const workspaceTimeoutMs = 10_000;
  async function requestWorkspace(request: string): Promise<SshWorkspaceListing> {
    if (workspaceRequests >= 16) throw new Error('SSH workspace request queue is full.');
    const enqueuedAt = performance.now();
    const previous = workspaceTail;
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    workspaceTail = current;
    workspaceRequests += 1;
    try {
      if (previous) await previous;
      if (performance.now() - enqueuedAt >= workspaceTimeoutMs) {
        throw new Error('SSH workspace request expired before it could be sent.');
      }
      return await dispatchWorkspace(request);
    } finally {
      workspaceRequests -= 1;
      if (workspaceTail === current) workspaceTail = undefined;
      release();
    }
  }

  async function dispatchWorkspace(request: string): Promise<SshWorkspaceListing> {
    if (
      !remoteDirectory ||
      locallyClosed ||
      child.stdin.destroyed ||
      child.exitCode !== null ||
      child.signalCode !== null
    ) {
      throw new Error('SSH work directory is unavailable.');
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        failListing('SSH directory request timed out.');
        shutdown();
      }, workspaceTimeoutMs);
      timer.unref?.();
      listing = { resolve, reject, timer, entries: [], tail: '', bytes: 0 };
      child.stdin.write(request + '\n', (error) => {
        if (!error) return;
        failListing('SSH directory request could not be sent.');
        shutdown();
      });
    });
  }

  async function writeWorkspaceText(name: string, text: string, expected = ''): Promise<void> {
    const encodedName = encodeWorkspaceName(name);
    const data = Buffer.from(text, 'utf8');
    if (data.length > 65536 || data.includes(0)) throw new Error('Invalid SSH workspace text.');
    const { entries, truncated } = await requestWorkspace(
      'create:' + encodedName + ':' + expected + ':' + data.toString('hex')
    );
    if (truncated || entries.length !== 1 || entries[0] !== 'created') {
      throw new Error('SSH returned an invalid write receipt.');
    }
  }

  return {
    closed,
    remoteDirectory,
    listWorkspace: () => requestWorkspace('list'),
    async readWorkspaceText(name) {
      const { entries, truncated } = await requestWorkspace('preview:' + encodeWorkspaceName(name));
      if (truncated || entries.length !== 1 || !/^(?:[0-9a-f]{2})*$/u.test(entries[0])) {
        throw new Error('SSH returned an invalid text preview.');
      }
      const content = Buffer.from(entries[0], 'hex');
      if (content.length > 65536 || content.includes(0)) {
        throw new Error('SSH returned an invalid text preview.');
      }
      return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(content);
    },
    createWorkspaceText: (name, text) => writeWorkspaceText(name, text),
    async updateWorkspaceText(name, original, text) {
      if (Buffer.byteLength(original, 'utf8') > 65536 || original.includes('\0')) {
        throw new Error('Invalid SSH workspace original text.');
      }
      await writeWorkspaceText(
        name,
        text,
        createHash('sha256').update(original, 'utf8').digest('hex')
      );
    },
    async runWorkspaceCommand(command) {
      const encoded = Buffer.from(command, 'utf8');
      if (!command.trim() || encoded.length > 4096 || encoded.includes(0)) {
        throw new Error('Invalid SSH workspace command.');
      }
      const { entries, truncated } = await requestWorkspace('run:' + encoded.toString('hex'));
      if (truncated || entries.length !== 1)
        throw new Error('SSH returned an invalid command receipt.');
      const result: unknown = JSON.parse(entries[0]);
      if (
        !Array.isArray(result) ||
        result.length !== 3 ||
        !Number.isInteger(result[0]) ||
        !['exited', 'timeout', 'output-limit'].includes(result[1]) ||
        typeof result[2] !== 'string' ||
        result[2].length > 131072 ||
        !/^(?:[0-9a-f]{2})*$/u.test(result[2])
      ) {
        throw new Error('SSH returned an invalid command receipt.');
      }
      return {
        exitCode: result[0],
        outcome: result[1],
        output: Buffer.from(result[2], 'hex').toString('utf8'),
      };
    },
    async close() {
      shutdown();
      await closed;
    },
  };
}

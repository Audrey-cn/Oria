import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { app, type WebContents } from 'electron';
import type {
  CliAgentBinaryStatus,
  CliAgentBotApi,
  CliAgentEvent,
} from '../../preload-api/cli-agent-bot';
import type {
  CliEngineConfig,
  CliEngineProbe,
  CliRoutingPolicy,
  CliRoutingSlot,
} from '../../../src/types/electron-api-features';
import { z } from 'zod';
import {
  defaultRoutingSelection,
  isValidCliProfile,
  parseApiRoutingTarget,
} from '../../shared/cli-routing';
import { beginDreamSensitiveTurn } from '../memory/dream-scheduler';
import { BINARIES, engineInvocation, engineSearchDirectories, testEngineBinary } from './discovery';
import { applyModelInjection } from './injection';
import {
  binaryPathSchema,
  engineSchema,
  routingModelSchema,
  RoutingPolicyStore,
  type CliTaskRoute,
} from './routing-policy';
import type { BotCliRunInput as CliAgentRunInput } from './types';

type Engine = CliAgentRunInput['engine'];
export type CliAgentBotSender = Pick<WebContents, 'id' | 'isDestroyed' | 'send'> & {
  once(event: 'destroyed', listener: () => void): unknown;
};
type Sender = CliAgentBotSender;
type RunResult = Awaited<ReturnType<CliAgentBotApi['run']>>;
type RunEvent = Omit<CliAgentEvent, 'runId' | 'sessionKey' | 'engine'>;
type ActiveRun = {
  senderId: number;
  detached: boolean;
  terminate: () => boolean;
  stopped: Promise<void>;
  exited: Promise<void>;
};

const ENGINE_TEST_INPUT = z.object({
  engine: engineSchema,
  customBinaryPath: binaryPathSchema.optional(),
});
const MAX_RUNS_PER_SENDER = 3;
const MAX_RUN_DURATION_MS = 30 * 60 * 1000;
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
const MAX_STDERR_TAIL_BYTES = 16 * 1024;
const KILL_GRACE_MS = 3000;
const OUTPUT_DRAIN_MS = 1000;

function cliEnvironment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    const name = process.platform === 'win32' ? key.toUpperCase() : key;
    if (
      value !== undefined &&
      /^(PATH|PATHEXT|HOME|USER|USERPROFILE|APPDATA|LOCALAPPDATA|SYSTEMROOT|WINDIR|COMSPEC|LOGNAME|SHELL|LANG|LC_.*|TERM|TMP|TEMP|TMPDIR|XDG_.*|CODEX_HOME|CODEX_API_KEY|OPENAI_.*|ANTHROPIC_.*|CLAUDE_.*|AGY_.*|GEMINI_.*|GOOGLE_.*|GROK_.*|XAI_.*|HTTPS_PROXY|HTTP_PROXY|NO_PROXY|https_proxy|http_proxy|no_proxy)$/.test(
        name
      )
    )
      env[name] = value;
  }
  return env;
}

function insideHome(home: string, cwd: string): boolean {
  const path = relative(home, cwd);
  return path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

function sensitiveHomePath(home: string, cwd: string): boolean {
  const first = relative(home, cwd).split(sep)[0];
  // Home-level hidden directories include credentials and application config.
  return first.startsWith('.') || first.toLowerCase() === 'library';
}

async function workingDirectory(input: CliAgentRunInput): Promise<{
  cwd: string;
  permissionMode: NonNullable<CliAgentRunInput['permissionMode']>;
}> {
  const home = resolve(homedir());
  const requested = resolve(input.cwd ?? home);
  let cwd: string;
  let canonicalHome: string;
  try {
    [cwd, canonicalHome] = await Promise.all([realpath(requested), realpath(home)]);
    if (!(await stat(cwd)).isDirectory()) throw new Error('Not a directory.');
  } catch {
    throw new Error('cwd must be an existing directory.');
  }
  if (!insideHome(canonicalHome, cwd)) throw new Error('cwd must be inside your home directory.');
  const permissionMode =
    input.permissionLease || input.cwd === undefined
      ? 'read-only'
      : (input.permissionMode ?? 'workspace-write');
  if (
    input.permissionPosture === 'autonomous' &&
    (input.cwd === undefined || permissionMode === 'read-only')
  )
    throw new Error('Autonomous execution requires an explicit writable project directory.');
  if (
    permissionMode === 'workspace-write' &&
    (cwd === canonicalHome ||
      sensitiveHomePath(canonicalHome, cwd) ||
      (insideHome(home, requested) && sensitiveHomePath(home, requested)))
  )
    throw new Error(
      'Workspace writes require a project directory outside sensitive home directories.'
    );
  return { cwd, permissionMode };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function probeEngine(engine: Engine, customBinaryPath?: string): Promise<CliEngineProbe> {
  const env = cliEnvironment();
  for (const key of Object.keys(env)) {
    if (/key|token|secret|pass(?:word|wd|phrase)?|auth|credential|cookie|private/i.test(key)) {
      delete env[key];
    }
  }
  return testEngineBinary(
    engine,
    engineSearchDirectories(homedir(), env.PATH),
    env,
    customBinaryPath
  );
}

function validateInput(input: unknown): CliAgentRunInput | string {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return 'Invalid run input.';
  const value = input as Record<string, unknown>;
  if (!engineSchema.safeParse(value.engine).success) return 'Invalid engine.';
  if (value.model !== undefined && !routingModelSchema.safeParse(value.model).success)
    return 'Invalid routing model.';
  if (value.profile != null && !isValidCliProfile(value.profile)) return 'Invalid profile.';
  if (typeof value.prompt !== 'string' || !value.prompt.trim())
    return 'A non-empty prompt is required.';
  if (typeof value.sessionKey !== 'string' || !value.sessionKey.trim()) {
    return 'A non-empty sessionKey is required.';
  }
  if (
    value.permissionMode !== undefined &&
    value.permissionMode !== 'read-only' &&
    value.permissionMode !== 'workspace-write'
  )
    return 'Invalid permissionMode.';
  if (
    value.permissionPosture !== undefined &&
    value.permissionPosture !== 'standard' &&
    value.permissionPosture !== 'autonomous'
  )
    return 'Invalid permissionPosture.';
  if (value.permissionLease !== undefined) {
    const leaseSchema = z.discriminatedUnion('mode', [
      z
        .object({ mode: z.literal('ttl'), expiresAt: z.number().int().positive(), runId: z.uuid() })
        .strict(),
      z.object({ mode: z.literal('until-task-end'), runId: z.uuid() }).strict(),
    ]);
    const lease = leaseSchema.safeParse(value.permissionLease);
    if (
      !lease.success ||
      (lease.data.mode === 'ttl' && lease.data.expiresAt > Date.now() + 4 * 60 * 60 * 1000)
    )
      return 'Invalid permission lease.';
    if (value.detachFromSenderLifecycle === true)
      return 'A CLI permission lease requires a live Bot window.';
  }
  if (
    value.cwd !== undefined &&
    (typeof value.cwd !== 'string' || !value.cwd.trim() || value.cwd.includes('\0'))
  )
    return 'cwd must be a non-empty directory path.';
  if (
    value.maxDurationMs !== undefined &&
    (typeof value.maxDurationMs !== 'number' ||
      !Number.isFinite(value.maxDurationMs) ||
      value.maxDurationMs <= 0 ||
      value.maxDurationMs > 2 ** 31 - 1)
  )
    return 'maxDurationMs must be a positive finite duration below 2^31 ms.';
  if (
    value.detachFromSenderLifecycle !== undefined &&
    typeof value.detachFromSenderLifecycle !== 'boolean'
  )
    return 'detachFromSenderLifecycle must be boolean.';
  const validated = value as unknown as CliAgentRunInput;
  // Direct Bot IPC carries its profile in the virtual session key. Never let a
  // missing or conflicting profile redirect injection to the default account.
  if (value.sessionKey.startsWith('cli-bot:')) {
    const profile = value.sessionKey.slice('cli-bot:'.length).replace(/^profile:/, '');
    if (!isValidCliProfile(profile)) return 'Invalid profile.';
    if (value.profile !== undefined && (value.profile ?? 'default') !== profile)
      return 'CLI Bot profile does not match its session.';
    return { ...validated, profile };
  }
  return validated;
}

function cliArguments(
  input: CliAgentRunInput,
  cwd: string,
  permission: NonNullable<CliAgentRunInput['permissionMode']>,
  isolated: boolean
): string[] {
  const leased = !isolated && !!input.permissionLease;
  const readOnly = !leased && permission === 'read-only';
  const autonomous = !isolated && (leased || input.permissionPosture === 'autonomous');
  switch (input.engine) {
    case 'codex-cli':
      return [
        'exec',
        '-s',
        autonomous ? 'danger-full-access' : permission,
        '-c',
        'approval_policy="never"',
        '-C',
        cwd,
        ...(input.model === undefined ? [] : ['--skip-git-repo-check', '--ephemeral']),
        '-',
      ];
    case 'claude-code':
      return [
        '-p',
        '--permission-mode',
        readOnly ? 'dontAsk' : autonomous ? 'bypassPermissions' : 'acceptEdits',
        '--settings',
        JSON.stringify({ permissions: { denyInsteadOfPrompting: true } }),
        ...(readOnly ? ['--tools', isolated ? '' : 'Read,Glob,Grep'] : []),
        ...(input.model === undefined
          ? []
          : ['--disable-slash-commands', '--no-session-persistence']),
      ];
    case 'antigravity-cli':
      return [
        '--input-format',
        'stream-json',
        '--output-format',
        'stream-json',
        '--disable-slash-commands',
        '--mode=' + (readOnly ? 'plan' : 'accept-edits'),
        '--sandbox',
      ];
    case 'grok-cli':
      return [
        '--no-auto-update',
        '--output-format',
        'plain',
        ...(autonomous
          ? ['--always-approve']
          : ['--sandbox', readOnly ? 'read-only' : 'workspace']),
        ...(isolated ? ['--tools', ''] : []),
        '-p',
        /^[\s]*[-/]/u.test(input.prompt) ? `Task:\n${input.prompt}` : input.prompt,
      ];
  }
}

export class CliAgentBotService {
  private readonly activeProcesses = new Map<string, ActiveRun>();
  private readonly pendingRuns = new Map<number, number>();
  private readonly pendingLeasedRuns = new Map<string, { senderId: number; revoked: boolean }>();
  private readonly watchedSenders = new WeakSet<Sender>();
  private readonly destroyedSenders = new WeakSet<Sender>();
  private stopping = false;
  private shutdownPromise?: Promise<void>;

  constructor(private readonly policyStore?: () => RoutingPolicyStore) {}

  getRoutingPolicy(): CliRoutingPolicy {
    return this.requireStore().get();
  }

  saveRoutingPolicy(policy: unknown): CliRoutingPolicy {
    return this.requireStore().save(policy);
  }

  resolveTaskRoute(slot: CliRoutingSlot): CliTaskRoute {
    return this.policyStore?.().resolveTaskRoute(slot) ?? { ...defaultRoutingSelection };
  }

  private requireStore(): RoutingPolicyStore {
    if (!this.policyStore) throw new Error('Routing policy storage is unavailable.');
    return this.policyStore();
  }

  private engineConfig(engine: Engine): CliEngineConfig {
    return this.policyStore?.().engine(engine) ?? { authMode: 'local-native' };
  }

  async testEngine(input: unknown): Promise<CliEngineProbe> {
    const parsed = ENGINE_TEST_INPUT.safeParse(input);
    if (!parsed.success)
      return { ok: false, latencyMs: 0, error: 'Invalid engine or binary path.' };
    const { engine, customBinaryPath } = parsed.data;
    return probeEngine(engine, customBinaryPath ?? this.engineConfig(engine).customBinaryPath);
  }

  async detect(): Promise<CliAgentBinaryStatus[]> {
    const policy = this.policyStore?.().get();
    return Promise.all(
      engineSchema.options.map(async (engine) => {
        const { ok, path, version } = await probeEngine(
          engine,
          policy?.engines[engine].customBinaryPath
        );
        return {
          engine,
          available: ok,
          ...(path ? { path } : {}),
          ...(version ? { version } : {}),
        };
      })
    );
  }

  async run(
    input: unknown,
    sender: Sender,
    options?: { isolatedWorkspace?: boolean }
  ): Promise<RunResult & { mayHaveStarted?: true }> {
    const validated = validateInput(input);
    if (typeof validated === 'string') return { ok: false, error: validated };
    if (this.stopping) return { ok: false, error: 'CLI agent service is shutting down.' };
    if (!validated.detachFromSenderLifecycle && this.senderDestroyed(sender))
      return { ok: false, error: 'Requesting window has been destroyed.' };
    const pending = this.pendingRuns.get(sender.id) ?? 0;
    const active = [...this.activeProcesses.values()].filter(
      (run) => run.senderId === sender.id
    ).length;
    if (pending + active >= MAX_RUNS_PER_SENDER) {
      return { ok: false, error: 'Concurrent CLI run limit reached for this window.' };
    }
    const leasedRunId = validated.permissionLease?.runId;
    const pendingLease = { senderId: sender.id, revoked: false };
    if (leasedRunId) {
      if (this.pendingLeasedRuns.has(leasedRunId) || this.activeProcesses.has(leasedRunId))
        return { ok: false, error: 'The leased CLI run already exists.' };
      this.pendingLeasedRuns.set(leasedRunId, pendingLease);
    }
    // Reserve before any await, so simultaneous IPC requests cannot bypass the cap.
    this.pendingRuns.set(sender.id, pending + 1);
    if (!validated.detachFromSenderLifecycle && !this.watchedSenders.has(sender)) {
      this.watchedSenders.add(sender);
      sender.once('destroyed', () => {
        this.destroyedSenders.add(sender);
        for (const run of this.activeProcesses.values()) {
          if (run.senderId === sender.id && !run.detached) run.terminate();
        }
      });
    }
    let cleanupInjection: (() => void) | undefined;
    let workspace: string | undefined;
    const cleanup = () => {
      cleanupInjection?.();
      if (workspace) {
        try {
          rmSync(workspace, { recursive: true, force: true });
          workspace = undefined;
        } catch {
          // Try again on close if the exit event arrived while files were still in use.
        }
      }
    };
    const endDreamTurn = beginDreamSensitiveTurn();
    let trackingRun = false;
    let spawned = false;
    try {
      if (options?.isolatedWorkspace) workspace = mkdtempSync(join(tmpdir(), 'oria-cli-work-'));
      const { cwd, permissionMode } = workspace
        ? { cwd: workspace, permissionMode: 'read-only' as const }
        : await workingDirectory(validated);
      if (this.stopping || (!validated.detachFromSenderLifecycle && this.senderDestroyed(sender))) {
        return { ok: false, error: 'Requesting window or CLI agent service has closed.' };
      }
      const config = this.engineConfig(validated.engine);
      const binary = await probeEngine(validated.engine, config.customBinaryPath);
      if (!binary.ok || !binary.path) {
        return { ok: false, error: `${BINARIES[validated.engine]} is not available locally.` };
      }
      if (this.stopping || (!validated.detachFromSenderLifecycle && this.senderDestroyed(sender))) {
        return { ok: false, error: 'Requesting window or CLI agent service has closed.' };
      }
      const args = cliArguments(validated, cwd, permissionMode, !!workspace);
      const env = { ...cliEnvironment(), ...config.extraEnv };
      const model = parseApiRoutingTarget(validated.model);
      const runConfig: CliEngineConfig = model
        ? {
            ...config,
            authMode: 'oria-inject',
            injectedProviderId: model.provider,
            injectedModelId: model.model,
          }
        : validated.model === 'default'
          ? { ...config, authMode: 'local-native' }
          : config;
      cleanupInjection = await applyModelInjection(
        validated.engine,
        runConfig,
        args,
        env,
        validated.profile,
        model !== undefined
      );
      if (this.stopping || (!validated.detachFromSenderLifecycle && this.senderDestroyed(sender))) {
        return { ok: false, error: 'Requesting window or CLI agent service has closed.' };
      }
      if (pendingLease.revoked) return { ok: false, error: 'Temporary full access was revoked.' };
      if (
        validated.permissionLease?.mode === 'ttl' &&
        validated.permissionLease.expiresAt <= Date.now()
      ) {
        return {
          ok: false,
          error: 'Temporary full access expired before the CLI process started.',
        };
      }
      const launch = engineInvocation(binary.path, args, env);
      const proc = spawn(launch.command, launch.args, {
        cwd,
        shell: false,
        detached: process.platform !== 'win32',
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        env: launch.env,
      });
      spawned = true;
      if (cleanupInjection || workspace) {
        proc.once('exit', cleanup);
        proc.once('close', cleanup);
        proc.once('error', () => {
          if (proc.pid === undefined) cleanup();
        });
      }
      const result = this.trackRun(proc, validated, sender, endDreamTurn);
      trackingRun = true;
      // A failed stdin write can arrive after spawn. Preserve that distinction for task recovery.
      return result.ok ? result : { ...result, mayHaveStarted: true };
    } catch (error) {
      return {
        ok: false,
        error: errorMessage(error),
        ...(spawned && { mayHaveStarted: true as const }),
      };
    } finally {
      if (!trackingRun) {
        endDreamTurn();
        cleanup();
      }
      if (leasedRunId) this.pendingLeasedRuns.delete(leasedRunId);
      const remaining = (this.pendingRuns.get(sender.id) ?? 1) - 1;
      if (remaining) this.pendingRuns.set(sender.id, remaining);
      else this.pendingRuns.delete(sender.id);
    }
  }

  private senderDestroyed(sender: Sender): boolean {
    return sender.isDestroyed() || this.destroyedSenders.has(sender);
  }

  private trackRun(
    proc: ChildProcessWithoutNullStreams,
    input: CliAgentRunInput,
    sender: Sender,
    endDreamTurn: () => void
  ): RunResult {
    const { engine, prompt, sessionKey } = input;
    const runId = input.permissionLease?.runId ?? randomUUID();
    let finished = false;
    let exited = false;
    let closed = false;
    let exitEvent: (() => RunEvent) | undefined;
    let stderrTail = Buffer.alloc(0);
    let agyLine = '';
    let agyResult: { status?: string; response?: string } | undefined;
    let terminating = false;
    let outputBytes = 0;
    let outputDropped = false;
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    let durationTimer: ReturnType<typeof setTimeout> | undefined;
    let leaseTimer: ReturnType<typeof setTimeout> | undefined;
    let drainTimer: ReturnType<typeof setTimeout> | undefined;
    let resolveStopped!: () => void;
    const stopped = new Promise<void>((resolve) => {
      resolveStopped = resolve;
    });
    let resolveExited!: () => void;
    const exitConfirmed = new Promise<void>((resolve) => {
      resolveExited = resolve;
    });
    const emit = (event: RunEvent): void => {
      if (this.senderDestroyed(sender)) return;
      try {
        sender.send('cli-agent-bot:event', { runId, sessionKey, engine, ...event });
      } catch {
        // A window can disappear between the destroyed check and the send.
      }
    };
    const finish = (event: RunEvent): void => {
      if (finished) return;
      finished = true;
      emit(event);
    };
    const signalProcess = (signal: NodeJS.Signals): boolean => {
      if (!proc.pid) return proc.kill(signal);
      if (process.platform === 'win32') {
        const systemRoot = process.env.SystemRoot ?? 'C:\\Windows';
        const result = spawnSync(
          join(systemRoot, 'System32', 'taskkill.exe'),
          ['/PID', String(proc.pid), '/T', '/F'],
          { windowsHide: true, timeout: 1000 }
        );
        return result.status === 0 || proc.kill(signal);
      }
      try {
        return process.kill(-proc.pid, signal);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
        // The group is gone (or the process was launched outside it).
        return proc.kill(signal);
      }
    };
    const retire = (event: RunEvent): void => {
      if (closed) return;
      closed = true;
      exited = true;
      if (killTimer) clearTimeout(killTimer);
      if (durationTimer) clearTimeout(durationTimer);
      if (leaseTimer) clearTimeout(leaseTimer);
      if (drainTimer) clearTimeout(drainTimer);
      finish(event);
      proc.stdout.removeListener('data', stdoutData);
      proc.stderr.removeListener('data', stderrData);
      proc.stdout.destroy();
      proc.stderr.destroy();
      this.activeProcesses.delete(runId);
      endDreamTurn();
      resolveStopped();
      resolveExited();
    };
    const terminate = (): boolean => {
      if (closed) return false;
      if (exited) {
        retire(exitEvent!());
        return true;
      }
      if (terminating) return true;
      terminating = true;
      if (durationTimer) clearTimeout(durationTimer);
      killTimer = setTimeout(() => {
        if (!exited) {
          try {
            signalProcess('SIGKILL');
          } catch {
            /* Already exited or unavailable. */
          }
        }
        // App shutdown must wait for escalation, but cannot wait indefinitely for close.
        resolveStopped();
      }, KILL_GRACE_MS);
      killTimer.unref?.();
      try {
        return signalProcess(input.permissionLease ? 'SIGKILL' : 'SIGTERM');
      } catch {
        return false;
      }
    };
    this.activeProcesses.set(runId, {
      senderId: sender.id,
      detached: input.detachFromSenderLifecycle === true,
      terminate,
      stopped,
      exited: exitConfirmed,
    });
    const maxDurationMs = input.maxDurationMs ?? MAX_RUN_DURATION_MS;
    durationTimer = setTimeout(() => {
      finish({
        type: 'error',
        error:
          maxDurationMs === MAX_RUN_DURATION_MS
            ? 'CLI run exceeded the maximum duration of 30 minutes.'
            : `CLI run exceeded the maximum duration of ${maxDurationMs} ms.`,
      });
      terminate();
    }, maxDurationMs);
    if (input.permissionLease?.mode === 'ttl') {
      leaseTimer = setTimeout(
        () => {
          terminate();
        },
        Math.max(0, input.permissionLease.expiresAt - Date.now())
      );
      leaseTimer.unref?.();
    }
    durationTimer.unref?.();
    const output = (type: 'delta' | 'stderr', text: string): void => {
      if (finished || outputDropped) return;
      const bytes = Buffer.byteLength(text, 'utf8');
      const remaining = MAX_OUTPUT_BYTES - outputBytes;
      if (bytes <= remaining) {
        outputBytes += bytes;
        emit({ type, text });
        return;
      }
      const buffer = Buffer.from(text, 'utf8');
      let end = remaining;
      // Avoid replacing a partial UTF-8 code point with an extra replacement character.
      while (end > 0 && (buffer[end] & 0xc0) === 0x80) end -= 1;
      if (end > 0) emit({ type, text: buffer.subarray(0, end).toString('utf8') });
      outputDropped = true;
      emit({
        type: 'stderr',
        text: '\n[CLI output limit reached (4 MiB); further output is dropped.]\n',
      });
    };
    proc.stdout.setEncoding('utf8');
    proc.stderr.setEncoding('utf8');
    const readAgyLine = (line: string) => {
      try {
        const frame = JSON.parse(line);
        if (frame?.event === 'result') agyResult = frame.result;
      } catch {
        // Diagnostics are not part of the response.
      }
    };
    const stdoutData = (text: string): void => {
      if (engine !== 'antigravity-cli') {
        output('delta', text);
        return;
      }
      const lines = (agyLine + text).split('\n');
      agyLine = lines.pop()!;
      if (agyLine.length > MAX_OUTPUT_BYTES) agyLine = '';
      for (const line of lines) readAgyLine(line);
    };
    const stderrData = (text: string): void => {
      stderrTail = Buffer.from(
        Buffer.concat([stderrTail, Buffer.from(text)]).subarray(-MAX_STDERR_TAIL_BYTES)
      );
      output('stderr', text);
    };
    proc.stdout.on('data', stdoutData);
    proc.stderr.on('data', stderrData);
    proc.once('error', (error) => {
      finish({ type: 'error', error: errorMessage(error) });
      if (proc.pid === undefined) retire({ type: 'error', error: errorMessage(error) });
      else terminate();
    });
    const resultEvent = (exitCode: number | null, signal: NodeJS.Signals | null): RunEvent => {
      if (exitCode === 0 && engine === 'antigravity-cli') {
        if (agyLine) readAgyLine(agyLine);
        if (agyResult?.status !== 'SUCCESS' || typeof agyResult.response !== 'string') {
          return { type: 'error', exitCode, error: 'Antigravity CLI did not complete the turn.' };
        }
        output('delta', agyResult.response);
      }
      return exitCode === 0
        ? { type: 'done', exitCode }
        : {
            type: 'error',
            exitCode,
            error: `${signal ? `${BINARIES[engine]} terminated by ${signal}.` : `${BINARIES[engine]} exited with code ${exitCode}.`}${stderrTail.length ? `\n${stderrTail.toString('utf8').trim()}` : ''}`,
          };
    };
    proc.once('exit', (exitCode, signal) => {
      // The leader can exit while descendants are still running in its group.
      if (proc.pid && process.platform !== 'win32') {
        try {
          signalProcess('SIGKILL');
        } catch {
          // The process group may already have exited.
        }
      }
      exited = true;
      resolveExited();
      exitEvent = () => resultEvent(exitCode, signal);
      if (killTimer) clearTimeout(killTimer);
      if (durationTimer) clearTimeout(durationTimer);
      // Descendants may inherit stdio. Allow trailing output, then close our pipes
      // and finish even if those descendants keep them open indefinitely.
      drainTimer = setTimeout(() => retire(exitEvent!()), OUTPUT_DRAIN_MS);
      drainTimer.unref?.();
    });
    proc.once('close', (exitCode, signal) => {
      retire(resultEvent(exitCode, signal));
    });
    const failStdin = (error: unknown): void => {
      if (finished) return;
      finish({ type: 'error', error: errorMessage(error) });
      terminate();
    };
    proc.stdin.on('error', failStdin);
    try {
      if (engine === 'antigravity-cli') {
        proc.stdin.end(JSON.stringify({ event: 'user', message: { content: prompt } }) + '\n');
      } else if (engine === 'grok-cli') {
        proc.stdin.end();
      } else {
        proc.stdin.end(prompt);
      }
    } catch (error) {
      failStdin(error);
      return { ok: false, error: errorMessage(error) };
    }
    return { ok: true, runId };
  }

  cancel(runId: unknown, senderId: number): { ok: boolean } {
    if (typeof runId !== 'string') return { ok: false };
    const active = this.activeProcesses.get(runId);
    if (active?.senderId === senderId) return { ok: active.terminate() };
    const pending = this.pendingLeasedRuns.get(runId);
    if (pending?.senderId !== senderId) return { ok: false };
    pending.revoked = true;
    return { ok: true };
  }

  async stop(runId: string, senderId: number): Promise<void> {
    const active = this.activeProcesses.get(runId);
    if (!active || active.senderId !== senderId) return;
    active.terminate();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        active.exited,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(
            () => reject(new Error('CLI process exit was not confirmed after termination.')),
            KILL_GRACE_MS + 1000
          );
          timer.unref?.();
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  shutdown(): Promise<void> {
    if (this.shutdownPromise) return this.shutdownPromise;
    this.stopping = true;
    const runs = [...this.activeProcesses.values()];
    for (const run of runs) run.terminate();
    this.shutdownPromise = Promise.all(runs.map((run) => run.stopped)).then(() => undefined);
    return this.shutdownPromise;
  }
}

export const cliAgentBotService = new CliAgentBotService(
  () => new RoutingPolicyStore(app.getPath('userData'))
);

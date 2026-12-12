import { execFile } from 'child_process';
import { constants } from 'fs';
import { access, lstat, realpath } from 'fs/promises';
import { delimiter, join } from 'path';
import {
  ADVISORY_CATALOG,
  getCommonExecutableDirectories,
  matchesCatalogExecutableName,
} from './catalog';
import type { AdvisoryBindingStore } from './binding-store';
import { buildMinimalAdvisoryEnv } from './process-env';
import type {
  AdvisoryAgentId,
  AdvisoryCandidate,
  AdvisoryCandidateSource,
  AdvisoryCommandRunner,
  SubAgentDiagnostic,
} from './types';

const VERSION_TIMEOUT_MS = 3_000;
const CACHE_TTL_MS = 30_000;

function hasOptionToken(output: string, option: string): boolean {
  const escaped = option.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^A-Za-z0-9_-])${escaped}(?=$|[^A-Za-z0-9_-])`).test(output);
}

type DiagnosticBase = Pick<
  SubAgentDiagnostic,
  'agentId' | 'displayName' | 'checkedAt' | 'acknowledged' | 'authCommand' | 'candidates'
>;

const defaultRunCommand: AdvisoryCommandRunner = (executablePath, args, options) =>
  new Promise((resolve) => {
    execFile(
      executablePath,
      [...args],
      {
        timeout: options.timeoutMs,
        maxBuffer: 256 * 1024,
        env: options.env,
      },
      (error, stdout, stderr) => {
        const commandError = error as (Error & { code?: string | number; killed?: boolean }) | null;
        resolve({
          exitCode:
            typeof commandError?.code === 'number' ? commandError.code : commandError ? 1 : 0,
          stdout: String(stdout ?? ''),
          stderr: String(stderr ?? ''),
          timedOut: Boolean(commandError?.killed),
        });
      }
    );
  });

export interface SubAgentDoctorOptions {
  bindingStore: AdvisoryBindingStore;
  getLoginShellEnv: () => Record<string, string> | null;
  processEnv?: NodeJS.ProcessEnv;
  commonDirectories?: string[];
  runCommand?: AdvisoryCommandRunner;
  now?: () => Date;
}

export class SubAgentDoctor {
  private readonly cache = new Map<AdvisoryAgentId, SubAgentDiagnostic>();
  private readonly processEnv: NodeJS.ProcessEnv;
  private readonly commonDirectories: string[];
  private readonly runCommand: AdvisoryCommandRunner;
  private readonly now: () => Date;

  constructor(private readonly options: SubAgentDoctorOptions) {
    this.processEnv = options.processEnv ?? process.env;
    this.commonDirectories = options.commonDirectories ?? getCommonExecutableDirectories();
    this.runCommand = options.runCommand ?? defaultRunCommand;
    this.now = options.now ?? (() => new Date());
  }

  async diagnose(
    agentId: AdvisoryAgentId,
    options: { refresh?: boolean } = {}
  ): Promise<SubAgentDiagnostic> {
    const cached = this.cache.get(agentId);
    if (!options.refresh && cached) {
      const age = this.now().getTime() - Date.parse(cached.checkedAt);
      if (age < CACHE_TTL_MS) return cached;
    }

    const entry = ADVISORY_CATALOG[agentId];
    const state = await this.options.bindingStore.read();
    const candidates = await this.discoverCandidates(
      entry.executableName,
      state.bindings[agentId]?.executablePath
    );
    const selected = candidates.find((candidate) => candidate.usable);
    const checkedAt = this.now().toISOString();
    const base: DiagnosticBase = {
      agentId,
      displayName: entry.displayName,
      checkedAt,
      acknowledged: state.acknowledgements[agentId] === true,
      authCommand: entry.authCommand,
      candidates,
    };

    if (!selected) {
      const broken = candidates.find((candidate) => candidate.message === 'Broken symlink');
      return this.remember({
        ...base,
        health: broken ? 'broken-link' : 'not-found',
        failureStage: 'discovery',
        message: broken?.message ?? `${entry.displayName} was not found.`,
      });
    }

    return this.evaluateSelected(agentId, selected, base);
  }

  async verifyPath(agentId: AdvisoryAgentId, invocationPath: string): Promise<SubAgentDiagnostic> {
    const entry = ADVISORY_CATALOG[agentId];
    const state = await this.options.bindingStore.read();
    const candidate = await this.inspectCandidate(invocationPath, 'saved', entry.executableName);
    const candidates = candidate ? [candidate] : [];
    const base: DiagnosticBase = {
      agentId,
      displayName: entry.displayName,
      checkedAt: this.now().toISOString(),
      acknowledged: state.acknowledgements[agentId] === true,
      authCommand: entry.authCommand,
      candidates,
    };
    if (!candidate?.usable) {
      return {
        ...base,
        health: candidate?.message === 'Broken symlink' ? 'broken-link' : 'not-found',
        failureStage: 'discovery',
        message: candidate?.message ?? `${entry.displayName} was not found at this path.`,
      };
    }
    return this.evaluateSelected(agentId, candidate, base);
  }

  private async evaluateSelected(
    agentId: AdvisoryAgentId,
    selected: AdvisoryCandidate,
    base: DiagnosticBase
  ): Promise<SubAgentDiagnostic> {
    const entry = ADVISORY_CATALOG[agentId];
    const env = buildMinimalAdvisoryEnv({
      ...this.processEnv,
      ...this.options.getLoginShellEnv(),
    });
    const version = await this.runCommand(selected.invocationPath, entry.versionArgs, {
      timeoutMs: VERSION_TIMEOUT_MS,
      env,
    });
    if (version.exitCode !== 0 || version.timedOut) {
      return {
        ...base,
        health: 'version-failed',
        invocationPath: selected.invocationPath,
        resolvedPath: selected.resolvedPath,
        failureStage: 'version',
        message: version.stderr.trim() || 'Unable to read CLI version.',
      };
    }

    const versionText = `${version.stdout}\n${version.stderr}`.trim();
    if (!this.hasRecognizableVersion(agentId, versionText)) {
      return {
        ...base,
        health: 'version-failed',
        invocationPath: selected.invocationPath,
        resolvedPath: selected.resolvedPath,
        failureStage: 'version',
        message: `Unable to verify a ${entry.displayName} version.`,
      };
    }

    const capability = await this.runCommand(selected.invocationPath, entry.capabilityArgs, {
      timeoutMs: VERSION_TIMEOUT_MS,
      env,
    });
    const capabilityOutput = `${capability.stdout}\n${capability.stderr}`;
    const missingFlags = entry.requiredCapabilityFlags.filter(
      (flag) => !hasOptionToken(capabilityOutput, flag)
    );
    if (capability.exitCode !== 0 || capability.timedOut || missingFlags.length > 0) {
      return {
        ...base,
        health: 'capability-failed',
        invocationPath: selected.invocationPath,
        resolvedPath: selected.resolvedPath,
        version: version.stdout.trim(),
        failureStage: 'capability',
        message:
          capability.stderr.trim() ||
          (missingFlags.length > 0
            ? `Required CLI safety flags are unavailable: ${missingFlags.join(', ')}.`
            : 'Unable to verify CLI safety capabilities.'),
      };
    }

    if (entry.authArgs) {
      const auth = await this.runCommand(selected.invocationPath, entry.authArgs, {
        timeoutMs: VERSION_TIMEOUT_MS,
        env,
      });
      const unsupported = /unknown|unrecognized|invalid (?:command|option)/i.test(auth.stderr);
      if (auth.exitCode !== 0 && !unsupported) {
        return {
          ...base,
          health: 'needs-auth',
          invocationPath: selected.invocationPath,
          resolvedPath: selected.resolvedPath,
          version: version.stdout.trim(),
          failureStage: 'auth',
          message: auth.stderr.trim() || `Run ${entry.authCommand} to sign in.`,
        };
      }
    }

    return this.remember({
      ...base,
      health: 'ready',
      invocationPath: selected.invocationPath,
      resolvedPath: selected.resolvedPath,
      version: version.stdout.trim(),
    });
  }

  private remember(diagnostic: SubAgentDiagnostic): SubAgentDiagnostic {
    this.cache.set(diagnostic.agentId, diagnostic);
    return diagnostic;
  }

  private async discoverCandidates(
    executableName: string,
    savedPath?: string
  ): Promise<AdvisoryCandidate[]> {
    const loginPath = this.options.getLoginShellEnv()?.PATH;
    const raw: Array<{ path: string; source: AdvisoryCandidateSource }> = [];
    if (savedPath) raw.push({ path: savedPath, source: 'saved' });
    raw.push(
      ...this.pathsFromEnv(loginPath, executableName).map((path) => ({
        path,
        source: 'login-shell' as const,
      })),
      ...this.pathsFromEnv(this.processEnv.PATH, executableName).map((path) => ({
        path,
        source: 'process' as const,
      })),
      ...this.commonDirectories.map((dir) => ({
        path: join(dir, executableName),
        source: 'common' as const,
      }))
    );

    const seen = new Set<string>();
    const candidates: AdvisoryCandidate[] = [];
    for (const item of raw) {
      if (!item.path || seen.has(item.path)) continue;
      seen.add(item.path);
      const candidate = await this.inspectCandidate(item.path, item.source, executableName);
      if (candidate) candidates.push(candidate);
    }
    return candidates;
  }

  private pathsFromEnv(value: string | undefined, executableName: string): string[] {
    return (value ?? '')
      .split(delimiter)
      .filter(Boolean)
      .map((dir) => join(dir, executableName));
  }

  private async inspectCandidate(
    invocationPath: string,
    source: AdvisoryCandidateSource,
    expectedExecutableName: string
  ): Promise<AdvisoryCandidate | null> {
    if (!matchesCatalogExecutableName(invocationPath, expectedExecutableName)) {
      return {
        invocationPath,
        source,
        usable: false,
        message: 'Executable name does not match the selected adviser.',
      };
    }
    try {
      const stat = await lstat(invocationPath);
      const isSymlink = stat.isSymbolicLink();
      let resolvedPath: string;
      try {
        resolvedPath = await realpath(invocationPath);
        // realpath failure means the advisory symlink is broken.
      } catch {
        return { invocationPath, source, usable: false, isSymlink, message: 'Broken symlink' };
      }
      await access(resolvedPath, constants.X_OK);
      return { invocationPath, resolvedPath, source, usable: true, isSymlink };
      // Adviser filesystem probe failure degrades to unavailable.
    } catch {
      return null;
    }
  }

  private hasRecognizableVersion(agentId: AdvisoryAgentId, output: string): boolean {
    const numericVersion = /\bv?\d+(?:\.\d+)+\b/i;
    if (agentId === 'codex') {
      return /\bcodex(?:-cli)?\b[\s:=-]*(?:version\s*)?v?\d+(?:\.\d+)+\b/i.test(output);
    }
    return (
      /\bclaude\s+code\b\s*(?:version\s*)?[:=-]?\s*v?\d+(?:\.\d+)+\b/i.test(output) ||
      new RegExp(`${numericVersion.source}\\s*\\(\\s*Claude\\s+Code\\s*\\)`, 'i').test(output)
    );
  }
}

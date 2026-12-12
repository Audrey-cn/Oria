import { isAbsolute } from 'path';
import type { AdvisoryBindingStore } from './binding-store';
import type { AdvisoryCliEvent, AdvisoryCliRunner, AdvisoryCliSpec } from './cli-runner';
import type { AdvisoryDogfoodStore } from './dogfood-store';
import { summarizeAdviserDogfood, type AdviserDogfoodSummary } from './dogfood-metrics';
import type { SubAgentDoctor } from './doctor';
import { normalizeAdvisoryReport, type AdvisoryReport } from './report';
import type {
  AdvisoryAgentId,
  AdvisoryManagementResult,
  AdvisoryRunRequest,
  SubAgentDiagnostic,
} from './types';

const AGENT_IDS: readonly AdvisoryAgentId[] = ['codex', 'claude-code'];

type DoctorPort = Pick<SubAgentDoctor, 'diagnose' | 'verifyPath'>;
type BindingStorePort = Pick<AdvisoryBindingStore, 'read' | 'setBinding' | 'acknowledge'>;
type RunnerPort = Pick<AdvisoryCliRunner, 'run'>;
type DogfoodStorePort = Pick<
  AdvisoryDogfoodStore,
  'recordInvocation' | 'recordEligibleTurn' | 'recordAnswerImpact' | 'summarize'
>;

export interface AdvisoryRunCallbacks {
  onEvent?: (event: AdvisoryCliEvent) => void;
}

export class AdvisoryServiceError extends Error {
  constructor(
    readonly code: 'ADVISORY_CONSENT_REQUIRED' | 'ADVISORY_NOT_READY' | 'ADVISORY_INVALID_REQUEST',
    message: string
  ) {
    super(message);
    this.name = 'AdvisoryServiceError';
  }
}

export class AdvisoryService {
  private readonly activeControllers = new Map<string, AbortController>();
  private readonly processEnv: NodeJS.ProcessEnv;

  constructor(
    private readonly options: {
      doctor: DoctorPort;
      bindingStore: BindingStorePort;
      runner: RunnerPort;
      dogfoodStore?: DogfoodStorePort;
      processEnv?: NodeJS.ProcessEnv;
    }
  ) {
    this.processEnv = options.processEnv ?? process.env;
  }

  async listAdvisers(options: { refresh?: boolean } = {}): Promise<{
    advisers: SubAgentDiagnostic[];
  }> {
    return {
      advisers: await Promise.all(
        AGENT_IDS.map((agentId) => this.options.doctor.diagnose(agentId, options))
      ),
    };
  }

  async connectAdviser(agentId: AdvisoryAgentId): Promise<AdvisoryManagementResult> {
    const diagnostic = await this.options.doctor.diagnose(agentId, { refresh: true });
    if (diagnostic.health !== 'ready' || !diagnostic.invocationPath) {
      return { ok: false, code: 'NOT_READY', diagnostic, error: diagnostic.message };
    }
    await this.options.bindingStore.setBinding(agentId, diagnostic.invocationPath);
    return {
      ok: true,
      diagnostic: await this.options.doctor.diagnose(agentId, { refresh: true }),
    };
  }

  async chooseAdviserPath(
    agentId: AdvisoryAgentId,
    executablePath: string
  ): Promise<AdvisoryManagementResult> {
    if (!isAbsolute(executablePath)) {
      return { ok: false, code: 'INVALID_PATH', error: 'Executable path must be absolute.' };
    }
    const verified = await this.options.doctor.verifyPath(agentId, executablePath);
    if (verified.health !== 'ready') {
      return { ok: false, code: 'NOT_READY', diagnostic: verified, error: verified.message };
    }
    await this.options.bindingStore.setBinding(agentId, executablePath);
    return {
      ok: true,
      diagnostic: await this.options.doctor.diagnose(agentId, { refresh: true }),
    };
  }

  async acknowledgeAdviser(agentId: AdvisoryAgentId): Promise<AdvisoryManagementResult> {
    await this.options.bindingStore.acknowledge(agentId);
    return {
      ok: true,
      diagnostic: await this.options.doctor.diagnose(agentId, { refresh: true }),
    };
  }

  async getDogfoodSummary(): Promise<AdviserDogfoodSummary> {
    try {
      return (await this.options.dogfoodStore?.summarize()) ?? this.emptyDogfoodSummary();
      // Dogfood summary failure degrades to empty, non-blocking metrics.
    } catch {
      return this.emptyDogfoodSummary();
    }
  }

  async recordDogfoodEligibleTurn(): Promise<AdviserDogfoodSummary> {
    try {
      await this.options.dogfoodStore?.recordEligibleTurn();
    } catch {
      // Dogfood metrics are non-blocking and intentionally contain no user content.
    }
    return this.getDogfoodSummary();
  }

  async recordDogfoodAnswerImpact(): Promise<AdviserDogfoodSummary> {
    try {
      await this.options.dogfoodStore?.recordAnswerImpact();
    } catch {
      // Dogfood metrics are non-blocking and intentionally contain no user content.
    }
    return this.getDogfoodSummary();
  }

  async run(
    request: AdvisoryRunRequest,
    callbacks: AdvisoryRunCallbacks,
    parentSignal: AbortSignal
  ): Promise<AdvisoryReport> {
    this.validateRunRequest(request);
    const state = await this.options.bindingStore.read();
    if (state.acknowledgements[request.agentId] !== true) {
      throw new AdvisoryServiceError(
        'ADVISORY_CONSENT_REQUIRED',
        `Confirm the ${request.agentId} read-only advisory disclosure before use.`
      );
    }

    const diagnostic = await this.options.doctor.diagnose(request.agentId);
    if (diagnostic.health !== 'ready' || !diagnostic.invocationPath) {
      throw new AdvisoryServiceError(
        'ADVISORY_NOT_READY',
        diagnostic.message ?? `${diagnostic.displayName} is not ready.`
      );
    }

    this.cancel(request.sessionId);
    const controller = new AbortController();
    const abortFromParent = () => controller.abort();
    if (parentSignal.aborted) controller.abort();
    else parentSignal.addEventListener('abort', abortFromParent, { once: true });
    this.activeControllers.set(request.sessionId, controller);

    try {
      const startedAt = Date.now();
      const result = await this.options.runner.run(
        this.buildSpec(request, diagnostic.invocationPath),
        controller.signal,
        callbacks.onEvent
      );
      const report = normalizeAdvisoryReport(request.agentId, result.stdout, result.status);
      report.durationMs = Date.now() - startedAt;
      if (result.status === 'failed' && !report.error) {
        report.error = result.stderr.trim() || 'The adviser process failed.';
      }
      if (result.status === 'timed-out') {
        report.limitations = [...(report.limitations ?? []), 'Investigation timed out after 120s.'];
      }
      await this.recordDogfoodInvocation({
        at: new Date(startedAt),
        status: report.status,
        durationMs: report.durationMs,
      });
      return report;
    } finally {
      parentSignal.removeEventListener('abort', abortFromParent);
      if (this.activeControllers.get(request.sessionId) === controller) {
        this.activeControllers.delete(request.sessionId);
      }
    }
  }

  cancel(sessionId: string): boolean {
    const controller = this.activeControllers.get(sessionId);
    if (!controller) return false;
    controller.abort();
    this.activeControllers.delete(sessionId);
    return true;
  }

  private validateRunRequest(request: AdvisoryRunRequest): void {
    if (
      !AGENT_IDS.includes(request.agentId) ||
      !request.sessionId.trim() ||
      !request.task.trim() ||
      !isAbsolute(request.projectRoot)
    ) {
      throw new AdvisoryServiceError('ADVISORY_INVALID_REQUEST', 'Invalid advisory request.');
    }
  }

  private async recordDogfoodInvocation(input: {
    at: Date;
    status: AdvisoryReport['status'];
    durationMs?: number;
  }): Promise<void> {
    try {
      await this.options.dogfoodStore?.recordInvocation(input);
    } catch {
      // Dogfood metrics are non-blocking and intentionally contain no user content.
    }
  }

  private emptyDogfoodSummary(): AdviserDogfoodSummary {
    return summarizeAdviserDogfood([], { eligibleTurns: 0 });
  }

  private buildSpec(request: AdvisoryRunRequest, executablePath: string): AdvisoryCliSpec {
    const prompt = [
      'Act only as a read-only adviser for Oria.',
      'Inspect and search the current project without modifying files or taking over the task.',
      'Do not start nested agents, MCP servers, extensions, or web searches.',
      'Return JSON with summary, findings, limitations, and optional usage.',
      `Task: ${request.task}`,
    ].join('\n');

    if (request.agentId === 'codex') {
      return {
        executablePath,
        cwd: request.projectRoot,
        env: this.processEnv,
        args: [
          'exec',
          '--ephemeral',
          '--sandbox',
          'read-only',
          '-c',
          'approval_policy="never"',
          '-c',
          'web_search="disabled"',
          '--json',
          '--skip-git-repo-check',
          '--ignore-user-config',
          '--strict-config',
          prompt,
        ],
      };
    }

    return {
      executablePath,
      cwd: request.projectRoot,
      env: this.processEnv,
      args: [
        '-p',
        prompt,
        '--output-format',
        'stream-json',
        '--verbose',
        '--safe-mode',
        '--strict-mcp-config',
        '--mcp-config',
        '{}',
        '--no-chrome',
        '--disable-slash-commands',
        '--permission-mode',
        'plan',
        '--max-turns',
        '12',
        '--tools',
        'Read,Glob,Grep',
        '--allowedTools',
        'Read,Glob,Grep',
        '--no-session-persistence',
      ],
    };
  }
}

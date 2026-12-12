import type { WorkflowStepEvent } from '../contracts/events';
import {
  SubagentDefinitionRegistry,
  type SubagentDefinition,
  type SubagentWorkspaceMode,
} from './subagent-registry';

export interface WorkflowStepNode {
  kind: 'step';
  id: string;
  subagentType: string;
  role?: string;
  prompt: string;
  workspaceMode?: SubagentWorkspaceMode;
  timeoutMs?: number;
  retries?: number;
}

export interface WorkflowParallelNode {
  kind: 'parallel';
  id: string;
  nodes: WorkflowNode[];
  maxConcurrency?: number;
  failFast?: boolean;
}

export interface WorkflowPipelineNode {
  kind: 'pipeline';
  id: string;
  nodes: WorkflowNode[];
  continueOnError?: boolean;
}

export interface WorkflowPhaseNode {
  kind: 'phase';
  id: string;
  name: string;
  node: WorkflowNode;
}

export type WorkflowNode =
  WorkflowStepNode | WorkflowParallelNode | WorkflowPipelineNode | WorkflowPhaseNode;

export interface WorkflowStepExecutionInput {
  stepId: string;
  definition: SubagentDefinition;
  role: string;
  prompt: string;
  previousOutput?: string;
  workspaceMode: SubagentWorkspaceMode;
  workspacePath?: string;
  attempt: number;
  signal?: AbortSignal;
}

export interface WorkflowStepExecutionOutput {
  output: string;
  error?: string;
}

export type WorkflowStepExecutor = (
  input: WorkflowStepExecutionInput
) => Promise<WorkflowStepExecutionOutput>;

export interface WorkflowWorkspaceLifecycle {
  acquire(stepId: string, mode: SubagentWorkspaceMode): Promise<string>;
  release(stepId: string, workspacePath: string): Promise<void>;
}

export interface WorkflowStepResult {
  stepId: string;
  subagentType: string;
  status: 'complete' | 'error' | 'cancelled';
  output: string;
  error?: string;
  attempts: number;
  durationMs: number;
  workspaceMode: SubagentWorkspaceMode;
}

export interface WorkflowPhaseTelemetry {
  phaseId: string;
  phaseName: string;
  status: 'complete' | 'partial' | 'failed' | 'cancelled';
  durationMs: number;
  succeededSteps: number;
  failedSteps: number;
}

export interface WorkflowExecutionReport {
  status: 'complete' | 'partial' | 'failed' | 'cancelled';
  durationMs: number;
  totalSteps: number;
  succeededSteps: number;
  failedSteps: number;
  phases: WorkflowPhaseTelemetry[];
  steps: WorkflowStepResult[];
  finalOutput: string;
}

export interface WorkflowEngineOptions {
  registry?: SubagentDefinitionRegistry;
  executor: WorkflowStepExecutor;
  workspaceLifecycle?: WorkflowWorkspaceLifecycle;
  maxNodes?: number;
  maxNestingDepth?: number;
  defaultConcurrency?: number;
  /** Best-effort live step progress; listener errors never break orchestration. */
  onStepEvent?: (event: WorkflowStepEvent) => void;
}

const DEFAULT_MAX_NODES = 32;
const DEFAULT_MAX_NESTING_DEPTH = 4;
const DEFAULT_CONCURRENCY = 4;
const MAX_CONCURRENCY = 8;
const MAX_STEP_RETRIES = 2;

export function validateWorkflowGraph(
  root: WorkflowNode,
  registry: SubagentDefinitionRegistry,
  limits: { maxNodes?: number; maxNestingDepth?: number } = {}
): { totalNodes: number; totalSteps: number } {
  const maxNodes = limits.maxNodes ?? DEFAULT_MAX_NODES;
  const maxDepth = limits.maxNestingDepth ?? DEFAULT_MAX_NESTING_DEPTH;
  const seenIds = new Set<string>();
  let totalNodes = 0;
  let totalSteps = 0;

  const visit = (node: WorkflowNode, depth: number): void => {
    if (depth > maxDepth) {
      throw new Error(`Workflow nesting depth exceeds maximum (${maxDepth}) at node "${node.id}".`);
    }
    totalNodes += 1;
    if (totalNodes > maxNodes) {
      throw new Error(`Workflow node count exceeds maximum (${maxNodes}).`);
    }
    const id = node.id.trim();
    if (!id) throw new Error('Every workflow node must have a non-empty id.');
    if (seenIds.has(id)) {
      throw new Error(`Duplicate workflow node id "${id}".`);
    }
    seenIds.add(id);

    if (node.kind === 'step') {
      totalSteps += 1;
      if (!registry.has(node.subagentType)) {
        throw new Error(
          `Workflow step "${id}" references unknown subagentType "${node.subagentType}".`
        );
      }
      if (!node.prompt.trim()) {
        throw new Error(`Workflow step "${id}" must have a non-empty prompt.`);
      }
      return;
    }

    if (node.kind === 'phase') {
      if (!node.name.trim()) throw new Error(`Workflow phase "${id}" must have a non-empty name.`);
      visit(node.node, depth + 1);
      return;
    }

    if (node.nodes.length === 0) {
      throw new Error(`Workflow ${node.kind} node "${id}" must contain at least one child node.`);
    }
    for (const child of node.nodes) {
      visit(child, depth + 1);
    }
  };

  visit(root, 0);
  return { totalNodes, totalSteps };
}

class ConcurrencySemaphore {
  private active = 0;
  private readonly waiters: Array<() => void> = [];

  constructor(private readonly limit: number) {}

  async acquire(): Promise<void> {
    if (this.active < this.limit) {
      this.active += 1;
      return;
    }
    await new Promise<void>((resolve) => {
      this.waiters.push(resolve);
    });
    this.active += 1;
  }

  release(): void {
    this.active = Math.max(0, this.active - 1);
    const next = this.waiters.shift();
    if (next) next();
  }
}

function interpolatePrompt(template: string, previousOutput: string | undefined): string {
  if (previousOutput === undefined) return template;
  if (template.includes('{{previousOutput}}')) {
    return template.replace(/\{\{previousOutput\}\}/g, previousOutput);
  }
  return template;
}

interface NodeOutcome {
  output: string;
  succeeded: number;
  failed: number;
  cancelled: boolean;
}

export class WorkflowEngine {
  private readonly registry: SubagentDefinitionRegistry;
  private readonly executor: WorkflowStepExecutor;
  private readonly workspaceLifecycle?: WorkflowWorkspaceLifecycle;
  private readonly maxNodes: number;
  private readonly maxNestingDepth: number;
  private readonly defaultConcurrency: number;
  private readonly onStepEvent?: (event: WorkflowStepEvent) => void;

  constructor(options: WorkflowEngineOptions) {
    this.registry = options.registry ?? new SubagentDefinitionRegistry();
    this.executor = options.executor;
    this.workspaceLifecycle = options.workspaceLifecycle;
    this.maxNodes = options.maxNodes ?? DEFAULT_MAX_NODES;
    this.maxNestingDepth = options.maxNestingDepth ?? DEFAULT_MAX_NESTING_DEPTH;
    this.defaultConcurrency = Math.min(
      MAX_CONCURRENCY,
      Math.max(1, options.defaultConcurrency ?? DEFAULT_CONCURRENCY)
    );
    this.onStepEvent = options.onStepEvent;
  }

  private emitStepEvent(event: WorkflowStepEvent): void {
    try {
      this.onStepEvent?.(event);
    } catch {
      /* progress listeners are best-effort and must not fail the workflow */
    }
  }

  async run(
    root: WorkflowNode,
    options: { signal?: AbortSignal; initialInput?: string } = {}
  ): Promise<WorkflowExecutionReport> {
    validateWorkflowGraph(root, this.registry, {
      maxNodes: this.maxNodes,
      maxNestingDepth: this.maxNestingDepth,
    });

    const startedAt = Date.now();
    const steps: WorkflowStepResult[] = [];
    const phases: WorkflowPhaseTelemetry[] = [];

    const workflowId = root.id;
    const outcome = await this.executeNode(
      root,
      options.initialInput,
      options.signal,
      steps,
      phases,
      workflowId
    );

    const status: WorkflowExecutionReport['status'] = outcome.cancelled
      ? 'cancelled'
      : outcome.failed === 0
        ? 'complete'
        : outcome.succeeded > 0
          ? 'partial'
          : 'failed';

    return {
      status,
      durationMs: Date.now() - startedAt,
      totalSteps: steps.length,
      succeededSteps: outcome.succeeded,
      failedSteps: outcome.failed,
      phases,
      steps,
      finalOutput: outcome.output,
    };
  }

  private async executeNode(
    node: WorkflowNode,
    previousOutput: string | undefined,
    signal: AbortSignal | undefined,
    steps: WorkflowStepResult[],
    phases: WorkflowPhaseTelemetry[],
    workflowId: string,
    phase?: string
  ): Promise<NodeOutcome> {
    if (signal?.aborted) {
      return { output: '', succeeded: 0, failed: 0, cancelled: true };
    }

    if (node.kind === 'step') {
      return this.executeStep(node, previousOutput, signal, steps, workflowId, phase);
    }

    if (node.kind === 'phase') {
      const phaseStart = Date.now();
      const res = await this.executeNode(
        node.node,
        previousOutput,
        signal,
        steps,
        phases,
        workflowId,
        node.name
      );
      const phaseStatus: WorkflowPhaseTelemetry['status'] = res.cancelled
        ? 'cancelled'
        : res.failed === 0
          ? 'complete'
          : res.succeeded > 0
            ? 'partial'
            : 'failed';
      phases.push({
        phaseId: node.id,
        phaseName: node.name,
        status: phaseStatus,
        durationMs: Date.now() - phaseStart,
        succeededSteps: res.succeeded,
        failedSteps: res.failed,
      });
      return res;
    }

    if (node.kind === 'pipeline') {
      let currentOutput = previousOutput;
      let succeeded = 0;
      let failed = 0;
      let cancelled = false;
      for (const child of node.nodes) {
        if (signal?.aborted) {
          cancelled = true;
          break;
        }
        const res = await this.executeNode(
          child,
          currentOutput,
          signal,
          steps,
          phases,
          workflowId,
          phase
        );
        succeeded += res.succeeded;
        failed += res.failed;
        if (res.cancelled) {
          cancelled = true;
          break;
        }
        currentOutput = res.output;
        if (res.failed > 0 && !node.continueOnError) {
          break;
        }
      }
      return {
        output: currentOutput ?? '',
        succeeded,
        failed,
        cancelled,
      };
    }

    // Parallel fan-out with bounded concurrency
    const concurrency = Math.min(
      MAX_CONCURRENCY,
      Math.max(1, node.maxConcurrency ?? this.defaultConcurrency)
    );
    const semaphore = new ConcurrencySemaphore(concurrency);
    const localAbort = new AbortController();
    const onParentAbort = () => localAbort.abort(signal?.reason);
    if (signal?.aborted) localAbort.abort(signal.reason);
    else signal?.addEventListener('abort', onParentAbort, { once: true });

    try {
      const childResults = await Promise.all(
        node.nodes.map(async (child) => {
          await semaphore.acquire();
          try {
            if (localAbort.signal.aborted) {
              return { output: '', succeeded: 0, failed: 0, cancelled: true };
            }
            const res = await this.executeNode(
              child,
              previousOutput,
              localAbort.signal,
              steps,
              phases,
              workflowId,
              phase
            );
            if (res.failed > 0 && node.failFast) {
              localAbort.abort(new Error(`failFast triggered by node "${child.id}"`));
            }
            return res;
          } finally {
            semaphore.release();
          }
        })
      );

      let succeeded = 0;
      let failed = 0;
      let cancelled = Boolean(signal?.aborted);
      const outputs: string[] = [];
      for (const res of childResults) {
        succeeded += res.succeeded;
        failed += res.failed;
        if (res.cancelled && !node.failFast) cancelled = true;
        if (res.output) outputs.push(res.output);
      }

      return {
        output: outputs.join('\n\n'),
        succeeded,
        failed,
        cancelled,
      };
    } finally {
      signal?.removeEventListener('abort', onParentAbort);
    }
  }

  private async executeStep(
    step: WorkflowStepNode,
    previousOutput: string | undefined,
    signal: AbortSignal | undefined,
    steps: WorkflowStepResult[],
    workflowId: string,
    phase?: string
  ): Promise<NodeOutcome> {
    const definition = this.registry.get(step.subagentType);
    if (!definition) {
      throw new Error(`Unknown subagentType "${step.subagentType}"`);
    }

    const workspaceMode = step.workspaceMode ?? definition.defaultWorkspaceMode;
    const maxRetries = Math.min(MAX_STEP_RETRIES, Math.max(0, step.retries ?? 0));
    const startedAt = Date.now();
    let workspacePath: string | undefined;

    this.emitStepEvent({ workflowId, stepId: step.id, phase, status: 'started', durationMs: 0 });

    try {
      if (this.workspaceLifecycle && workspaceMode === 'worktree') {
        workspacePath = await this.workspaceLifecycle.acquire(step.id, workspaceMode);
      }

      let attempts = 0;
      let lastError: string | undefined;
      let lastOutput = '';

      while (attempts <= maxRetries) {
        if (signal?.aborted) {
          steps.push({
            stepId: step.id,
            subagentType: step.subagentType,
            status: 'cancelled',
            output: '',
            attempts,
            durationMs: Date.now() - startedAt,
            workspaceMode,
          });
          this.emitStepEvent({
            workflowId,
            stepId: step.id,
            phase,
            status: 'failed',
            durationMs: Date.now() - startedAt,
            error: 'Workflow step cancelled.',
          });
          return { output: '', succeeded: 0, failed: 0, cancelled: true };
        }

        attempts += 1;
        try {
          const prompt = interpolatePrompt(step.prompt, previousOutput);
          const result = await this.executor({
            stepId: step.id,
            definition,
            role: step.role ?? definition.name,
            prompt,
            previousOutput,
            workspaceMode,
            workspacePath,
            attempt: attempts,
            signal,
          });

          if (!result.error) {
            steps.push({
              stepId: step.id,
              subagentType: step.subagentType,
              status: 'complete',
              output: result.output,
              attempts,
              durationMs: Date.now() - startedAt,
              workspaceMode,
            });
            this.emitStepEvent({
              workflowId,
              stepId: step.id,
              phase,
              status: 'completed',
              durationMs: Date.now() - startedAt,
              ...(result.output ? { summary: result.output.slice(0, 500) } : {}),
            });
            return { output: result.output, succeeded: 1, failed: 0, cancelled: false };
          }

          lastError = result.error;
          lastOutput = result.output;
        } catch (error) {
          lastError = error instanceof Error ? error.message : String(error);
        }
      }

      steps.push({
        stepId: step.id,
        subagentType: step.subagentType,
        status: 'error',
        output: lastOutput,
        error: lastError ?? 'Workflow step failed.',
        attempts,
        durationMs: Date.now() - startedAt,
        workspaceMode,
      });
      this.emitStepEvent({
        workflowId,
        stepId: step.id,
        phase,
        status: 'failed',
        durationMs: Date.now() - startedAt,
        error: lastError ?? 'Workflow step failed.',
      });
      return { output: lastOutput, succeeded: 0, failed: 1, cancelled: false };
    } finally {
      if (this.workspaceLifecycle && workspacePath) {
        await this.workspaceLifecycle.release(step.id, workspacePath).catch(() => undefined);
      }
    }
  }
}

import type {
  DelegationCapabilitySnapshot,
  DelegationHost,
  DelegationRequest,
  DelegationResult,
  DelegationRunOptions,
  DelegationStatus,
  DelegationUsage,
  DelegationPermissionSurface,
} from '../ports/delegation';
import type { AgentTool, AgentToolContext } from '../contracts/tools';
import { posix, win32 } from 'node:path';

export interface DelegationBatchChildRequest {
  id: string;
  agentId: string;
  description: string;
  prompt: string;
}

export interface DelegationBatchRequest {
  ownerId: string;
  parentId: string;
  parentCapabilities: DelegationCapabilitySnapshot;
  capabilities: DelegationCapabilitySnapshot;
  requests: readonly DelegationBatchChildRequest[];
  /** Explicit batch-local bound. Both this and batch size are capped at five. */
  maxConcurrency: number;
  timeoutMs?: number;
}

export interface DelegationBatchChildResult {
  requestId: string;
  sessionId: string;
  status: DelegationStatus;
  text: string;
  error?: string;
  usage?: DelegationUsage;
  /** Coordinator-owned wall-clock window; terminal metadata, not child event streaming. */
  startedAtMs?: number;
  endedAtMs?: number;
}

export interface DelegationBatchResult {
  status: 'completed' | 'partial' | 'failed' | 'cancelled';
  results: DelegationBatchChildResult[];
}

export interface BoundedDelegationCoordinatorOptions {
  createId?: () => string;
  now?: () => number;
}

export interface DelegationBatchRunOptions {
  signal?: AbortSignal;
}

export interface DelegationCapabilityToolBoundary {
  listTools(): Promise<readonly string[]>;
  executeTool(toolName: string, input: Record<string, unknown>): Promise<unknown>;
}

export interface BoundedDelegationToolInput {
  requests: Array<{
    id: string;
    description: string;
    prompt: string;
    agentId?: string;
  }>;
  /** Explicit child allowlist; absence is rejected rather than inheriting everything. */
  allowedTools: string[];
  maxConcurrency: number;
  timeoutMs?: number;
}

export interface BoundedDelegationToolOptions {
  host: DelegationHost;
  parentCapabilities: DelegationCapabilitySnapshot;
  defaultAgentId: string;
  coordinator?: BoundedDelegationCoordinator;
}

const ALL_DELEGATION_SURFACES: readonly DelegationPermissionSurface[] = [
  'shell',
  'file',
  'network',
  'browser',
  'desktop',
  'mcp',
  'subagent',
];

function delegationSurfaceForTool(toolName: string): DelegationPermissionSurface {
  if (/shell|command|bash|terminal/i.test(toolName)) return 'shell';
  if (/file|path|directory|search_codebase/i.test(toolName)) return 'file';
  if (/browser/i.test(toolName)) return 'browser';
  if (/computer|desktop|cua/i.test(toolName)) return 'desktop';
  if (/network|http|fetch|web|github/i.test(toolName)) return 'network';
  if (/delegate|subagent/i.test(toolName)) return 'subagent';
  return 'mcp';
}

function delegationSurfacesForTools(toolNames: readonly string[]): DelegationPermissionSurface[] {
  if (toolNames.some((toolName) => toolName === '*' || toolName === 'tools.*')) {
    return [...ALL_DELEGATION_SURFACES];
  }
  return [...new Set(toolNames.map(delegationSurfaceForTool))];
}

let fallbackId = 0;

function defaultCreateId(): string {
  fallbackId += 1;
  return `delegation-child-${Date.now()}-${fallbackId}`;
}

function freezeSnapshot(snapshot: DelegationCapabilitySnapshot): DelegationCapabilitySnapshot {
  return Object.freeze({
    workspaceRoot: snapshot.workspaceRoot,
    readablePaths: Object.freeze([...snapshot.readablePaths]),
    writablePaths: Object.freeze([...snapshot.writablePaths]),
    blockedPaths: Object.freeze([...snapshot.blockedPaths]),
    allowedTools: Object.freeze([...snapshot.allowedTools]),
    ...(snapshot.permissionBoundary
      ? {
          permissionBoundary: Object.freeze({
            ...snapshot.permissionBoundary,
            allowedSurfaces: Object.freeze([...snapshot.permissionBoundary.allowedSurfaces]),
          }),
        }
      : {}),
  });
}

function toolIsAllowed(parentTools: readonly string[], requested: string): boolean {
  return parentTools.some(
    (allowed) =>
      allowed === requested ||
      ((allowed.endsWith('.*') || allowed.endsWith('_*')) &&
        requested.startsWith(allowed.slice(0, -1)))
  );
}

type PathApi = typeof posix;

function pathApiFor(paths: readonly string[]): PathApi {
  return paths.some((path) => /^[a-z]:[\\/]/i.test(path) || path.includes('\\')) ? win32 : posix;
}

function normalizeAbsolutePath(path: string, api: PathApi): string {
  if (!api.isAbsolute(path))
    throw new Error(`Delegation capability path must be absolute: ${path}`);
  return api.normalize(path);
}

function isContainedPath(parentPath: string, childPath: string, api: PathApi): boolean {
  const relative = api.relative(parentPath, childPath);
  return (
    relative === '' ||
    (!relative.startsWith(`..${api.sep}`) && relative !== '..' && !api.isAbsolute(relative))
  );
}

function normalizeContainedPaths(
  label: string,
  childValues: readonly string[],
  parentValues: readonly string[],
  api: PathApi
): string[] {
  const parents = parentValues.map((path) => normalizeAbsolutePath(path, api));
  return childValues.map((path) => {
    const normalized = normalizeAbsolutePath(path, api);
    if (!parents.some((parent) => isContainedPath(parent, normalized, api))) {
      throw new Error(`Delegation ${label} is not inherited from the parent: ${path}`);
    }
    return normalized;
  });
}

/** Validate and freeze the least-privilege view before any child can start. */
export function createDelegationCapabilitySnapshot(
  parent: DelegationCapabilitySnapshot,
  requested: DelegationCapabilitySnapshot
): DelegationCapabilitySnapshot {
  const api = pathApiFor([
    parent.workspaceRoot,
    requested.workspaceRoot,
    ...parent.readablePaths,
    ...parent.writablePaths,
    ...parent.blockedPaths,
    ...requested.readablePaths,
    ...requested.writablePaths,
    ...requested.blockedPaths,
  ]);
  const parentRoot = normalizeAbsolutePath(parent.workspaceRoot, api);
  const workspaceRoot = normalizeAbsolutePath(requested.workspaceRoot, api);
  if (!isContainedPath(parentRoot, workspaceRoot, api)) {
    throw new Error('Delegation workspace root must remain inside the parent workspace root.');
  }
  const readablePaths = normalizeContainedPaths(
    'readable path',
    requested.readablePaths,
    parent.readablePaths,
    api
  );
  const writablePaths = normalizeContainedPaths(
    'writable path',
    requested.writablePaths,
    parent.writablePaths,
    api
  );
  const blockedPaths = requested.blockedPaths.map((path) => normalizeAbsolutePath(path, api));
  const missingBlock = parent.blockedPaths
    .map((path) => normalizeAbsolutePath(path, api))
    .find(
      (parentBlock) =>
        !blockedPaths.some((childBlock) => isContainedPath(childBlock, parentBlock, api))
    );
  if (missingBlock)
    throw new Error(`Delegation cannot remove a parent blocked path: ${missingBlock}`);
  const disallowedTool = requested.allowedTools.find(
    (tool) => !toolIsAllowed(parent.allowedTools, tool)
  );
  if (disallowedTool) {
    throw new Error(`Delegation tool is not inherited from the parent: ${disallowedTool}`);
  }
  const parentBoundary = parent.permissionBoundary;
  const childBoundary = requested.permissionBoundary;
  if (parentBoundary || childBoundary) {
    if (!parentBoundary || !childBoundary) {
      throw new Error('Delegation permission boundary must be inherited from the parent.');
    }
    if (
      !parentBoundary.active ||
      !childBoundary.active ||
      childBoundary.rootSessionId !== parentBoundary.rootSessionId ||
      childBoundary.rootRunId !== parentBoundary.rootRunId
    ) {
      throw new Error('Delegation permission boundary must remain on the exact active root run.');
    }
    const widerSurface = childBoundary.allowedSurfaces.find(
      (surface) => !parentBoundary.allowedSurfaces.includes(surface)
    );
    if (widerSurface) {
      throw new Error(`Delegation surface is not inherited from the parent: ${widerSurface}`);
    }
  }
  return freezeSnapshot({
    ...requested,
    workspaceRoot,
    readablePaths,
    writablePaths,
    blockedPaths,
  });
}

function cancelledResult(requestId: string, sessionId: string): DelegationBatchChildResult {
  return {
    requestId,
    sessionId,
    status: 'cancelled',
    text: '',
    error: 'Parent delegation batch was cancelled.',
  };
}

function batchStatus(
  results: readonly DelegationBatchChildResult[]
): DelegationBatchResult['status'] {
  if (results.every((result) => result.status === 'cancelled')) return 'cancelled';
  if (results.every((result) => result.status === 'completed')) return 'completed';
  if (results.some((result) => result.status === 'completed')) return 'partial';
  return 'failed';
}

/** Owned bounded fan-out/fan-in coordinator. It never exposes child event streams. */
export class BoundedDelegationCoordinator {
  private readonly createId: () => string;
  private readonly now: () => number;

  constructor(
    private readonly host: DelegationHost,
    options: BoundedDelegationCoordinatorOptions = {}
  ) {
    this.createId = options.createId ?? defaultCreateId;
    this.now = options.now ?? Date.now;
  }

  async runBatch(
    batch: DelegationBatchRequest,
    options: DelegationBatchRunOptions = {}
  ): Promise<DelegationBatchResult> {
    if (batch.requests.length < 1 || batch.requests.length > 5) {
      throw new Error('Delegation batch must contain between 1 and 5 requests.');
    }
    if (
      !Number.isInteger(batch.maxConcurrency) ||
      batch.maxConcurrency < 1 ||
      batch.maxConcurrency > 5
    ) {
      throw new Error('Delegation maxConcurrency must be an integer between 1 and 5.');
    }
    if (new Set(batch.requests.map((request) => request.id)).size !== batch.requests.length) {
      throw new Error('Delegation request ids must be unique within a batch.');
    }

    const capabilities = createDelegationCapabilitySnapshot(
      batch.parentCapabilities,
      batch.capabilities
    );
    const identities = batch.requests.map(() => this.createId());
    const results = new Array<DelegationBatchChildResult>(batch.requests.length);
    const controllers = new Map<number, AbortController>();
    let nextIndex = 0;
    let active = 0;
    let settled = false;
    let parentCancelled = options.signal?.aborted ?? false;

    return new Promise<DelegationBatchResult>((resolve) => {
      const finish = (): void => {
        if (settled) return;
        settled = true;
        options.signal?.removeEventListener('abort', abortAll);
        resolve({ status: batchStatus(results), results });
      };

      const fillCancelled = (): void => {
        for (let index = 0; index < batch.requests.length; index += 1) {
          results[index] ??= cancelledResult(batch.requests[index].id, identities[index]);
        }
      };

      const abortAll = (): void => {
        if (parentCancelled && settled) return;
        parentCancelled = true;
        for (const controller of controllers.values()) controller.abort();
        fillCancelled();
        // Cancellation is parent-owned and returns promptly even if a host ignores abort.
        finish();
      };

      const schedule = (): void => {
        if (parentCancelled || settled) return;
        while (
          active < Math.min(batch.maxConcurrency, batch.requests.length) &&
          nextIndex < batch.requests.length
        ) {
          const index = nextIndex++;
          const child = batch.requests[index];
          const sessionId = identities[index];
          const controller = new AbortController();
          controllers.set(index, controller);
          active += 1;
          const request: DelegationRequest = {
            agentId: child.agentId,
            description: child.description,
            prompt: child.prompt,
            cwd: capabilities.workspaceRoot,
            sessionId,
            contextId: sessionId,
            ownerId: batch.ownerId,
            parentId: batch.parentId,
            capabilities,
          };
          const runOptions: DelegationRunOptions = {
            signal: controller.signal,
            timeoutMs: batch.timeoutMs,
          };
          const startedAtMs = this.now();
          void this.host.run(request, runOptions).then(
            (result) => complete(index, result, startedAtMs),
            (error) =>
              complete(
                index,
                {
                  status: 'failed',
                  text: '',
                  error: error instanceof Error ? error.message : String(error),
                },
                startedAtMs
              )
          );
        }
      };

      const complete = (index: number, result: DelegationResult, startedAtMs: number): void => {
        if (parentCancelled || settled) return;
        controllers.delete(index);
        active -= 1;
        results[index] = {
          requestId: batch.requests[index].id,
          sessionId: identities[index],
          status: result.status,
          text: result.text,
          ...(result.error ? { error: result.error } : {}),
          ...(result.usage ? { usage: result.usage } : {}),
          startedAtMs,
          endedAtMs: this.now(),
        };
        if (nextIndex >= batch.requests.length && active === 0) finish();
        else schedule();
      };

      if (options.signal) options.signal.addEventListener('abort', abortAll, { once: true });
      if (parentCancelled) abortAll();
      else schedule();
    });
  }
}

/**
 * Shared least-privilege boundary for hosts that expose child tools. Filtering
 * listTools protects discovery; the second check protects direct execution.
 */
export class CapabilityScopedDelegationHost implements DelegationHost {
  constructor(
    private readonly host: DelegationHost,
    private readonly tools: DelegationCapabilityToolBoundary
  ) {}

  listAgents() {
    return this.host.listAgents();
  }

  run(request: DelegationRequest, options?: DelegationRunOptions) {
    return this.host.run(request, options);
  }

  async listTools(capabilities: DelegationCapabilitySnapshot): Promise<string[]> {
    const tools = await this.tools.listTools();
    return tools.filter((tool) => toolIsAllowed(capabilities.allowedTools, tool));
  }

  executeTool(
    toolName: string,
    input: Record<string, unknown>,
    capabilities: DelegationCapabilitySnapshot
  ): Promise<unknown> {
    if (!toolIsAllowed(capabilities.allowedTools, toolName)) {
      return Promise.reject(new Error(`Delegation tool is not allowed: ${toolName}`));
    }
    return this.tools.executeTool(toolName, input);
  }
}

function isWriteTool(toolName: string): boolean {
  return /write|edit|patch|create|delete|remove|rename|move|mkdir|touch/i.test(toolName);
}

function canDelegateAgain(toolName: string): boolean {
  if (toolName === 'delegate_batch') return true;
  if (!toolName.endsWith('*')) return false;
  const prefix = toolName.slice(0, -1).replace(/[._-]+$/, '');
  return prefix === '' || 'delegate'.startsWith(prefix) || prefix.startsWith('delegate');
}

function terminalResult(result: DelegationBatchChildResult) {
  return {
    requestId: result.requestId,
    status: result.status,
    text: result.text,
    ...(result.error ? { error: result.error } : {}),
    ...(result.usage ? { usage: result.usage } : {}),
    ...(result.startedAtMs !== undefined && result.endedAtMs !== undefined
      ? { executionWindow: { startedAtMs: result.startedAtMs, endedAtMs: result.endedAtMs } }
      : {}),
  };
}

/** Model-facing action composed by Tool Registry; execution remains core-owned. */
export function createBoundedDelegationTool(options: BoundedDelegationToolOptions): AgentTool {
  const coordinator = options.coordinator ?? new BoundedDelegationCoordinator(options.host);
  return {
    name: 'delegate_batch',
    description:
      'Run 1-5 focused child tasks with bounded parallelism and return only their terminal results. Child tools must be explicitly allowlisted.',
    inputSchema: {
      type: 'object',
      properties: {
        requests: {
          type: 'array',
          minItems: 1,
          maxItems: 5,
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              description: { type: 'string' },
              prompt: { type: 'string' },
              agentId: { type: 'string' },
            },
            required: ['id', 'description', 'prompt'],
          },
        },
        allowedTools: { type: 'array', items: { type: 'string' } },
        maxConcurrency: { type: 'integer', minimum: 1, maximum: 5 },
        timeoutMs: { type: 'integer', minimum: 1 },
      },
      required: ['requests', 'allowedTools', 'maxConcurrency'],
    },
    async execute(rawInput: unknown, context: AgentToolContext): Promise<string> {
      const input = rawInput as BoundedDelegationToolInput;
      if (!Array.isArray(input.allowedTools)) {
        throw new Error('delegate_batch requires an explicit allowedTools array.');
      }
      if (input.allowedTools.some(canDelegateAgain)) {
        throw new Error('Child delegation cannot inherit delegate_batch.');
      }
      const rootSessionId = context.sessionId ?? context.conversationId ?? context.agentId;
      const rootRunId = context.runId ?? rootSessionId;
      const parentPermissionBoundary = options.parentCapabilities.permissionBoundary ?? {
        rootSessionId,
        rootRunId,
        active: !context.signal?.aborted,
        allowedSurfaces: delegationSurfacesForTools(options.parentCapabilities.allowedTools),
      };
      const parentCapabilities: DelegationCapabilitySnapshot = {
        ...options.parentCapabilities,
        permissionBoundary: parentPermissionBoundary,
      };
      const capabilities: DelegationCapabilitySnapshot = {
        workspaceRoot: options.parentCapabilities.workspaceRoot,
        readablePaths: options.parentCapabilities.readablePaths,
        writablePaths: input.allowedTools.some(isWriteTool)
          ? options.parentCapabilities.writablePaths
          : [],
        blockedPaths: options.parentCapabilities.blockedPaths,
        allowedTools: input.allowedTools,
        permissionBoundary: {
          ...parentPermissionBoundary,
          allowedSurfaces: delegationSurfacesForTools(input.allowedTools),
        },
      };
      const batch = await coordinator.runBatch(
        {
          ownerId: context.agentId,
          parentId: context.sessionId ?? context.conversationId ?? 'unknown-parent',
          parentCapabilities,
          capabilities,
          maxConcurrency: input.maxConcurrency,
          timeoutMs: input.timeoutMs,
          requests: input.requests.map((request) => ({
            id: request.id,
            agentId: request.agentId ?? options.defaultAgentId,
            description: request.description,
            prompt: request.prompt,
          })),
        },
        { signal: context.signal }
      );
      return JSON.stringify({
        status: batch.status,
        results: batch.results.map(terminalResult),
      });
    },
  };
}

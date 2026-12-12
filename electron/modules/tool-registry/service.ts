/**
 * Tool Registry Service — central façade for tool discovery, approval, and
 * execution.
 *
 * Heavy concerns have been extracted into independent modules:
 *  - risk-classification.ts   — risk rules & permission policy
 *  - approval-manager.ts      — approval state machine & IPC mediation
 *  - capability-registry.ts   — plugin capability descriptors & handles
 *  - plugin-execution.ts      — plugin tool script/command execution
 *  - tool-builder.ts          — composite tool list assembly
 *
 * This façade preserves the full public API so no consumer needs to change.
 */

import { app, systemPreferences, type BrowserWindow } from 'electron';
import { registerRunModeReader } from '../session-store/desktop-preferences';
import { mkdir, readFile, writeFile } from 'fs/promises';
import { dirname, isAbsolute, relative, resolve } from 'path';
import type { AgentTool, AgentToolContext } from '@oria/agent-core';
import { redactSecrets, redactSecretsDeep } from '@oria/agent-core';
import type {
  PendingToolCall,
  PluginCapabilityRegistration,
  ToolCapability,
  ToolPermissionPolicy,
  ToolRisk,
  ToolRiskCategory,
  CapabilityHandle,
  PluginCapabilityDescriptor,
  CapabilitiesRegistry,
  PluginExecutionAuditRecord,
} from './types';
import { ApprovalManager } from './approval-manager';
import { approvalPayloadFor } from './approval-payload';
import type {
  ApprovalDecision,
  ApprovalManagerOptions,
  ApprovalManagerResolution,
  ApprovalOwnerContext,
  PermissionEnginePort,
} from './approval-manager';
import {
  isActiveGrant,
  NEW_CC_PERMISSION_POLICY_VERSION,
  NewCcPermissionEngine,
  type PermissionGrant,
  type PermissionGrantStore,
  type PermissionRunMode,
  type PolicyAcknowledgement,
  type PolicyProfile,
  type PolicyProfileInput,
  type PromptResolutionAction,
  type AuthorizedExecutionAuthority,
  type AuthorizedExecution,
  type AuthorizedExecutionClaims,
  type VerifiedExecutionReceipt,
  createAuthorizedExecutionAuthority,
  createSurfaceCapabilityResolver,
  mcpDeclaredEffect,
  type TrustedPermissionSurfaceFacts,
  expectedAuthorizedExecutionClaims,
  permissionRequestFingerprint,
  withAuthorizedExecution,
} from '../execution-policy';
import { CapabilityRegistry, PluginCapabilityStore } from './capability-registry';
import { classifyRisk } from './risk-classification';
import { executePluginTool } from './plugin-execution';
import {
  createTools as buildTools,
  mcpToolName,
  type DesktopToolProviders,
  type ToolBuildContext,
  type ToolBuilderPorts,
  unavailableToolBuilderPorts,
} from './tool-builder';
import { formatToolOutput } from './tool-ergonomics';
import type { WorkspaceContract } from '../../shared/contracts';
import { commandExecutorService, CommandExecutorService } from '../command-executor';
import { sandboxService } from '../sandbox/service';
import type { CommandExecutionCallbacks } from '../command-executor';
import { createProposalLedgerService, getProductionLearningRootPath } from '../proposal-ledger';
import { countDiffLines } from '../change-tracker/diff-parser';
import { loggerService } from '../logger';
import {
  databaseService,
  type DatabaseService,
  type PluginExecutionAuditDB,
} from '../../services/database';
import {
  createDatabasePermissionAuditStore,
  createDatabasePermissionGrantStore,
} from '../../services/database-execution-policy';
import { buildBrowserAgentTools } from '../browser/browser-tools';
import { buildComputerUseTools } from '../browser/computer-use-tools';
import { windowRegistryService } from '../window-registry';
import { recordApprovalInboxItem, resolveApprovalInboxItem } from '../inbox/service';
import { emitCapabilityStateInvalidation } from '../../shared/app-protocol-signals';
import { browserRuntimeService } from '../browser/service';
import { mcpHostService } from '../mcp/service';
import {
  getCuaDriverPermissionStatus,
  getCuaDriverRuntime,
} from '../computer-use/cua-driver-runtime';

export { ToolRegistryService };

interface ToolRegistryServiceOptions {
  permissionEngine?: PermissionEnginePort;
  permissionGrantStore?: PermissionGrantStore;
}

export function createProductionPermissionEngine(
  database: DatabaseService = databaseService,
  grantStore: PermissionGrantStore = createDatabasePermissionGrantStore(database)
): NewCcPermissionEngine {
  return new NewCcPermissionEngine({
    grantStore,
    auditStore: createDatabasePermissionAuditStore(database),
    capabilityResolver: createSurfaceCapabilityResolver(),
  });
}

type WorkspaceCompatibilityMode = 'guided' | 'strict' | 'autonomous-sandbox';
type RunModeWorkspaceCompatibilityPort = (
  mode: WorkspaceCompatibilityMode
) => Promise<{ workspaceMode: WorkspaceCompatibilityMode }>;

type RunModePermissionEngine = Omit<PermissionEnginePort, 'setProfile' | 'getProfile'> & {
  setProfile(profile: PolicyProfileInput): PolicyAcknowledgement;
  getProfile(): PolicyProfile;
};

const WORKSPACE_MODE_FOR_RUN_MODE: Record<PermissionRunMode, WorkspaceCompatibilityMode> = {
  strict: 'strict',
  standard: 'guided',
  free: 'autonomous-sandbox',
  'full-auto': 'autonomous-sandbox',
};

function isExactPolicyAcknowledgement(
  acknowledgement: PolicyAcknowledgement,
  mode: PermissionRunMode
): boolean {
  return (
    acknowledgement.runMode === mode &&
    acknowledgement.policyVersion === NEW_CC_PERMISSION_POLICY_VERSION &&
    acknowledgement.profile.runMode === mode &&
    acknowledgement.profile.version === NEW_CC_PERMISSION_POLICY_VERSION
  );
}

export class OwnerToolNameCollisionError extends Error {
  constructor(readonly conflictingOwnerGenerations: readonly number[]) {
    super('Owner-scoped tool name collision.');
    this.name = 'OwnerToolNameCollisionError';
  }
}

const log = loggerService.createModuleLogger('tool-registry');
const productionDesktopToolProviders: DesktopToolProviders = {
  buildBrowserTools: buildBrowserAgentTools,
  buildComputerUseTools,
};

function compactToolValue(value: unknown, maxLength = 800): string {
  if (value === undefined) return '<undefined>';
  if (value === null) return '<null>';
  if (typeof value === 'string') return value.slice(0, maxLength);
  const seen = new WeakSet<object>();
  try {
    return JSON.stringify(value, (_key, nested) => {
      if (typeof nested !== 'object' || nested === null) return nested;
      if (seen.has(nested)) return '[Circular]';
      seen.add(nested);
      return nested;
    }).slice(0, maxLength);
  } catch {
    if (typeof value === 'object')
      return `[Unserializable object: ${Object.keys(value).join(', ')}]`;
    return String(value).slice(0, maxLength);
  }
}

function toolInputDiagnostics(input: Record<string, unknown>) {
  const keys = Object.keys(input);
  return {
    inputKeys: keys,
    emptyInput: keys.length === 0,
    inputPreview: compactToolValue(input),
  };
}

function isPlaceholderToolName(toolName: string): boolean {
  const normalized = toolName.trim();
  return (
    normalized.startsWith('$') ||
    /^TOOL_NAME\d*$/i.test(normalized) ||
    /^\$?TOOL_NAME\d*$/i.test(normalized)
  );
}

function createDefaultToolContext(toolName: string): AgentToolContext {
  return {
    agentId: 'new-cc-tool-registry',
    runId: `manual-tool:${toolName}`,
    iteration: 0,
    signal: new AbortController().signal,
  };
}

function findPlaceholderInput(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (
      trimmed === '/some/path' ||
      trimmed === 'some/path' ||
      /\$PARAMETER_(?:NAME|VALUE)\b/.test(trimmed) ||
      /\$TOOL_NAME\b/.test(trimmed) ||
      /<tool_name>/i.test(trimmed)
    ) {
      return trimmed.slice(0, 120);
    }
    return undefined;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findPlaceholderInput(item);
      if (found) return found;
    }
    return undefined;
  }
  if (value && typeof value === 'object') {
    for (const item of Object.values(value as Record<string, unknown>)) {
      const found = findPlaceholderInput(item);
      if (found) return found;
    }
  }
  return undefined;
}

class ToolRegistryService {
  private approvalManager: ApprovalManager;
  private readonly permissionEngine: PermissionEnginePort;
  private readonly authorizationAuthority: AuthorizedExecutionAuthority;
  private readonly permissionGrantStore?: PermissionGrantStore;
  private runModeWorkspaceCompatibilityPort?: RunModeWorkspaceCompatibilityPort;
  private runModeTransition: Promise<void> = Promise.resolve();
  private capabilityRegistry = new CapabilityRegistry();
  private pluginCapabilityStore = new PluginCapabilityStore();
  private pluginPaths: Map<string, string> = new Map();
  private ownerScopedTools: Map<number, readonly AgentTool[]> = new Map();
  private toolsByName: Map<
    string,
    { execute: (input: Record<string, unknown>, context: AgentToolContext) => Promise<unknown> }
  > = new Map();
  private pluginExecutionAudit: PluginExecutionAuditRecord[] = [];
  private activeWorkspaceContract: WorkspaceContract | null = null;
  private proposalLedgerRootPath: string | undefined;

  constructor(
    private readonly desktopToolProviders: DesktopToolProviders = productionDesktopToolProviders,
    private toolBuilderPorts: ToolBuilderPorts = unavailableToolBuilderPorts,
    options: ToolRegistryServiceOptions = {}
  ) {
    this.permissionEngine = options.permissionEngine ?? new NewCcPermissionEngine();
    this.authorizationAuthority = createAuthorizedExecutionAuthority();
    this.permissionGrantStore = options.permissionGrantStore;
    this.approvalManager = new ApprovalManager({
      permissionEngine: this.permissionEngine,
      authorizationIssuer: this.authorizationAuthority.issuer,
      sendToSession: (sessionId, channel, payload) =>
        windowRegistryService.sendToSessionPerRecipient(sessionId, channel, (recipient) => [
          approvalPayloadFor(recipient, payload),
        ]),
      onApprovalPending: (call) => {
        recordApprovalInboxItem({
          sessionId: call.sessionId,
          toolCallId: call.toolCallId,
          toolName: call.toolName,
          riskReason: call.riskReason,
        });
      },
      onApprovalResolved: (call) => {
        resolveApprovalInboxItem(call.toolCallId);
      },
    });
    commandExecutorService.setAuthorizationVerifier(this.authorizationAuthority.verifier);
    sandboxService.setAuthorizationVerifier(this.authorizationAuthority.verifier);
  }

  // ── Window / session ───────────────────────────────────────────────────────

  setWindow(win: BrowserWindow | null): void {
    this.approvalManager.setWindow(win);
  }

  setActiveSessionId(sessionId: string | null): void {
    this.approvalManager.setActiveSessionId(sessionId);
  }

  getActiveSessionId(): string | null {
    return this.approvalManager.getActiveSessionId();
  }

  setActiveWorkspaceContract(contract: WorkspaceContract | null): void {
    this.activeWorkspaceContract = contract;
    commandExecutorService.setActiveWorkspaceContract(contract);
  }

  setProposalLedgerRootPath(rootPath: string | undefined): void {
    this.proposalLedgerRootPath = rootPath;
  }

  setToolBuilderPorts(ports: ToolBuilderPorts): void {
    this.toolBuilderPorts = ports;
  }

  private getLearningRootPath(): string {
    return this.proposalLedgerRootPath ?? getProductionLearningRootPath();
  }

  // ── Tool building ──────────────────────────────────────────────────────────

  async createTools(cwd = process.cwd()): Promise<AgentTool[]> {
    return buildTools(this.createToolBuildContext(this.ownerScopedTools), cwd);
  }

  private createToolBuildContext(
    ownerScopedTools: ReadonlyMap<number, readonly AgentTool[]>
  ): ToolBuildContext {
    return {
      pluginCapabilities: this.pluginCapabilityStore.getCapabilities(),
      pluginPaths: this.pluginPaths,
      workspaceContract: this.activeWorkspaceContract,
      skillRootDir: getProductionLearningRootPath(),
      commandsDir: resolve(app.getPath('home'), '.claude', 'commands'),
      proposalLedgerRootPath: this.getLearningRootPath(),
      desktopToolProviders: this.desktopToolProviders,
      toolBuilderPorts: this.toolBuilderPorts,
      ownerScopedTools,
    };
  }

  /** Build closure-bound definitions for one run without touching active global state. */
  async createToolsForContext(
    cwd = process.cwd(),
    workspaceContract?: WorkspaceContract
  ): Promise<AgentTool[]> {
    const commandExecutor = new CommandExecutorService(this.authorizationAuthority.verifier);
    commandExecutor.setActiveWorkspaceContract(workspaceContract ?? null);
    const ctx: ToolBuildContext = {
      pluginCapabilities: new Map(this.pluginCapabilityStore.getCapabilities()),
      pluginPaths: new Map(this.pluginPaths),
      workspaceContract,
      skillRootDir: getProductionLearningRootPath(),
      commandsDir: resolve(app.getPath('home'), '.claude', 'commands'),
      proposalLedgerRootPath: this.getLearningRootPath(),
      commandExecutor,
      desktopToolProviders: this.desktopToolProviders,
      toolBuilderPorts: this.toolBuilderPorts,
      ownerScopedTools: new Map(this.ownerScopedTools),
    };
    return buildTools(ctx, cwd);
  }

  // ── Plugin paths ────────────────────────────────────────────────────────────

  setPluginPath(pluginId: string, pluginPath: string): void {
    this.pluginPaths.set(pluginId, pluginPath);
  }

  removePluginPath(pluginId: string): void {
    this.pluginPaths.delete(pluginId);
  }

  /** Main-process-only connector seam. The broker owns generation revocation. */
  registerOwnerTools(ownerGeneration: number, tools: AgentTool[]): void {
    if (!Number.isSafeInteger(ownerGeneration) || ownerGeneration <= 0) {
      throw new Error('Owner tool generation is invalid.');
    }
    const previous = this.ownerScopedTools.get(ownerGeneration);
    this.ownerScopedTools.set(ownerGeneration, Object.freeze([...tools]));
    let duplicateNames: ReadonlySet<string> = new Set();
    try {
      buildTools(
        this.createToolBuildContext(this.ownerScopedTools),
        process.cwd(),
        (duplicates) => {
          duplicateNames = duplicates;
        }
      );
    } catch (error) {
      if (previous) this.ownerScopedTools.set(ownerGeneration, previous);
      else this.ownerScopedTools.delete(ownerGeneration);
      throw error;
    }
    const proposedNames = new Set(tools.map((tool) => tool.name));
    const conflictingNames = new Set([...duplicateNames].filter((name) => proposedNames.has(name)));
    if (conflictingNames.size === 0) return;

    const conflictingOwnerGenerations = [...this.ownerScopedTools.entries()]
      .filter(([, registered]) => registered.some((tool) => conflictingNames.has(tool.name)))
      .map(([generation]) => generation);
    for (const generation of conflictingOwnerGenerations) this.ownerScopedTools.delete(generation);
    throw new OwnerToolNameCollisionError(conflictingOwnerGenerations);
  }

  unregisterOwnerTools(ownerGeneration: number): void {
    this.ownerScopedTools.delete(ownerGeneration);
  }

  // ── Tool execution ──────────────────────────────────────────────────────────

  registerToolsForExecution(
    tools: Array<{
      name: string;
      execute: (input: Record<string, unknown>, context: AgentToolContext) => Promise<unknown>;
    }>
  ): void {
    for (const tool of tools) {
      this.toolsByName.set(tool.name, tool);
    }
  }

  async executeToolCall(
    toolName: string,
    input: Record<string, unknown>,
    authorization?: AuthorizedExecution | VerifiedExecutionReceipt,
    authorizationClaims?: AuthorizedExecutionClaims
  ): Promise<string> {
    return this.executeToolCallWithCallbacks(
      toolName,
      input,
      undefined,
      authorization,
      authorizationClaims
    );
  }

  consumeAuthorizedExecution(
    authorization: AuthorizedExecution,
    claims: AuthorizedExecutionClaims
  ): VerifiedExecutionReceipt | undefined {
    return this.authorizationAuthority.verifier.consume(authorization, claims);
  }

  consumeVerifiedExecution(
    receipt: VerifiedExecutionReceipt,
    claims: AuthorizedExecutionClaims,
    toolName: string,
    input: Record<string, unknown>,
    workspaceRoot?: string
  ): boolean {
    const expectedClaims = expectedAuthorizedExecutionClaims(
      claims,
      permissionRequestFingerprint(toolName, input, workspaceRoot)
    );
    return Boolean(
      expectedClaims && this.authorizationAuthority.verifier.consumeReceipt(receipt, expectedClaims)
    );
  }

  async executeToolCallWithCallbacks(
    toolName: string,
    input: Record<string, unknown>,
    callbacks?: CommandExecutionCallbacks,
    authorization?: AuthorizedExecution | VerifiedExecutionReceipt,
    authorizationClaims?: AuthorizedExecutionClaims
  ): Promise<string> {
    if (!authorizationClaims) {
      return 'Tool execution error: Authorized execution is required.';
    }
    const receipt = this.authorizationAuthority.verifier.verifyReceipt(
      authorization as VerifiedExecutionReceipt | undefined,
      authorizationClaims
    )
      ? (authorization as VerifiedExecutionReceipt)
      : this.authorizationAuthority.verifier.consume(
          authorization as AuthorizedExecution | undefined,
          authorizationClaims
        );
    if (!receipt) return 'Tool execution error: Authorized execution is required.';
    const redactedInput = redactSecretsDeep(input) as Record<string, unknown>;
    const diagnostics = toolInputDiagnostics(redactedInput);
    log.info('Tool call received', {
      toolName,
      ...diagnostics,
    });

    if (isPlaceholderToolName(toolName)) {
      log.warn('Tool call rejected: placeholder tool name', {
        toolName,
        ...diagnostics,
      });
      throw new Error(
        `Invalid placeholder tool name: ${toolName}. Use one of the registered tool names and real arguments.`
      );
    }

    const placeholderInput = findPlaceholderInput(input);
    if (placeholderInput) {
      log.warn('Tool call rejected: placeholder input', {
        toolName,
        placeholderInput,
        ...diagnostics,
      });
      return `Invalid placeholder tool input: ${placeholderInput}. Use real workspace paths, commands, URLs, and parameter values before calling the tool.`;
    }

    const tool = this.toolsByName.get(toolName) ?? this.getBuiltinGatewayTool(toolName);
    if (!tool) {
      log.warn('Tool call rejected: unknown tool', {
        toolName,
        ...diagnostics,
      });
      throw new Error(`Tool not found: ${toolName}`);
    }
    const workspaceRoot = this.activeWorkspaceContract?.projectRoot ?? process.cwd();
    const defersToTerminalEffect =
      toolName === 'shell.run' || toolName === 'run_commands' || toolName.startsWith('plugin_');
    const expectedClaims = expectedAuthorizedExecutionClaims(
      authorizationClaims,
      permissionRequestFingerprint(toolName, input, workspaceRoot)
    );
    if (
      !defersToTerminalEffect &&
      (!expectedClaims ||
        !this.authorizationAuthority.verifier.consumeReceipt(receipt, expectedClaims))
    ) {
      return 'Tool execution error: Authorized execution did not match the actual tool input.';
    }
    try {
      let result: unknown;
      if (toolName === 'shell.run') {
        result = await this.executeBuiltinShellRun(input, callbacks, receipt, authorizationClaims);
      } else {
        const context = createDefaultToolContext(toolName);
        result = await tool.execute(
          input,
          defersToTerminalEffect
            ? withAuthorizedExecution(context, receipt, authorizationClaims)
            : context
        );
      }
      const output = formatToolOutput(result);
      log.info('Tool call completed', {
        toolName,
        outputPreview: redactSecrets(compactToolValue(output)),
      });
      return output;
    } catch (err) {
      const message = (err as Error).message;
      log.warn('Tool call failed during execution', {
        toolName,
        error: message,
        ...diagnostics,
      });
      return `Tool execution error: ${message}`;
    }
  }

  private async executeBuiltinShellRun(
    input: Record<string, unknown>,
    callbacks?: CommandExecutionCallbacks,
    receipt?: VerifiedExecutionReceipt,
    authorizationClaims?: AuthorizedExecutionClaims
  ): Promise<string> {
    const command = String(input.command ?? '');
    const cwd = input.cwd ? this.resolveWorkspacePath(String(input.cwd)) : process.cwd();
    const execution = await commandExecutorService.executeCommand(
      command,
      cwd,
      typeof input.env === 'object' && input.env !== null
        ? (input.env as Record<string, string>)
        : undefined,
      callbacks,
      receipt,
      authorizationClaims,
      {
        toolName: 'shell.run',
        workspaceRoot: this.activeWorkspaceContract?.projectRoot ?? cwd,
      }
    );
    return JSON.stringify({
      status: execution.status,
      exitCode: execution.exitCode,
      stdout: execution.stdout,
      stderr: execution.stderr,
    });
  }

  private getBuiltinGatewayTool(
    toolName: string
  ): { execute: (input: Record<string, unknown>) => Promise<string> } | undefined {
    if (toolName === 'filesystem.read') {
      return {
        execute: async (input) => {
          const targetPath = this.resolveWorkspacePath(String(input.path ?? input.filePath ?? ''));
          const content = await readFile(targetPath, 'utf-8');
          const line = typeof input.line === 'number' && input.line >= 1 ? input.line : undefined;
          const limit =
            typeof input.limit === 'number' && input.limit >= 1 ? input.limit : undefined;
          if (line === undefined && limit === undefined) {
            return content;
          }
          const lines = content.split('\n');
          const startIndex = (line ?? 1) - 1;
          const endIndex = limit !== undefined ? startIndex + limit : undefined;
          return lines.slice(startIndex, endIndex).join('\n');
        },
      };
    }

    if (toolName === 'filesystem.write') {
      return {
        execute: async (input) => {
          const targetPath = this.resolveWorkspacePath(String(input.path ?? input.filePath ?? ''));
          const content = String(input.content ?? '');
          let before = '';
          let created = false;
          try {
            before = await readFile(targetPath, 'utf-8');
          } catch {
            created = true;
          }
          await mkdir(dirname(targetPath), { recursive: true });
          await writeFile(targetPath, content, 'utf-8');
          const root = this.activeWorkspaceContract?.projectRoot ?? process.cwd();
          const relativePath = relative(root, targetPath) || targetPath;
          const diff = countDiffLines(before, content);
          return JSON.stringify({
            status: 'written',
            path: relativePath,
            created,
            message: `Wrote ${relativePath}`,
            diffSummary: {
              hasChanges: before !== content,
              fileCount: before === content ? 0 : 1,
              additions: diff.additions,
              deletions: diff.deletions,
              reviewRequired: before !== content,
              reviewStatus: before === content ? undefined : 'pending',
              files:
                before === content
                  ? []
                  : [
                      {
                        path: relativePath,
                        kind: created ? 'added' : 'modified',
                        additions: diff.additions,
                        deletions: diff.deletions,
                        reviewStatus: 'pending',
                      },
                    ],
            },
          });
        },
      };
    }

    if (toolName === 'shell.run') {
      return {
        execute: async (input) => this.executeBuiltinShellRun(input),
      };
    }

    if (toolName === 'memory.propose') {
      return {
        execute: async (input) => {
          const ledger = createProposalLedgerService({ rootPath: this.getLearningRootPath() });
          const item = await ledger.recordProposal({
            sessionId: this.approvalManager.getActiveSessionId() ?? 'tool-gateway',
            kind: 'memory',
            scope:
              input.scope === 'user' || input.scope === 'kernel' || input.scope === 'project'
                ? input.scope
                : 'project',
            content: String(input.content ?? ''),
            reason: input.reason !== undefined ? String(input.reason) : 'Kernel proposed memory.',
          });
          return JSON.stringify({
            id: item.id,
            kind: item.kind,
            scope: item.scope,
            status: item.status,
          });
        },
      };
    }

    if (toolName === 'skill.propose') {
      return {
        execute: async (input) => {
          const ledger = createProposalLedgerService({ rootPath: this.getLearningRootPath() });
          const item = await ledger.recordProposal({
            sessionId: this.approvalManager.getActiveSessionId() ?? 'tool-gateway',
            kind: 'skill',
            name: input.name !== undefined ? String(input.name) : undefined,
            content: String(input.content ?? ''),
            reason: input.reason !== undefined ? String(input.reason) : 'Kernel proposed skill.',
          });
          return JSON.stringify({
            id: item.id,
            kind: item.kind,
            status: item.status,
          });
        },
      };
    }

    return undefined;
  }

  private resolveWorkspacePath(pathValue: string): string {
    const trimmed = pathValue.trim();
    if (!trimmed) {
      throw new Error('Path is required.');
    }
    const root = this.activeWorkspaceContract?.projectRoot ?? process.cwd();
    return isAbsolute(trimmed) ? resolve(trimmed) : resolve(root, trimmed);
  }

  async executePluginTool(
    pluginId: string,
    toolName: string,
    input: Record<string, unknown>,
    context?: AgentToolContext
  ): Promise<string> {
    return executePluginTool(
      {
        authorizationVerifier: this.authorizationAuthority.verifier,
        commandExecutor: commandExecutorService,
        pluginCapabilities: this.pluginCapabilityStore.getCapabilities(),
        pluginPaths: this.pluginPaths,
        recordPluginExecution: (record) => this.recordPluginExecution(record),
      },
      pluginId,
      toolName,
      input,
      context
    );
  }

  // ── Approval (delegated) ────────────────────────────────────────────────────

  requestApproval(sessionId: string, toolName: string, input: unknown): Promise<boolean> {
    return this.approvalManager.requestApproval(sessionId, toolName, input);
  }

  requestApprovalDetailed(
    sessionId: string,
    toolName: string,
    input: unknown,
    forcedRisk?: { risk: ToolRisk; category: ToolRiskCategory; reason: string },
    owner?: ApprovalOwnerContext
  ): Promise<ApprovalDecision> {
    return this.requestApprovalWithSurfaceFacts(
      sessionId,
      toolName,
      input,
      forcedRisk,
      undefined,
      owner
    );
  }

  requestApprovalDetailedCancellable(
    sessionId: string,
    toolName: string,
    input: unknown,
    signal: AbortSignal,
    forcedRisk?: { risk: ToolRisk; category: ToolRiskCategory; reason: string },
    owner?: ApprovalOwnerContext
  ): Promise<ApprovalDecision> {
    return this.requestApprovalWithSurfaceFacts(
      sessionId,
      toolName,
      input,
      forcedRisk,
      signal,
      owner
    );
  }

  requestApprovalForExecution(
    sessionId: string,
    toolName: string,
    input: Record<string, unknown>,
    owner: ApprovalOwnerContext,
    signal?: AbortSignal
  ): Promise<ApprovalDecision> {
    return this.requestApprovalWithSurfaceFacts(
      sessionId,
      toolName,
      input,
      undefined,
      signal,
      owner
    );
  }

  private async requestApprovalWithSurfaceFacts(
    sessionId: string,
    toolName: string,
    input: unknown,
    forcedRisk: { risk: ToolRisk; category: ToolRiskCategory; reason: string } | undefined,
    signal: AbortSignal | undefined,
    owner: ApprovalOwnerContext | undefined
  ): Promise<ApprovalDecision> {
    const surfaceFacts = owner?.surfaceFacts ?? (await this.resolveTrustedSurfaceFacts(toolName));
    return this.approvalManager.requestApprovalDetailed(
      sessionId,
      toolName,
      input,
      forcedRisk,
      signal,
      {
        ...(owner ?? { runId: sessionId }),
        ...(surfaceFacts ? { surfaceFacts } : {}),
      }
    );
  }

  private async resolveTrustedSurfaceFacts(
    toolName: string
  ): Promise<TrustedPermissionSurfaceFacts | undefined> {
    const mcpBinding = mcpHostService
      .getUserToolBindings()
      .find(
        ({ observation, tool }) =>
          mcpToolName(observation.displayName, tool.name, observation.role) === toolName
      );
    if (mcpBinding?.observation.role === 'trusted-cua-built-in') {
      const runtime = getCuaDriverRuntime();
      const permissions = getCuaDriverPermissionStatus(runtime);
      return {
        desktop: {
          runtimeAvailable: runtime.installed && runtime.trusted === true,
          serviceConnected: mcpBinding.observation.connectionState === 'connected',
          tccRequired: process.platform === 'darwin',
          accessibility: permissions.accessibility,
          screenRecording: permissions.screenRecording,
          ...(permissions.unknownReason ? { tccUnknownReason: permissions.unknownReason } : {}),
        },
      };
    }
    if (mcpBinding) {
      return {
        mcp: {
          serverId: `${mcpBinding.observation.key.sourceKind}:${mcpBinding.observation.key.sourceId}`,
          toolName: mcpBinding.tool.name,
          effect: mcpDeclaredEffect(mcpBinding.tool.annotations),
          connectionState: mcpBinding.observation.connectionState,
        },
      };
    }
    if (toolName.startsWith('mcp_')) {
      return {
        mcp: {
          serverId: 'unavailable-mcp-service',
          toolName,
          effect: 'write',
          connectionState: 'disconnected',
        },
      };
    }
    if (toolName.startsWith('browser_')) {
      const runtimeAvailable = await browserRuntimeService.ensureReady();
      let currentUrl: string | undefined;
      if (runtimeAvailable) {
        currentUrl = await browserRuntimeService
          .getPageInfo()
          .then((page) => page.url)
          .catch(() => undefined);
      }
      return { browser: { runtimeAvailable, ...(currentUrl ? { currentUrl } : {}) } };
    }
    if (toolName.startsWith('computer_use_')) {
      if (toolName === 'computer_use_desktop_screenshot' && process.platform === 'darwin') {
        return {
          desktop: {
            runtimeAvailable: true,
            tccRequired: true,
            screenRecording:
              systemPreferences.getMediaAccessStatus('screen') === 'granted'
                ? 'granted'
                : systemPreferences.getMediaAccessStatus('screen') === 'denied'
                  ? 'denied'
                  : 'unknown',
          },
        };
      }
      return {
        desktop: { runtimeAvailable: await browserRuntimeService.ensureReady() },
      };
    }
    return undefined;
  }

  resolveApproval(
    toolCallId: string,
    action: PromptResolutionAction
  ): Promise<ApprovalManagerResolution> {
    return this.approvalManager.resolveApproval(toolCallId, action);
  }

  clearAllPendingApprovalsForSession(sessionId: string): number {
    return this.approvalManager.clearAllForSession(sessionId);
  }

  setApprovalOwnerRunCancellationPort(port: ApprovalManagerOptions['cancelOwnerRun']): void {
    this.approvalManager.setOwnerRunCancellationPort(port);
  }

  getPendingCalls(): PendingToolCall[] {
    return this.approvalManager.getPendingCalls();
  }

  getCall(toolCallId: string): PendingToolCall | undefined {
    return this.approvalManager.getCall(toolCallId);
  }

  // ── Risk classification (delegated) ─────────────────────────────────────────

  classifyRisk(
    toolName: string,
    input: unknown
  ): { risk: ToolRisk; category: ToolRiskCategory; reason: string } {
    return classifyRisk(toolName, input);
  }

  // ── Capability registry (delegated) ─────────────────────────────────────────

  registerCapability(descriptor: PluginCapabilityDescriptor, handle: CapabilityHandle): void {
    this.capabilityRegistry.registerCapability(descriptor, handle);
  }

  unregisterCapability(capabilityId: string): void {
    this.capabilityRegistry.unregisterCapability(capabilityId);
  }

  unregisterPluginCapabilities(pluginId: string): void {
    this.capabilityRegistry.unregisterPluginCapabilities(pluginId);
  }

  getCapabilityDescriptor(name: string): PluginCapabilityDescriptor | undefined {
    return this.capabilityRegistry.getCapabilityDescriptor(name);
  }

  getCapabilityHandle<T = unknown>(name: string): CapabilityHandle<T> | undefined {
    return this.capabilityRegistry.getCapabilityHandle<T>(name);
  }

  getCapabilitiesRegistry(): CapabilitiesRegistry {
    return this.capabilityRegistry.getCapabilitiesRegistry();
  }

  // ── Permission policy (delegated) ────────────────────────────────────────────

  getPermissionPolicy(): ToolPermissionPolicy {
    return this.approvalManager.getPermissionPolicy();
  }

  setRunModeWorkspaceCompatibilityPort(port: RunModeWorkspaceCompatibilityPort): void {
    this.runModeWorkspaceCompatibilityPort = port;
  }

  setRunMode(mode: PermissionRunMode): Promise<PolicyAcknowledgement> {
    return this.enqueueRunModeTransition(async () => {
      const engine = this.runModeEngine();
      const workspacePort = this.runModeWorkspaceCompatibilityPort;
      if (!workspacePort) throw new Error('Run Mode workspace controller is unavailable.');

      const previousMode = engine.getProfile().runMode;
      const workspaceMode = WORKSPACE_MODE_FOR_RUN_MODE[mode];
      let workspaceAttempted = false;
      let engineAttempted = false;

      try {
        workspaceAttempted = true;
        const workspace = await workspacePort(workspaceMode);
        if (workspace.workspaceMode !== workspaceMode) {
          throw new Error('Workspace mode acknowledgement did not match.');
        }

        engineAttempted = true;
        const acknowledgement = engine.setProfile({ runMode: mode });
        if (!isExactPolicyAcknowledgement(acknowledgement, mode)) {
          throw new Error('Run Mode policy acknowledgement did not match.');
        }
        emitCapabilityStateInvalidation('permissions');
        return acknowledgement;
      } catch (error) {
        const rollbackFailures: string[] = [];
        if (engineAttempted) {
          try {
            const acknowledgement = engine.setProfile({ runMode: previousMode });
            if (!isExactPolicyAcknowledgement(acknowledgement, previousMode)) {
              rollbackFailures.push('engine acknowledgement mismatch');
            }
          } catch (rollbackError) {
            rollbackFailures.push(
              `engine rollback failed: ${rollbackError instanceof Error ? rollbackError.message : String(rollbackError)}`
            );
          }
        }
        if (workspaceAttempted) {
          const previousWorkspaceMode = WORKSPACE_MODE_FOR_RUN_MODE[previousMode];
          try {
            const acknowledgement = await workspacePort(previousWorkspaceMode);
            if (acknowledgement.workspaceMode !== previousWorkspaceMode) {
              rollbackFailures.push('workspace acknowledgement mismatch');
            }
          } catch (rollbackError) {
            rollbackFailures.push(
              `workspace rollback failed: ${rollbackError instanceof Error ? rollbackError.message : String(rollbackError)}`
            );
          }
        }
        if (rollbackFailures.length > 0) {
          throw new Error(
            `Run Mode controller is inconsistent after rollback: ${rollbackFailures.join('; ')}.`
          );
        }
        throw error;
      }
    });
  }

  getRunMode(): PolicyAcknowledgement {
    const profile = this.runModeEngine().getProfile();
    return {
      runMode: profile.runMode,
      policyVersion: profile.version,
      profile,
    };
  }

  async createPermissionGrant(grant: PermissionGrant): Promise<PermissionGrant> {
    if (!this.permissionGrantStore) throw new Error('Permission grant store is unavailable.');
    const created = await this.permissionGrantStore.createGrant(grant);
    if (created.id !== grant.id) {
      throw new Error('Permission grant creation acknowledgement did not match.');
    }
    return created;
  }

  async listPermissionGrants(
    options: { includeInactive?: boolean } = {}
  ): Promise<PermissionGrant[]> {
    if (!this.permissionGrantStore) throw new Error('Permission grant store is unavailable.');
    const grants = await this.permissionGrantStore.listGrants();
    return grants.filter(
      (grant) =>
        (grant.scope === 'always' || grant.scope === 'unattended') &&
        (options.includeInactive || isActiveGrant(grant))
    );
  }

  async revokePermissionGrant(id: string): Promise<PermissionGrant | null> {
    if (!this.permissionGrantStore) throw new Error('Permission grant store is unavailable.');
    const grants = await this.listPermissionGrants({ includeInactive: true });
    if (!grants.some((grant) => grant.id === id)) return null;
    const revoked = await this.permissionGrantStore.revokeGrant(id, new Date().toISOString());
    if (
      revoked?.id !== id ||
      typeof revoked.revokedAt !== 'string' ||
      !Number.isFinite(Date.parse(revoked.revokedAt))
    ) {
      throw new Error('Permission grant revocation acknowledgement did not match.');
    }
    return revoked;
  }

  private runModeEngine(): RunModePermissionEngine {
    const engine = this.permissionEngine as Partial<RunModePermissionEngine>;
    if (typeof engine.setProfile !== 'function' || typeof engine.getProfile !== 'function') {
      throw new Error('Canonical Run Mode engine is unavailable.');
    }
    return engine as RunModePermissionEngine;
  }

  private enqueueRunModeTransition<T>(work: () => Promise<T>): Promise<T> {
    const previous = this.runModeTransition;
    let release!: () => void;
    this.runModeTransition = new Promise((resolve) => {
      release = resolve;
    });
    return previous.then(work, work).finally(release);
  }

  // ── Plugin capabilities (delegated) ─────────────────────────────────────────

  setPluginCapabilities(registrations: PluginCapabilityRegistration[]): ToolCapability[] {
    return this.pluginCapabilityStore.setPluginCapabilities(registrations);
  }

  async getVisibleCapabilities(): Promise<ToolCapability[]> {
    const pluginCapabilities = this.pluginCapabilityStore.getVisibleCapabilities();
    let tools: AgentTool[] = [];
    try {
      tools = await this.createTools();
    } catch {
      // Plugin capabilities remain useful if an optional core tool provider fails to load.
    }

    const pluginToolNames = new Set(
      pluginCapabilities
        .filter((capability) => capability.kind === 'tool')
        .map((capability) => `plugin_${capability.pluginId ?? ''}_${capability.name}`)
    );
    const coreCapabilities = tools
      .filter((tool) => !pluginToolNames.has(tool.name))
      .map((tool): ToolCapability => ({
        id: `core:tool:${tool.name
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9-_]+/g, '-')}`,
        name: tool.name,
        kind: 'tool',
        source: 'core',
        enabled: true,
        permissions: [],
      }));

    return [...coreCapabilities, ...pluginCapabilities].sort((left, right) => {
      const source = left.source.localeCompare(right.source);
      return source || left.name.localeCompare(right.name);
    });
  }

  getPluginExecutionAudit(limit = 100): PluginExecutionAuditRecord[] {
    return this.pluginExecutionAudit.slice(-Math.max(1, limit)).reverse();
  }

  async getPluginExecutionAuditHistory(limit = 100): Promise<PluginExecutionAuditRecord[]> {
    const rows = await databaseService.listPluginExecutionAudit(limit).catch((error) => {
      log.warn('Failed to read persisted plugin execution audit', {
        error: error instanceof Error ? error.message : String(error),
      });
      return [];
    });
    const records = rows.map(pluginExecutionAuditFromDb);
    if (records.length > 0) return records;
    return this.getPluginExecutionAudit(limit);
  }

  async clearPluginExecutionAudit(): Promise<void> {
    this.pluginExecutionAudit = [];
    await databaseService.clearPluginExecutionAudit().catch((error) => {
      log.warn('Failed to clear persisted plugin execution audit', {
        error: error instanceof Error ? error.message : String(error),
      });
    });
  }

  private recordPluginExecution(
    record: Omit<PluginExecutionAuditRecord, 'id' | 'timestamp'>
  ): void {
    const audit: PluginExecutionAuditRecord = {
      id: `plugin-exec-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      timestamp: new Date().toISOString(),
      ...record,
    };
    this.pluginExecutionAudit.push(audit);
    if (this.pluginExecutionAudit.length > 500) {
      this.pluginExecutionAudit = this.pluginExecutionAudit.slice(-500);
    }
    void databaseService
      .recordPluginExecutionAudit(pluginExecutionAuditToDb(audit))
      .catch((error) => {
        log.warn('Failed to persist plugin execution audit', {
          pluginId: audit.pluginId,
          toolName: audit.toolName,
          status: audit.status,
          error: error instanceof Error ? error.message : String(error),
        });
      });
  }
}

function pluginExecutionAuditToDb(record: PluginExecutionAuditRecord): PluginExecutionAuditDB {
  return {
    id: record.id,
    timestamp: record.timestamp,
    plugin_id: record.pluginId,
    tool_name: record.toolName,
    status: record.status,
    session_id: record.sessionId ?? null,
    runner: record.runner ?? null,
    command: record.command ?? null,
    script_path: record.scriptPath ?? null,
    exit_code: record.exitCode ?? null,
    message: record.message ?? null,
    error: record.error ?? null,
  };
}

function pluginExecutionAuditFromDb(row: PluginExecutionAuditDB): PluginExecutionAuditRecord {
  return {
    id: row.id,
    timestamp: row.timestamp,
    pluginId: row.plugin_id,
    toolName: row.tool_name,
    status: row.status,
    sessionId: row.session_id ?? undefined,
    runner: row.runner ?? undefined,
    command: row.command ?? undefined,
    scriptPath: row.script_path ?? undefined,
    exitCode: row.exit_code ?? undefined,
    message: row.message ?? undefined,
    error: row.error ?? undefined,
  };
}

const productionPermissionGrantStore = createDatabasePermissionGrantStore(databaseService);
const productionPermissionEngine = createProductionPermissionEngine(
  databaseService,
  productionPermissionGrantStore
);

export const toolRegistryService = new ToolRegistryService(
  productionDesktopToolProviders,
  unavailableToolBuilderPorts,
  {
    permissionEngine: productionPermissionEngine,
    permissionGrantStore: productionPermissionGrantStore,
  }
);

export async function syncRunModeFromExecutionPolicy(
  policy: string
): Promise<PolicyAcknowledgement> {
  switch (policy) {
    case 'safe':
    case 'strict':
      return toolRegistryService.setRunMode('strict');
    case 'balanced':
      return toolRegistryService.setRunMode('standard');
    case 'trusted':
      return toolRegistryService.setRunMode('free');
    case 'full-auto':
      return toolRegistryService.setRunMode('full-auto');
    default:
      throw new Error('Unsupported Oria Core execution policy.');
  }
}

registerRunModeReader(() => toolRegistryService.getRunMode().runMode);

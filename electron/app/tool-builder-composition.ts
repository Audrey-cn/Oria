import {
  AgentLoop,
  ReactiveScheduler,
  SubagentDefinitionRegistry,
  WorkflowEngine,
  filterToolsForSubagentDefinition,
  isAgentToolResult,
  type DelegationHost,
  type ToolHost,
  type WorkflowNode,
  type WorkflowStepEvent,
} from '@oria/agent-core';
import { app } from 'electron';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { InMemoryEventBus } from '../core/adapters/in-memory-event-bus';
import { NewCcModelClient } from '../core/adapters/newcc-model-client';
import { SystemClock } from '../core/adapters/system-clock';
import { ToolRegistryHost } from '../core/adapters/tool-registry-host';
import { UuidIdGenerator } from '../core/adapters/uuid-id-generator';
import { getProductionBackgroundTaskManager } from '../core/composition/production-background-tasks';
import { getProductionMailboxBus } from '../core/composition/production-mailbox';
import type { AgentRunEventPayload } from '../modules/agent-bridge/types';
import { automationService } from '../modules/automations/service';
import { BrowserSubagentManager } from '../modules/browser/browser-subagent';
import { buildBrowserAgentTools } from '../modules/browser/browser-tools';
import { browserRuntimeService } from '../modules/browser/service';
import { modelSettingsService } from '../modules/model-settings/service';
import type { ModelSettings, RuntimeModelConfig } from '../modules/model-settings/types';
import { getProvider, getProviderAuth, inferProviderKind } from '../modules/provider-catalog';
import { formatToolOutput } from '../modules/tool-registry/tool-ergonomics';
import { StatefulSubAgentRegistry } from '../modules/sub-agent/stateful-subagent-registry';
import { toolRegistryService } from '../modules/tool-registry/service';
import type { ToolBuilderPorts } from '../modules/tool-registry/tool-builder';
import { windowRegistryService } from '../modules/window-registry';
import { getDefaultManagedWorktreeService } from '../modules/worktree/default';
import { buildWorkspaceContract } from '../shared/contracts';

function loadDelegationHost(): Promise<DelegationHost> {
  return Promise.all([
    import('../core/adapters/kernel-delegation-host'),
    import('../modules/agent-bridge/kernel/native-kernel-adapter'),
  ]).then(([{ KernelDelegationHost }, { NativeKernelAdapter }]) => {
    const adapter = new NativeKernelAdapter();
    return new KernelDelegationHost(new Map([[adapter.id, adapter]]));
  });
}

async function loadSubAgentCoordinator() {
  const { subAgentCoordinator } = await import('../modules/agent-bridge/sub-agent/coordinator');
  return subAgentCoordinator;
}

function activeModelId(settings: ModelSettings): string | undefined {
  return settings.modelName || settings.providers[settings.modelProvider]?.models?.[0]?.id;
}

async function resolveRuntimeModel(modelId?: string): Promise<RuntimeModelConfig | undefined> {
  const settings = await modelSettingsService.get();
  const selectedModel = modelId ?? activeModelId(settings);
  if (!settings.modelProvider || !selectedModel) return undefined;
  const config = await modelSettingsService.getRuntimeConfig(settings.modelProvider, selectedModel);
  const provider = getProvider(inferProviderKind(config.providerId));
  const auth = getProviderAuth(config.providerId);
  if (provider?.apiKeyRequired && !config.apiKey && !config.headers?.[auth.header]) {
    return undefined;
  }
  return config;
}

// Provider model descriptors have no image-input flag. Use the selected model
// when recognized and keep unknown models on the DOM-only path.
const visualModel =
  /(?:claude-(?:opus|sonnet|haiku|3)|(?:^|[/-])gpt-(?:4o|4\.1|5)|gemini-[23]|(?:^|[/-])(?:llava|qwen[\d.]*-vl|gemma-?4|pixtral)|vision)/i;

function createIsolatedLoop(
  model: RuntimeModelConfig,
  toolHost: ToolHost,
  maxToolConcurrency?: number
) {
  return new AgentLoop({
    model: new NewCcModelClient(model),
    toolHost,
    eventBus: new InMemoryEventBus(),
    clock: new SystemClock(),
    ids: new UuidIdGenerator(),
    threadStore: {
      async get() {
        return undefined;
      },
      async ensure(thread) {
        return thread;
      },
    },
    sessionStore: {
      async loadItems() {
        return [];
      },
      async appendItem() {},
      async appendEvent() {},
    },
    ...(maxToolConcurrency ? { maxToolConcurrency } : {}),
  });
}

let cachedBrowserSubagentManager: BrowserSubagentManager | undefined;
export function getProductionBrowserSubagentManager(): BrowserSubagentManager {
  if (!cachedBrowserSubagentManager) {
    const userDataDir = app.getPath('userData');
    cachedBrowserSubagentManager = new BrowserSubagentManager({
      sandboxRoot: path.join(userDataDir, 'browser_sandbox'),
      evidenceDir: path.join(userDataDir, 'browser_evidence'),
      sharedRuntime: true,
      buildBrowserTools: buildBrowserAgentTools,
      getCurrentUrl: async () =>
        browserRuntimeService.isReady()
          ? (await browserRuntimeService.getPageInfo()).url
          : undefined,
      onStateChanged(session) {
        // Unowned sessions are visible only to the registered main renderer.
        windowRegistryService.sendToSession(
          session.parentSessionId ?? '',
          'browser:subagent-state-changed',
          session
        );
      },
      modelRouter: {
        async resolve(preference) {
          const settings = await modelSettingsService.get();
          const active = activeModelId(settings);
          const models = settings.providers[settings.modelProvider]?.models ?? [];
          const preferred =
            preference === 'vision-fast'
              ? models.find(
                  ({ id }) => visualModel.test(id) && /fast|mini|lite|flash|haiku/i.test(id)
                )?.id
              : undefined;
          const modelId = preferred ?? active;
          return {
            modelId,
            visionMode:
              modelId && visualModel.test(modelId)
                ? modelId === preferred
                  ? 'vision-fast'
                  : 'vision-inherit'
                : 'dom-only-fallback',
          };
        },
      },
      turnRunner: async ({
        browserSessionId,
        turnIndex,
        role,
        prompt,
        systemPrompt,
        parentSessionId,
        tools,
        visionMode,
        modelId,
        isPaused,
      }) => {
        const runtimeConfig = await resolveRuntimeModel(modelId);
        if (runtimeConfig) {
          const controller = new AbortController();
          const byName = new Map(tools.map((tool) => [tool.name, tool]));
          const loop = createIsolatedLoop(
            runtimeConfig,
            {
              async listTools() {
                return tools.map(({ name, description, inputSchema }) => ({
                  name,
                  description,
                  inputSchema,
                }));
              },
              async execute(call, context) {
                const tool = byName.get(call.toolName);
                if (!tool || isPaused())
                  return { output: 'Browser tool unavailable while paused.', isError: true };
                const value = await tool.execute(call.input, {
                  agentId: browserSessionId,
                  iteration: 0,
                  ...context,
                  sessionId: browserSessionId,
                  conversationId: browserSessionId,
                });
                if (isPaused()) controller.abort();
                const rich = isAgentToolResult(value) ? value : undefined;
                return {
                  output: formatToolOutput(rich ? rich.output : value),
                  ...(rich?.isError ? { isError: true } : {}),
                  ...(visionMode !== 'dom-only-fallback' && rich?.images?.length
                    ? { images: rich.images }
                    : {}),
                };
              },
            },
            1
          );
          const result = await loop.runTurn(
            {
              threadId: browserSessionId,
              turnId: `${browserSessionId}:${turnIndex}`,
              userMessage: prompt,
              systemPrompt,
            },
            controller.signal
          );
          return {
            reply: result.text,
            error:
              result.status === 'completed' || isPaused()
                ? undefined
                : (result.error ?? result.stopReason),
          };
        }

        const coordinator = await loadSubAgentCoordinator();
        const task = coordinator.createTask(
          'browser',
          role,
          `${systemPrompt}\n\n${prompt}`,
          undefined,
          undefined,
          parentSessionId
        );
        await coordinator.startTask(task.id);
        const updated = coordinator.getTask(task.id);
        return {
          reply: updated?.result ?? '',
          error: updated?.error,
        };
      },
    });
  }
  return cachedBrowserSubagentManager;
}

const productionSubagentRegistry = new SubagentDefinitionRegistry();
const productionMailboxBus = getProductionMailboxBus();
const productionBackgroundTasks = getProductionBackgroundTaskManager();

async function runProductionWorkflow(
  root: WorkflowNode,
  options: { signal?: AbortSignal; sessionId?: string; cwd?: string } = {}
) {
  const { sessionId, cwd, signal } = options;
  const workflowId = root.id;
  const workflowRunId = `workflow:${randomUUID()}`;
  let stepOrder = 0;

  // Live step progress rides the existing renderer run-event stream. No window
  // attached (or no session) is normal and must never fail the workflow.
  const emitWorkflowStepEvent = (event: WorkflowStepEvent) => {
    if (!sessionId) return;
    const eventType: AgentRunEventPayload['eventType'] =
      event.status === 'started'
        ? 'run:step:start'
        : event.status === 'completed'
          ? 'run:step:complete'
          : 'run:step:error';
    const payload: AgentRunEventPayload = {
      schemaVersion: 1,
      timestamp: new Date().toISOString(),
      eventType,
      runId: workflowRunId,
      stepId: `${workflowId}:${event.stepId}`,
      order: ++stepOrder,
      kind: 'workflow-step',
      title: `Workflow step ${event.stepId}`,
      ...(event.phase ? { detail: `Phase: ${event.phase}` } : {}),
      ...(event.summary ? { summary: event.summary } : {}),
      ...(event.error ? { error: event.error } : {}),
      status:
        event.status === 'started'
          ? 'running'
          : event.status === 'completed'
            ? 'complete'
            : 'error',
      input: {
        workflowId,
        stepId: event.stepId,
        phase: event.phase,
        status: event.status,
        durationMs: event.durationMs,
      },
    };
    try {
      windowRegistryService.sendToSession(sessionId, 'agent:run-event', payload);
    } catch {
      /* no renderer attached — live step progress is best-effort */
    }
  };

  const runtimeConfig = await resolveRuntimeModel();
  const leases = new Map<string, string>();
  const acquisitionErrors = new Map<string, string>();
  const cleanupErrors: string[] = [];
  const productionWorkflowEngine = new WorkflowEngine({
    registry: productionSubagentRegistry,
    onStepEvent: emitWorkflowStepEvent,
    workspaceLifecycle: {
      async acquire(stepId) {
        try {
          if (!cwd) throw new Error(`Workflow step "${stepId}" requires a Git workspace.`);
          const binding = await getDefaultManagedWorktreeService().create({
            repoRoot: cwd,
            baseRef: 'HEAD',
            branchName: `oria/workflow-${randomUUID()}`,
          });
          leases.set(binding.worktreeRoot, binding.id);
          return binding.worktreeRoot;
        } catch (error) {
          acquisitionErrors.set(stepId, error instanceof Error ? error.message : String(error));
          return '';
        }
      },
      async release(stepId, workspacePath) {
        const bindingId = leases.get(workspacePath);
        if (!bindingId) return;
        try {
          await getDefaultManagedWorktreeService().rollbackCreation(bindingId);
        } catch (error) {
          cleanupErrors.push(
            `Workflow step "${stepId}" kept worktree ${workspacePath}: ${error instanceof Error ? error.message : String(error)}`
          );
        } finally {
          leases.delete(workspacePath);
        }
      },
    },
    async executor({
      stepId,
      definition,
      role,
      prompt,
      workspacePath,
      workspaceMode,
      signal: stepSignal,
    }) {
      const acquisitionError = acquisitionErrors.get(stepId);
      if (acquisitionError) return { output: '', error: acquisitionError };
      if (!runtimeConfig)
        return { output: '', error: 'No runtime model is configured for workflow execution.' };
      const workspaceRoot = workspacePath ?? cwd;
      const workspaceContract = workspaceRoot
        ? buildWorkspaceContract(
            workspaceRoot,
            workspaceMode === 'worktree' ? 'autonomous-sandbox' : 'guided'
          )
        : undefined;
      const tools = await toolRegistryService.createToolsForContext(
        workspaceRoot,
        workspaceContract
      );
      const allowedTools = filterToolsForSubagentDefinition(definition, tools).map(
        ({ name }) => name
      );
      const turnId = randomUUID();
      const toolHost = new ToolRegistryHost({
        allowedTools,
        workspaceContract,
        ...(sessionId
          ? { permissionOwner: { runId: turnId, presentationSessionId: sessionId } }
          : {}),
      });
      const result = await createIsolatedLoop(runtimeConfig, toolHost).runTurn(
        {
          threadId: sessionId ?? turnId,
          turnId,
          userMessage: prompt,
          systemPrompt: `${definition.systemPrompt}\n\nAssigned workflow role: ${role}`,
          cwd: workspaceRoot,
        },
        stepSignal
      );
      return {
        output: result.text,
        error: result.status === 'completed' ? undefined : (result.error ?? result.stopReason),
      };
    },
  });
  const report = await productionWorkflowEngine.run(root, { signal });
  return cleanupErrors.length
    ? {
        ...report,
        finalOutput: [report.finalOutput, ...cleanupErrors].filter(Boolean).join('\n\n'),
      }
    : report;
}

const productionReactiveScheduler = new ReactiveScheduler({ mailbox: productionMailboxBus });
const productionSubagentSessions = new StatefulSubAgentRegistry();

const productionToolBuilderPorts: ToolBuilderPorts = {
  automation: automationService,
  loadDelegationHost,
  subAgents: {
    async runSingle(request) {
      const coordinator = await loadSubAgentCoordinator();
      const conversationId = randomUUID();
      return productionSubagentSessions.startSubagent(
        {
          conversationId,
          role: 'worker',
          parentSessionId: request.parentSessionId,
          async runTurn({ prompt, history }) {
            const historyPrefix =
              history.length > 0
                ? `${history
                    .map(
                      (turn, idx) =>
                        `[Previous Turn ${idx + 1}]\nUser: ${turn.prompt}\nResult: ${turn.result ?? turn.error ?? ''}`
                    )
                    .join('\n\n')}\n\n[Follow-up]\n`
                : '';
            const task = coordinator.createTask(
              'worker',
              request.description,
              `${historyPrefix}${prompt}`,
              undefined,
              request.projectContext,
              request.parentSessionId
            );
            await coordinator.startTask(task.id);
            const updated = coordinator.getTask(task.id);
            return { result: updated?.result, error: updated?.error };
          },
        },
        request.prompt
      );
    },
    async fanOut(request) {
      return (await loadSubAgentCoordinator()).fanOut(request);
    },
    management: {
      continueSubagent(conversationId, prompt, parentSessionId) {
        return productionSubagentSessions.continueSubagent(conversationId, prompt, parentSessionId);
      },
      listSubagents(parentSessionId) {
        return productionSubagentSessions.listSubagents(parentSessionId);
      },
      killSubagent(conversationId, parentSessionId) {
        return productionSubagentSessions.killSubagent(conversationId, parentSessionId);
      },
      killAllSubagents(parentSessionId) {
        return productionSubagentSessions.killAllSubagents(parentSessionId);
      },
    },
  },
  mailbox: productionMailboxBus,
  reactiveScheduler: productionReactiveScheduler,
  browserSubagent: {
    run(request) {
      return getProductionBrowserSubagentManager().run(request);
    },
    resume(request) {
      return getProductionBrowserSubagentManager().resume(request);
    },
  },
  orchestration: {
    defineSubagent(input) {
      return productionSubagentRegistry.define(input);
    },
    sendMessage(input) {
      return productionMailboxBus.send(input);
    },
    runWorkflow: runProductionWorkflow,
  },
  progressPrimitives: {
    onFocusUpdated(state, context) {
      const sessionId = context.sessionId ?? context.conversationId;
      if (sessionId) {
        windowRegistryService.sendToSession(sessionId, 'oria:progress-focus', state, sessionId);
      }
    },
    onStepsUpdated(snapshot, context) {
      const sessionId = context.sessionId ?? context.conversationId;
      if (sessionId) {
        windowRegistryService.sendToSession(sessionId, 'oria:progress-steps', snapshot, sessionId);
      }
    },
    askQuestions(payload, context) {
      const sessionId = context.sessionId ?? context.conversationId;
      if (sessionId) {
        windowRegistryService.sendToSession(
          sessionId,
          'oria:progress-question',
          payload,
          sessionId
        );
      }
      return { ok: true, awaitingUserResponse: true, ...payload };
    },
  },
  backgroundTasks: {
    manage(request) {
      return productionBackgroundTasks.manage(request);
    },
    launch(spec) {
      return productionBackgroundTasks.launch(spec);
    },
  },
  executePluginTool(pluginId, toolName, input, context) {
    return toolRegistryService.executePluginTool(pluginId, toolName, input, context);
  },
};

/** Bind Electron-owned runtimes to the neutral tool builder before any run starts. */
export function configureToolBuilderPorts(): void {
  toolRegistryService.setToolBuilderPorts(productionToolBuilderPorts);
}

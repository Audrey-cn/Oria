// Auto-extracted from vite-env.d.ts — domain-specific ElectronAPI declarations.
// Merges with other electron-api-*.d.ts files via TypeScript interface merging.

declare global {
  interface ElectronAPI {
    appProtocol?: {
      getSnapshot: () => Promise<import('../entities/thread-runtime').RendererAppProtocolEnvelope>;
      reconnect: (cursor: { epoch: string; revision: number }) => Promise<{
        reset: boolean;
        cursor: { epoch: string; revision: number };
        events: Array<import('../entities/thread-runtime').RendererAppProtocolEnvelope>;
      }>;
      onSnapshotChanged: (
        listener: (
          snapshot: import('../entities/thread-runtime').RendererAppProtocolEnvelope
        ) => void
      ) => () => void;
      listThreads: () => Promise<
        Array<import('../entities/thread-runtime').RendererThreadSnapshot>
      >;
      getThread: (
        threadId: string
      ) => Promise<import('../entities/thread-runtime').RendererThreadSnapshot | undefined>;
      getCapabilities: () => Promise<RendererCapabilitySnapshot>;
    };
    agent?: {
      sendMessage: (
        request: AgentMessageRequest & {
          projectContext?: { name: string; rootPath: string };
        }
      ) => Promise<AgentMessageResponse>;
      configure: (config: {
        providerId: string;
        modelId: string;
        apiKey?: string;
        baseUrl?: string;
        chatCompletionPath?: string;
        temperature?: number;
        maxTokens?: number;
      }) => Promise<{ configured: boolean; reason?: string }>;
      estimateStrategyCosts?: (req: {
        modelId?: string;
        inputTokens?: number;
        inputText?: string;
        baseMaxTokens?: number;
      }) => Promise<
        Array<{
          strategy: 'fast' | 'balanced' | 'deep';
          inputTokens: number;
          outputTokens: number;
          totalTokens: number;
          outputBudget: number;
          estCostUsd: number | null;
        }>
      >;
      resolveStrategyModel?: (req: {
        strategy: 'fast' | 'balanced' | 'deep';
        availableModels?: string[];
        currentModelId: string;
        overrides?: Partial<Record<'fast' | 'balanced' | 'deep', string>>;
      }) => Promise<{
        modelId: string;
        reason: 'override' | 'tier-match' | 'tier-nearest' | 'fallback-current';
        tier: 'fast' | 'balanced' | 'deep';
      }>;
      classifyModelTier?: (modelId: string) => Promise<'fast' | 'balanced' | 'deep'>;
      listKernels?: () => Promise<{
        activeKernelId: string;
        kernels: AgentKernelDescriptor[];
      }>;
      listAdvisers?: (options?: { refresh?: boolean }) => Promise<{
        advisers: SubAgentDiagnostic[];
      }>;
      connectAdviser?: (agentId: AdvisoryAgentId) => Promise<AdvisoryManagementResult>;
      chooseAdviserPath?: (request: {
        agentId: AdvisoryAgentId;
        executablePath: string;
      }) => Promise<AdvisoryManagementResult>;
      acknowledgeAdviser?: (agentId: AdvisoryAgentId) => Promise<AdvisoryManagementResult>;
      getKernelDiagnostics?: () => Promise<AgentKernelDiagnostics>;
      setWorkspaceMode?: (mode: AgentWorkspaceMode) => Promise<AgentKernelDiagnostics>;
      emit?: (channel: string, payload: unknown) => void;
      cancelAgent?: (sessionId: string) => Promise<{
        ok: boolean;
        cancelled?: boolean;
        runId?: string;
        kernelId?: string;
        reason?: string;
        error?: string;
      }>;
      steerActiveRun?: (
        sessionId: string,
        message: string
      ) => Promise<{
        ok: boolean;
        steered?: boolean;
        runId?: string;
        kernelId?: string;
        reason?: string;
        error?: string;
      }>;
      getGoal?: (sessionId: string) => Promise<{
        threadId: string;
        objective: string;
        status: 'active' | 'paused' | 'blocked' | 'usageLimited' | 'budgetLimited' | 'complete';
        tokenBudget: number | null;
        tokensUsed: number;
        timeUsedSeconds: number;
        createdAt: number;
        updatedAt: number;
      } | null>;
      setGoal?: (
        sessionId: string,
        patch: {
          objective?: string;
          status?: 'active' | 'paused' | 'blocked' | 'usageLimited' | 'budgetLimited' | 'complete';
          tokenBudget?: number | null;
        }
      ) => Promise<{
        threadId: string;
        objective: string;
        status: 'active' | 'paused' | 'blocked' | 'usageLimited' | 'budgetLimited' | 'complete';
        tokenBudget: number | null;
        tokensUsed: number;
        timeUsedSeconds: number;
        createdAt: number;
        updatedAt: number;
      }>;
      clearGoal?: (sessionId: string) => Promise<{ cleared: boolean }>;
      setEvaluatorModel?: (
        modelId: string | { providerId: string; modelId: string }
      ) => Promise<{ ok: boolean }>;
      getEvaluatorModel?: () => Promise<{ modelId: string }>;
      getThreadTodos?: (threadId: string) => Promise<{
        items: Array<{
          id: string;
          content: string;
          status: 'pending' | 'in_progress' | 'completed';
        }>;
        updatedAt: string;
      }>;
      replaceThreadTodos?: (
        threadId: string,
        items: Array<{
          id: string;
          content: string;
          status: 'pending' | 'in_progress' | 'completed';
        }>
      ) => Promise<{
        items: Array<{
          id: string;
          content: string;
          status: 'pending' | 'in_progress' | 'completed';
        }>;
        updatedAt: string;
      }>;
      onThreadTodosChanged?: (
        callback: (event: {
          sessionId: string;
          todos: {
            items: Array<{
              id: string;
              content: string;
              status: 'pending' | 'in_progress' | 'completed';
              activeForm?: string;
            }>;
            updatedAt: string;
          };
        }) => void
      ) => () => void;
      /** Legacy callbacks are provided by the browser mock only. */
      onStreamText?: (
        callback: (data: { sessionId: string; text: string; accumulated: string }) => void
      ) => () => void;
      onStreamEnd?: (
        callback: (data: {
          requestId: string;
          sessionId: string;
          runId: string;
          content: string;
          source?: 'newcc-native' | 'fallback';
        }) => void
      ) => () => void;
      onStreamError?: (
        callback: (data: { sessionId: string; error: string }) => void
      ) => () => void;
      onStart: (
        callback: (data: {
          sessionId: string;
          runId: string;
          source?: 'newcc-native' | 'fallback';
        }) => void
      ) => () => void;
      onDelta: (
        callback: (data: { sessionId: string; delta: string; accumulated: string }) => void
      ) => () => void;
      onFinish: (
        callback: (data: {
          sessionId: string;
          content: string;
          source?: 'newcc-native' | 'fallback';
        }) => void
      ) => () => void;
      onError: (callback: (data: { sessionId: string; error: string }) => void) => () => void;
      onRunEvent: (
        callback: (data: {
          sessionId: string;
          id: string;
          mainPersistence?: 'persisted' | 'fallback';
          eventType?:
            | 'run:start'
            | 'run:step:start'
            | 'run:step:update'
            | 'run:step:complete'
            | 'run:step:error'
            | 'run:tool-result'
            | 'run:diff'
            | 'run:cancelled'
            | 'run:complete';
          runId?: string;
          stepId?: string;
          order?: number;
          kind: string;
          title: string;
          detail?: string;
          summary?: string;
          input?: Record<string, unknown>;
          result?: string;
          contextPack?: {
            version: number;
            createdAt: string;
            summary: string;
            budget: {
              budgetTokens: number;
              estimatedTokens: number;
              remainingTokens: number;
              usageRatio: number;
              warningThreshold: number;
              compactThreshold: number;
              pressure: 'normal' | 'warning' | 'critical' | 'over-limit';
              itemCount: number;
              truncatedItemCount: number;
              byKind: Record<string, number>;
              byBucket: Record<
                string,
                {
                  label: string;
                  budgetTokens: number;
                  usedTokens: number;
                  ratio: number;
                  overBudget: boolean;
                }
              >;
            };
            items: Array<{
              id: string;
              kind: string;
              title: string;
              source?: string;
              target?: {
                type: 'file' | 'message-range' | 'session' | 'tool' | 'workspace' | 'current-turn';
                sessionId?: string;
                path?: string;
                relativePath?: string;
                rootPath?: string;
                rangeStartMessageId?: string;
                rangeEndMessageId?: string;
                toolDigestId?: string;
                runId?: string | null;
                stepId?: string | null;
              };
              estimatedTokens: number;
              truncated?: boolean;
              control?: {
                pinned?: boolean;
                locked?: boolean;
                reason?: string;
              };
            }>;
            compaction?: {
              status: 'created' | 'existing' | 'skipped' | 'error';
              reason: string;
              summaryId?: string;
              rangeStartMessageId?: string;
              rangeEndMessageId?: string;
              compressedMessageCount: number;
              tokensBefore?: number;
              tokensAfter?: number;
              decisionsCount?: number;
              todosCount?: number;
              filesCount?: number;
              openQuestionsCount?: number;
              decisions?: string[];
              todos?: string[];
              files?: string[];
              openQuestions?: string[];
              error?: string;
            };
          };
          diffSummary?: {
            rootPath?: string;
            backend?: 'git' | 'filesystem';
            fileCount: number;
            additions: number;
            deletions: number;
            hasChanges: boolean;
            reviewRequired?: boolean;
            reviewStatus?: 'pending' | 'accepted' | 'reverted' | 'mixed';
            files: Array<{
              path: string;
              kind: 'added' | 'modified' | 'deleted' | 'renamed' | 'untracked';
              additions?: number;
              deletions?: number;
              reviewStatus?: 'pending' | 'accepted' | 'reverted';
            }>;
          };
          error?: string;
          status: 'running' | 'complete' | 'error';
          executionStatus?: 'completed' | 'interrupted' | 'failed';
          outcomeStatus?:
            'satisfied' | 'partial' | 'waiting' | 'blocked' | 'budget_limited' | 'not_evaluated';
          timestamp: string;
          toolUseId?: string;
          toolName?: string;
        }) => void
      ) => () => void;
      createSubTask?: (
        role: 'coordinator' | 'worker' | 'reviewer',
        description: string,
        prompt: string,
        parentTaskId?: string,
        projectContext?: string,
        parentSessionId?: string
      ) => Promise<{
        id: string;
        role: 'coordinator' | 'worker' | 'reviewer';
        description: string;
        prompt: string;
        status: 'pending' | 'running' | 'complete' | 'error';
        result?: string;
        error?: string;
        parentTaskId?: string;
        projectContext?: string;
        startedAt?: string;
        completedAt?: string;
      }>;
      startSubTask?: (taskId: string) => Promise<{
        id: string;
        role: 'coordinator' | 'worker' | 'reviewer';
        description: string;
        prompt: string;
        status: 'pending' | 'running' | 'complete' | 'error';
        result?: string;
        error?: string;
        parentTaskId?: string;
        projectContext?: string;
        startedAt?: string;
        completedAt?: string;
      }>;
      cancelSubTask?: (taskId: string) => Promise<{ cancelled: boolean }>;
      getSubTasks?: (parentTaskId: string) => Promise<
        Array<{
          id: string;
          role: 'coordinator' | 'worker' | 'reviewer';
          description: string;
          prompt: string;
          status: 'pending' | 'running' | 'complete' | 'error';
          result?: string;
          error?: string;
          parentTaskId?: string;
          projectContext?: string;
          startedAt?: string;
          completedAt?: string;
        }>
      >;
      getSessionSubTasks?: (parentSessionId: string) => Promise<
        Array<{
          id: string;
          role: 'coordinator' | 'worker' | 'reviewer';
          description: string;
          prompt: string;
          status: 'pending' | 'running' | 'complete' | 'error' | 'cancelled' | 'timeout';
          result?: string;
          error?: string;
          parentTaskId?: string;
          parentSessionId?: string;
          childSessionId?: string;
          projectContext?: string;
          depth: number;
          createdAt: string;
          startedAt?: string;
          completedAt?: string;
        }>
      >;
      getActiveSubTasks?: () => Promise<
        Array<{
          id: string;
          role: 'coordinator' | 'worker' | 'reviewer';
          description: string;
          prompt: string;
          status: 'pending' | 'running' | 'complete' | 'error';
          result?: string;
          error?: string;
          parentTaskId?: string;
          projectContext?: string;
          startedAt?: string;
          completedAt?: string;
        }>
      >;
    };
    modelSettings?: {
      get: () => Promise<unknown>;
      set: (updates: unknown) => Promise<unknown>;
      getProviderConfig: (providerId: string) => Promise<{
        providerId: string;
        providerType?: string;
        displayName?: string;
        baseUrl?: string;
        modelListPath?: string;
        chatCompletionPath?: string;
        openRouterReferer?: string;
        openRouterTitle?: string;
        contextWindowOverride?: number;
        temperature?: number;
        maxTokens?: number;
        apiKeyConfigured: boolean;
        updatedAt?: string;
        models?: ProviderModelDescriptor[];
      }>;
      getModelContext: (
        providerId: string,
        modelId: string
      ) => Promise<{
        providerId: string;
        modelId: string;
        contextWindowTokens: number;
        budgetTokens: number;
        contextWindowSource:
          'provider-metadata' | 'built-in-catalog' | 'manual-override' | 'fallback';
        maxOutputTokens?: number;
      }>;
      setProviderConfig: (update: {
        providerId: string;
        providerType?: string;
        displayName?: string;
        baseUrl?: string;
        modelListPath?: string;
        chatCompletionPath?: string;
        openRouterReferer?: string;
        openRouterTitle?: string;
        contextWindowOverride?: number | null;
        temperature?: number | null;
        maxTokens?: number | null;
        apiKey?: string;
        clearApiKey?: boolean;
        models?: ProviderModelDescriptor[];
      }) => Promise<{
        providerId: string;
        providerType?: string;
        displayName?: string;
        baseUrl?: string;
        modelListPath?: string;
        chatCompletionPath?: string;
        openRouterReferer?: string;
        openRouterTitle?: string;
        contextWindowOverride?: number;
        temperature?: number;
        maxTokens?: number;
        apiKeyConfigured: boolean;
        updatedAt?: string;
        models?: ProviderModelDescriptor[];
      }>;
      deleteProviderConfig: (providerId: string) => Promise<unknown>;
      listProviderModels: (providerId: string) => Promise<{
        providerId: string;
        providerType?: string;
        displayName?: string;
        baseUrl?: string;
        modelListPath?: string;
        chatCompletionPath?: string;
        openRouterReferer?: string;
        openRouterTitle?: string;
        contextWindowOverride?: number;
        temperature?: number;
        maxTokens?: number;
        apiKeyConfigured: boolean;
        updatedAt?: string;
        models?: ProviderModelDescriptor[];
      }>;
      pingProvider: (providerId: string) => Promise<{
        ok: boolean;
        error?: string;
        latencyMs?: number;
      }>;
      diagnoseProvider: (providerId: string) => Promise<{
        ok: boolean;
        providerId: string;
        providerType?: string;
        baseUrl?: string;
        attemptedEndpoints: string[];
        modelCount: number;
        models?: ProviderModelDescriptor[];
        latencyMs: number;
        checkedAt: string;
        error?: string;
      }>;
      diagnoseProviderDraft: (update: {
        providerId: string;
        providerType?: string;
        baseUrl?: string;
        modelListPath?: string;
        apiKey?: string;
      }) => Promise<{
        ok: boolean;
        providerId: string;
        providerType?: string;
        baseUrl?: string;
        attemptedEndpoints: string[];
        modelCount: number;
        models?: ProviderModelDescriptor[];
        latencyMs: number;
        checkedAt: string;
        error?: string;
      }>;
      refreshProviderModels: (providerId: string) => Promise<
        Array<{
          id: string;
          name: string;
          capabilities?: ProviderModelCapabilities;
          contextWindowTokens?: number;
          maxOutputTokens?: number;
          contextWindowSource?: 'provider-metadata' | 'built-in-catalog';
        }>
      >;
      getDefaultProjectDir?: () => Promise<{
        dir: string | null;
        unavailableDir?: string;
        defaultLabel: string;
        resolvedCwd: string;
      }>;
      setDefaultProjectDir?: (
        dir: string | null
      ) => Promise<{ ok: true; dir: string | null } | { ok: false; error: string }>;
      pickLocalPath?: (purpose: 'ssh-private-key' | 'plugin-source') => Promise<string | null>;
      pickDefaultProjectDir?: () => Promise<{
        canceled: boolean;
        dir: string | null;
      }>;
    };
    tool?: {
      onRequestApproval: (
        callback: (data: {
          requestId: string;
          sessionId: string;
          runId: string;
          toolCallId: string;
          toolName: string;
          input: unknown;
          risk: 'safe' | 'cautious' | 'dangerous';
          riskCategory?: 'read' | 'write' | 'shell' | 'destructive';
          riskReason: string;
          action: string;
          cwd?: string;
          workspaceRoot?: string;
          targets: Array<{
            kind: string;
            value: string;
            normalizedValue: string;
            access?: string;
          }>;
          ruleId: string;
          decisionSource: string;
          smartReviewReason?: string;
        }) => void
      ) => () => void;
      onApprovalResolved?: (
        callback: (data: {
          sessionId: string;
          runId: string;
          toolCallId: string;
          status: 'approved' | 'rejected';
          reason:
            | 'auto'
            | 'user'
            | 'user-denied'
            | 'timeout'
            | 'cancelled'
            | 'policy-denied'
            | 'unavailable';
          action?: 'allow-once' | 'allow-session' | 'allow-always' | 'deny-continue' | 'deny-stop';
        }) => void
      ) => () => void;
      resolve: (
        toolCallId: string,
        action: 'allow-once' | 'allow-session' | 'allow-always' | 'deny-continue' | 'deny-stop'
      ) => Promise<{ resolved: true } | { ok: false; error: string }>;
      getPending?: () => Promise<
        | Array<{
            requestId: string;
            sessionId: string;
            runId: string;
            toolCallId: string;
            toolName: string;
            input: unknown;
            risk: 'safe' | 'cautious' | 'dangerous';
            riskCategory?: 'read' | 'write' | 'shell' | 'destructive';
            riskReason: string;
            action: string;
            cwd?: string;
            workspaceRoot?: string;
            targets: Array<{
              kind: string;
              value: string;
              normalizedValue: string;
              access?: string;
            }>;
            ruleId: string;
            decisionSource: string;
            smartReviewReason?: string;
          }>
        | { ok: false; error: string }
      >;
      setRunMode: (mode: 'strict' | 'standard' | 'free' | 'full-auto') => Promise<
        | {
            runMode: 'strict' | 'standard' | 'free' | 'full-auto';
            policyVersion: string;
            profile?: {
              version: string;
              runMode: 'strict' | 'standard' | 'free' | 'full-auto';
              source: 'interactive' | 'automation' | 'subagent';
              environment: 'local' | 'container' | 'remote';
              allowRecoverableWithoutPrompt: boolean;
              requireApprovalForEffects: boolean;
              smartReviewEnabled: boolean;
              requireDurableGrantForUnattended: boolean;
            };
          }
        | { ok: false; error: string }
      >;
      getRunMode: () => Promise<
        | {
            runMode: 'strict' | 'standard' | 'free' | 'full-auto';
            policyVersion: string;
            profile?: {
              version: string;
              runMode: 'strict' | 'standard' | 'free' | 'full-auto';
              source: 'interactive' | 'automation' | 'subagent';
              environment: 'local' | 'container' | 'remote';
              allowRecoverableWithoutPrompt: boolean;
              requireApprovalForEffects: boolean;
              smartReviewEnabled: boolean;
              requireDurableGrantForUnattended: boolean;
            };
          }
        | { ok: false; error: string }
      >;
      listPermissionGrants: () => Promise<
        | Array<{
            id: string;
            scope: 'once' | 'session' | 'always' | 'unattended';
            sessionId?: string;
            requestId?: string;
            toolCallId?: string;
            projectId?: string;
            workspaceRoot?: string;
            surfaces: string[];
            ruleKey: string;
            targetKeys: string[];
            networkOrigins: string[];
            createdBy: string;
            grantedAt: string;
            expiresAt?: string;
            revokedAt?: string;
            policyVersion: string;
            policyFingerprint: string;
          }>
        | { ok: false; error: string }
      >;
      revokePermissionGrant: (id: string) => Promise<
        | {
            id: string;
            scope: 'once' | 'session' | 'always' | 'unattended';
            sessionId?: string;
            requestId?: string;
            toolCallId?: string;
            projectId?: string;
            workspaceRoot?: string;
            surfaces: string[];
            ruleKey: string;
            targetKeys: string[];
            networkOrigins: string[];
            createdBy: string;
            grantedAt: string;
            expiresAt?: string;
            revokedAt?: string;
            policyVersion: string;
            policyFingerprint: string;
          }
        | { ok: false; error: string }
      >;
      getCapabilities: () => Promise<
        Array<{
          id: string;
          name: string;
          kind: 'tool' | 'skill' | 'command';
          source: 'core' | 'plugin';
          enabled: boolean;
          permissions: string[];
          pluginId?: string;
          pluginName?: string;
          manifestVersion?: string;
        }>
      >;
      getPluginExecutionAudit?: (limit?: number) => Promise<
        Array<{
          id: string;
          timestamp: string;
          pluginId: string;
          toolName: string;
          status: 'attempt' | 'approved' | 'rejected' | 'completed' | 'error';
          sessionId?: string;
          runner?: 'script' | 'command';
          command?: string;
          scriptPath?: string;
          exitCode?: number | null;
          message?: string;
          error?: string;
        }>
      >;
      classifyRisk: (
        toolName: string,
        input: unknown
      ) => Promise<{
        risk: 'safe' | 'cautious' | 'dangerous';
        category: 'read' | 'write' | 'shell' | 'destructive';
        reason: string;
      }>;
      executePlugin?: (payload: {
        pluginId: string;
        toolName: string;
        input: Record<string, unknown>;
      }) => Promise<string>;
      getCapabilitiesRegistry?: () => Promise<
        Array<{
          id: string;
          name: string;
          description: string;
          pluginId: string;
          fields: string[];
        }>
      >;
      getCapabilityHandle?: (payload: {
        name: string;
        action: 'get' | 'set';
        value?: unknown;
      }) => Promise<unknown>;
    };
    terminal?: {
      create: (request: {
        sessionId: string;
        name?: string;
        cols?: number;
        rows?: number;
      }) => Promise<{
        sessionId: string;
        cwd: string;
        shell: string;
        status: 'starting' | 'running' | 'exited' | 'error';
      }>;
      reconnect: (request: { taskSessionId: string }) => Promise<{
        sessions: Array<{
          sessionId: string;
          taskSessionId: string;
          name: string;
          cwd: string;
          shell: string;
          status: 'starting' | 'running' | 'exited' | 'error';
          events: Array<
            | {
                sessionId: string;
                data: string;
                timestamp: string;
                kind: 'data';
                sequence: number;
              }
            | {
                sessionId: string;
                code: number | null;
                signal: string | null;
                timestamp: string;
                kind: 'exit';
                sequence: number;
              }
          >;
          latestSequence: number;
          truncated: boolean;
        }>;
      }>;
      createProject: (request: PublicTerminalProjectCreateRequest) => Promise<{
        sessionId: string;
        cwd: string;
        shell: string;
        status: 'starting' | 'running' | 'exited' | 'error';
      }>;
      reconnectProject: (request: PublicTerminalProjectReconnectRequest) => Promise<{
        sessions: Array<{
          sessionId: string;
          taskSessionId: string;
          name: string;
          cwd: string;
          shell: string;
          status: 'starting' | 'running' | 'exited' | 'error';
          events: Array<
            | {
                sessionId: string;
                data: string;
                timestamp: string;
                kind: 'data';
                sequence: number;
              }
            | {
                sessionId: string;
                code: number | null;
                signal: string | null;
                timestamp: string;
                kind: 'exit';
                sequence: number;
              }
          >;
          latestSequence: number;
          truncated: boolean;
        }>;
      }>;
      write: (sessionId: string, data: string) => Promise<{ ok: boolean; error?: string }>;
      resize: (
        sessionId: string,
        cols: number,
        rows: number
      ) => Promise<{ ok: boolean; error?: string }>;
      kill: (sessionId: string) => Promise<{ ok: boolean; error?: string }>;
      rename: (sessionId: string, name: string) => Promise<{ ok: boolean; error?: string }>;
      onData: (
        callback: (data: {
          sessionId: string;
          data: string;
          timestamp: string;
          kind: 'data';
          sequence: number;
        }) => void
      ) => () => void;
      onExit: (
        callback: (data: {
          sessionId: string;
          code: number | null;
          signal: string | null;
          timestamp: string;
          kind: 'exit';
          sequence: number;
        }) => void
      ) => () => void;
      cwd?: (sessionId: string) => Promise<string | null>;
    };
    providerRegistry?: {
      list: () => Promise<Array<{ providerId: string; kind: string }>>;
      validate: (providerId: string) => Promise<{ ok: boolean; latencyMs: number; error?: string }>;
      listModels: (
        providerId: string
      ) => Promise<Array<{ id: string; name: string; capabilities?: Record<string, unknown> }>>;
      chatCompletion: (
        providerId: string,
        config: Record<string, unknown>,
        options: Record<string, unknown>
      ) => Promise<{
        content: string;
        inputTokens: number;
        outputTokens: number;
        model: string;
        finishReason?: string;
      }>;
      resolve: (
        providerId: string,
        config: Record<string, unknown>
      ) => Promise<{ providerId: string; kind: string }>;
    };
  }
}

interface RendererCapabilitySnapshot {
  schemaVersion: 1;
  generatedAt: string;
  entries: Array<{
    id: string;
    availability: 'available' | 'limited' | 'unavailable';
    summary: string;
    supportedActions: string[];
    futureDirection?: string;
  }>;
}

export {};

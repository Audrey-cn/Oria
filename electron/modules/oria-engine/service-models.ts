import { defaultRoutingSelection, parseApiRoutingTarget } from '../../shared/cli-routing';
import type { CliRoutingSelection } from '../../../src/types/electron-api-features';
import { runRoutedCli, type RoutedCliService } from '../cli-agent-bot/routed-run';
import { createRsiRouteRecorder } from '../rsi/route-outcome';
import { previewCustomModels } from './custom-model-discovery';
import { profileVaultWriteOptions } from './env-config';
import { randomUUID } from 'node:crypto';
import {
  parseOriaCoreConnectionTestPayload,
  parseOriaCoreAdvancedModelSettingsPayload,
  parseOriaCoreModelAuthAttemptPayload,
  parseOriaCoreModelAuthStatusPayload,
  parseOriaCoreModelCatalogPayload,
  parseOriaCoreModelProviderPayload,
  parseOriaCoreProfileCopyPayload,
  parseOriaCoreProviderConnectionTestPayload,
  parseOriaCoreProviderDeleteImpactPayload,
  parseOriaCoreSessionModelRepairPayload,
  parseOriaCoreSetModelPayload,
  type OriaCoreRpcMethod,
} from './protocol';
import type { OriaCoreRuntimeService, OriaCoreSupervisorPort } from './service-types';
import { OriaCoreJsonRpcError } from './json-rpc-client';
import {
  object,
  publicProfile,
  runtimeProfile,
  modelProvider,
  modelCatalog,
  advancedModelSettings,
  profileCopyResult,
} from './service-parsers';
import type { OriaCoreProfileSessionIdentity } from './service-types';
import type { OriaCoreHubRestRequest } from './service-rest';
import {
  applyOriaCoreAuxiliaryModelSelection,
  parseOriaCoreSetAuxiliaryModelInput,
} from './auxiliary-model-config';
import { parseOriaCoreOkReceipt } from './capability-hubs';
import { createOriaCoreFallbackModelService } from './fallback-model-config';
type OriaCoreModelService = Pick<
  OriaCoreRuntimeService,
  | 'listModelOptions'
  | 'rewriteComposerPrompt'
  | 'cancelComposerRewrite'
  | 'listAdvancedModelSettings'
  | 'setAuxiliaryModel'
  | 'getFallbackModels'
  | 'setFallbackModels'
  | 'setModel'
  | 'setSessionModelCapability'
  | 'saveModelProviderKey'
  | 'disconnectModelProvider'
  | 'startModelProviderAuth'
  | 'getModelProviderAuthStatus'
  | 'completeModelProviderAuth'
  | 'cancelModelProviderAuth'
  | 'testModelProvider'
  | 'testCustomModelProvider'
  | 'upsertCustomModelProvider'
  | 'preflightDeleteCustomModelProvider'
  | 'deleteCustomModelProvider'
  | 'preflightCopyProfileModels'
  | 'copyProfileModels'
  | 'repairSessionModelIdentity'
>;

export function createOriaCoreModelService({
  supervisor,
  taskRouting,
  hubRest,
  requestVoid,
  liveSessionTargets,
  listedManagedOwners,
  createdPublicToStoredSession,
  sessionProfiles,
  liveSessionId,
  resolveModelSession,
  modelSessionFences = new Map(),
  modelConfirmations = new Map(),
}: {
  supervisor: OriaCoreSupervisorPort;
  taskRouting?: RoutedCliService;
  hubRest: OriaCoreHubRestRequest;
  requestVoid: (method: OriaCoreRpcMethod, params: Record<string, unknown>) => Promise<void>;
  liveSessionTargets: ReadonlyMap<string, OriaCoreProfileSessionIdentity>;
  listedManagedOwners: ReadonlyMap<
    number,
    Map<string, Map<string, OriaCoreProfileSessionIdentity>>
  >;
  createdPublicToStoredSession: ReadonlyMap<string, string>;
  sessionProfiles: ReadonlyMap<string, string | null>;
  liveSessionId: (sessionId: string) => string;
  resolveModelSession: (sessionId: string, staleLiveSessionId?: string) => Promise<string>;
  modelSessionFences?: ReadonlyMap<
    string,
    { sessionId: string; revision: number; executionGeneration: number }
  >;
  modelConfirmations?: Map<string, { provider: string; model: string; token: string }>;
}): OriaCoreModelService {
  const publicModelSessionTarget = (sessionId: string) => {
    const candidates = [
      liveSessionTargets.get(sessionId),
      ...[...listedManagedOwners.values()].flatMap((scopes) =>
        [...scopes.values()].map((scope) => scope.get(sessionId))
      ),
    ].filter(
      (candidate): candidate is { profile: string | null; storedSessionId: string } =>
        candidate !== undefined
    );
    const createdStoredSessionId = createdPublicToStoredSession.get(sessionId);
    if (createdStoredSessionId) {
      candidates.push({
        profile: sessionProfiles.get(sessionId) ?? null,
        storedSessionId: createdStoredSessionId,
      });
    }
    if (!candidates.length) {
      throw new Error(`Oria Core public session ${sessionId} has no durable model authority`);
    }
    const [first, ...rest] = candidates;
    if (
      !rest.every(
        (candidate) =>
          runtimeProfile(candidate.profile) === runtimeProfile(first.profile) &&
          candidate.storedSessionId === first.storedSessionId
      )
    ) {
      throw new Error(`Oria Core public session ${sessionId} has conflicting model authorities`);
    }
    return {
      ...first,
      liveSessionId: liveSessionId(sessionId),
    };
  };

  const modelSessionTarget = (profile: string | null, sessionId: string) => {
    const target = publicModelSessionTarget(sessionId);
    if (runtimeProfile(target.profile) !== runtimeProfile(profile)) {
      throw new Error(
        `Oria Core public session ${sessionId} does not belong to the requested Profile`
      );
    }
    return target;
  };

  const isMissingSession = (error: unknown): error is OriaCoreJsonRpcError =>
    error instanceof OriaCoreJsonRpcError &&
    error.code === 4001 &&
    error.message === 'session not found';
  const confirmations = modelConfirmations;
  const mutateModelSession = async (
    publicId: string,
    sessionId: string,
    operation: 'model' | 'reasoning',
    payload: Record<string, string>,
    legacyError: OriaCoreJsonRpcError
  ) => {
    // The recovery resume is a fresh canonical snapshot. Legacy resumes have no
    // fences, so they keep their original error and never receive a guessed write.
    const fence = modelSessionFences.get(publicId);
    if (!fence || fence.sessionId !== sessionId) throw legacyError;
    const { profile } = publicModelSessionTarget(publicId);
    const requestMutation = (revision: number, generation: number) =>
      supervisor.request('session.mutate', {
        // The dispatcher routes the owning Profile, then strips this envelope
        // field before validating session.mutate's closed canonical parameters.
        ...(profile ? { profile } : {}),
        session_id: sessionId,
        request_id: `desktop-${operation}:${randomUUID()}`,
        expected_revision: revision,
        expected_generation: generation,
        operation,
        payload,
      });
    let response: Record<string, unknown>;
    try {
      let raw: unknown;
      try {
        raw = await requestMutation(fence.revision, fence.executionGeneration);
      } catch (error) {
        const data = object(error instanceof OriaCoreJsonRpcError ? error.data : null);
        if (
          (data.reason !== 'revision_conflict' && data.reason !== 'stale_generation') ||
          !Number.isSafeInteger(data.revision) ||
          Number(data.revision) < 0 ||
          !Number.isSafeInteger(data.execution_generation) ||
          Number(data.execution_generation) < 0
        )
          throw error;
        // A named fence refusal is pre-commit. Retry it once using the owner's
        // fresh fences; transport/unknown failures must never duplicate a write.
        raw = await requestMutation(Number(data.revision), Number(data.execution_generation));
      }
      response = object(raw);
    } catch (error) {
      if (error instanceof OriaCoreJsonRpcError && error.code === -32601) throw legacyError;
      throw error;
    }
    // Older transports and partial test doubles may not implement the verb.
    if (response.session_id === undefined && response.operation === undefined) throw legacyError;
    if (response.session_id !== sessionId || response.operation !== operation) {
      throw new Error('Oria Core returned a mismatched session mutation result');
    }
    return response;
  };

  const customProviderParams = (
    input: {
      profile: string | null;
      provider?: string;
      name: string;
      baseUrl: string;
      apiMode: 'chat_completions' | 'anthropic_messages' | 'codex_responses';
      defaultModel: string;
      models: string[];
      discovery: boolean;
    },
    includeExistingProvider = true
  ) => ({
    profile: input.profile,
    ...(includeExistingProvider && input.provider ? { provider: input.provider } : {}),
    name: input.name,
    base_url: input.baseUrl,
    api_mode: input.apiMode,
    default_model: input.defaultModel,
    models: input.models,
    discovery: input.discovery,
  });

  const composerRequests = new Map<
    string,
    { profile: string | null; sessionId?: string; abort: AbortController; usedCore: boolean }
  >();

  return {
    ...createOriaCoreFallbackModelService({ hubRest }),
    async rewriteComposerPrompt(input) {
      const target = input.sessionId
        ? publicModelSessionTarget(input.sessionId)
        : { profile: input.profile ?? null, liveSessionId: undefined };
      const operation = {
        profile: target.profile,
        sessionId: input.sessionId,
        abort: new AbortController(),
        usedCore: false,
      };
      composerRequests.set(input.requestId, operation);
      const signal = operation.abort.signal;
      const trackRoute = createRsiRouteRecorder('fast_utility');
      let retried = false;
      let nativeRoute: CliRoutingSelection = defaultRoutingSelection;
      let recordNative: ReturnType<typeof trackRoute> | undefined;
      let nativeSucceeded = false;
      try {
        let route;
        try {
          route = taskRouting?.resolveTaskRoute('fast_utility');
        } catch {
          // The native rewrite remains available if the routing file cannot be read.
        }
        if (taskRouting && route && route.engine !== 'oria-core') {
          const prompt = [
            'Rewrite the draft as a prompt for an AI assistant. Preserve its intent, language and details.',
            'Use context only to clarify the draft. Return only the revised prompt. Do not answer it or use tools.',
            JSON.stringify({
              draft: input.input,
              interfaceLanguage: input.language,
              workspace: input.workspaceName,
              branch: input.gitBranch,
              botRole: input.botRole,
              recentTurns: input.recentTurns,
              attachments: input.attachments,
            }),
          ].join('\n');
          const recordCli = trackRoute(route, false);
          let result;
          try {
            result = await runRoutedCli(
              taskRouting,
              {
                engine: route.engine,
                model: route.model,
                profile: target.profile,
                prompt,
                sessionKey: `composer-rewrite:${input.requestId}`,
                permissionMode: 'read-only',
                maxDurationMs: 12_000,
              },
              signal,
              { isolatedWorkspace: true }
            );
          } finally {
            if (!signal.aborted) recordCli(Boolean(result));
          }
          if (signal.aborted) return { suggestion: null };
          if (result) {
            return {
              suggestion: result.text === input.input.trim() ? null : result.text.slice(0, 8000),
            };
          }
          retried = true;
        }
        nativeRoute =
          route?.engine === 'oria-core'
            ? route
            : route?.fallback?.engine === 'oria-core'
              ? route.fallback
              : defaultRoutingSelection;
        recordNative = trackRoute(nativeRoute, retried);
        const routedModel = parseApiRoutingTarget(nativeRoute.model);
        const preferMainModel = Boolean(routedModel ?? (!route && input.preferMainModel));
        operation.usedCore = true;
        const catalog = modelCatalog(
          parseOriaCoreModelCatalogPayload(
            await supervisor.request('model.options', {
              profile: target.profile,
              session_id: target.liveSessionId,
              explicit_only: !preferMainModel,
            })
          )
        );
        if (signal.aborted || catalog.profile !== target.profile) return { suggestion: null };
        const selectedModel =
          routedModel ?? (preferMainModel || !input.sessionId ? input.mainModel : undefined);
        const configured =
          selectedModel &&
          catalog.providers.some(
            (provider) =>
              provider.configured &&
              provider.slug === selectedModel.provider &&
              provider.models.some((model) => model.model === selectedModel.model)
          );
        if (selectedModel && !configured && !preferMainModel) {
          return { suggestion: null, error: 'no_model' };
        }
        if (routedModel && !configured) nativeRoute = defaultRoutingSelection;
        const preferred = preferMainModel && configured;
        const main =
          (configured ? selectedModel : undefined) ||
          (input.sessionId ? catalog.sessionCurrent : null) ||
          catalog.current;
        const response = object(
          await supervisor.request('composer.rewrite', {
            profile: target.profile,
            session_id: target.liveSessionId,
            request_id: input.requestId,
            input: input.input,
            language: input.language,
            provider: main?.provider ?? null,
            model: main?.model ?? null,
            ...(preferred ? { prefer_model: true } : {}),
            ...(input.workspaceName ? { workspace_name: input.workspaceName } : {}),
            ...(input.gitBranch ? { git_branch: input.gitBranch } : {}),
            ...(input.recentTurns?.length ? { recent_turns: input.recentTurns } : {}),
            ...(input.botRole ? { bot_role: input.botRole } : {}),
            ...(input.attachments?.length ? { attachments: input.attachments } : {}),
          })
        );
        if (signal.aborted) return { suggestion: null };
        nativeSucceeded = typeof response.error !== 'string';
        return {
          suggestion: typeof response.suggestion === 'string' ? response.suggestion : null,
          ...(typeof response.error === 'string' ? { error: response.error } : {}),
        };
      } catch {
        return { suggestion: null, error: 'request_failed' };
      } finally {
        if (!signal.aborted) recordNative?.(nativeSucceeded, nativeRoute);
        if (composerRequests.get(input.requestId) === operation)
          composerRequests.delete(input.requestId);
      }
    },
    async cancelComposerRewrite(input) {
      const operation = composerRequests.get(input.requestId);
      if (
        operation &&
        (operation.sessionId !== input.sessionId ||
          (!input.sessionId && operation.profile !== (input.profile ?? null)))
      ) {
        throw new Error('Composer cancellation scope did not match.');
      }
      operation?.abort.abort();
      if (operation && !operation.usedCore) return;
      const target =
        operation ??
        (input.sessionId
          ? publicModelSessionTarget(input.sessionId)
          : { profile: input.profile ?? null });
      await supervisor.request('composer.rewrite.cancel', {
        profile: target.profile,
        request_id: input.requestId,
      });
    },
    async listModelOptions(input) {
      const target = input.sessionId ? modelSessionTarget(input.profile, input.sessionId) : null;
      const response = await supervisor.request('model.options', {
        profile: input.profile,
        ...(target ? { session_id: target.liveSessionId } : {}),
        ...(input.includeUnconfigured === undefined
          ? {}
          : { include_unconfigured: input.includeUnconfigured }),
        ...(input.refresh === undefined ? {} : { refresh: input.refresh }),
        ...(input.explicitOnly === undefined ? {} : { explicit_only: input.explicitOnly }),
      });
      const catalog = modelCatalog(parseOriaCoreModelCatalogPayload(response));
      if (catalog.profile !== input.profile) {
        throw new Error('Oria Core returned a model catalog for a mismatched Profile');
      }
      if (await supervisor.hasProfileVault?.()) return { ...catalog, profileCredentials: true };
      if (input.profile !== null) {
        // Profiles own their routing; provider definitions and credentials are
        // managed through the default Profile's shared model library.
        const globalResponse = await supervisor.request('model.options', {
          profile: null,
          ...(input.includeUnconfigured === undefined
            ? {}
            : { include_unconfigured: input.includeUnconfigured }),
          ...(input.refresh === undefined ? {} : { refresh: input.refresh }),
          ...(input.explicitOnly === undefined ? {} : { explicit_only: input.explicitOnly }),
        });
        const globalCatalog = modelCatalog(parseOriaCoreModelCatalogPayload(globalResponse));
        if (globalCatalog.profile !== null) {
          throw new Error('Oria Core returned a global model library for a mismatched Profile');
        }
        catalog.providers = globalCatalog.providers.map((provider) => ({
          ...provider,
          current: provider.slug === catalog.current?.provider,
        }));
      }
      return catalog;
    },
    async listAdvancedModelSettings(input) {
      const response = await supervisor.request('model.advanced', {
        profile: input.profile,
      });
      const settings = advancedModelSettings(parseOriaCoreAdvancedModelSettingsPayload(response));
      if (settings.profile !== input.profile) {
        throw new Error('Oria Core returned advanced model settings for a mismatched Profile');
      }
      return settings;
    },
    async setAuxiliaryModel(input) {
      const selection = parseOriaCoreSetAuxiliaryModelInput(input);
      const scope = { profile: selection.profile ?? undefined };
      const current = await hubRest<unknown>('/api/config?include_defaults=false', scope);
      const merged = applyOriaCoreAuxiliaryModelSelection(current, selection);
      const receipt = await hubRest<unknown>('/api/config', {
        method: 'PUT',
        body: { config: merged },
        ...scope,
      });
      if (!parseOriaCoreOkReceipt(receipt, 'auxiliary model save').ok) {
        throw new Error('Oria Core rejected the auxiliary model save');
      }
    },
    async setModel(input) {
      const needsSession = input.scope === 'session' || input.scope === 'once';
      if (needsSession && !input.sessionId) {
        throw new Error(`Oria Core ${input.scope} model scope requires a public session id`);
      }
      if (!needsSession && input.sessionId) {
        throw new Error('Oria Core profile model scope does not accept a public session id');
      }
      const target = input.sessionId ? modelSessionTarget(input.profile, input.sessionId) : null;
      const requestModel = (sessionId?: string) =>
        supervisor.request('model.set', {
          profile: input.profile,
          ...(sessionId ? { session_id: sessionId } : {}),
          scope: input.scope,
          provider: input.provider,
          model: input.model,
          ...(input.confirmExpensiveModel === undefined
            ? {}
            : { confirm_expensive_model: input.confirmExpensiveModel }),
        });
      const sessionId = target ? await resolveModelSession(input.sessionId!) : undefined;
      let response: unknown;
      try {
        response = await requestModel(sessionId);
      } catch (error) {
        if (!target || !isMissingSession(error)) {
          throw error;
        }
        // Gateway model.set resolves live sessions only. A restarted Gateway
        // can invalidate a previously bound ID without removing its history.
        const recoveredId = await resolveModelSession(input.sessionId!, sessionId);
        try {
          response = await requestModel(recoveredId);
        } catch (retryError) {
          if (input.scope !== 'session' || !isMissingSession(retryError)) throw retryError;
          const previous = confirmations.get(input.sessionId!);
          const mutation = await mutateModelSession(
            input.sessionId!,
            recoveredId,
            'model',
            {
              provider: input.provider,
              model: input.model,
              ...(input.confirmExpensiveModel &&
              previous?.provider === input.provider &&
              previous.model === input.model
                ? { confirm: previous.token }
                : {}),
            },
            retryError
          );
          const confirmationRequired = mutation.status === 'confirmation_required';
          const deferred = mutation.status === 'deferred';
          if (confirmationRequired) {
            if (typeof mutation.confirm !== 'string' || !mutation.confirm) {
              throw new Error('Oria Core returned an invalid model confirmation token');
            }
            confirmations.set(input.sessionId!, {
              provider: input.provider,
              model: input.model,
              token: mutation.confirm,
            });
          } else if (!deferred) confirmations.delete(input.sessionId!);
          if (mutation.status !== undefined && !confirmationRequired && !deferred) {
            throw new Error(`Oria Core refused the model selection (${String(mutation.status)})`);
          }
          response = {
            provider: confirmationRequired
              ? mutation.target_provider
              : (mutation.provider ?? (deferred ? input.provider : undefined)),
            model: confirmationRequired ? mutation.target_model : mutation.model,
            scope: 'session',
            deferred,
            confirmation_required: confirmationRequired,
            message: typeof mutation.confirm_message === 'string' ? mutation.confirm_message : null,
          };
        }
      }
      const result = parseOriaCoreSetModelPayload(response);
      if (
        result.provider !== input.provider ||
        result.model !== input.model ||
        result.scope !== input.scope
      ) {
        throw new Error('Oria Core returned a mismatched model selection result');
      }
      return {
        provider: result.provider,
        model: result.model,
        scope: result.scope,
        deferred: result.deferred,
        confirmationRequired: result.confirmation_required,
        confirmationMessage: result.message || null,
      };
    },
    async setSessionModelCapability(input) {
      const target = modelSessionTarget(input.profile, input.sessionId);
      const key = input.capability;
      const value = input.capability === 'fast' ? (input.value ? 'fast' : 'normal') : input.value;
      const requestCapability = (sessionId: string) =>
        supervisor.request('config.set', {
          session_id: sessionId,
          ...(target.profile &&
          (sessionId === target.storedSessionId ||
            modelSessionFences.get(input.sessionId)?.sessionId === sessionId)
            ? { profile: target.profile }
            : {}),
          key,
          value,
        });
      const sessionId = await resolveModelSession(input.sessionId);
      let raw: unknown;
      try {
        raw = await requestCapability(sessionId);
      } catch (error) {
        if (!isMissingSession(error)) throw error;
        const recoveredId = await resolveModelSession(input.sessionId, sessionId);
        try {
          raw = await requestCapability(recoveredId);
        } catch (retryError) {
          if (key !== 'reasoning' || !isMissingSession(retryError)) throw retryError;
          const result = await mutateModelSession(
            input.sessionId,
            recoveredId,
            'reasoning',
            { effort: String(value) },
            retryError
          );
          if (result.status !== undefined && result.status !== 'deferred') {
            throw new Error(`Oria Core refused the reasoning selection (${String(result.status)})`);
          }
          raw = { key, value: result.effort };
        }
      }
      const response = object(raw);
      if (response.key !== key || response.value !== value) {
        throw new Error('Oria Core returned a mismatched live model capability result');
      }
      return { ...input };
    },
    async saveModelProviderKey(input) {
      await requestVoid('model.save_key', {
        ...(await profileVaultWriteOptions(supervisor)),
        profile: input.profile,
        provider: input.provider,
        api_key: input.apiKey,
      });
    },
    async disconnectModelProvider(input) {
      await requestVoid('model.disconnect', {
        ...(await profileVaultWriteOptions(supervisor)),
        profile: input.profile,
        provider: input.provider,
      });
    },
    async startModelProviderAuth(input) {
      const attempt = parseOriaCoreModelAuthAttemptPayload(
        await supervisor.request('model.auth.start', {
          profile: input.profile,
          provider: input.provider,
        })
      );
      return {
        attemptId: attempt.attempt_id,
        kind: attempt.kind,
        authorizationUrl: attempt.authorization_url,
        userCode: attempt.user_code,
        expiresAt: attempt.expires_at,
      };
    },
    async getModelProviderAuthStatus(input) {
      const status = parseOriaCoreModelAuthStatusPayload(
        await supervisor.request('model.auth.status', {
          profile: input.profile,
          provider: input.provider,
          attempt_id: input.attemptId,
        })
      );
      if (status.attempt_id !== input.attemptId) {
        throw new Error('Oria Core returned a mismatched model authentication attempt');
      }
      return { attemptId: status.attempt_id, status: status.status };
    },
    async completeModelProviderAuth(input) {
      const status = parseOriaCoreModelAuthStatusPayload(
        await supervisor.request('model.auth.complete', {
          profile: input.profile,
          provider: input.provider,
          attempt_id: input.attemptId,
          authorization_code: input.authorizationCode,
        })
      );
      if (status.attempt_id !== input.attemptId) {
        throw new Error('Oria Core returned a mismatched model authentication attempt');
      }
      return { attemptId: status.attempt_id, status: status.status };
    },
    async cancelModelProviderAuth(input) {
      await requestVoid('model.auth.cancel', {
        profile: input.profile,
        provider: input.provider,
        attempt_id: input.attemptId,
      });
    },
    async testModelProvider(input) {
      const result = parseOriaCoreProviderConnectionTestPayload(
        await supervisor.request('model.provider.test', {
          profile: input.profile,
          provider: input.provider,
        })
      );
      if (result.provider !== input.provider) {
        throw new Error('Oria Core returned a mismatched model provider connection test');
      }
      return result;
    },
    async testCustomModelProvider(input) {
      if (input.preview) return previewCustomModels(input);
      return parseOriaCoreConnectionTestPayload(
        await supervisor.request('model.custom.test', customProviderParams(input, false))
      );
    },
    async upsertCustomModelProvider(input) {
      return modelProvider(
        parseOriaCoreModelProviderPayload(
          await supervisor.request('model.custom.upsert', customProviderParams(input))
        )
      );
    },
    async preflightDeleteCustomModelProvider(input) {
      const impact = parseOriaCoreProviderDeleteImpactPayload(
        await supervisor.request('model.custom.preflight_delete', {
          profile: input.profile,
          provider: input.provider,
        })
      );
      if (impact.provider !== input.provider) {
        throw new Error('Oria Core returned a mismatched custom provider delete impact');
      }
      return {
        provider: impact.provider,
        profileDefault: impact.profile_default,
        sessionCount: impact.session_count,
        automationCount: impact.automation_count,
        fallbackCount: impact.fallback_count,
        auxiliaryCount: impact.auxiliary_count,
        requiresConfirmation: impact.requires_confirmation,
        revision: impact.revision,
      };
    },
    async deleteCustomModelProvider(input) {
      await requestVoid('model.custom.delete', {
        profile: input.profile,
        provider: input.provider,
        revision: input.revision,
        confirm: input.confirm,
      });
    },
    async preflightCopyProfileModels(input) {
      const result = parseOriaCoreProfileCopyPayload(
        await supervisor.request('model.profile.copy_preflight', {
          source_profile: input.sourceProfile,
          target_profile: input.targetProfile,
          providers: input.providers,
        })
      );
      return profileCopyResult(result, input.providers);
    },
    async copyProfileModels(input) {
      const result = parseOriaCoreProfileCopyPayload(
        await supervisor.request('model.profile.copy', {
          source_profile: input.sourceProfile,
          target_profile: input.targetProfile,
          providers: input.providers,
        })
      );
      return profileCopyResult(result, input.providers);
    },
    async repairSessionModelIdentity(input) {
      const target = modelSessionTarget(input.profile, input.sessionId);
      const result = parseOriaCoreSessionModelRepairPayload(
        await supervisor.request('model.session.repair', {
          profile: input.profile,
          session_id: target.storedSessionId,
          provider: input.provider,
        })
      );
      if (
        runtimeProfile(result.profile) !== runtimeProfile(input.profile) ||
        result.session_id !== target.storedSessionId ||
        result.provider !== input.provider
      ) {
        throw new Error('Oria Core returned a mismatched session model identity repair result');
      }
      return {
        status: result.status,
        profile: publicProfile(result.profile),
        sessionId: input.sessionId,
        provider: result.provider,
        model: result.model,
      };
    },
  };
}

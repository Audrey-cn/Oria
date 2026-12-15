import { OriaCoreShutdownError } from './shutdown-error';
import { localizeSkillDescriptions } from './skill-description-localization';
import { OriaCoreRestError, type OriaCoreRestRequestOptions } from './rest-client';
import { syncRunModeFromExecutionPolicy } from '../tool-registry/service';
import type { OriaCoreRpcMethod } from './protocol';
import type { OriaCoreHubRestRequest } from './service-rest';
import {
  applyOriaCoreChatConfigPatch,
  parseOriaCoreChatConfigPatch,
  parseOriaCoreChatConfigPayload,
} from './chat-config';
import {
  profileVaultWriteOptions,
  parseOriaCoreEnvVarsPayload,
  validateEnvVarKey,
  validateEnvVarValue,
} from './env-config';
import {
  applyOriaCoreWorkspaceConfigPatch,
  parseOriaCoreWorkspaceConfigPatch,
  parseOriaCoreWorkspaceConfigPayload,
} from './workspace-config';
import {
  applyOriaCoreSafetyConfigPatch,
  parseOriaCoreSafetyConfigPatch,
  parseOriaCoreSafetyConfigPayload,
} from './safety-config';
import {
  applyOriaCoreMemoryConfigPatch,
  parseOriaCoreMemoryConfigPatch,
  parseOriaCoreMemoryConfigPayload,
} from './memory-config';
import {
  applyOriaCoreAdvancedConfigPatch,
  parseOriaCoreAdvancedConfigPatch,
  parseOriaCoreAdvancedConfigPayload,
} from './advanced-config';
import { parseOriaCoreStarmapGraphPayload } from './starmap-graph';
import {
  parseOriaCoreAutomationBlueprintsPayload,
  parseOriaCoreAchievementItem,
  parseOriaCoreAchievementScanStatusPayload,
  parseOriaCoreAchievementsPayload,
  parseOriaCoreCronDeliveryTargetListPayload,
  parseOriaCoreCronJobListPayload,
  parseOriaCoreCronJobPayload,
  parseOriaCoreCuratorStatusPayload,
  parseOriaCoreHubActionPayload,
  parseOriaCoreHubActionStatusPayload,
  parseOriaCoreMcpCatalogPayload,
  parseOriaCoreMcpCatalogInstallPayload,
  parseOriaCoreMcpOAuthFlowPayload,
  parseOriaCoreMcpServerListPayload,
  parseOriaCoreMcpTestPayload,
  parseOriaCoreKanbanBoardPayload,
  parseOriaCoreKanbanBoardsPayload,
  parseOriaCoreKanbanStatsPayload,
  parseOriaCoreMemoryProviderOAuthStatusPayload,
  parseOriaCoreMemoryProviderConfigPayload,
  parseOriaCoreMemoryStatusPayload,
  parseOriaCoreMemoryResetReceipt,
  parseOriaCoreOkReceipt,
  parseOriaCorePausedReceipt,
  parseOriaCoreSkillHubPreviewPayload,
  parseOriaCoreSkillHubScanPayload,
  parseOriaCoreSkillHubSearchPayload,
  parseOriaCoreSkillHubSourcesPayload,
  parseOriaCoreSkillDetailPayload,
  parseOriaCoreSkillListPayload,
  parseOriaCoreSlashCatalogPayload,
  parseOriaCoreToggleReceipt,
  parseOriaCoreUsageAnalyticsPayload,
  parseOriaCoreTerminalBackendStatePayload,
  parseOriaCoreTerminalBackendSelectPayload,
  parseOriaCoreToolsetListPayload,
  parseOriaCoreToolsetTogglePayload,
  parseOriaCoreToolsetConfigPayload,
  parseOriaCoreToolsetModelsPayload,
  parseOriaCoreToolsetProviderSelectPayload,
  parseOriaCoreToolsetModelSelectPayload,
  parseOriaCoreWebhookCreateResponsePayload,
  parseOriaCoreWebhookEnableResponsePayload,
  parseOriaCoreWebhooksCatalogPayload,
} from './capability-hubs';
import type {
  OriaCoreOpsRunnerPort,
  OriaCoreRuntimeService,
  OriaCoreSupervisorPort,
} from './service-types';
import { object, listSessionWorkspaceFiles, runtimeProfile } from './service-parsers';

type OriaCoreCapabilityHubService = Pick<
  OriaCoreRuntimeService,
  | 'listHubSkills'
  | 'getHubSkillDetail'
  | 'listHubCronJobs'
  | 'getHubCronJob'
  | 'getHubMcpCatalog'
  | 'getHubMemoryStatus'
  | 'getHubMemoryProviderConfig'
  | 'listWebhooks'
  | 'getWebhookDetail'
  | 'getKanbanBoard'
  | 'listKanbanBoards'
  | 'getKanbanStats'
  | 'getAchievements'
  | 'getAchievementScanStatus'
  | 'getAchievementRecentUnlocks'
  | 'rescanAchievements'
  | 'listEnvVars'
  | 'setEnvVar'
  | 'deleteEnvVar'
  | 'revealEnvVar'
  | 'startHubOp'
  | 'getHubOpStatus'
  | 'getHubUsageAnalytics'
  | 'listSlashCommands'
  | 'listWorkspaceFiles'
  | 'toggleHubSkill'
  | 'deleteLocalSkill'
  | 'localizeSkillDescriptions'
  | 'listHubSkillSources'
  | 'searchSkillsHub'
  | 'previewSkillHub'
  | 'scanSkillHub'
  | 'installSkillFromHub'
  | 'uninstallSkillFromHub'
  | 'updateSkillsFromHub'
  | 'getCronDeliveryTargets'
  | 'createHubCronJob'
  | 'updateHubCronJob'
  | 'pauseHubCronJob'
  | 'resumeHubCronJob'
  | 'triggerHubCronJob'
  | 'runOncePausedHubCronJob'
  | 'redeliverHubCronJob'
  | 'deleteHubCronJob'
  | 'getAutomationBlueprints'
  | 'instantiateAutomationBlueprint'
  | 'addHubMcpServer'
  | 'removeHubMcpServer'
  | 'testMcpServer'
  | 'setMcpServerEnabled'
  | 'installHubMcpEntry'
  | 'authMcpServer'
  | 'getMcpOAuthFlow'
  | 'resetHubMemory'
  | 'startMemoryProviderOAuth'
  | 'getMemoryProviderOAuthStatus'
  | 'enableHubWebhooks'
  | 'createHubWebhook'
  | 'deleteHubWebhook'
  | 'setHubWebhookEnabled'
  | 'getCuratorStatus'
  | 'setCuratorPaused'
  | 'runCurator'
  | 'getHubActionStatus'
  | 'restartOriaCoreGateway'
  | 'getTerminalBackends'
  | 'selectTerminalBackend'
  | 'listToolsets'
  | 'setToolsetEnabled'
  | 'getToolsetConfig'
  | 'selectToolsetProvider'
  | 'getToolsetModels'
  | 'selectToolsetModel'
  | 'getOriaCoreWorkspaceConfig'
  | 'saveOriaCoreWorkspaceConfig'
  | 'getChatConfig'
  | 'saveChatConfig'
  | 'getSafetyConfig'
  | 'saveSafetyConfig'
  | 'getMemoryConfig'
  | 'saveMemoryConfig'
  | 'getAdvancedConfig'
  | 'saveAdvancedConfig'
  | 'getStarmapGraph'
>;

let activeMcpRuntime:
  | {
      reload: () => void;
      cancelOAuth: (flowId: string, profile?: string) => Promise<void>;
    }
  | undefined;

export function reloadActiveOriaCoreMcp(): boolean {
  if (!activeMcpRuntime) return false;
  activeMcpRuntime.reload();
  return true;
}

export async function cancelActiveMcpOAuthFlow(flowId: string, profile?: string): Promise<void> {
  if (!activeMcpRuntime) throw new Error('Oria Core capability hub is unavailable');
  await activeMcpRuntime.cancelOAuth(flowId, profile);
}

export function createOriaCoreCapabilityHubService({
  supervisor,
  hubRest,
  opsRunner,
  requireOwner,
  sessionCwds,
  onCapabilityChanged,
}: {
  supervisor: OriaCoreSupervisorPort;
  hubRest: OriaCoreHubRestRequest;
  opsRunner: OriaCoreOpsRunnerPort | undefined;
  requireOwner: (ownerId: number, sessionId: string) => void;
  sessionCwds: ReadonlyMap<string, string>;
  onCapabilityChanged?: (type: 'mcp.changed' | 'config.changed') => void;
}): OriaCoreCapabilityHubService {
  // Carry the selected profile through to both the HTTP grant and the dashboard route.
  const hubProfileScope = (profile: string | null): OriaCoreRestRequestOptions => ({
    profile: profile ?? undefined,
  });
  const hubDetailName = (value: string, kind: string) => {
    const trimmed = value.trim();
    if (!trimmed || trimmed.length > 256) {
      throw new Error(`Invalid Oria Core ${kind} name`);
    }
    return trimmed;
  };
  const hubHubTimeoutMs = 45_000;
  const hubMutationTimeoutMs = 60_000;
  const hubMutation = <T>(path: string, options: OriaCoreRestRequestOptions = {}): Promise<T> =>
    hubRest<T>(path, { method: 'POST', ...options });

  const reloadMcp = () => {
    // Only invalidate metadata. Each window fetches its own scoped catalog.
    onCapabilityChanged?.('mcp.changed');
    // The gateway supports this RPC before it is declared in the desktop method union.
    void supervisor.request('reload.mcp' as OriaCoreRpcMethod, { confirm: true }).catch(() => {});
  };
  activeMcpRuntime = {
    reload: reloadMcp,
    async cancelOAuth(flowId, profile) {
      try {
        await hubRest(`/api/mcp/oauth/flows/${encodeURIComponent(flowId)}`, {
          method: 'DELETE',
          ...(profile && { profile }),
        });
      } catch (error) {
        if (!(error instanceof OriaCoreRestError) || error.status !== 404) throw error;
      }
    },
  };
  const backgroundMcpInstalls = new Set<string>();
  const approvedOAuthFlows = new Set<string>();
  const operationKey = (profile: string | null, id: string) =>
    JSON.stringify([profile ?? 'default', id]);
  const parseOAuthFlow = (payload: unknown, profile: string | null) => {
    const flow = parseOriaCoreMcpOAuthFlowPayload(payload);
    if (flow.status === 'approved' && !approvedOAuthFlows.has(operationKey(profile, flow.flowId))) {
      approvedOAuthFlows.add(operationKey(profile, flow.flowId));
      if (approvedOAuthFlows.size > 256) {
        const oldest = approvedOAuthFlows.values().next().value;
        if (oldest !== undefined) approvedOAuthFlows.delete(oldest);
      }
      reloadMcp();
    }
    return flow;
  };

  // All settings slices replace the same profile config document. Hold the
  // queue across GET, merge and PUT, including receipt validation. A failed
  // save still rejects its caller, but cannot poison later saves.
  const configWrites = new Map<string, Promise<void>>();
  const serializeConfigWrite = <T>(profile: string | null, write: () => Promise<T>): Promise<T> => {
    const key = profile ?? 'default';
    const result = (configWrites.get(key) ?? Promise.resolve()).then(write);
    const tail = result.then(
      () => undefined,
      () => undefined
    );
    configWrites.set(key, tail);
    void tail.then(() => {
      if (configWrites.get(key) === tail) configWrites.delete(key);
    });
    return result;
  };

  return {
    async listHubSkills(_ownerId, input) {
      const payload = await hubRest<unknown>('/api/skills', hubProfileScope(input.profile));
      return parseOriaCoreSkillListPayload(payload);
    },
    async getHubSkillDetail(_ownerId, input) {
      const name = hubDetailName(input.name, 'skill');
      const payload = await hubRest<unknown>(
        `/api/skills/content?name=${encodeURIComponent(name)}`,
        hubProfileScope(input.profile)
      );
      return parseOriaCoreSkillDetailPayload(payload, name);
    },
    async listHubCronJobs(_ownerId, input) {
      // The list endpoint defaults to profile=all; scope it explicitly so the
      // panel shows the selected profile's jobs (default profile → 'default').
      const profile = input.profile ?? 'default';
      const payload = await hubRest<unknown>('/api/cron/jobs', { profile });
      return parseOriaCoreCronJobListPayload(payload);
    },
    async getHubCronJob(_ownerId, input) {
      const jobId = hubDetailName(input.name, 'cron job');
      const payload = await hubRest<unknown>(`/api/cron/jobs/${encodeURIComponent(jobId)}`, {
        profile: input.profile ?? 'default',
      });
      return parseOriaCoreCronJobPayload(payload);
    },
    async getHubMcpCatalog(_ownerId, input) {
      const [serversPayload, catalogPayload] = await Promise.all([
        hubRest<unknown>('/api/mcp/servers', hubProfileScope(input.profile)),
        hubRest<unknown>('/api/mcp/catalog', hubProfileScope(input.profile)),
      ]);
      const servers = parseOriaCoreMcpServerListPayload(serversPayload);
      const catalog = parseOriaCoreMcpCatalogPayload(catalogPayload);
      return { servers, ...catalog };
    },
    async getHubMemoryStatus(_ownerId, input) {
      const payload = await hubRest<unknown>('/api/memory', hubProfileScope(input.profile));
      return parseOriaCoreMemoryStatusPayload(payload);
    },
    async getHubMemoryProviderConfig(_ownerId, input) {
      const provider = hubDetailName(input.name, 'memory provider');
      const payload = await hubRest<unknown>(
        `/api/memory/providers/${encodeURIComponent(provider)}/config?surface=declared`,
        hubProfileScope(input.profile)
      );
      return parseOriaCoreMemoryProviderConfigPayload(payload, provider);
    },
    async listWebhooks(_ownerId, input) {
      const payload = await hubRest<unknown>('/api/webhooks', hubProfileScope(input.profile));
      return parseOriaCoreWebhooksCatalogPayload(payload);
    },
    async getWebhookDetail(_ownerId, input) {
      const name = hubDetailName(input.name, 'webhook route');
      const payload = await hubRest<unknown>('/api/webhooks', hubProfileScope(input.profile));
      const catalog = parseOriaCoreWebhooksCatalogPayload(payload);
      const route = catalog.subscriptions.find((subscription) => subscription.name === name);
      if (!route) {
        throw new Error(`Oria Core webhook route ${name} not found`);
      }
      return route;
    },
    // Dashboard plugin bridges. Kanban and Achievements are bundled Oria Core
    // dashboard plugins; their REST routes mount under /api/plugins/* on the
    // same `hermes serve` backend the capability hubs use. Reads are narrow
    // GETs; the only mutation exposed is the achievements rescan trigger.
    async getKanbanBoard(_ownerId, input) {
      const path = input.board
        ? `/api/plugins/kanban/board?board=${encodeURIComponent(input.board)}`
        : '/api/plugins/kanban/board';
      const payload = await hubRest<unknown>(path);
      return parseOriaCoreKanbanBoardPayload(payload);
    },
    async listKanbanBoards(_ownerId) {
      const payload = await hubRest<unknown>('/api/plugins/kanban/boards');
      return parseOriaCoreKanbanBoardsPayload(payload);
    },
    async getKanbanStats(_ownerId, input) {
      const path = input.board
        ? `/api/plugins/kanban/stats?board=${encodeURIComponent(input.board)}`
        : '/api/plugins/kanban/stats';
      const payload = await hubRest<unknown>(path);
      return parseOriaCoreKanbanStatsPayload(payload);
    },
    async getAchievements(_ownerId) {
      const payload = await hubRest<unknown>('/api/plugins/hermes-achievements/achievements');
      return parseOriaCoreAchievementsPayload(payload);
    },
    async getAchievementScanStatus(_ownerId) {
      const payload = await hubRest<unknown>('/api/plugins/hermes-achievements/scan-status');
      return parseOriaCoreAchievementScanStatusPayload(payload);
    },
    async getAchievementRecentUnlocks(_ownerId) {
      const payload = await hubRest<unknown>('/api/plugins/hermes-achievements/recent-unlocks');
      if (!Array.isArray(payload))
        throw new Error('Oria Core returned an invalid recent-unlocks list');
      return payload.map((entry, index) => parseOriaCoreAchievementItem(entry, index));
    },
    async rescanAchievements(_ownerId) {
      const payload = await hubMutation<unknown>('/api/plugins/hermes-achievements/rescan');
      return parseOriaCoreAchievementsPayload(payload);
    },
    async listEnvVars(_ownerId, input) {
      const payload = await hubRest<unknown>('/api/env', hubProfileScope(input.profile));
      return parseOriaCoreEnvVarsPayload(payload);
    },
    async setEnvVar(_ownerId, input) {
      const key = validateEnvVarKey(input.key);
      const value = validateEnvVarValue(input.value);
      const payload = await hubRest<unknown>('/api/env', {
        method: 'PUT',
        body: { key, value, ...(await profileVaultWriteOptions(supervisor)) },
        ...hubProfileScope(input.profile),
      });
      const { ok } = parseOriaCoreOkReceipt(payload, 'env-var set');
      if (!ok) throw new Error('Oria Core rejected the env-var save');
      return { ok: true };
    },
    async deleteEnvVar(_ownerId, input) {
      const key = validateEnvVarKey(input.key);
      const payload = await hubRest<unknown>('/api/env', {
        method: 'DELETE',
        body: { key, ...(await profileVaultWriteOptions(supervisor)) },
        ...hubProfileScope(input.profile),
      });
      const { ok } = parseOriaCoreOkReceipt(payload, 'env-var delete');
      if (!ok) throw new Error('Oria Core rejected the env-var delete');
      return { ok: true };
    },
    async revealEnvVar(_ownerId, input) {
      const key = validateEnvVarKey(input.key);
      const payload = await hubRest<unknown>('/api/env/reveal', {
        method: 'POST',
        body: { key },
        ...hubProfileScope(input.profile),
      });
      const row = payload as Record<string, unknown>;
      if (typeof row.key !== 'string' || typeof row.value !== 'string') {
        throw new Error('Oria Core returned an invalid env-var reveal');
      }
      return { key: row.key, value: row.value };
    },
    // Ops actions spawn `hermes <op>` directly in the main process (fixed
    // allowlist, no renderer-supplied arguments) so they stay available when
    // the REST sidecar — or the whole gateway — is down. The action identity
    // is already validated at the IPC boundary.
    async startHubOp(_ownerId, input) {
      if (!opsRunner) {
        throw new Error('Oria Core ops actions are not available in this shell');
      }
      return opsRunner.start(input.action);
    },
    async getHubOpStatus(_ownerId, input) {
      if (!opsRunner) {
        throw new Error('Oria Core ops actions are not available in this shell');
      }
      return opsRunner.status(input.action, input.lines);
    },
    async getHubUsageAnalytics(_ownerId, input) {
      const days = Math.max(1, Math.min(Math.floor(input.days) || 30, 365));
      const payload = await hubRest<unknown>(
        `/api/analytics/usage?days=${days}`,
        hubProfileScope(input.profile)
      );
      return parseOriaCoreUsageAnalyticsPayload(payload);
    },
    async listSlashCommands(_ownerId, input) {
      // The session-less catalog otherwise uses the gateway's launch profile.
      let profile = input.profile;
      if (!profile) {
        const active = await supervisor
          .request<{ active?: string }>('newcc.profiles.active.get', {})
          .catch((error) => {
            if (error instanceof OriaCoreShutdownError) throw error;
            return null;
          });
        profile = active?.active ?? null;
      }
      const params = profile ? { profile } : {};
      const payload = object(await supervisor.request('commands.catalog', params));
      return parseOriaCoreSlashCatalogPayload(payload);
    },
    async listWorkspaceFiles(ownerId, input) {
      const sessionId = input.sessionId;
      requireOwner(ownerId, sessionId);
      const cwd = sessionCwds.get(sessionId);
      if (!cwd) throw new Error(`Oria Core session ${sessionId} has no native cwd`);
      const prefix = typeof input.prefix === 'string' ? input.prefix : '';
      return listSessionWorkspaceFiles(cwd, prefix);
    },
    async toggleHubSkill(_ownerId, input) {
      const name = hubDetailName(input.name, 'skill');
      const payload = await hubMutation<unknown>('/api/skills/toggle', {
        method: 'PUT',
        body: { name, enabled: input.enabled },
        ...hubProfileScope(input.profile),
      });
      return parseOriaCoreToggleReceipt(payload, 'skill toggle');
    },
    async deleteLocalSkill(_ownerId, input) {
      const name = hubDetailName(input.name, 'skill');
      const inventoryPayload = await hubRest<unknown>(
        '/api/skills',
        hubProfileScope(input.profile)
      );
      const inventory = parseOriaCoreSkillListPayload(inventoryPayload);
      const skillIndex = inventory.findIndex((candidate) => candidate.name === name);
      if (skillIndex < 0) throw new Error(`Skill '${name}' was not found`);
      const authoritativeProvenance = object(
        (inventoryPayload as unknown[])[skillIndex]
      ).provenance;
      if (authoritativeProvenance !== 'agent') {
        throw new Error('Only Agent or Oria Core-learned skills can be deleted');
      }
      const payload = await hubMutation<unknown>('/api/learning/node', {
        method: 'DELETE',
        body: { id: name, ...(input.profile ? { profile: input.profile } : {}) },
      });
      const { ok } = parseOriaCoreOkReceipt(payload, 'local skill delete');
      const row = object(payload);
      const message = typeof row.message === 'string' ? row.message : '';
      if (!ok) throw new Error(message || `Failed to delete skill '${name}'`);
      return { ok, message };
    },
    async localizeSkillDescriptions(_ownerId, input) {
      return localizeSkillDescriptions(input);
    },
    async listHubSkillSources(_ownerId, input) {
      const payload = await hubRest<unknown>('/api/skills/hub/sources', {
        ...hubProfileScope(input.profile),
        // On a cold cache the engine fetches the index (15s per request,
        // one possible decoding retry) before it can serve a stale fallback.
        timeoutMs: hubHubTimeoutMs,
      });
      return parseOriaCoreSkillHubSourcesPayload(payload);
    },
    async searchSkillsHub(_ownerId, input) {
      const params = new URLSearchParams({ q: input.q });
      if (input.source) params.set('source', input.source);
      if (input.limit !== undefined) {
        params.set('limit', String(Math.min(Math.max(Math.floor(input.limit), 1), 50)));
      }
      const payload = await hubRest<unknown>(`/api/skills/hub/search?${params.toString()}`, {
        ...hubProfileScope(input.profile),
        timeoutMs: hubHubTimeoutMs,
      });
      return parseOriaCoreSkillHubSearchPayload(payload);
    },
    async previewSkillHub(_ownerId, input) {
      const identifier = hubDetailName(input.identifier, 'skill hub identifier');
      const payload = await hubRest<unknown>(
        `/api/skills/hub/preview?identifier=${encodeURIComponent(identifier)}`,
        {
          ...hubProfileScope(input.profile),
          timeoutMs: hubHubTimeoutMs,
        }
      );
      return parseOriaCoreSkillHubPreviewPayload(payload);
    },
    async scanSkillHub(_ownerId, input) {
      const identifier = hubDetailName(input.identifier, 'skill hub identifier');
      const payload = await hubRest<unknown>(
        `/api/skills/hub/scan?identifier=${encodeURIComponent(identifier)}`,
        {
          ...hubProfileScope(input.profile),
          timeoutMs: hubHubTimeoutMs,
        }
      );
      return parseOriaCoreSkillHubScanPayload(payload);
    },
    async installSkillFromHub(_ownerId, input) {
      const identifier = hubDetailName(input.identifier, 'skill hub identifier');
      const payload = await hubMutation<unknown>('/api/skills/hub/install', {
        body: { identifier },
        ...hubProfileScope(input.profile),
      });
      return parseOriaCoreHubActionPayload(payload);
    },
    async uninstallSkillFromHub(_ownerId, input) {
      const name = hubDetailName(input.name, 'skill');
      const payload = await hubMutation<unknown>('/api/skills/hub/uninstall', {
        body: { name },
        ...hubProfileScope(input.profile),
      });
      return parseOriaCoreHubActionPayload(payload);
    },
    async updateSkillsFromHub(_ownerId, input) {
      const payload = await hubMutation<unknown>('/api/skills/hub/update', {
        body: {},
        ...hubProfileScope(input.profile),
      });
      return parseOriaCoreHubActionPayload(payload);
    },
    async getCronDeliveryTargets(_ownerId, input) {
      const payload = await hubRest<unknown>('/api/cron/delivery-targets', {
        ...hubProfileScope(input.profile),
      });
      return parseOriaCoreCronDeliveryTargetListPayload(payload);
    },
    async createHubCronJob(_ownerId, input) {
      const payload = await hubMutation<unknown>('/api/cron/jobs', {
        body: input.payload,
        ...hubProfileScope(input.profile),
      });
      return parseOriaCoreCronJobPayload(payload);
    },
    async updateHubCronJob(_ownerId, input) {
      const jobId = hubDetailName(input.id, 'cron job');
      const payload = await hubMutation<unknown>(`/api/cron/jobs/${encodeURIComponent(jobId)}`, {
        method: 'PUT',
        body: { updates: input.updates },
        ...hubProfileScope(input.profile),
      });
      return parseOriaCoreCronJobPayload(payload);
    },
    async pauseHubCronJob(_ownerId, input) {
      const jobId = hubDetailName(input.id, 'cron job');
      const payload = await hubMutation<unknown>(
        `/api/cron/jobs/${encodeURIComponent(jobId)}/pause`,
        hubProfileScope(input.profile)
      );
      return parseOriaCoreCronJobPayload(payload);
    },
    async resumeHubCronJob(_ownerId, input) {
      const jobId = hubDetailName(input.id, 'cron job');
      const payload = await hubMutation<unknown>(
        `/api/cron/jobs/${encodeURIComponent(jobId)}/resume`,
        hubProfileScope(input.profile)
      );
      return parseOriaCoreCronJobPayload(payload);
    },
    async triggerHubCronJob(_ownerId, input) {
      const jobId = hubDetailName(input.id, 'cron job');
      const payload = await hubMutation<unknown>(
        `/api/cron/jobs/${encodeURIComponent(jobId)}/trigger`,
        hubProfileScope(input.profile)
      );
      return parseOriaCoreCronJobPayload(payload);
    },
    async runOncePausedHubCronJob(_ownerId, input) {
      const jobId = hubDetailName(input.id, 'cron job');
      // Dedicated route: an older kernel must reject it rather than resume the schedule.
      let payload: unknown;
      try {
        payload = await hubMutation<unknown>(
          `/api/cron/jobs/${encodeURIComponent(jobId)}/run-once-paused`,
          hubProfileScope(input.profile)
        );
      } catch (cause) {
        if (!(cause instanceof OriaCoreRestError) || cause.status !== 404) throw cause;
        throw new Error(
          'Task unavailable or this engine does not support running a paused routine once. Refresh the task list.',
          { cause }
        );
      }
      const job = parseOriaCoreCronJobPayload(payload);
      if (job.id !== jobId) {
        throw new Error('Oria Core returned a different cron job for the paused run-once request');
      }
      if (job.enabled !== false) {
        throw new Error('Oria Core resumed the schedule during a paused run-once request');
      }
      return job;
    },
    async redeliverHubCronJob(_ownerId, input) {
      const jobId = hubDetailName(input.id, 'cron job');
      const executionId = input.executionId.trim();
      if (!executionId || executionId.length > 256) {
        throw new Error('Invalid Oria Core cron job execution id');
      }
      const payload = await hubMutation<unknown>(
        `/api/cron/jobs/${encodeURIComponent(jobId)}/redeliver`,
        { body: { execution_id: executionId }, profile: input.profile ?? 'default' }
      );
      return parseOriaCoreCronJobPayload(payload);
    },
    async deleteHubCronJob(_ownerId, input) {
      const jobId = hubDetailName(input.id, 'cron job');
      const payload = await hubMutation<unknown>(`/api/cron/jobs/${encodeURIComponent(jobId)}`, {
        method: 'DELETE',
        ...hubProfileScope(input.profile),
      });
      return parseOriaCoreOkReceipt(payload, 'cron job delete');
    },
    async getAutomationBlueprints(_ownerId, input) {
      const payload = await hubRest<unknown>('/api/cron/blueprints', {
        ...hubProfileScope(input.profile),
      });
      return parseOriaCoreAutomationBlueprintsPayload(payload);
    },
    async instantiateAutomationBlueprint(_ownerId, input) {
      const blueprint = hubDetailName(input.blueprint, 'automation blueprint');
      const profile = input.profile ?? 'default';
      const payload = await hubMutation<unknown>(
        `/api/cron/blueprints/instantiate?profile=${encodeURIComponent(profile)}`,
        {
          body: { blueprint, values: input.values },
        }
      );
      return parseOriaCoreCronJobPayload(payload);
    },
    async addHubMcpServer(_ownerId, { profile, ...body }) {
      await hubMutation('/api/mcp/servers', { body, ...hubProfileScope(profile) });
      reloadMcp();
    },
    async removeHubMcpServer(_ownerId, input) {
      const name = hubDetailName(input.name, 'mcp server');
      if (name === '.' || name === '..' || name.includes('/')) {
        throw new Error('Invalid MCP server name.');
      }
      const payload = await hubMutation<unknown>(`/api/mcp/servers/${encodeURIComponent(name)}`, {
        method: 'DELETE',
        ...hubProfileScope(input.profile),
      });
      const result = parseOriaCoreOkReceipt(payload, 'mcp server remove');
      if (result.ok) reloadMcp();
      return result;
    },
    async testMcpServer(_ownerId, input) {
      const name = hubDetailName(input.name, 'mcp server');
      const payload = await hubMutation<unknown>(
        `/api/mcp/servers/${encodeURIComponent(name)}/test`,
        {
          body: {},
          ...hubProfileScope(input.profile),
          timeoutMs: hubMutationTimeoutMs,
        }
      );
      return parseOriaCoreMcpTestPayload(payload);
    },
    async setMcpServerEnabled(_ownerId, input) {
      const name = hubDetailName(input.name, 'mcp server');
      const payload = await hubMutation<unknown>(
        `/api/mcp/servers/${encodeURIComponent(name)}/enabled`,
        {
          method: 'PUT',
          body: { enabled: input.enabled },
          ...hubProfileScope(input.profile),
        }
      );
      const result = parseOriaCoreToggleReceipt(payload, 'mcp server enabled');
      if (result.ok) reloadMcp();
      return result;
    },
    async installHubMcpEntry(_ownerId, input) {
      const name = hubDetailName(input.name, 'mcp catalog entry');
      const payload = await hubMutation<unknown>('/api/mcp/catalog/install', {
        body: {
          name,
          env: input.env,
          enable: true,
          ...(input.browserSignIn && { browser_sign_in: true }),
        },
        ...hubProfileScope(input.profile),
        timeoutMs: hubMutationTimeoutMs,
      });
      const result = parseOriaCoreMcpCatalogInstallPayload(payload);
      if (result.ok) {
        if (result.background && result.action) {
          backgroundMcpInstalls.add(operationKey(input.profile, result.action));
        } else {
          reloadMcp();
        }
      }
      return result;
    },
    async authMcpServer(_ownerId, input) {
      const name = hubDetailName(input.name, 'mcp server');
      const payload = await hubMutation<unknown>(
        `/api/mcp/servers/${encodeURIComponent(name)}/auth`,
        {
          body: {},
          ...hubProfileScope(input.profile),
          timeoutMs: hubMutationTimeoutMs,
        }
      );
      return parseOAuthFlow(payload, input.profile);
    },
    async getMcpOAuthFlow(_ownerId, input) {
      const flowId = hubDetailName(input.flowId, 'mcp oauth flow');
      const payload = await hubRest<unknown>(
        `/api/mcp/oauth/flows/${encodeURIComponent(flowId)}`,
        hubProfileScope(input.profile)
      );
      return parseOAuthFlow(payload, input.profile);
    },
    async resetHubMemory(_ownerId, input) {
      const payload = await hubMutation<unknown>('/api/memory/reset', {
        body: { target: input.target },
        ...hubProfileScope(input.profile),
      });
      return parseOriaCoreMemoryResetReceipt(payload);
    },
    async startMemoryProviderOAuth(_ownerId, input) {
      const provider = hubDetailName(input.provider, 'memory provider');
      const payload = await hubMutation<unknown>(
        `/api/memory/providers/${encodeURIComponent(provider)}/oauth/start`,
        {
          body: {},
          ...hubProfileScope(input.profile),
        }
      );
      return parseOriaCoreMemoryProviderOAuthStatusPayload(payload);
    },
    async getMemoryProviderOAuthStatus(_ownerId, input) {
      const provider = hubDetailName(input.provider, 'memory provider');
      const payload = await hubRest<unknown>(
        `/api/memory/providers/${encodeURIComponent(provider)}/oauth/status`,
        hubProfileScope(input.profile)
      );
      return parseOriaCoreMemoryProviderOAuthStatusPayload(payload);
    },
    async enableHubWebhooks(_ownerId, input) {
      const payload = await hubMutation<unknown>('/api/webhooks/enable', {
        body: {},
        ...hubProfileScope(input.profile),
      });
      return parseOriaCoreWebhookEnableResponsePayload(payload);
    },
    async createHubWebhook(_ownerId, input) {
      const name = hubDetailName(input.payload.name, 'webhook route')
        .toLowerCase()
        .replaceAll(' ', '-');
      const payload = await hubMutation<unknown>('/api/webhooks', {
        body: {
          name,
          description: input.payload.description,
          events: input.payload.events,
          prompt: input.payload.prompt,
          skills: input.payload.skills,
          deliver: input.payload.deliver,
          deliver_only: input.payload.deliverOnly,
          deliver_chat_id: input.payload.deliverChatId,
        },
        ...hubProfileScope(input.profile),
      });
      return parseOriaCoreWebhookCreateResponsePayload(payload);
    },
    async deleteHubWebhook(_ownerId, input) {
      const name = hubDetailName(input.name, 'webhook route');
      const payload = await hubMutation<unknown>(`/api/webhooks/${encodeURIComponent(name)}`, {
        method: 'DELETE',
        ...hubProfileScope(input.profile),
      });
      return parseOriaCoreOkReceipt(payload, 'webhook delete');
    },
    async setHubWebhookEnabled(_ownerId, input) {
      const name = hubDetailName(input.name, 'webhook route');
      const payload = await hubMutation<unknown>(
        `/api/webhooks/${encodeURIComponent(name)}/enabled`,
        {
          method: 'PUT',
          body: { enabled: input.enabled },
          ...hubProfileScope(input.profile),
        }
      );
      return parseOriaCoreToggleReceipt(payload, 'webhook enabled');
    },
    async getCuratorStatus(_ownerId, input) {
      const payload = await hubRest<unknown>('/api/curator', hubProfileScope(input.profile));
      return parseOriaCoreCuratorStatusPayload(payload);
    },
    async setCuratorPaused(_ownerId, input) {
      const payload = await hubMutation<unknown>('/api/curator/paused', {
        method: 'PUT',
        body: { paused: input.paused },
        ...hubProfileScope(input.profile),
      });
      return parseOriaCorePausedReceipt(payload, 'curator paused');
    },
    async runCurator(_ownerId, input) {
      const payload = await hubMutation<unknown>('/api/curator/run', {
        body: {},
        ...hubProfileScope(input.profile),
      });
      return parseOriaCoreHubActionPayload(payload);
    },
    async getHubActionStatus(_ownerId, input) {
      const name = hubDetailName(input.name, 'hub action');
      const lines = Math.min(Math.max(Math.floor(input.lines ?? 200), 1), 2_000);
      const payload = await hubRest<unknown>(
        `/api/actions/${encodeURIComponent(name)}/status?lines=${lines}`,
        hubProfileScope(input.profile)
      );
      const status = parseOriaCoreHubActionStatusPayload(payload);
      if (
        !status.running &&
        status.exitCode !== null &&
        backgroundMcpInstalls.delete(operationKey(input.profile, name))
      ) {
        if (status.exitCode === 0) reloadMcp();
      }
      return status;
    },
    async restartOriaCoreGateway(_ownerId) {
      const payload = await hubMutation<unknown>('/api/gateway/restart', {});
      return parseOriaCoreHubActionPayload(payload);
    },
    async getTerminalBackends(_ownerId, input) {
      const payload = await hubRest<unknown>(
        '/api/tools/terminal/backends',
        hubProfileScope(input.profile)
      );
      return parseOriaCoreTerminalBackendStatePayload(payload);
    },
    async selectTerminalBackend(_ownerId, input) {
      const backend = hubDetailName(input.backend, 'terminal backend').toLowerCase();
      // A settings slice may be writing a snapshot that still contains the old backend.
      return serializeConfigWrite(input.profile, async () => {
        const payload = await hubRest<unknown>('/api/tools/terminal/backend', {
          method: 'PUT',
          body: { backend },
          ...hubProfileScope(input.profile),
        });
        return parseOriaCoreTerminalBackendSelectPayload(payload, backend);
      });
    },
    async listToolsets(_ownerId, input) {
      const payload = await hubRest<unknown>('/api/tools/toolsets', hubProfileScope(input.profile));
      return parseOriaCoreToolsetListPayload(payload);
    },
    async setToolsetEnabled(_ownerId, input) {
      const name = hubDetailName(input.name, 'toolset');
      const payload = await hubRest<unknown>(`/api/tools/toolsets/${encodeURIComponent(name)}`, {
        method: 'PUT',
        body: { enabled: input.enabled },
        ...hubProfileScope(input.profile),
      });
      const result = parseOriaCoreToolsetTogglePayload(payload, name);
      onCapabilityChanged?.('config.changed');
      return result;
    },
    async getToolsetConfig(_ownerId, input) {
      const name = hubDetailName(input.name, 'toolset');
      const payload = await hubRest<unknown>(
        `/api/tools/toolsets/${encodeURIComponent(name)}/config`,
        hubProfileScope(input.profile)
      );
      return parseOriaCoreToolsetConfigPayload(payload, name);
    },
    async selectToolsetProvider(_ownerId, input) {
      const name = hubDetailName(input.name, 'toolset');
      const provider = hubDetailName(input.provider, 'toolset provider');
      const payload = await hubRest<unknown>(
        `/api/tools/toolsets/${encodeURIComponent(name)}/provider`,
        {
          method: 'PUT',
          body: {
            provider,
            ...(input.capability ? { capability: input.capability } : {}),
          },
          ...hubProfileScope(input.profile),
        }
      );
      const result = parseOriaCoreToolsetProviderSelectPayload(payload, name, provider);
      onCapabilityChanged?.('config.changed');
      return result;
    },
    async getToolsetModels(_ownerId, input) {
      const name = hubDetailName(input.name, 'toolset');
      const query = input.provider ? `?provider=${encodeURIComponent(input.provider)}` : '';
      const payload = await hubRest<unknown>(
        `/api/tools/toolsets/${encodeURIComponent(name)}/models${query}`,
        hubProfileScope(input.profile)
      );
      return parseOriaCoreToolsetModelsPayload(payload, name);
    },
    async selectToolsetModel(_ownerId, input) {
      const name = hubDetailName(input.name, 'toolset');
      const model = hubDetailName(input.model, 'toolset model');
      const payload = await hubRest<unknown>(
        `/api/tools/toolsets/${encodeURIComponent(name)}/model`,
        {
          method: 'PUT',
          body: {
            model,
            ...(input.provider ? { provider: input.provider } : {}),
          },
          ...hubProfileScope(input.profile),
        }
      );
      const result = parseOriaCoreToolsetModelSelectPayload(payload, name, model);
      onCapabilityChanged?.('config.changed');
      return result;
    },
    async getOriaCoreWorkspaceConfig(_ownerId, input) {
      const payload = await hubRest<unknown>('/api/config', hubProfileScope(input.profile));
      return {
        profile: input.profile,
        values: parseOriaCoreWorkspaceConfigPayload(payload),
      };
    },
    async saveOriaCoreWorkspaceConfig(_ownerId, input) {
      // GET current → merge the validated declared-key patch → PUT the merged
      // record, so keys outside this slice are never clobbered. The patch is
      // validated fail-closed before any request leaves the process.
      const validatedPatch = parseOriaCoreWorkspaceConfigPatch(input.patch);
      return serializeConfigWrite(input.profile, async () => {
        const current = await hubRest<unknown>('/api/config', hubProfileScope(input.profile));
        const merged = applyOriaCoreWorkspaceConfigPatch(current, validatedPatch);
        const values = parseOriaCoreWorkspaceConfigPayload(merged);
        const receipt = await hubRest<unknown>('/api/config', {
          method: 'PUT',
          body: { config: merged },
          ...hubProfileScope(input.profile),
        });
        const { ok } = parseOriaCoreOkReceipt(receipt, 'workspace config save');
        if (!ok) {
          throw new Error('Oria Core rejected the workspace config save');
        }
        return { ok: true, values };
      });
    },
    async getChatConfig(_ownerId, input) {
      const payload = await hubRest<unknown>('/api/config', hubProfileScope(input.profile));
      return {
        profile: input.profile,
        values: parseOriaCoreChatConfigPayload(payload),
      };
    },
    async saveChatConfig(_ownerId, input) {
      // GET current → merge the validated declared-key patch → PUT the merged
      // record, so keys outside this slice are never clobbered. The patch is
      // validated fail-closed before any request leaves the process.
      const validatedPatch = parseOriaCoreChatConfigPatch(input.patch);
      return serializeConfigWrite(input.profile, async () => {
        const current = await hubRest<unknown>('/api/config', hubProfileScope(input.profile));
        const merged = applyOriaCoreChatConfigPatch(current, validatedPatch);
        const receipt = await hubRest<unknown>('/api/config', {
          method: 'PUT',
          body: { config: merged },
          ...hubProfileScope(input.profile),
        });
        const { ok } = parseOriaCoreOkReceipt(receipt, 'chat config save');
        if (!ok) {
          throw new Error('Oria Core rejected the chat config save');
        }
        return { ok: true, values: parseOriaCoreChatConfigPayload(merged) };
      });
    },
    async getSafetyConfig(_ownerId, input) {
      const payload = await hubRest<unknown>('/api/config', hubProfileScope(input.profile));
      return {
        profile: input.profile,
        values: parseOriaCoreSafetyConfigPayload(payload),
      };
    },
    async saveSafetyConfig(_ownerId, input) {
      // GET current → merge the validated declared-key patch → PUT the merged
      // record, so keys outside this slice are never clobbered. The patch is
      // validated fail-closed before any request leaves the process.
      const validatedPatch = parseOriaCoreSafetyConfigPatch(input.patch);
      return serializeConfigWrite(input.profile, async () => {
        const current = await hubRest<unknown>('/api/config', hubProfileScope(input.profile));
        const merged = applyOriaCoreSafetyConfigPatch(current, validatedPatch);
        const receipt = await hubRest<unknown>('/api/config', {
          method: 'PUT',
          body: { config: merged },
          ...hubProfileScope(input.profile),
        });
        const { ok } = parseOriaCoreOkReceipt(receipt, 'safety config save');
        if (!ok) {
          throw new Error('Oria Core rejected the safety config save');
        }
        const values = parseOriaCoreSafetyConfigPayload(merged);
        if (validatedPatch.executionPolicy === undefined) return { ok: true, values };
        const activeProfile =
          input.profile === undefined
            ? undefined
            : object(await supervisor.request('newcc.profiles.active.get', {}).catch(() => null))
                .active;
        if (input.profile === undefined || activeProfile === runtimeProfile(input.profile)) {
          await syncRunModeFromExecutionPolicy(values.executionPolicy ?? 'balanced');
        }
        return { ok: true, values };
      });
    },
    async getMemoryConfig(_ownerId, input) {
      const payload = await hubRest<unknown>('/api/config', hubProfileScope(input.profile));
      return {
        profile: input.profile,
        values: parseOriaCoreMemoryConfigPayload(payload),
      };
    },
    async saveMemoryConfig(_ownerId, input) {
      // GET current → merge the validated declared-key patch → PUT the merged
      // record, so keys outside this slice are never clobbered. The patch is
      // validated fail-closed before any request leaves the process.
      const validatedPatch = parseOriaCoreMemoryConfigPatch(input.patch);
      return serializeConfigWrite(input.profile, async () => {
        const current = await hubRest<unknown>('/api/config', hubProfileScope(input.profile));
        const merged = applyOriaCoreMemoryConfigPatch(current, validatedPatch);
        const receipt = await hubRest<unknown>('/api/config', {
          method: 'PUT',
          body: { config: merged },
          ...hubProfileScope(input.profile),
        });
        const { ok } = parseOriaCoreOkReceipt(receipt, 'memory config save');
        if (!ok) {
          throw new Error('Oria Core rejected the memory config save');
        }
        return { ok: true, values: parseOriaCoreMemoryConfigPayload(merged) };
      });
    },
    async getAdvancedConfig(_ownerId, input) {
      const payload = await hubRest<unknown>('/api/config', hubProfileScope(input.profile));
      return {
        profile: input.profile,
        values: parseOriaCoreAdvancedConfigPayload(payload),
      };
    },
    async saveAdvancedConfig(_ownerId, input) {
      // GET current → merge the validated declared-key patch → PUT the merged
      // record, so keys outside this slice are never clobbered. The patch is
      // validated fail-closed before any request leaves the process.
      const validatedPatch = parseOriaCoreAdvancedConfigPatch(input.patch);
      return serializeConfigWrite(input.profile, async () => {
        const current = await hubRest<unknown>('/api/config', hubProfileScope(input.profile));
        const merged = applyOriaCoreAdvancedConfigPatch(current, validatedPatch);
        const receipt = await hubRest<unknown>('/api/config', {
          method: 'PUT',
          body: { config: merged },
          ...hubProfileScope(input.profile),
        });
        const { ok } = parseOriaCoreOkReceipt(receipt, 'advanced config save');
        if (!ok) {
          throw new Error('Oria Core rejected the advanced config save');
        }
        return { ok: true, values: parseOriaCoreAdvancedConfigPayload(merged) };
      });
    },
    async getStarmapGraph(_ownerId, input) {
      const payload = await hubRest<unknown>('/api/learning/graph', hubProfileScope(input.profile));
      return {
        profile: input.profile,
        graph: parseOriaCoreStarmapGraphPayload(payload),
      };
    },
  };
}

import { OriaCoreShutdownError } from './shutdown-error';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { MESSAGING_SDK_PLATFORMS, unmanagedMessagingSdk } from './messaging-sdk';
import { type OriaCoreRpcMethod } from './protocol';
import { type OriaCoreUpstreamProfileSummary } from './profile-adapter';
import { parseOriaCoreOkReceipt } from './capability-hubs';
import { parseOriaCoreSafetyConfigPayload } from './safety-config';
import { syncRunModeFromExecutionPolicy } from '../tool-registry/service';
import type { OriaCoreHubRestRequest } from './service-rest';
import type {
  OriaCoreProjectRenameInput,
  OriaCoreProjectSummary,
  OriaCoreProfileDescription,
  OriaCoreProfileConfigureResult,
  OriaCoreRuntimeService,
  OriaCoreSupervisorPort,
} from './service-types';
import {
  object,
  nullableString,
  runtimeProfileName,
  publicProfile,
  runtimeProfile,
  profileCreateInput,
  strictObject,
  requiredBoolean,
  profileCatalogEntry,
  profileCatalog,
  messagingCatalog,
  messagingInputProfile,
  messagingPlatformTarget,
  messagingRestartInput,
  messagingUpdateInput,
  messagingPairingInput,
  messagingMutationReceipt,
  messagingTestReceipt,
  messagingPairingCatalog,
  pairingApprovalReceipt,
  pairingRevokeReceipt,
  profileContextState,
  requiredString,
  stringValue,
  projectRef,
  projectSummary,
  projectParams,
} from './service-parsers';

type OriaCoreProfileService = Pick<
  OriaCoreRuntimeService,
  | 'listProjects'
  | 'listProfiles'
  | 'getProfileContext'
  | 'setActiveProfile'
  | 'getProfileCatalog'
  | 'describeProfile'
  | 'configureProfile'
  | 'listMessagingPlatforms'
  | 'updateMessagingPlatform'
  | 'restartMessagingPlatform'
  | 'testMessagingPlatform'
  | 'listMessagingPairings'
  | 'approveMessagingPairing'
  | 'revokeMessagingPairing'
  | 'createProfile'
  | 'renameProfile'
  | 'deleteProfile'
  | 'getProfileSoul'
  | 'setProfileSoul'
  | 'importProfile'
  | 'exportProfile'
  | 'upsertProjectPath'
  | 'renameProject'
  | 'removeProject'
  | 'resolveProject'
>;

function editorProfileName(profile: string | null): string {
  if (profile === null || (typeof profile === 'string' && !profile.trim())) return 'default';
  if (typeof profile !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(profile)) {
    throw new Error('Invalid Profile editor input');
  }
  return profile;
}

const textField = (value: unknown): string => (typeof value === 'string' ? value : '');

function profileReasoningEffort(value: unknown): OriaCoreProfileDescription['reasoningEffort'] {
  if (value === undefined || value === null) return value;
  if (
    typeof value === 'string' &&
    ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'].includes(value)
  ) {
    return value as NonNullable<OriaCoreProfileDescription['reasoningEffort']>;
  }
  throw new Error('Oria Core returned an invalid Profile reasoning effort');
}

function namedToggles(value: unknown): Array<{ name: string; enabled: boolean }> {
  return (Array.isArray(value) ? value : [])
    .map(object)
    .filter((entry) => typeof entry.name === 'string' && entry.name.length > 0)
    .map((entry) => ({ name: entry.name as string, enabled: entry.enabled === true }));
}

let mirrorActiveProfilePluginSkills: (() => Promise<void>) | undefined;

export function configureActiveProfilePluginSkills(mirror: () => Promise<void>): void {
  mirrorActiveProfilePluginSkills = mirror;
}

export function createOriaCoreProfileService({
  supervisor,
  requestVoid,
  parseProfileListResponse,
  selectMessagingProfile,
  notifyProfilesChanged = () => undefined,
  hubRest,
}: {
  supervisor: OriaCoreSupervisorPort;
  requestVoid: (method: OriaCoreRpcMethod, params: Record<string, unknown>) => Promise<void>;
  parseProfileListResponse: (value: unknown) => OriaCoreUpstreamProfileSummary[];
  selectMessagingProfile?: (ownerId: number, nextProfile: string) => void;
  notifyProfilesChanged?: () => void;
  hubRest?: OriaCoreHubRestRequest;
}): OriaCoreProfileService {
  let profileMutationTail: Promise<void> = Promise.resolve();

  const serializeProfileMutation = <T>(operation: () => Promise<T>): Promise<T> => {
    const result = profileMutationTail.then(operation, operation);
    profileMutationTail = result.then(
      () => undefined,
      () => undefined
    );
    return result;
  };

  return {
    async listProjects(_ownerId, profile) {
      const response = object(
        await supervisor.request('projects.tree', profile === undefined ? {} : { profile })
      );
      return (Array.isArray(response.projects) ? response.projects : [])
        .map(projectSummary)
        .filter((value): value is OriaCoreProjectSummary => value !== null);
    },
    async listProfiles(_ownerId) {
      const profiles = parseProfileListResponse(await supervisor.request('profiles.list', {}));
      return profiles.filter((profile) => !profile.isDefault).map((profile) => profile.id);
    },
    async getProfileContext(_ownerId) {
      const profiles = parseProfileListResponse(await supervisor.request('profiles.list', {}));
      const active = await supervisor.request('newcc.profiles.active.get', {});
      return profileContextState(profiles, active);
    },
    setActiveProfile(ownerId, input) {
      return serializeProfileMutation(async () => {
        const requested = runtimeProfile(input.profile);
        selectMessagingProfile?.(ownerId, requested);
        const ack = object(
          await supervisor.request('newcc.profiles.active.set', { profile: requested })
        );
        const active = runtimeProfileName(ack.active, 'active profile acknowledgement');
        if (active !== requested) {
          throw new Error('Oria Core returned a mismatched active profile acknowledgement');
        }
        await Promise.all([
          (async () => {
            if (!hubRest) return;
            const config = await hubRest<unknown>('/api/config', { profile: active });
            const { executionPolicy } = parseOriaCoreSafetyConfigPayload(config);
            await syncRunModeFromExecutionPolicy(executionPolicy ?? 'balanced');
          })().catch((error) => {
            if (!(error instanceof OriaCoreShutdownError))
              console.warn('[Oria Core] Could not hydrate Electron Run Mode.');
          }),
          mirrorActiveProfilePluginSkills?.().catch(() =>
            console.warn('[Oria Core] Could not synchronize active profile plugin skills.')
          ),
        ]);
        return this.getProfileContext(ownerId);
      });
    },
    async getProfileCatalog(_ownerId) {
      const profiles = profileCatalog(await supervisor.request('newcc.profiles.catalog', {}));
      const activeResponse = strictObject(
        await supervisor.request('newcc.profiles.active.get', {}),
        ['active'],
        'active Profile acknowledgement'
      );
      const active = runtimeProfileName(activeResponse.active, 'active Profile acknowledgement');
      if (!profiles.some((profile) => runtimeProfile(profile.profile) === active)) {
        throw new Error('Oria Core returned an invalid Profile catalog');
      }
      return { activeProfile: publicProfile(active), profiles };
    },
    async describeProfile(_ownerId, input): Promise<OriaCoreProfileDescription> {
      const name = editorProfileName(input.profile);
      const response = object(await supervisor.request('profiles.describe', { name }));
      const model = object(response.model);
      let reasoningEffort = profileReasoningEffort(response.reasoning_effort);
      if (reasoningEffort == null && hubRest) {
        const config = object(
          await hubRest<unknown>('/api/config?include_defaults=false', { profile: name })
        );
        reasoningEffort = profileReasoningEffort(object(config.agent).reasoning_effort);
      }
      return {
        name: textField(response.name) || name,
        description: textField(response.description),
        soul: textField(response.soul),
        model: { provider: textField(model.provider), default: textField(model.default) },
        ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
        skills: namedToggles(response.skills),
        toolsets: namedToggles(response.toolsets),
        toolsetsPinned: response.toolsets_pinned === true,
        mcpServers: (Array.isArray(response.mcp_servers) ? response.mcp_servers : [])
          .map(object)
          .filter((entry) => typeof entry.name === 'string' && entry.name.length > 0)
          .map((entry) => ({
            name: entry.name as string,
            enabled: entry.enabled === true,
            transport: textField(entry.transport),
          })),
      };
    },
    configureProfile(_ownerId, input) {
      return serializeProfileMutation(async (): Promise<OriaCoreProfileConfigureResult> => {
        const params: Record<string, unknown> = { name: editorProfileName(input.profile) };
        if (input.reasoningEffort !== undefined && !hubRest) {
          throw new Error('Oria Core Profile reasoning config is not available in this shell');
        }
        const fields = {
          description: 'description',
          soul: 'soul',
          model: 'model',
          provider: 'provider',
          disabledSkills: 'disabled_skills',
          enabledToolsets: 'enabled_toolsets',
          enabledMcpServers: 'enabled_mcp_servers',
          confirmExpensiveModel: 'confirm_expensive_model',
        } as const;
        for (const key of Object.keys(fields) as Array<keyof typeof fields>) {
          if (input[key] !== undefined) params[fields[key]] = input[key];
        }
        // Upstream profiles.configure ignores reasoning_effort. A reasoning-only
        // change uses the config endpoint without issuing a no-op editor RPC.
        const response =
          Object.keys(params).length > 1 || input.reasoningEffort === undefined
            ? object(await supervisor.request('profiles.configure', params))
            : { ok: true, applied: {} };
        const applied = response.applied;
        if (!applied || typeof applied !== 'object' || Array.isArray(applied)) {
          throw new Error('Oria Core returned an invalid Profile configure applied receipt');
        }
        const result: OriaCoreProfileConfigureResult = {
          ok: requiredBoolean(response.ok, 'Profile configure receipt.ok'),
          applied: Object.fromEntries(
            Object.entries(applied).map(([key, value]) => [
              key,
              requiredBoolean(value, `Profile configure applied.${key}`),
            ])
          ),
          ...(response.confirm_required === undefined
            ? {}
            : {
                confirmRequired: requiredBoolean(
                  response.confirm_required,
                  'Profile model confirmation'
                ),
              }),
          ...(response.confirm_message === undefined
            ? {}
            : {
                confirmMessage: stringValue(
                  response.confirm_message,
                  'Profile model confirmation message'
                ),
              }),
        };
        if (input.reasoningEffort !== undefined && hubRest) {
          try {
            const receipt = await hubRest<unknown>('/api/config', {
              method: 'PUT',
              profile: params.name as string,
              // Native PUT deep-merges into the current config. Send only this
              // leaf so concurrent model, fallback and agent edits survive.
              body: { config: { agent: { reasoning_effort: input.reasoningEffort } } },
            });
            if (!parseOriaCoreOkReceipt(receipt, 'Profile reasoning save').ok) {
              throw new Error('Oria Core rejected the Profile reasoning save');
            }
            result.applied.reasoning = true;
          } catch (error) {
            // The native editor may already have applied other sections.
            if (Object.values(result.applied).some(Boolean)) notifyProfilesChanged();
            throw error;
          }
        }
        // Native configure applies sections independently, including before a model confirmation.
        if ((result.ok && !result.confirmRequired) || Object.values(result.applied).some(Boolean)) {
          notifyProfilesChanged();
        }
        return result;
      });
    },
    async listMessagingPlatforms(_ownerId, input) {
      const requested = runtimeProfile(input.profile);
      selectMessagingProfile?.(_ownerId, requested);
      const [response, dependencies] = await Promise.all([
        supervisor.request('messaging.platforms.list', { profile: requested }).catch(() => {
          throw new Error('Could not load Agent channel inventory');
        }),
        supervisor.getMessagingDependencies?.([...MESSAGING_SDK_PLATFORMS]),
      ]);
      const catalog = messagingCatalog(response, requested);
      if (dependencies) {
        catalog.platforms = catalog.platforms.map((platform) => ({
          ...platform,
          dependencies: Object.hasOwn(dependencies, platform.id)
            ? dependencies[platform.id]
            : unmanagedMessagingSdk(),
        }));
      }
      return catalog;
    },
    async updateMessagingPlatform(_ownerId, input) {
      const parsed = messagingUpdateInput(input);
      const requested = runtimeProfile(parsed.profile);
      return serializeProfileMutation(async () => {
        const failure = parsed.installDependencies
          ? 'Could not install SDK and connect Agent channel'
          : 'Could not update Agent channel';
        const request = async (method: OriaCoreRpcMethod, params: Record<string, unknown>) => {
          try {
            return await supervisor.request(method, params);
          } catch {
            // Never forward credential-bearing RPC errors.
            throw new Error(failure);
          }
        };
        if (parsed.installDependencies) {
          // Validate the exact Profile/platform before any installation. Only
          // the main-process allowlist decides which locked packages to add.
          const catalog = messagingCatalog(
            await request('messaging.platforms.list', { profile: requested }),
            requested
          );
          if (!catalog.platforms.some((platform) => platform.id === parsed.platformId)) {
            throw new Error(failure);
          }
          try {
            if (!supervisor.installMessagingDependencies) throw new Error(failure);
            const status = await supervisor.installMessagingDependencies(parsed.platformId);
            if (!status.ready) throw new Error(failure);
          } catch {
            // Installer stdout/stderr and local paths stay in the main process.
            throw new Error(failure);
          }
        }
        const response = await request('messaging.platforms.update', {
          profile: requested,
          platform_id: parsed.platformId,
          enabled: parsed.installDependencies ? true : parsed.enabled,
          fields: parsed.fields,
          clear_fields: parsed.clearFields,
        });
        const receipt = messagingMutationReceipt(response, requested, parsed.platformId);
        if (parsed.installDependencies) {
          const restarted = messagingMutationReceipt(
            await request('messaging.gateway.restart', {
              profile: requested,
              platform_id: parsed.platformId,
              generation: receipt.generation,
            }),
            requested,
            parsed.platformId
          );
          if (restarted.generation !== receipt.generation) {
            throw new Error('Oria Core returned a mismatched messaging restart acknowledgement');
          }
        }
        return receipt;
      });
    },
    async restartMessagingPlatform(_ownerId, input) {
      const parsed = messagingRestartInput(input);
      const requested = runtimeProfile(parsed.profile);
      let response: unknown;
      try {
        response = await supervisor.request('messaging.gateway.restart', {
          profile: requested,
          platform_id: parsed.platformId,
          generation: parsed.generation,
        });
      } catch {
        throw new Error('Could not restart Agent channels');
      }
      const receipt = messagingMutationReceipt(response, requested, parsed.platformId);
      if (receipt.generation !== parsed.generation) {
        throw new Error('Oria Core returned a mismatched messaging restart acknowledgement');
      }
      return receipt;
    },
    async testMessagingPlatform(_ownerId, input) {
      const parsed = messagingPlatformTarget(input);
      const requested = runtimeProfile(parsed.profile);
      let response: unknown;
      try {
        response = await supervisor.request('messaging.platforms.test', {
          profile: requested,
          platform_id: parsed.platformId,
        });
      } catch {
        throw new Error('Could not test Agent channel');
      }
      return messagingTestReceipt(response, requested, parsed.platformId);
    },
    async listMessagingPairings(_ownerId, input) {
      const parsed = messagingInputProfile(
        strictObject(input, ['profile'], 'messaging pairing input').profile
      );
      const requested = runtimeProfile(parsed);
      let response: unknown;
      try {
        response = await supervisor.request('messaging.pairing.list', { profile: requested });
      } catch {
        throw new Error('Could not load Agent channel pairings');
      }
      return messagingPairingCatalog(response, requested);
    },
    async approveMessagingPairing(_ownerId, input) {
      const parsed = messagingPairingInput(input);
      if (!parsed.requestId) throw new Error('Invalid messaging mutation input');
      let response: unknown;
      try {
        response = await supervisor.request('messaging.pairing.approve', {
          profile: runtimeProfile(parsed.profile),
          platform: parsed.platform,
          request_id: parsed.requestId,
          user_id: parsed.userId,
        });
      } catch {
        throw new Error('Could not approve Agent channel pairing');
      }
      return pairingApprovalReceipt(response, parsed);
    },
    async revokeMessagingPairing(_ownerId, input) {
      const parsed = messagingPairingInput(input);
      let response: unknown;
      try {
        response = await supervisor.request('messaging.pairing.revoke', {
          profile: runtimeProfile(parsed.profile),
          platform: parsed.platform,
          user_id: parsed.userId,
        });
      } catch {
        throw new Error('Could not revoke Agent channel pairing');
      }
      return pairingRevokeReceipt(response, parsed);
    },
    createProfile(_ownerId, input) {
      return serializeProfileMutation(async () => {
        const parsed = profileCreateInput(input);
        const { name, cloneFrom, ...optionalFields } = parsed;
        const receipt = object(
          await supervisor.request('profiles.create', {
            name,
            clone_from: cloneFrom,
            ...optionalFields,
          })
        );
        if (receipt.ok !== true) {
          throw new Error('Oria Core returned an invalid Profile create receipt.ok');
        }
        const receiptName = runtimeProfileName(receipt.name, 'Profile create receipt.name');
        const receiptPath = requiredString(receipt.path, 'Profile create receipt.path');
        if (receiptName !== parsed.name) {
          throw new Error('Oria Core returned a mismatched Profile create receipt');
        }
        // Creation is durable even when the following catalog read cannot hydrate it.
        notifyProfilesChanged();
        const catalog = profileCatalog(await supervisor.request('newcc.profiles.catalog', {}));
        const matches = catalog.filter(
          (profile) => runtimeProfile(profile.profile) === receiptName
        );
        if (matches.length === 0) {
          throw new Error(`Oria Core Profile catalog is missing created Profile ${receiptName}`);
        }
        if (matches.length > 1) {
          throw new Error(`Oria Core Profile catalog has duplicate created Profile ${receiptName}`);
        }
        const [profile] = matches;
        if (profile!.path !== receiptPath) {
          throw new Error('Oria Core Profile catalog disagrees with the create receipt path');
        }
        return profile!;
      });
    },
    renameProfile(_ownerId, input) {
      return serializeProfileMutation(async () => {
        const response = strictObject(
          await supervisor.request('newcc.profiles.rename', {
            profile: input.profile,
            new_name: input.newName,
          }),
          ['profile'],
          'Profile rename acknowledgement'
        );
        const renamed = profileCatalogEntry(response.profile);
        if (renamed.profile !== input.newName) {
          throw new Error('Oria Core returned a mismatched Profile rename acknowledgement');
        }
        notifyProfilesChanged();
        return renamed;
      });
    },
    deleteProfile(_ownerId, input) {
      return serializeProfileMutation(async () => {
        const response = strictObject(
          await supervisor.request('newcc.profiles.delete', { profile: input.profile }),
          ['name', 'path'],
          'Profile delete acknowledgement'
        );
        const deleted = runtimeProfileName(response.name, 'Profile delete acknowledgement');
        requiredString(response.path, 'Profile delete path');
        if (deleted !== input.profile) {
          throw new Error('Oria Core returned a mismatched Profile delete acknowledgement');
        }
        notifyProfilesChanged();
        return { deletedProfile: deleted };
      });
    },
    async getProfileSoul(_ownerId, input) {
      const requested = runtimeProfile(input.profile);
      const response = strictObject(
        await supervisor.request('newcc.profiles.soul.get', { profile: requested }),
        ['profile', 'content', 'exists'],
        'Profile SOUL acknowledgement'
      );
      const acknowledged = runtimeProfileName(response.profile, 'Profile SOUL acknowledgement');
      const content = stringValue(response.content, 'Profile SOUL content');
      const exists = requiredBoolean(response.exists, 'Profile SOUL existence flag');
      if (acknowledged !== requested) {
        throw new Error('Oria Core returned a mismatched Profile SOUL acknowledgement');
      }
      return { content, exists };
    },
    setProfileSoul(_ownerId, input) {
      return serializeProfileMutation(async () => {
        const requested = runtimeProfile(input.profile);
        const response = strictObject(
          await supervisor.request('newcc.profiles.soul.set', {
            profile: requested,
            content: input.content,
          }),
          ['profile', 'content'],
          'Profile SOUL acknowledgement'
        );
        if (response.profile !== requested || response.content !== input.content) {
          throw new Error('Oria Core returned a mismatched Profile SOUL acknowledgement');
        }
        return { ok: true as const };
      });
    },
    importProfile(_ownerId, archivePath) {
      return serializeProfileMutation(async () => {
        const response = strictObject(
          await supervisor.request('newcc.profiles.import', {
            archive_path: archivePath,
            name: null,
          }),
          ['profile'],
          'Profile import acknowledgement'
        );
        return profileCatalogEntry(response.profile);
      });
    },
    async exportProfile(_ownerId, input) {
      const response = strictObject(
        await supervisor.request('newcc.profiles.export', {
          profile: runtimeProfile(input.profile),
          output_path: input.outputPath,
        }),
        ['path'],
        'Profile export acknowledgement'
      );
      const filePath = requiredString(response.path, 'Profile export path');
      if (filePath !== input.outputPath) {
        throw new Error('Oria Core returned a mismatched Profile export acknowledgement');
      }
      return { filePath };
    },
    async upsertProjectPath(_ownerId, input) {
      const response = object(
        await supervisor.request('projects.path.upsert', {
          path: input.path,
          profile: input.profile,
          ...(input.name === undefined ? {} : { name: input.name }),
        })
      );
      const parsed = projectRef(response.project, {
        id: '',
        path: input.path,
        profile: input.profile,
        isAuto: false,
      });
      if (!parsed) throw new Error('Oria Core returned an invalid project');
      return parsed;
    },
    async renameProject(_ownerId, input: OriaCoreProjectRenameInput) {
      const response = object(
        await supervisor.request('projects.rename', { ...projectParams(input), name: input.name })
      );
      const parsed = projectRef(response.project, input);
      if (!parsed) throw new Error('Oria Core returned an invalid project');
      return parsed;
    },
    async removeProject(_ownerId, ref) {
      await requestVoid('projects.remove', projectParams(ref));
    },
    async resolveProject(_ownerId, ref) {
      const response = object(await supervisor.request('projects.resolve', projectParams(ref)));
      if (
        typeof response.project_id !== 'string' ||
        typeof response.root !== 'string' ||
        typeof response.is_auto !== 'boolean'
      ) {
        throw new Error('Oria Core returned an invalid project resolution');
      }
      if (!path.isAbsolute(response.root) || !(await stat(response.root)).isDirectory()) {
        throw new Error('Oria Core project root must be an existing absolute directory');
      }
      return {
        profile: nullableString(response.profile),
        isAuto: response.is_auto,
        projectId: response.project_id,
        root: response.root,
      };
    },
  };
}

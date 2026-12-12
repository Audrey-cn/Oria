/**
 * Profile catalog mock data and profile-related mock handlers for the dev preview runtime.
 * Extracted from handlers.ts for maintainability.
 */

import { browserProfileCreateName } from './handlers-browser';
import type { ElectronApi } from './state';

type ProfileDescription = Awaited<ReturnType<ElectronApi['oriaCore']['describeProfile']>>;
type ProfileConfigureInput = Parameters<ElectronApi['oriaCore']['configureProfile']>[0];
type ProfileConfigureResult = Awaited<ReturnType<ElectronApi['oriaCore']['configureProfile']>>;

/**
 * Returns the profile-related subset of the mock `hermes` API object.
 * Spread into the full `hermes` definition inside `createMockApi`.
 */
export function createProfileMockHandlers(notifyProfilesChanged: () => void = () => undefined) {
  const descriptions = new Map<string, ProfileDescription>();
  const describeProfile = async ({
    profile,
  }: {
    profile: string | null;
  }): Promise<ProfileDescription> => {
    const name = profile?.trim() || 'default';
    return structuredClone(
      descriptions.get(name) ?? {
        name,
        description: '',
        soul: '',
        model: { provider: '', default: '' },
        skills: [],
        toolsets: [],
        toolsetsPinned: false,
        mcpServers: [],
      }
    );
  };
  return {
    describeProfile,
    configureProfile: async (input: ProfileConfigureInput): Promise<ProfileConfigureResult> => {
      const snapshot = await describeProfile(input);
      const applied: Record<string, boolean> = {};
      if (input.description !== undefined) {
        snapshot.description = input.description;
        applied.description = true;
      }
      if (input.soul !== undefined) {
        snapshot.soul = input.soul;
        applied.soul = true;
      }
      if (input.model !== undefined && input.provider !== undefined) {
        snapshot.model = { provider: input.provider, default: input.model };
        applied.model = true;
      }
      if (input.reasoningEffort !== undefined) {
        snapshot.reasoningEffort = input.reasoningEffort;
        applied.reasoning = true;
      }
      if (input.disabledSkills !== undefined) {
        snapshot.skills = snapshot.skills.map((skill) => ({
          ...skill,
          enabled: !input.disabledSkills!.includes(skill.name),
        }));
        applied.skills = true;
      }
      if (input.enabledToolsets !== undefined) {
        snapshot.toolsets = input.enabledToolsets.map((name) => ({ name, enabled: true }));
        snapshot.toolsetsPinned = input.enabledToolsets.length > 0;
        applied.toolsets = true;
      }
      if (input.enabledMcpServers !== undefined) {
        snapshot.mcpServers = input.enabledMcpServers.map((name) => ({
          name,
          enabled: true,
          transport: 'stdio',
        }));
        applied.mcp_servers = true;
      }
      descriptions.set(snapshot.name, snapshot);
      notifyProfilesChanged();
      return { ok: true, applied };
    },
    listSessions: async ({ archived: _archived = 'exclude' } = {}) => {
      const now = Date.now();
      return [
        {
          id: '20260901_105711_53abb8',
          title: '只读验证今日流失预警概览',
          source: 'cli',
          model: 'deepseek-v4-flash',
          started_at: now - 3600000,
          updated_at: now - 1800000,
          message_count: 12,
          archived_at: null,
        },
        {
          id: '20260831_083425_db2720',
          title: '检查模型是否多模态并汇报',
          source: 'cli',
          model: 'deepseek-v4-flash',
          started_at: now - 86400000,
          updated_at: now - 82800000,
          message_count: 8,
          archived_at: null,
        },
        {
          id: '20260831_083208_01ffe0',
          title: '检查并测试多模态能力',
          source: 'cli',
          model: 'deepseek-v4-flash',
          started_at: now - 86500000,
          updated_at: now - 83000000,
          message_count: 15,
          archived_at: null,
        },
        {
          id: '20260831_080438_b8f945',
          title: '判断是否需要升级运行时',
          source: 'cli',
          model: 'deepseek-v4-flash',
          started_at: now - 87000000,
          updated_at: now - 84000000,
          message_count: 6,
          archived_at: null,
        },
        {
          id: '20260831_074018_90aeed',
          title: '友好问候 #6',
          source: 'cli',
          model: 'deepseek-v4-flash',
          started_at: now - 88000000,
          updated_at: now - 85000000,
          message_count: 3,
          archived_at: null,
        },
      ];
    },
    listProfiles: async () => [],
    getProfileContext: async () => ({
      activeProfile: null,
      profiles: [
        { name: 'Default', profile: null, isDefault: true },
        { name: 'Work', profile: 'work', isDefault: false },
      ],
    }),
    setActiveProfile: async ({ profile }: { profile: string | null }) => ({
      activeProfile: profile,
      profiles: [
        { name: 'Default', profile: null, isDefault: true },
        { name: 'Work', profile: 'work', isDefault: false },
      ],
    }),
    getProfileCatalog: async () => ({
      activeProfile: null,
      profiles: [
        {
          name: 'Default',
          profile: null,
          isDefault: true,
          path: '/browser-mock/oria-core/default',
          gatewayRunning: false,
          model: null,
          provider: null,
          skillCount: 0,
          description: '',
          descriptionAuto: false,
        },
      ],
    }),
    listMessagingPlatforms: async ({ profile }: { profile: string | null }) => ({
      profile,
      platforms: [
        {
          id: 'feishu',
          name: 'Feishu',
          enabled: true,
          configured: true,
          state: 'connected',
          gatewayRunning: true,
          errorMessage: null,
          restartGeneration: null,
          fields: [
            {
              key: 'FEISHU_APP_ID',
              label: 'App ID',
              description: 'Feishu 应用 App ID',
              required: true,
              advanced: false,
              isSet: true,
            },
            {
              key: 'FEISHU_APP_SECRET',
              label: 'App Secret',
              description: 'Feishu 应用密钥',
              required: true,
              advanced: false,
              isSet: true,
            },
          ],
        },
        {
          id: 'telegram',
          name: 'Telegram',
          enabled: true,
          configured: false,
          state: null,
          gatewayRunning: true,
          errorMessage: null,
          restartGeneration: null,
          fields: [
            {
              key: 'TELEGRAM_BOT_TOKEN',
              label: 'Bot token',
              description: '来自 @BotFather 的 bot token',
              required: true,
              advanced: false,
              isSet: false,
            },
            {
              key: 'TELEGRAM_PROXY',
              label: 'Proxy',
              description: '可选代理地址',
              required: false,
              advanced: true,
              isSet: false,
            },
          ],
        },
        {
          id: 'discord',
          name: 'Discord',
          enabled: false,
          configured: false,
          state: null,
          gatewayRunning: false,
          errorMessage: null,
          restartGeneration: null,
          fields: [],
        },
      ],
      pendingPairingCount: 1,
    }),
    updateMessagingPlatform: async ({
      profile,
      platformId,
    }: {
      profile: string | null;
      platformId: string;
    }) => ({
      ok: true as const,
      profile,
      platformId,
      generation: '0000000000000001',
    }),
    restartMessagingPlatform: async ({
      profile,
      platformId,
      generation,
    }: {
      profile: string | null;
      platformId: string;
      generation: string;
    }) => ({
      ok: true as const,
      profile,
      platformId,
      generation,
    }),
    testMessagingPlatform: async ({
      profile,
      platformId,
    }: {
      profile: string | null;
      platformId: string;
    }) => ({
      ok: true,
      profile,
      platformId,
      state: 'connected',
      message: 'Channel is connected.',
    }),
    listMessagingPairings: async ({ profile }: { profile: string | null }) => ({
      profile,
      pending: [
        {
          profile,
          platform: 'telegram',
          requestId: 'fixture-pairing-request-1',
          userId: 'fixture-user-1',
          userName: 'Fixture User',
        },
      ],
      approved: [],
    }),
    approveMessagingPairing: async ({
      profile,
      platform,
      requestId,
      userId,
    }: {
      profile: string | null;
      platform: string;
      requestId: string;
      userId: string;
    }) => ({
      ok: true as const,
      profile,
      platform,
      requestId,
      userId,
    }),
    revokeMessagingPairing: async ({
      profile,
      platform,
      userId,
    }: {
      profile: string | null;
      platform: string;
      userId: string;
    }) => ({
      ok: true as const,
      profile,
      platform,
      userId,
    }),
    createProfile: async (input: unknown) => {
      const name = browserProfileCreateName(input);
      const fields = input as {
        description?: string;
        soul?: string;
        model?: string;
        provider?: string;
      };
      descriptions.set(name, {
        ...(await describeProfile({ profile: name })),
        description: fields.description ?? '',
        soul: fields.soul ?? '',
        model: { provider: fields.provider ?? '', default: fields.model ?? '' },
      });
      notifyProfilesChanged();
      return {
        name,
        profile: name,
        isDefault: false,
        path: `/browser-mock/oria-core/profiles/${name}`,
        gatewayRunning: false,
        model: fields.model ?? null,
        provider: fields.provider ?? null,
        skillCount: 0,
        description: fields.description ?? '',
        descriptionAuto: false,
      };
    },
    renameProfile: async ({ profile, newName }: { profile: string; newName: string }) => {
      descriptions.set(newName, { ...(await describeProfile({ profile })), name: newName });
      descriptions.delete(profile);
      notifyProfilesChanged();
      return {
        name: newName,
        profile: newName,
        isDefault: false,
        path: `/browser-mock/oria-core/profiles/${newName}`,
        gatewayRunning: false,
        model: null,
        provider: null,
        skillCount: 0,
        description: '',
        descriptionAuto: false,
      };
    },
    deleteProfile: async ({ profile }: { profile: string }) => {
      descriptions.delete(profile);
      notifyProfilesChanged();
      return { deletedProfile: profile };
    },
    getProfileSoul: async () => ({ content: '', exists: false }),
    setProfileSoul: async () => ({ ok: true as const }),
    importProfile: async () => ({ cancelled: true, profile: null }),
    exportProfile: async () => ({ cancelled: true, filePath: null }),
    preflightCopyProfileModels: async ({ providers }: { providers: string[] }) => ({
      providers: providers.map((provider) => ({
        provider,
        ok: false,
        credentialEffect: 'requires_auth' as const,
        error: 'Profile model copy requires the Oria desktop app.',
      })),
      continuousSync: false,
    }),
    copyProfileModels: async ({ providers }: { providers: string[] }) => ({
      providers: providers.map((provider) => ({
        provider,
        ok: false,
        credentialEffect: 'requires_auth' as const,
        error: 'Profile model copy requires the Oria desktop app.',
      })),
      continuousSync: false,
    }),
    repairSessionModelIdentity: async ({
      profile,
      sessionId,
      provider,
    }: {
      profile: string | null;
      sessionId: string;
      provider: string;
    }) => ({
      status: 'repaired' as const,
      profile,
      sessionId,
      provider,
      model: 'browser-mock-model',
    }),
    prepareProfileHandoff: async () => {
      throw new Error('Profile handoffs require the Oria desktop app.');
    },
    cancelProfileHandoff: async () => undefined,
    commitProfileHandoff: async () => {
      throw new Error('Profile handoffs require the Oria desktop app.');
    },
    listProfileHandoffWorkflows: async () => ({ workflows: [], handoffs: [], tombstones: [] }),
    reconcileProfileHandoffs: async () => ({ repaired: [], recoveryRequired: [] }),
    renameProfileHandoffWorkflow: async () => undefined,
    archiveProfileHandoffWorkflow: async () => undefined,
    recordProfileHandoffTombstone: async ({ sessionId }: { sessionId: string }) => ({
      profile: null,
      storedSessionId: sessionId,
      title: null,
      recordedAt: null,
    }),
  };
}

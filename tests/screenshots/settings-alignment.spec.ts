import { expect, test, type Page } from '@playwright/test';
import { resolveSettingsDestination } from '../../src/widgets/settings-shell/model/catalog';
import { settingsPageFor } from '../../src/widgets/settings-shell/model/settings-pages';

// Preserve the reference layout's reserved gutter regardless of host scrollbar preference.
test.use({
  launchOptions: { args: ['--disable-features=OverlayScrollbar,FluentOverlayScrollbar'] },
});

const BROWSER_RUNTIME_STORAGE_KEY = 'new-cc-browser-runtime-mock-v1';
const SETTINGS_STORAGE_KEY = 'new-cc-settings';
const SETTINGS_COMPACT_BREAKPOINT = 560;

type SettingsRoute =
  | 'general'
  | 'appearance'
  | 'notifications'
  | 'shortcuts'
  | 'data-privacy'
  | 'about'
  | 'skills-plugins'
  | 'mcp'
  | 'browser'
  | 'computer-use'
  | 'agent-channels'
  | 'git'
  | 'worktrees'
  | 'usage'
  | 'voice'
  | 'automations'
  | 'models'
  | 'engines-routing'
  | 'permissions'
  | 'memory-context'
  | 'projects-workspaces'
  | 'environments'
  | 'terminal-execution'
  | 'archived-chats'
  | 'diagnostics'
  | 'logs'
  | 'ssh'
  | 'artifacts'
  | 'pocket-server'
  | 'maintenance';
type SkillsFixtureMode = 'ready' | 'loading' | 'empty' | 'error-retry';
type ArchiveFixtureMode = 'grouped' | 'empty' | 'error';
type LogsFixtureMode = 'ready' | 'loading' | 'empty' | 'error';

interface SettingsGeometry {
  pageMaxWidth: number;
  /** Actual rendered content-column width (max-width applies to content; the
   *  page padding sits OUTSIDE the column on the scroll container). */
  pageContentWidth: number;
  /** Padding on the page element itself — 0 under the content-width contract. */
  pagePaddingLeft: number;
  /** Page padding on the scroll container (outside the max-width column). */
  shellPaddingLeft: number;
  headerBottomGap: number;
  sectionGap: number;
  navRowHeight: number;
  cardRadius: number;
}

interface SettingsFixtureOptions {
  language: 'en' | 'zh';
  theme: 'light' | 'dark';
  skillsMode?: SkillsFixtureMode;
  marketplaceMode?: 'empty' | 'short';
  draftMode?: 'unavailable' | 'memory-ready' | 'oria-core-settings';
  archiveMode?: ArchiveFixtureMode;
  logsMode?: LogsFixtureMode;
  sshAvailable?: boolean;
  enginesRoutingAvailable?: boolean;
}

interface ProviderConfigCall {
  providerId: string;
  providerType?: string;
  apiKey?: string;
}

interface ProviderConfigCaptureWindow {
  __settingsProviderConfigCalls: ProviderConfigCall[];
}

const settingsRoutes: readonly SettingsRoute[] = [
  'general',
  'appearance',
  'voice',
  'shortcuts',
  'usage',
  'data-privacy',
  'about',
  'skills-plugins',
  'mcp',
  'browser',
  'computer-use',
  'agent-channels',
  'git',
  'worktrees',
  'automations',
  'models',
  'permissions',
  'memory-context',
  'projects-workspaces',
  'environments',
  'terminal-execution',
  'archived-chats',
  'diagnostics',
  'logs',
];

const skillFixture = [
  {
    name: 'code-review',
    description: 'Review changes with deterministic local quality checks.',
    category: 'engineering',
    enabled: true,
    usage: 18,
    provenance: 'bundled' as const,
  },
  {
    name: 'release-notes',
    description: 'Prepare concise release notes from committed changes.',
    category: 'productivity',
    enabled: true,
    usage: 7,
    provenance: 'hub' as const,
  },
  {
    name: 'learned-release-check',
    description: 'A skill learned by Hermes for release verification.',
    category: 'automation',
    enabled: false,
    usage: 2,
    provenance: 'agent' as const,
  },
];

function browserRuntimeFixture(archiveMode: ArchiveFixtureMode = 'grouped') {
  return {
    sessions:
      archiveMode === 'empty'
        ? []
        : [
            {
              id: 'settings-archived-new-cc-1',
              title: 'Settings alignment archive',
              description: 'Deterministic archived conversation for visual verification.',
              updated_at: '2026-08-20T08:00:00.000Z',
              mode: 'auto',
              project_id: 'project-new-cc',
              workspace_root: '/fixtures/New-cc',
              workspace_kind: 'project',
              session_kind: 'root',
              parent_session_id: null,
              archived_at: '2026-08-20T09:00:00.000Z',
              pinned: 0,
            },
            {
              id: 'settings-archived-new-cc-2',
              title: 'Provider migration follow-up',
              description: 'Second archive in the same project.',
              updated_at: '2026-08-19T08:00:00.000Z',
              mode: 'auto',
              project_id: 'project-new-cc',
              workspace_root: '/fixtures/New-cc',
              workspace_kind: 'project',
              session_kind: 'root',
              parent_session_id: null,
              archived_at: '2026-08-19T09:00:00.000Z',
              pinned: 0,
            },
            {
              id: 'settings-archived-runtime',
              title: 'Runtime diagnostics cleanup',
              description: 'Archived from the runtime fixture project.',
              updated_at: '2026-08-18T08:00:00.000Z',
              mode: 'auto',
              project_id: 'project-runtime',
              workspace_root: '/fixtures/runtime',
              workspace_kind: 'project',
              session_kind: 'root',
              parent_session_id: null,
              archived_at: '2026-08-18T09:00:00.000Z',
              pinned: 0,
            },
            {
              id: 'settings-archived-projectless',
              title: 'Projectless support thread',
              description: 'Archived without a project binding.',
              updated_at: '2026-08-17T08:00:00.000Z',
              mode: 'auto',
              project_id: null,
              workspace_root: null,
              workspace_kind: 'projectless',
              session_kind: 'root',
              parent_session_id: null,
              archived_at: '2026-08-17T09:00:00.000Z',
              pinned: 0,
            },
          ],
    messages: [],
    projects: [],
    runEvents: [],
    automations: [],
  };
}

async function installSettingsFixture(page: Page, options: SettingsFixtureOptions) {
  await page.addInitScript(
    ({ browserKey, settingsKey, state, fixtureOptions, skills }) => {
      window.localStorage.setItem(browserKey, JSON.stringify(state));
      window.localStorage.setItem(
        settingsKey,
        JSON.stringify({
          runMode: 'standard',
          language: fixtureOptions.language,
          theme: fixtureOptions.theme,
          reduceMotion: true,
        })
      );
      window.localStorage.setItem('new-cc-language-default-migrated-v1', '1');

      Object.assign(window, {
        __settingsSkillsFixtureMode: fixtureOptions.skillsMode,
        __settingsMarketplaceFixtureMode: fixtureOptions.marketplaceMode,
        __settingsSkillsFixture: skills,
        __settingsEnvRefreshShouldFail: false,
        __settingsArchiveFixtureMode: fixtureOptions.archiveMode,
        __settingsLogsFixtureMode: fixtureOptions.logsMode,
      });
      Object.defineProperty(window, 'electronAPI', {
        configurable: true,
        get: () => undefined,
        set: (api: Window['electronAPI']) => {
          const fixtureWindow = window as unknown as ProviderConfigCaptureWindow;
          fixtureWindow.__settingsProviderConfigCalls = [];
          if (!api.modelSettings || !api.logger || !api.computerUse) {
            throw new Error(
              'Settings fixture requires the browser model, logger and computer-use APIs'
            );
          }
          const setProviderConfig = api.modelSettings.setProviderConfig;
          api.modelSettings.setProviderConfig = async (update) => {
            fixtureWindow.__settingsProviderConfigCalls.push({
              providerId: update.providerId,
              ...(update.providerType ? { providerType: update.providerType } : {}),
              ...(update.apiKey ? { apiKey: update.apiKey } : {}),
            });
            return setProviderConfig(update);
          };
          if (fixtureOptions.enginesRoutingAvailable) {
            if (!api.cliAgentBot) throw new Error('Missing browser CLI agent fixture');
            api.cliAgentBot = {
              ...api.cliAgentBot,
              detect: async () => [
                {
                  engine: 'codex-cli',
                  available: true,
                  version: '0.140.0',
                  path: '/usr/local/bin/codex',
                },
                {
                  engine: 'claude-code',
                  available: true,
                  version: '2.1.0',
                  path: '/usr/local/bin/claude',
                },
              ],
              getRoutingPolicy: async () => ({
                routingEnabled: true,
                engines: {
                  'codex-cli': { authMode: 'local-native' },
                  'claude-code': { authMode: 'local-native' },
                  'antigravity-cli': { authMode: 'local-native' },
                  'grok-cli': { authMode: 'local-native' },
                },
                slots: {
                  architecture: { engine: 'oria-core', model: 'default' },
                  frontend: { engine: 'claude-code', model: 'default' },
                  coding: { engine: 'codex-cli', model: 'default' },
                  docs: { engine: 'oria-core', model: 'default' },
                  fast_utility: { engine: 'oria-core', model: 'default' },
                },
              }),
              saveRoutingPolicy: async (policy) => policy,
              testEngine: async () => ({ ok: true, latencyMs: 38 }),
            };
          }
          if (fixtureOptions.sshAvailable) {
            if (!api.ssh) throw new Error('Missing browser SSH fixture');
            api.ssh = {
              ...api.ssh,
              list: async () => ({ connections: [] }),
              add: async () => undefined,
              update: async () => undefined,
              remove: async () => undefined,
              connect: async () => undefined,
              test: async () => ({ ok: true }),
              disconnect: async () => undefined,
              onStatusChanged: () => () => undefined,
            };
          }
          api.computerUse = {
            ...api.computerUse,
            getState: async () => ({
              isActive: false,
              startedAt: null,
              screenshotUrl: null,
              action: null,
            }),
            onStateChanged: () => () => {},
          };
          api.worktree = {
            ...(api.worktree ?? {}),
            listAll: async () => ({ ok: true, bindings: [] }),
          } as typeof api.worktree;
          api.oriaCore.getHubUsageAnalytics = async (input: {
            profile: string | null;
            days: number;
          }) => {
            // 确定性样例（与 src/dev mock 同构，种子固定可回归）
            const period = Math.max(1, Math.min(input?.days || 180, 365));
            let seed = 20260828;
            const rand = () => {
              seed = (seed * 1664525 + 1013904223) % 4294967296;
              return seed / 4294967296;
            };
            const daily = [];
            const today = new Date();
            for (let i = period - 1; i >= 0; i--) {
              const date = new Date(today);
              date.setDate(date.getDate() - i);
              const dow = (date.getDay() + 6) % 7;
              let base = dow >= 5 ? rand() * 0.25 : 0.25 + rand() * 0.6;
              if (rand() < 0.08) base = Math.min(1, base + 0.45);
              if (rand() < 0.1) base *= 0.15;
              const total = Math.round(base * 42_000_000 + rand() * 3_000_000);
              daily.push({
                day: date.toISOString().slice(0, 10),
                sessions: Math.max(base > 0.02 ? 1 : 0, Math.round(base * 14 + rand() * 2)),
                inputTokens: Math.round(total * 0.72),
                outputTokens: Math.round(total * 0.08),
                cacheReadTokens: Math.round(total * 0.2),
                reasoningTokens: Math.round(total * 0.02),
                apiCalls: Math.max(1, Math.round(base * 60 + rand() * 8)),
                estimatedCost: +((total / 1e6) * 2.7).toFixed(2),
                actualCost: 0,
              });
            }
            const totalTokens = daily.reduce(
              (sum, entry) => sum + entry.inputTokens + entry.outputTokens,
              0
            );
            const totalCost = daily.reduce((sum, entry) => sum + entry.estimatedCost, 0);
            const totalSessions = daily.reduce((sum, entry) => sum + entry.sessions, 0);
            const totalCalls = daily.reduce((sum, entry) => sum + entry.apiCalls, 0);
            return {
              periodDays: period,
              totals: {
                totalSessions,
                totalInput: Math.round(totalTokens * 0.72),
                totalOutput: Math.round(totalTokens * 0.08),
                totalCacheRead: Math.round(totalTokens * 0.2),
                totalReasoning: 0,
                totalApiCalls: totalCalls,
                totalEstimatedCost: +totalCost.toFixed(2),
                totalActualCost: 0,
              },
              daily,
              byModel: [
                { model: 'claude-sonnet-4-5', share: 0.58 },
                { model: 'deepseek-v4-flash', share: 0.24 },
                { model: 'mimo-v2.5', share: 0.12 },
                { model: 'qwen3-max', share: 0.06 },
              ].map((entry) => ({
                model: entry.model,
                sessions: Math.round(totalSessions * entry.share),
                inputTokens: Math.round(totalTokens * 0.72 * entry.share),
                outputTokens: Math.round(totalTokens * 0.08 * entry.share),
                apiCalls: Math.round(totalCalls * entry.share),
                estimatedCost: +(totalCost * entry.share).toFixed(2),
              })),
            };
          };
          if (!navigator.mediaDevices?.enumerateDevices) {
            Object.defineProperty(navigator, 'mediaDevices', {
              configurable: true,
              value: {
                enumerateDevices: async () => [
                  {
                    deviceId: 'fixture-mic',
                    kind: 'audioinput',
                    label: 'Fixture microphone',
                    groupId: 'fixture',
                    toJSON: () => ({}),
                  },
                ],
              },
            });
          }
          api.oriaCore.listHubSkills = async () => {
            const fixtureWindow = window as unknown as {
              __settingsSkillsFixtureMode: SkillsFixtureMode;
              __settingsSkillsFixture: typeof skills;
            };
            if (fixtureWindow.__settingsSkillsFixtureMode === 'loading') {
              return await new Promise<never>(() => {});
            }
            if (fixtureWindow.__settingsSkillsFixtureMode === 'empty') return [];
            if (fixtureWindow.__settingsSkillsFixtureMode === 'error-retry') {
              throw new Error('Deterministic Settings skills failure');
            }
            return fixtureWindow.__settingsSkillsFixture;
          };
          api.oriaCore.searchSemanticArchives = async () => {
            const fixtureWindow = window as unknown as {
              __settingsArchiveFixtureMode: ArchiveFixtureMode;
            };
            if (fixtureWindow.__settingsArchiveFixtureMode === 'error') {
              throw new Error('Deterministic archive search failure');
            }
            return { matchedSessionIds: [], failed: [] };
          };
          api.logger.getRecentLogs = async () => {
            const fixtureWindow = window as unknown as {
              __settingsLogsFixtureMode: LogsFixtureMode;
            };
            if (fixtureWindow.__settingsLogsFixtureMode === 'loading') {
              return await new Promise<never>(() => {});
            }
            if (fixtureWindow.__settingsLogsFixtureMode === 'error') {
              throw new Error('Deterministic log loading failure');
            }
            if (fixtureWindow.__settingsLogsFixtureMode === 'empty') return '';
            return Array.from({ length: 180 }, (_, index) => {
              const level = ['info', 'debug', 'warn', 'error'][index % 4];
              const module = index % 3 === 0 ? 'settings' : index % 3 === 1 ? 'runtime' : 'ipc';
              return `[2026-08-21T12:${String(Math.floor(index / 60)).padStart(2, '0')}:${String(index % 60).padStart(2, '0')}.000Z] [${level}] [${module}] Deterministic log entry ${index + 1}`;
            }).join('\n');
          };
          api.oriaCore.getHubSkillDetail = async ({ name }) => ({
            name,
            content: `# ${name}\n\nDeterministic Settings fixture.`,
            path: `/fixtures/skills/${name}/SKILL.md`,
          });
          api.oriaCore.localizeSkillDescriptions = async ({ entries }) =>
            Object.fromEntries(
              entries.map((entry) => [
                entry.name,
                entry.name.includes('code-review')
                  ? '使用确定性的本地质量检查审查代码变更。'
                  : entry.name.includes('release-notes')
                    ? '根据已提交的变更生成简洁发布说明。'
                    : entry.name.includes('learned-release-check')
                      ? 'Hermes 学习生成的发布验证技能。'
                      : '可下载的市场技能。',
              ])
            );
          api.oriaCore.listHubSkillSources = async () => {
            const fixtureWindow = window as unknown as {
              __settingsMarketplaceFixtureMode: 'empty' | 'short';
            };
            return {
              sources: [
                {
                  id: 'community',
                  label: 'Community fixture',
                  available: true,
                  rateLimited: false,
                  searchable: true,
                },
              ],
              indexAvailable: true,
              featured:
                fixtureWindow.__settingsMarketplaceFixtureMode === 'empty'
                  ? []
                  : [
                      {
                        name: 'workspace-audit',
                        description: 'Audit workspace structure and configuration.',
                        source: 'community',
                        identifier: 'workspace-audit@community',
                        trustLevel: 'trusted',
                        repo: null,
                        tags: ['workspace'],
                      },
                    ],
              installed: {
                'release-notes': {
                  name: 'release-notes',
                  trustLevel: 'trusted',
                  scanVerdict: 'safe',
                },
              },
            };
          };
          api.oriaCore.getHubMcpCatalog = async () => ({
            servers: [
              {
                name: 'filesystem',
                transport: 'stdio',
                command: 'npx',
                args: ['-y', 'fixture-filesystem'],
                url: null,
                enabled: true,
                tools: ['read_file', 'list_directory'],
              },
              {
                name: 'project-search',
                transport: 'http',
                command: null,
                args: [],
                url: 'https://fixture.invalid/mcp',
                enabled: false,
                tools: ['search'],
              },
            ],
            entries: [
              {
                name: 'issue-tracker',
                description: 'Installable issue tracker connector.',
                source: 'fixture-catalog',
                transport: 'http',
                authType: 'oauth',
                installed: false,
                enabled: false,
                needsInstall: false,
                requiredEnv: [],
              },
            ],
            diagnostics: [],
          });
          api.modelSettings.diagnoseProviderDraft = async (update) => ({
            ok: true,
            providerId: update.providerId,
            providerType: update.providerType,
            baseUrl: update.baseUrl,
            attemptedEndpoints: ['models'],
            modelCount: 1,
            models: [{ id: 'fixture-model', name: 'Fixture Model' }],
            latencyMs: 24,
            checkedAt: '2026-08-21T12:00:00.000Z',
          });
          api.oriaCore.listHubCronJobs = async () => [
            {
              id: 'daily-review',
              name: '每日项目回顾',
              prompt: 'Summarize project progress.',
              schedule: { kind: 'cron', expr: '0 9 * * *', display: '每天 09:00' },
              scheduleDisplay: '每天 09:00',
              enabled: true,
              deliver: 'local',
              model: null,
              provider: null,
              workdir: null,
              lastRunAt: null,
              lastError: null,
              nextRunAt: null,
              state: null,
            },
            {
              id: 'weekly-digest',
              name: '每周摘要',
              prompt: 'Summarize the week.',
              schedule: { kind: 'cron', expr: '0 10 * * 5', display: '每周五 10:00' },
              scheduleDisplay: '每周五 10:00',
              enabled: false,
              deliver: 'local',
              model: null,
              provider: null,
              workdir: null,
              lastRunAt: null,
              lastError: null,
              nextRunAt: null,
              state: null,
            },
          ];
          api.oriaCore.getCronDeliveryTargets = async () => [
            { id: 'local', name: '本地', homeTargetSet: true, homeEnvVar: null },
          ];
          api.oriaCore.getAutomationBlueprints = async () => ({
            blueprints: [
              {
                key: 'daily-brief',
                title: '每日简报',
                description: '每天生成项目简报。',
                category: 'productivity',
                tags: ['daily'],
                fields: [],
                command: 'cron add',
                appUrl: '',
              },
            ],
          });
          api.oriaCore.listToolsets = async () => [
            {
              name: 'browser',
              label: '浏览器工具',
              description: '访问网页并提取结构化内容。',
              platform: 'cli',
              platformLabel: '命令行',
              enabled: true,
              available: true,
              configured: true,
              tools: ['browser'],
            },
            {
              name: 'vision',
              label: '视觉理解',
              description: '分析图片和界面截图。',
              platform: 'cli',
              platformLabel: '命令行',
              enabled: false,
              available: true,
              configured: false,
              tools: ['vision'],
            },
          ];
          api.oriaCore.getToolsetConfig = async ({ name }) => ({
            name,
            label: name === 'browser' ? '浏览器工具' : '视觉理解',
            description: name === 'browser' ? '访问网页并提取结构化内容。' : '分析图片和界面截图。',
            hasCategory: true,
            providers: [
              {
                name: 'fixture-cloud',
                isActive: true,
                badge: '',
                tag: '',
                envVars: [],
                postSetup: null,
                requiresNousAuth: false,
                status: 'configured',
                webBackend: null,
                capabilities: [],
              },
            ],
            activeProvider: 'fixture-cloud',
            activeSearchBackend: null,
            activeExtractBackend: null,
          });
          api.oriaCore.getToolsetModels = async ({ name }) => ({
            name,
            hasModels: true,
            provider: 'fixture-cloud',
            plugin: name,
            models: [
              { id: 'fixture-pro', display: 'Fixture Pro', speed: '', strengths: '', price: '' },
            ],
            current: 'fixture-pro',
            default: 'fixture-pro',
          });
          api.oriaCore.listModelOptions = async ({ profile, includeUnconfigured }) => ({
            profile,
            current: { provider: 'fixture-cloud', model: 'fixture-pro' },
            sessionCurrent: null,
            deferred: null,
            refreshedAt: '2026-08-21T12:00:00.000Z',
            providers: [
              {
                slug: 'fixture-cloud',
                name: 'Fixture Cloud',
                source: 'builtin' as const,
                configured: true,
                authenticated: true,
                available: true,
                current: true,
                userDefined: false,
                authKind: 'api_key' as const,
                warning: null,
                models: [
                  {
                    provider: 'fixture-cloud',
                    model: 'fixture-pro',
                    name: 'Fixture Pro',
                    featured: true,
                    supportsFast: true,
                    supportsReasoning: true,
                    contextWindow: 128_000,
                    inputPrice: 1.25,
                    outputPrice: 5,
                    warning: null,
                  },
                ],
              },
              ...(includeUnconfigured
                ? [
                    {
                      slug: 'fixture-local',
                      name: 'Fixture Local',
                      source: 'builtin' as const,
                      configured: false,
                      authenticated: false,
                      available: true,
                      current: false,
                      userDefined: false,
                      authKind: 'local' as const,
                      warning: null,
                      models: [],
                    },
                  ]
                : []),
            ],
          });
          if (fixtureOptions.draftMode !== 'unavailable') {
            const values = {
              memoryEnabled: true,
              userProfileEnabled: true,
              memoryCharLimit: 2200,
              contextEngine: 'compressor' as const,
              compressionEnabled: true,
              compressionThreshold: 0.5,
              compressionTargetRatio: 0.2,
              compressionProtectLastN: 20,
            };
            api.oriaCore.getMemoryConfig = async () => ({ profile: null, values });
            api.oriaCore.saveMemoryConfig = async ({ patch }) => ({
              ok: true,
              values: { ...values, ...patch },
            });
          }
          if (fixtureOptions.draftMode === 'oria-core-settings') {
            let projectDir: string | null = '/fixtures/workspace';
            api.modelSettings.getDefaultProjectDir = async () => ({
              dir: projectDir,
              defaultLabel: '/fixtures/home',
              resolvedCwd: projectDir ?? '/fixtures/home',
            });
            api.modelSettings.pickDefaultProjectDir = async () => {
              const dir = Reflect.get(window, '__settingsPickedDir') as string | undefined;
              return { canceled: !dir, dir: dir ?? null };
            };
            api.modelSettings.setDefaultProjectDir = async (dir) => {
              if (Reflect.get(window, '__settingsSaveGate')) {
                await new Promise<void>((resolve) =>
                  Reflect.set(window, '__settingsSaveResolve', resolve)
                );
              }
              if (Reflect.get(window, '__settingsDirShouldFail'))
                return { ok: false, error: '目录保存失败（确定性测试）' };
              projectDir = dir;
              return { ok: true, dir };
            };
            api.oriaCore.getWorkspaceConfig = async () => ({
              profile: null,
              values: {
                terminalCwd: '/fixtures/workspace',
                deviceAlias: null,
                remoteVncPort: null,
                repoScanEnabled: true,
                dockerImage: 'python:3.12-slim',
                sshHost: '',
                sshUser: '',
                sshPort: 22,
                sshKey: '',
                repoScanRoots: ['/fixtures'],
                repoScanExcludePaths: [],
                codeExecutionMode: 'project',
                persistentShell: true,
                envPassthrough: ['FIXTURE_TOKEN'],
                fileReadMaxChars: 100000,
              },
            });
            api.oriaCore.saveWorkspaceConfig = async ({ profile, patch }) => ({
              ok: true,
              values: { ...(await api.oriaCore.getWorkspaceConfig({ profile })).values, ...patch },
            });
            api.oriaCore.listEnvVars = async () => {
              const fixtureWindow = window as unknown as {
                __settingsEnvRefreshShouldFail: boolean;
                __settingsReleaseEnvRefresh?: () => void;
              };
              if (fixtureWindow.__settingsEnvRefreshShouldFail) {
                await new Promise<void>((resolve) => {
                  fixtureWindow.__settingsReleaseEnvRefresh = resolve;
                });
                throw new Error('凭据刷新失败（确定性测试）');
              }
              return {
                FIXTURE_TOKEN: {
                  advanced: false,
                  category: 'api-key',
                  channelManaged: false,
                  custom: false,
                  description: 'Fixture token',
                  isPassword: true,
                  isSet: true,
                  provider: 'fixture',
                  providerLabel: 'Fixture',
                  redactedValue: '••••••••',
                  tools: [],
                  url: null,
                },
              };
            };
            api.oriaCore.setEnvVar = async () => ({ ok: true });
            api.oriaCore.deleteEnvVar = async () => ({ ok: true });
            api.oriaCore.revealEnvVar = async ({ key }) => ({
              key,
              value: Array.from({ length: 20 }, (_, index) =>
                String.fromCharCode(65 + ((index * 3) % 26))
              ).join(''),
            });
            api.oriaCore.getTerminalBackends = async () => ({
              profile: null,
              active: 'local',
              backends: [
                {
                  name: 'local',
                  label: 'Local',
                  description: 'Deterministic local backend.',
                  detail: '',
                  active: true,
                  status: 'ready',
                },
              ],
            });
            const getAdvanced = api.oriaCore.getAdvancedConfig;
            api.oriaCore.getAdvancedConfig = async (input) => {
              Reflect.set(window, '__settingsAdvancedRead', true);
              return getAdvanced(input);
            };
            api.oriaCore.restartOriaCoreGateway = async () => ({
              ok: true,
              name: 'gateway-restart',
              pid: 4242,
              actionId: 'fixture-restart',
              alreadyRunning: false,
            });
            api.oriaCore.getHubActionStatus = async () => ({
              name: 'gateway-restart',
              running: false,
              exitCode: 0,
              pid: 4242,
              lines: ['Deterministic gateway restart complete.'],
            });
          }
          Object.defineProperty(window, 'electronAPI', {
            configurable: true,
            writable: true,
            value: api,
          });
        },
      });
    },
    {
      browserKey: BROWSER_RUNTIME_STORAGE_KEY,
      settingsKey: SETTINGS_STORAGE_KEY,
      state: browserRuntimeFixture(options.archiveMode),
      fixtureOptions: {
        ...options,
        skillsMode: options.skillsMode ?? 'ready',
        marketplaceMode: options.marketplaceMode ?? 'short',
        draftMode: options.draftMode ?? 'unavailable',
        archiveMode: options.archiveMode ?? 'grouped',
        logsMode: options.logsMode ?? 'ready',
      },
      skills: skillFixture,
    }
  );
}

async function openSettings(page: Page, route: SettingsRoute = 'general') {
  await page.goto('/?mockOriaCore=1');
  await expect(page.locator('[data-oria-core-chat-shell]')).toBeVisible();
  // A compact shell can auto-close its sidebar after the initial mount.
  // The application shortcut works in both compact and desktop layouts.
  await page.keyboard.press('ControlOrMeta+,');
  const settings = page.locator('[data-settings-shell][data-settings-layout="page"]');
  await expect(settings).toBeVisible();
  await navigateSettings(settings, route);
  return settings;
}

async function navigateSettings(settings: ReturnType<Page['locator']>, route: SettingsRoute) {
  // Retained deep-link IDs can point to tabs or disclosures within a page.
  const view = route === 'logs' ? 'diagnostics' : route === 'notifications' ? 'general' : route;
  const owner = settingsPageFor(view);
  const resolvedTrigger =
    owner === 'about'
      ? settings.locator('[data-settings-utility-item="about"]')
      : settings.locator(`[data-settings-nav-item="${owner}"]`);
  const compactBack = settings.locator('[data-settings-compact-back]');
  if (await compactBack.isVisible()) await compactBack.click();
  await expect(resolvedTrigger).toBeVisible();
  await resolvedTrigger.click();
  await expect(settings).toHaveAttribute('data-settings-pane', 'detail');

  const tab = settings.locator(`[data-settings-tab="${resolveSettingsDestination(view).view}"]`);
  if (await tab.count()) {
    await tab.click();
    await expect(tab).toHaveAttribute('aria-selected', 'true');
  }
  if (
    ['worktrees', 'computer-use', 'environments', 'terminal-execution', 'maintenance'].includes(
      view
    )
  ) {
    const section = settings.locator(`details[data-settings-subsection="${view}"]`);
    if ((await section.getAttribute('open')) === null)
      await section.locator('summary').first().click();
  }
  if (view === 'artifacts') {
    await settings.evaluate(() =>
      window.dispatchEvent(new CustomEvent('oria:open-settings', { detail: { view: 'artifacts' } }))
    );
  }
  if (route === 'logs') {
    await settings
      .locator('details > summary')
      .filter({ hasText: /^(应用日志|Application Logs)$/u })
      .click();
    await expect(settings.locator('[data-settings-editor="logs"]')).toBeVisible();
  }
  const target =
    route === 'notifications'
      ? '[data-settings-anchor="notifications"]'
      : view === 'artifacts'
        ? '[data-artifact-filter]'
        : view === 'mcp'
          ? '[data-connector-storefront]'
          : view === 'data-privacy'
            ? '[data-settings-anchor="app-data"]'
            : `[data-settings-view="${view}"]`;
  const content = settings.locator(target).first();
  await expect(content).toBeVisible();
  if (route === 'notifications' || view === 'data-privacy') await content.scrollIntoViewIfNeeded();
  await expect(settings.locator('[data-settings-page]')).toBeVisible();
}

async function readSettingsGeometry(page: Page): Promise<SettingsGeometry> {
  return page.evaluate(() => {
    const pageEl = document.querySelector<HTMLElement>('[data-settings-page]')!;
    const detail = document.querySelector<HTMLElement>('[data-settings-detail]')!;
    const header = document.querySelector<HTMLElement>('[data-settings-page-header]')!;
    const content = document.querySelector<HTMLElement>('[data-settings-page-content]')!;
    const row = document.querySelector<HTMLElement>('[data-settings-nav-item]')!;
    const card = document.querySelector<HTMLElement>('[data-settings-card]')!;
    const pageStyle = getComputedStyle(pageEl);
    const detailStyle = getComputedStyle(detail);
    const headerStyle = getComputedStyle(header);
    const contentStyle = getComputedStyle(content);
    return {
      pageMaxWidth: Number.parseFloat(pageStyle.maxWidth),
      pageContentWidth: pageEl.getBoundingClientRect().width,
      pagePaddingLeft: Number.parseFloat(pageStyle.paddingLeft),
      shellPaddingLeft: Number.parseFloat(detailStyle.paddingLeft),
      headerBottomGap: Number.parseFloat(headerStyle.paddingBottom),
      sectionGap: Number.parseFloat(contentStyle.rowGap),
      navRowHeight: row.getBoundingClientRect().height,
      cardRadius: Number.parseFloat(getComputedStyle(card).borderTopLeftRadius),
    };
  });
}

async function readSettingsPaneVisibility(page: Page) {
  return page.evaluate(() => {
    const shell = document.querySelector<HTMLElement>('[data-settings-shell]')!;
    const directory = document.querySelector<HTMLElement>('[data-settings-directory]')!;
    const detail = document.querySelector<HTMLElement>('[data-settings-detail]')!;
    const visible = (element: HTMLElement) => {
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0;
    };
    return {
      settingsWidth: shell.getBoundingClientRect().width,
      directoryVisible: visible(directory),
      detailVisible: visible(detail),
    };
  });
}

async function readCompactBackVisibility(page: Page) {
  return page.locator('[data-settings-compact-back]').evaluate((element: HTMLElement) => {
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    return {
      display: style.display,
      visible: style.display !== 'none' && style.visibility !== 'hidden' && rect.height > 0,
    };
  });
}

async function assertPaneVisibilityMatchesUsableWidth(page: Page) {
  const panes = await readSettingsPaneVisibility(page);
  const visibleCount = Number(panes.directoryVisible) + Number(panes.detailVisible);
  expect(
    visibleCount,
    `Settings pane visibility must follow usable width: ${JSON.stringify(panes)}`
  ).toBe(panes.settingsWidth < SETTINGS_COMPACT_BREAKPOINT ? 1 : 2);
  return panes;
}

async function resetSettingsScroll(page: Page) {
  await page.evaluate(() => {
    const directory = document.querySelector<HTMLElement>('[data-settings-directory]');
    const scroller = directory?.querySelector<HTMLElement>('.overflow-y-auto');
    if (scroller && scroller.scrollTop !== 0) {
      scroller.scrollTo({ top: 0, left: 0, behavior: 'instant' });
    }
  });
}

async function capture(page: Page, name: string, continueSequence = false) {
  await page.mouse.move(4, 4);
  await resetSettingsScroll(page);
  // Record every state in a sequence. A soft mismatch still fails the test.
  const check = continueSequence ? expect.soft(page) : expect(page);
  await check.toHaveScreenshot(name, { fullPage: false });
}

async function assertModelEditorGeometry(
  settings: ReturnType<Page['locator']>,
  expectedColumns: 1 | 2
) {
  const root = settings.locator('[data-settings-editor="models"]');
  await expect(root).toBeVisible();
  await expect(root.locator('[data-local-settings-page-title="true"]')).toHaveCount(0);
  await expect(settings.locator('[data-settings-page-header] h1')).toHaveCount(1);
  const geometry = await root.evaluate((element: HTMLElement) => {
    const detail = element.closest<HTMLElement>('[data-settings-detail]')!;
    return {
      columns: getComputedStyle(element).gridTemplateColumns.split(/\s+/u).filter(Boolean).length,
      editorOverflow: element.scrollWidth - element.clientWidth,
      detailOverflow: detail.scrollWidth - detail.clientWidth,
    };
  });
  expect(geometry.columns).toBe(expectedColumns);
  expect(geometry.editorOverflow).toBeLessThanOrEqual(1);
  expect(geometry.detailOverflow).toBeLessThanOrEqual(1);
}

async function assertLogsEditorGeometry(settings: ReturnType<Page['locator']>) {
  const root = settings.locator('[data-settings-editor="logs"]');
  const viewport = root.locator('[data-settings-log-viewport]');
  await expect(root).toBeVisible();
  await expect(viewport).toBeVisible();
  await expect(settings.locator('[data-settings-page="normal"]')).toBeVisible();
  await expect(settings.locator('[data-settings-page-header] h1')).toHaveCount(1);
  const geometry = await root.evaluate((element: HTMLElement) => {
    const detail = element.closest<HTMLElement>('[data-settings-detail]')!;
    const logViewport = element.querySelector<HTMLElement>('[data-settings-log-viewport]')!;
    const firstRow = element.querySelector<HTMLElement>('[data-log-entry]')!;
    const viewportRect = logViewport.getBoundingClientRect();
    const firstRowRect = firstRow.getBoundingClientRect();
    const rowHeights = Array.from(element.querySelectorAll<HTMLElement>('[data-log-entry]')).map(
      (row) => row.getBoundingClientRect().height
    );
    return {
      detailOverflow: detail.scrollWidth - detail.clientWidth,
      rootOverflow: element.scrollWidth - element.clientWidth,
      viewportHasVerticalOverflow: logViewport.scrollHeight > logViewport.clientHeight,
      viewportHorizontalOverflow: logViewport.scrollWidth - logViewport.clientWidth,
      viewportScrollLeft: logViewport.scrollLeft,
      firstRowOffsetLeft: firstRowRect.left - viewportRect.left,
      maxRenderedRowHeight: Math.max(...rowHeights),
      renderedRows: element.querySelectorAll('[data-log-entry]').length,
    };
  });
  expect(geometry.detailOverflow).toBeLessThanOrEqual(1);
  expect(geometry.rootOverflow).toBeLessThanOrEqual(1);
  expect(geometry.viewportHasVerticalOverflow).toBe(true);
  expect(geometry.viewportHorizontalOverflow).toBeGreaterThanOrEqual(0);
  expect(geometry.viewportScrollLeft).toBe(0);
  expect(geometry.firstRowOffsetLeft).toBeGreaterThanOrEqual(0);
  expect(geometry.firstRowOffsetLeft).toBeLessThanOrEqual(24);
  expect(geometry.maxRenderedRowHeight).toBeLessThanOrEqual(24);
  expect(geometry.renderedRows).toBeGreaterThan(0);
  expect(geometry.renderedRows).toBeLessThan(180);
}

async function assertCompactProviderReadability(settings: ReturnType<Page['locator']>) {
  const provider = settings.locator('[data-provider-option="fixture-cloud"]');
  if ((await provider.getAttribute('aria-expanded')) !== 'true') await provider.click();
  await expect(provider).toHaveAttribute('aria-expanded', 'true');
  const labels = [
    { locator: settings.getByText('Fixture Cloud', { exact: true }), minWidth: 72, fitText: false },
    {
      locator: settings.getByText('Fixture Cloud · 已连接', { exact: true }),
      minWidth: 72,
      fitText: true,
    },
    { locator: settings.getByText('API Key 已配置', { exact: true }), minWidth: 48, fitText: true },
    { locator: settings.getByText('1 个模型', { exact: true }), minWidth: 32, fitText: true },
    {
      locator: settings.locator('[data-model-provider-health="fixture-cloud"]'),
      minWidth: 28,
      fitText: true,
    },
  ];
  const actions = settings.locator(
    '[data-model-center-test-configured-provider="fixture-cloud"], [data-model-center-delete-provider="fixture-cloud"]'
  );
  await expect(actions).toHaveCount(2);
  for (let index = 0; index < 2; index += 1) await expect(actions.nth(index)).toBeVisible();
  const actionRects = await actions.evaluateAll((elements: HTMLElement[]) =>
    elements.map((element) => {
      const rect = element.getBoundingClientRect();
      return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
    })
  );

  for (const label of labels) {
    await expect(label.locator).toBeVisible();
    const geometry = await label.locator.evaluate((element: HTMLElement) => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      const canvas = document.createElement('canvas');
      const context = canvas.getContext('2d')!;
      context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      const text = element.textContent?.trim() ?? '';
      const letterSpacing = Number.parseFloat(style.letterSpacing) || 0;
      const textWidth =
        context.measureText(text).width + Math.max(0, text.length - 1) * letterSpacing;
      const lineHeight =
        Number.parseFloat(style.lineHeight) || Number.parseFloat(style.fontSize) * 1.2;
      return {
        left: rect.left,
        right: rect.right,
        top: rect.top,
        bottom: rect.bottom,
        width: rect.width,
        height: rect.height,
        textWidth,
        lineHeight,
      };
    });
    const visibleWidth = Math.max(0, Math.min(geometry.right, 640) - Math.max(geometry.left, 0));
    expect(visibleWidth).toBeGreaterThanOrEqual(label.minWidth);
    expect(geometry.height).toBeLessThanOrEqual(geometry.lineHeight * 1.5);
    if (label.fitText) expect(geometry.width + 1).toBeGreaterThanOrEqual(geometry.textWidth);
    for (const action of actionRects) {
      const overlapWidth = Math.max(
        0,
        Math.min(geometry.right, action.right) - Math.max(geometry.left, action.left)
      );
      const overlapHeight = Math.max(
        0,
        Math.min(geometry.bottom, action.bottom) - Math.max(geometry.top, action.top)
      );
      expect(overlapWidth * overlapHeight).toBe(0);
    }
  }
}

async function openCompatibilitySettings(page: Page) {
  await page.goto('/?mockOriaCore=1');
  await expect(page.locator('[data-oria-core-chat-shell]')).toBeVisible();
  await page.evaluate(async () => {
    const modulePath = '/tests/screenshots/fixtures/compatibility-settings-harness.tsx';
    const fixture = (await import(modulePath)) as {
      mountCompatibilitySettingsHarness: () => void;
    };
    fixture.mountCompatibilitySettingsHarness();
  });
  const settings = page.locator(
    '[data-compatibility-settings-harness] [data-settings-shell][data-settings-layout="page"]'
  );
  await expect(settings).toBeVisible();
  return settings;
}

async function fillCredentialSecret(input: ReturnType<Page['locator']>, offset = 0) {
  const length = 18;
  const value = Array.from({ length }, (_, index) =>
    String.fromCharCode(65 + ((index * 11 + offset) % 26))
  ).join('');
  await input.fill(value);
  await expect(input).toHaveAttribute('type', 'password');
  expect(await input.evaluate((element: HTMLInputElement) => element.value.length)).toBe(length);
  expect(
    await input.evaluate((element: HTMLInputElement) => {
      const secret = element.value;
      const serialized = document.documentElement.outerHTML;
      const accessibleStrings = Array.from(document.querySelectorAll<HTMLElement>('*'))
        .flatMap((node) => [node.getAttribute('aria-label'), node.getAttribute('title')])
        .filter(Boolean)
        .join(' ');
      return serialized.includes(secret) || accessibleStrings.includes(secret);
    })
  ).toBe(false);
  return value;
}

async function readProviderConfigCalls(page: Page) {
  return page.evaluate(
    () => (window as unknown as ProviderConfigCaptureWindow).__settingsProviderConfigCalls
  );
}

async function resetProviderConfigCalls(page: Page) {
  await page.evaluate(() => {
    (window as unknown as ProviderConfigCaptureWindow).__settingsProviderConfigCalls = [];
  });
}

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-08-21T12:00:00.000Z'));
});

for (const viewport of [
  { name: 'standard', width: 1440, height: 900 },
  { name: 'medium', width: 1024, height: 720 },
  { name: 'compact', width: 640, height: 480 },
] as const) {
  test(`Settings geometry ${viewport.name}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await installSettingsFixture(page, { language: 'zh', theme: 'dark' });
    const settings = await openSettings(page, 'general');
    const heading = settings.locator('[data-settings-page-header] h1');
    await expect(heading).toHaveCSS('font-size', '24px');
    await expect(heading).toHaveCSS('font-weight', '500');
    await expect(settings.locator('[data-settings-page-subtitle]')).toHaveCSS('font-size', '14px');
    const geometry = await readSettingsGeometry(page);
    console.log(`SETTINGS_GEOMETRY ${viewport.name} ${JSON.stringify(geometry)}`);
    expect(geometry.pageMaxWidth).toBeCloseTo(960, 0);
    // The Settings grid reserves the 276px sidebar, 20px padding on each
    // side and a stable 6px scrollbar outside the capped content column.
    const expectedContentWidth = Math.min(960, viewport.width - 276 - 40 - 6);
    expect(geometry.pageContentWidth).toBeCloseTo(expectedContentWidth, 0);
    expect(geometry.pagePaddingLeft).toBeCloseTo(0, 0);
    expect(geometry.shellPaddingLeft).toBeCloseTo(20, 0);
    expect(geometry.headerBottomGap).toBeCloseTo(24, 0);
    expect(geometry.sectionGap).toBeCloseTo(28, 0);
    expect(geometry.navRowHeight).toBeCloseTo(34, 0);
    expect(geometry.cardRadius).toBeCloseTo(16, 0);
    const panes = await assertPaneVisibilityMatchesUsableWidth(page);
    expect((await readCompactBackVisibility(page)).visible).toBe(
      panes.settingsWidth < SETTINGS_COMPACT_BREAKPOINT
    );
  });

  test(`dark Chinese Settings routes at ${viewport.width}×${viewport.height}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await installSettingsFixture(page, {
      draftMode: 'oria-core-settings',
      language: 'zh',
      theme: 'dark',
    });
    const settings = await openSettings(page, 'general');
    for (const route of settingsRoutes) {
      if (route !== 'general') await navigateSettings(settings, route);
      await assertPaneVisibilityMatchesUsableWidth(page);
      await capture(page, `settings-${route}-dark-zh-${viewport.name}.png`);
    }
  });
}

async function openBotEditor(page: Page) {
  // Agent creation moved out of Settings into the Bots workspace.
  await page.goto('/?mockOriaCore=1');
  const bots = page.locator('[data-shell-mode-toggle="bots"]:visible');
  const expand = page.getByRole('button', { name: '显示边栏', exact: true });
  await expect(bots.or(expand)).toBeVisible();
  if (await expand.isVisible()) await expand.click();
  await bots.click();
  await page.getByRole('button', { name: '新建 Bot / 群聊', exact: true }).click();
  await page.getByText('新建 Bot', { exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '创建 Bot', exact: true });
  await expect(dialog).toHaveCount(1);
  await expect(page.locator('[data-settings-shell]')).toHaveCount(0);
  return dialog;
}

for (const viewport of [
  { name: 'standard', width: 1440, height: 900 },
  { name: 'medium', width: 1024, height: 720 },
  { name: 'compact', width: 640, height: 480 },
] as const) {
  test(`agents and models ready editors at ${viewport.width}×${viewport.height}`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await installSettingsFixture(page, { language: 'zh', theme: 'dark' });
    const settings = await openSettings(page, 'models');
    await assertModelEditorGeometry(settings, 1);
    if (viewport.name === 'compact') await assertCompactProviderReadability(settings);
    await capture(page, `settings-models-ready-dark-zh-${viewport.name}.png`, true);

    // A narrow window auto-hides the workspace sidebar. Open the editor
    // before resizing just as we do for the validation state below.
    if (viewport.name === 'compact') await page.setViewportSize({ width: 1024, height: 720 });
    const editor = await openBotEditor(page);
    await page.setViewportSize(viewport);
    await expect(editor).toBeInViewport({ ratio: 1 });
    await expect(editor.getByLabel('Bot ID', { exact: true })).toBeVisible();
    await expect(editor.getByLabel('SOUL.md')).toBeVisible();
    expect(await editor.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await capture(page, `bots-editor-ready-dark-zh-${viewport.name}.png`);
  });
}

for (const viewport of [
  { name: 'standard', width: 1440, height: 900 },
  { name: 'medium', width: 1024, height: 720 },
  { name: 'compact', width: 640, height: 480 },
] as const) {
  test(`archive grouped rows at ${viewport.width}×${viewport.height}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await installSettingsFixture(page, {
      language: 'zh',
      theme: 'dark',
      archiveMode: 'grouped',
    });
    const settings = await openSettings(page, 'archived-chats');
    await expect(settings.locator('[data-archive-project-group]')).toHaveCount(3);
    await expect(
      settings.locator(
        '[data-archive-project-group] > [data-settings-card] > [data-settings-row-stack]'
      )
    ).toHaveCount(3);
    await expect(
      settings.locator(
        '[data-archive-project-group] > [data-settings-card] > [data-settings-row-stack] > [data-settings-row="compact"]'
      )
    ).toHaveCount(4);
    await expect(
      settings.locator('[data-settings-page-header] [data-archive-sticky-controls]')
    ).toBeVisible();
    const overflow = await settings.locator('[data-settings-detail]').evaluate((element) => ({
      horizontal: element.scrollWidth - element.clientWidth,
    }));
    expect(overflow.horizontal).toBeLessThanOrEqual(1);
    await capture(page, `settings-archive-grouped-dark-zh-${viewport.name}.png`);
  });

  test(`diagnostics direct rows at ${viewport.width}×${viewport.height}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await installSettingsFixture(page, { language: 'zh', theme: 'dark' });
    const settings = await openSettings(page, 'diagnostics');
    await settings
      .locator('details > summary')
      .filter({ hasText: /^(系统自检|System self-check)$/u })
      .click();
    await settings.getByRole('button', { name: '开始自检', exact: true }).click();
    // The default view only shows warnings and failures. The browser mock
    // also includes passing and skipped checks, which belong in All.
    await settings.getByRole('button', { name: /^全部 \(\d+\)$/u }).click();
    const categories = settings.locator('[data-self-check-category]');
    await expect(categories.first()).toBeVisible();
    await expect(settings.getByText('有检查项需留意', { exact: true })).toBeVisible();
    await expect(settings.getByText('全部通过', { exact: true })).toHaveCount(0);
    const rows = categories.locator(
      '[data-settings-card] > [data-settings-row-stack] > [data-settings-row="default"]'
    );
    expect(await rows.count()).toBeGreaterThan(0);
    await expect(settings.locator('[data-self-check-item-card]')).toHaveCount(0);
    const overflow = await settings.locator('[data-settings-detail]').evaluate((element) => ({
      horizontal: element.scrollWidth - element.clientWidth,
    }));
    expect(overflow.horizontal).toBeLessThanOrEqual(1);
    if (viewport.name === 'compact') {
      const summaryTitle = await settings
        .getByText('有检查项需留意', { exact: true })
        .boundingBox();
      expect(summaryTitle?.width ?? 0).toBeGreaterThan(48);
      expect(summaryTitle?.height ?? Number.POSITIVE_INFINITY).toBeLessThan(48);
    }
    await categories.locator('[data-settings-row] .tabular-nums').evaluateAll((elements) =>
      elements.forEach((element) => {
        element.textContent = '<1ms';
      })
    );
    await categories.first().scrollIntoViewIfNeeded();
    await expect(rows.first()).toBeInViewport();
    await capture(page, `settings-diagnostics-rows-dark-zh-${viewport.name}.png`);
  });

  test(`logs wide virtual viewport at ${viewport.width}×${viewport.height}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await installSettingsFixture(page, {
      language: 'zh',
      theme: 'dark',
      logsMode: 'ready',
    });
    const settings = await openSettings(page, 'logs');
    await assertLogsEditorGeometry(settings);
    const list = settings.locator('[data-settings-log-viewport]');
    await list.scrollIntoViewIfNeeded();
    await expect(list).toBeInViewport();
    await expect(list.locator('[data-log-entry]').last()).toBeInViewport();
    await capture(page, `settings-logs-ready-dark-zh-${viewport.name}.png`);
  });
}

test('archive empty, error, and destructive confirmation states', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 720 });
  await installSettingsFixture(page, {
    language: 'zh',
    theme: 'dark',
    archiveMode: 'empty',
  });
  let settings = await openSettings(page, 'archived-chats');
  await expect(settings.getByText('暂无已归档对话。', { exact: true })).toBeVisible();
  await capture(page, 'settings-archive-empty-dark-zh-medium.png');

  await page.reload();
  await installSettingsFixture(page, {
    language: 'zh',
    theme: 'dark',
    archiveMode: 'error',
  });
  settings = await openSettings(page, 'archived-chats');
  await settings.getByRole('searchbox', { name: '搜索已归档对话' }).fill('missing body');
  await expect(
    settings.getByText('Deterministic archive search failure', { exact: true })
  ).toBeVisible();
  await expect(settings.locator('[role="alert"] [data-settings-row="compact"]')).toHaveCount(1);
  await capture(page, 'settings-archive-error-dark-zh-medium.png');

  await settings.getByRole('searchbox', { name: '搜索已归档对话' }).fill('');
  await settings
    .locator('[data-settings-dangerous-action="delete-archived-thread"]')
    .first()
    .click();
  await expect(page.getByRole('alertdialog')).toBeVisible();
  await expect(page.locator('[data-global-confirm-dialog-primary]')).toHaveCount(1);
  await capture(page, 'settings-archive-confirmation-dark-zh-medium.png');
});

for (const state of [
  {
    mode: 'empty',
    text: '没有日志项目与当前筛选条件匹配',
    screenshot: 'settings-logs-empty-dark-zh-medium.png',
  },
  {
    mode: 'error',
    text: 'Deterministic log loading failure',
    screenshot: 'settings-logs-error-dark-zh-medium.png',
  },
] as const) {
  test(`logs ${state.mode} state stays inside shared rows`, async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 720 });
    await installSettingsFixture(page, { language: 'zh', theme: 'dark', logsMode: state.mode });
    const settings = await openSettings(page, 'logs');
    const logs = settings.locator('[data-settings-editor="logs"]');
    const status = logs.getByText(state.text, { exact: true });
    await expect(status).toBeVisible();
    await expect(logs.locator('[data-settings-row="compact"]')).toHaveCount(1);
    await status.scrollIntoViewIfNeeded();
    await expect(status).toBeInViewport();
    await capture(page, state.screenshot);
  });
}

test('compatibility models fallback keeps a real provider/details editor responsive', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installSettingsFixture(page, { language: 'zh', theme: 'dark' });
  const settings = await openCompatibilitySettings(page);
  await expect(settings.locator('[data-oria-core-model-center]')).toHaveCount(0);
  await settings.getByRole('button', { name: '添加服务商', exact: true }).click();
  await expect(settings.locator('[data-settings-editor-pane="details"]')).toBeVisible();
  await assertModelEditorGeometry(settings, 2);

  await page.setViewportSize({ width: 1024, height: 720 });
  await assertModelEditorGeometry(settings, 1);

  await page.setViewportSize({ width: 640, height: 480 });
  await assertModelEditorGeometry(settings, 1);

  const staleKey = await fillCredentialSecret(
    settings.getByRole('textbox', { name: 'API Key', exact: true })
  );
  await settings.getByRole('combobox', { name: '服务商', exact: true }).selectOption('openai');
  await expect(settings.getByRole('textbox', { name: 'Base URL', exact: true })).toHaveValue(
    'https://api.openai.com/v1'
  );
  await expect(settings.getByRole('textbox', { name: 'API Key', exact: true })).toHaveValue('');
  await settings.getByRole('textbox', { name: '显示名称', exact: true }).fill('Fallback OpenAI');
  await settings.getByRole('button', { name: '保存连接', exact: true }).click();
  await expect(settings.locator('[data-settings-editor-pane="details"]')).toHaveCount(0);
  await expect(settings.getByText('Fallback OpenAI', { exact: true })).toBeVisible();
  const keylessCalls = await readProviderConfigCalls(page);
  expect(keylessCalls).toHaveLength(1);
  expect(keylessCalls[0]).toEqual({ providerId: 'openai', providerType: 'openai' });
  expect(JSON.stringify(keylessCalls)).not.toContain(staleKey);

  await resetProviderConfigCalls(page);
  await settings.getByRole('button', { name: '添加服务商', exact: true }).click();
  const replacedKey = await fillCredentialSecret(
    settings.getByRole('textbox', { name: 'API Key', exact: true }),
    3
  );
  await settings.getByRole('combobox', { name: '服务商', exact: true }).selectOption('anthropic');
  await expect(settings.getByRole('textbox', { name: 'API Key', exact: true })).toHaveValue('');
  const replacementKey = await fillCredentialSecret(
    settings.getByRole('textbox', { name: 'API Key', exact: true }),
    7
  );
  await settings.getByRole('textbox', { name: '显示名称', exact: true }).fill('Fallback Anthropic');
  await settings.getByRole('button', { name: '保存连接', exact: true }).click();
  await expect(settings.locator('[data-settings-editor-pane="details"]')).toHaveCount(0);
  await expect(settings.getByText('Fallback Anthropic', { exact: true })).toBeVisible();
  const replacementCalls = await readProviderConfigCalls(page);
  expect(replacementCalls).toHaveLength(1);
  expect(replacementCalls[0]).toEqual({
    providerId: 'anthropic',
    providerType: 'anthropic',
    apiKey: replacementKey,
  });
  expect(JSON.stringify(replacementCalls)).not.toContain(replacedKey);
});

test('captures Bot identity drafts and invalid Bot IDs outside Settings', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 720 });
  await installSettingsFixture(page, { language: 'zh', theme: 'dark' });
  const dialog = await openBotEditor(page);
  const soul = dialog.getByLabel('SOUL.md');
  await soul.fill('# 确定性代理身份草稿');
  await expect(soul).toHaveValue('# 确定性代理身份草稿');
  await expect(soul).toBeInViewport();
  await capture(page, 'settings-agents-editor-dark-zh-medium.png', true);

  await page.setViewportSize({ width: 640, height: 480 });
  const slug = dialog.getByLabel('Bot ID', { exact: true });
  await slug.fill('invalid agent name');
  const createAgent = dialog.getByRole('button', { name: '创建 Bot', exact: true });
  await createAgent.click();
  await expect(slug).toHaveAttribute('aria-invalid', 'true');
  await expect(dialog.getByRole('alert')).toContainText('Bot ID 限');
  await expect(dialog).toBeVisible();
  // Validation adds a multi-line error at this width. Bring the actions
  // back into view and require the entire submit target to fit.
  await createAgent.evaluate((button) =>
    button.scrollIntoView({ block: 'center', behavior: 'instant' })
  );
  await expect(createAgent).toBeInViewport({ ratio: 1 });
  await expect(dialog.getByRole('alert')).toBeInViewport();
  await capture(page, 'settings-agents-validation-dark-zh-compact.png');
});

test('captures models editor and validation states without exposing secrets', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 720 });
  await installSettingsFixture(page, { language: 'zh', theme: 'dark' });
  const settings = await openSettings(page, 'models');
  await settings.locator('[data-model-center-add-provider]').click();
  await settings.locator('[data-model-center-create-custom-provider]').click();
  const draft = settings.locator('[data-model-center-custom-form]');
  const baseUrl = draft.getByRole('textbox', { name: 'Base URL', exact: true });
  const save = draft.locator('[data-model-center-save-provider]');
  const protocolWarning = draft.getByText('Base URL 必须使用 HTTP 或 HTTPS。', { exact: true });
  await draft.getByLabel('服务商名称', { exact: true }).fill('Fixture Lab');
  await baseUrl.fill('ftp://fixture.invalid/v1');
  await draft.getByRole('button', { name: '手动输入模型 ID', exact: true }).click();
  await draft.getByRole('textbox', { name: '模型 ID', exact: true }).fill('fixture-v1');
  await expect(protocolWarning).toBeVisible();
  await expect(save).toBeDisabled();
  await assertModelEditorGeometry(settings, 1);
  await capture(page, 'settings-models-validation-dark-zh-medium.png');

  await page.setViewportSize({ width: 1440, height: 900 });
  await baseUrl.fill('https://fixture.invalid/v1');
  await expect(protocolWarning).toHaveCount(0);
  await expect(save).toBeEnabled();
  await expect(draft.locator('[data-model-center-custom-error]')).toHaveCount(0);
  await expect(draft.locator('input[type="password"]')).toHaveValue('');
  await assertModelEditorGeometry(settings, 1);
  await capture(page, 'settings-models-editor-dark-zh-standard.png');
});

test('light English Settings routes at 1440×900', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installSettingsFixture(page, {
    draftMode: 'oria-core-settings',
    language: 'en',
    theme: 'light',
  });
  const settings = await openSettings(page, 'general');
  for (const route of settingsRoutes) {
    if (route !== 'general') await navigateSettings(settings, route);
    await capture(page, `settings-${route}-light-en-standard.png`);
  }
});

for (const viewport of [
  { name: 'standard', width: 1440, height: 900, language: 'zh', theme: 'dark' },
  { name: 'medium', width: 1024, height: 720, language: 'zh', theme: 'dark' },
  { name: 'compact', width: 640, height: 480, language: 'zh', theme: 'dark' },
  { name: 'standard', width: 1440, height: 900, language: 'en', theme: 'light' },
] as const) {
  const { name, language, theme } = viewport;
  test(`Pocket Server ${theme}-${language}-${name}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await installSettingsFixture(page, { language, theme });
    const settings = await openSettings(page, 'pocket-server');
    const section = settings.locator('[data-settings-view="pocket-server"]');
    await expect(
      section.getByRole('heading', { name: 'Omarchy Android', exact: true })
    ).toBeVisible();
    await expect(section.getByRole('listitem')).toHaveCount(4);
    await expect(section.locator('code')).toHaveCount(3);
    await expect
      .poll(() =>
        section.getByRole('img').evaluate((image: HTMLImageElement) => image.naturalWidth)
      )
      .toBeGreaterThan(0);
    await assertPaneVisibilityMatchesUsableWidth(page);
    await capture(page, `settings-pocket-server-${theme}-${language}-${name}.png`);
  });

  test(`Engines & Routing ${theme}-${language}-${name}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await installSettingsFixture(page, { language, theme, enginesRoutingAvailable: true });
    const settings = await openSettings(page, 'engines-routing');
    await expect(settings.locator('[data-cli-engine]')).toHaveCount(2);
    await assertPaneVisibilityMatchesUsableWidth(page);
    await capture(page, `settings-engines-routing-${theme}-${language}-${name}.png`);
    await settings.locator('[data-settings-tab="routing"]').click();
    await expect(settings.locator('[data-settings-view="routing"] select')).toHaveCount(10);
    await expect(settings.locator('[data-settings-view="routing"] select').first()).toBeEnabled();
    await expect(settings.locator('[data-settings-view="routing"] [role="switch"]')).toHaveCount(0);
    await capture(page, `settings-task-routing-${theme}-${language}-${name}.png`);
  });

  test(`Settings SSH, artifacts and maintenance ${theme}-${language}-${name}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await installSettingsFixture(page, {
      draftMode: 'oria-core-settings',
      language,
      theme,
      sshAvailable: true,
    });
    const settings = await openSettings(page);
    for (const route of ['ssh', 'artifacts', 'maintenance'] as const) {
      await navigateSettings(settings, route);
      await assertPaneVisibilityMatchesUsableWidth(page);
      await capture(page, `settings-${route}-${theme}-${language}-${name}.png`);
    }
  });
}

test('usage filters and the yearly summary fit a compact daily token chart', async ({ page }) => {
  await page.setViewportSize({ width: 640, height: 480 });
  await installSettingsFixture(page, { language: 'zh', theme: 'dark' });
  const settings = await openSettings(page, 'usage');
  const dashboard = settings.locator('[data-usage-dashboard]');
  const chart = dashboard.getByRole('img', { name: '每日 Token 堆叠柱状图' });
  const bars = chart.locator('g[tabindex="0"]');
  const summary = dashboard.locator('[data-usage-summary]');
  await expect(bars).toHaveCount(30);
  await expect(summary.locator(':scope > div')).toHaveCount(4);
  await expect(dashboard.locator('[data-usage-model]')).toHaveCount(4);
  const chartFits = async () => {
    const bounds = await dashboard.evaluate((root) => {
      const detail = root.closest('[data-settings-detail]')!.getBoundingClientRect();
      return Array.from(
        root.querySelectorAll(
          '[data-usage-summary], svg[role="img"], [data-usage-model], [role="radiogroup"]'
        ),
        (element) => {
          const box = element.getBoundingClientRect();
          return box.left >= detail.left && box.right <= detail.right && box.width > 0;
        }
      );
    });
    expect(bounds.every(Boolean)).toBe(true);
  };
  await chartFits();
  const filters = dashboard.getByRole('radiogroup', { name: '时间范围' });
  const week = filters.getByRole('radio', { name: '7 天', exact: true });
  await week.click();
  await expect(week).toHaveAttribute('aria-checked', 'true');
  await expect(bars).toHaveCount(7);
  await bars.last().focus();
  await expect(dashboard.getByRole('tooltip')).toContainText(/输入.*输出.*缓存.*会话/u);
  await chartFits();
  const all = filters.getByRole('radio', { name: '全部', exact: true });
  await all.click();
  await expect(all).toHaveAttribute('aria-checked', 'true');
  // All requests a year of data and plots only the most recent sixty days.
  await expect(bars).toHaveCount(60);
  await expect(summary.getByText('365 个活跃日', { exact: true })).toBeVisible();
  await chartFits();
});

test('voice and application rows fit compact Settings detail', async ({ page }) => {
  await page.setViewportSize({ width: 640, height: 480 });
  await installSettingsFixture(page, { language: 'zh', theme: 'dark' });
  const settings = await openSettings(page, 'voice');
  const endpoint = settings.locator('[data-settings-row-id="voice.endpoint"]');
  const endpointInput = endpoint.getByRole('textbox', {
    name: '语音转文字（STT）端点',
    exact: true,
  });
  await expect(endpointInput).toBeVisible();
  expect(await endpoint.evaluate((row) => getComputedStyle(row).flexDirection)).toBe('column');
  const inputFits = await endpointInput.evaluate((input) => {
    const row = input.closest('[data-settings-row]')!.getBoundingClientRect();
    const field = input.getBoundingClientRect();
    return field.left >= row.left && field.right <= row.right;
  });
  expect(inputFits).toBe(true);

  await navigateSettings(settings, 'about');
  const stack = settings.locator('[data-settings-row]').filter({ hasText: 'Electron' }).first();
  await expect(stack.getByText('Oria Core', { exact: true })).toBeVisible();
  expect(await stack.evaluate((row) => getComputedStyle(row).flexDirection)).toBe('column');
});

test('captures preferences pages with shared Codex geometry', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 720 });
  await installSettingsFixture(page, {
    draftMode: 'oria-core-settings',
    language: 'zh',
    theme: 'dark',
  });
  const settings = await openSettings(page, 'general');

  for (const route of ['general', 'appearance', 'shortcuts', 'data-privacy'] as const) {
    if (route !== 'general') await navigateSettings(settings, route);
    const geometry = await readSettingsGeometry(page);
    expect(geometry.pageMaxWidth).toBeCloseTo(960, 0);
    expect(geometry.sectionGap).toBeCloseTo(28, 0);
    expect(geometry.cardRadius).toBeCloseTo(16, 0);
    await capture(page, `settings-preferences-${route}-dark-zh-medium.png`);
  }
});

test('captures information page with shared Codex geometry', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 720 });
  await installSettingsFixture(page, { language: 'zh', theme: 'dark' });
  await openSettings(page, 'about');
  const geometry = await readSettingsGeometry(page);
  expect(geometry.pageMaxWidth).toBeCloseTo(960, 0);
  expect(geometry.sectionGap).toBeCloseTo(28, 0);
  expect(geometry.cardRadius).toBeCloseTo(16, 0);
  await capture(page, 'settings-information-about-dark-zh-medium.png');
});

test('actual usable width below 560px shows exactly one Settings pane', async ({ page }) => {
  await page.setViewportSize({ width: 559, height: 480 });
  await installSettingsFixture(page, { language: 'zh', theme: 'dark' });
  await openSettings(page, 'general');
  const panes = await assertPaneVisibilityMatchesUsableWidth(page);
  expect(panes.settingsWidth).toBeLessThan(SETTINGS_COMPACT_BREAKPOINT);
  expect(panes.directoryVisible).toBe(false);
  expect(panes.detailVisible).toBe(true);
  await expect(page.locator('[data-settings-compact-back]')).toBeVisible();
  await capture(page, 'settings-general-dark-zh-below-breakpoint.png');
});

test('captures deterministic Skills loading state', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 720 });
  await installSettingsFixture(page, {
    language: 'zh',
    theme: 'dark',
    skillsMode: 'loading',
  });
  const settings = await openSettings(page, 'skills-plugins');
  await expect(settings.getByText('正在加载技能…', { exact: true })).toBeVisible();
  await capture(page, 'settings-state-loading-dark-zh-medium.png');
});

test('captures deterministic Skills empty state', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 720 });
  await installSettingsFixture(page, {
    language: 'zh',
    theme: 'dark',
    skillsMode: 'empty',
  });
  const settings = await openSettings(page, 'skills-plugins');
  await expect(settings.getByText('该 Profile 暂未安装技能。', { exact: true })).toBeVisible();
  await capture(page, 'settings-state-empty-dark-zh-medium.png');
});

test('captures deterministic Skills error and successful retry states', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 720 });
  await installSettingsFixture(page, {
    language: 'zh',
    theme: 'dark',
    skillsMode: 'error-retry',
  });
  const settings = await openSettings(page, 'skills-plugins');
  const retry = settings.getByRole('button', { name: '重试', exact: true });
  await expect(retry).toBeVisible();
  await capture(page, 'settings-state-error-retry-dark-zh-medium.png');
  await page.evaluate(() => {
    (
      window as unknown as {
        __settingsSkillsFixtureMode: SkillsFixtureMode;
      }
    ).__settingsSkillsFixtureMode = 'ready';
  });
  await retry.click();
  await expect(settings.locator('[data-oria-core-hub-list]')).toBeVisible();
  await capture(page, 'settings-state-error-retry-recovered-dark-zh-medium.png');
});

test('captures capability marketplace, localized Skills, and source-aware deletion', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 720 });
  await installSettingsFixture(page, {
    language: 'zh',
    theme: 'dark',
    marketplaceMode: 'short',
  });
  const settings = await openSettings(page, 'skills-plugins');
  const installed = settings.locator('[data-oria-core-skill-installed-stack]');
  await expect(installed.getByText('使用确定性的本地质量检查审查代码变更。')).toBeVisible();
  const installedRows = installed.locator(
    ':scope > [data-settings-row-stack] > [data-settings-row="default"]'
  );
  await expect(installedRows).toHaveCount(3);
  for (let index = 0; index < 3; index += 1) {
    await expect(installedRows.nth(index).getByRole('switch')).toHaveCount(1);
  }
  const bundledDelete = installed.locator(
    '[data-oria-core-skill-delete][data-skill-provenance="bundled"]'
  );
  await expect(bundledDelete).toBeDisabled();
  await expect(bundledDelete).toHaveAttribute('title', /内置技能不能删除/u);

  await settings.getByRole('radio', { name: '技能市场', exact: true }).click();
  await expect(settings.getByText('这里是可下载的技能市场', { exact: false })).toHaveCount(1);
  await expect(settings.getByRole('searchbox', { name: '搜索技能 Hub' })).toBeVisible();
  await expect(settings.getByText('Community fixture', { exact: true })).toBeVisible();
  await capture(page, 'settings-capability-marketplace-short-dark-zh-medium.png');

  await settings.getByRole('radio', { name: '已安装', exact: true }).click();
  const agentDelete = installed.locator(
    '[data-oria-core-skill-delete][data-skill-provenance="agent"]'
  );
  await agentDelete.click();
  const confirmation = page.getByRole('alertdialog');
  await expect(confirmation).toContainText('Agent / Oria Core 学习技能');
  await expect(confirmation).toContainText('删除后 Agent 将失去这项能力');
  await capture(page, 'settings-capability-agent-delete-confirmation-dark-zh-medium.png');
});

test('captures empty capability marketplace with discovery controls intact', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 720 });
  await installSettingsFixture(page, {
    language: 'zh',
    theme: 'dark',
    marketplaceMode: 'empty',
  });
  const settings = await openSettings(page, 'skills-plugins');
  await settings.getByRole('radio', { name: '技能市场', exact: true }).click();
  await expect(settings.getByText('这里是可下载的技能市场', { exact: false })).toBeVisible();
  await expect(settings.getByRole('searchbox', { name: '搜索技能 Hub' })).toBeVisible();
  await expect(
    settings.getByText('输入能力或技能名称搜索市场，发现更多可安装技能。')
  ).toBeVisible();
  await capture(page, 'settings-capability-marketplace-empty-dark-zh-medium.png');
});

test('captures compatibility Toolsets, installed MCP connectors and automation rows', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 720 });
  await installSettingsFixture(page, { language: 'zh', theme: 'dark' });
  // Toolsets survives as an isolated component. The active Settings page
  // exposes installed MCP connectors through the storefront.
  await page.goto('/tests/screenshots/fixtures/compatibility-probes.html?toolsets');
  const toolsetRows = page.locator(
    '[data-toolset-list] > [data-settings-row-stack] > [data-settings-row="default"]'
  );
  await expect(toolsetRows).toHaveCount(2);
  await expect(toolsetRows.nth(0).getByRole('switch')).toHaveCount(1);
  await capture(page, 'settings-toolsets-rows-dark-zh-medium.png', true);
  const detailTrigger = page.locator('[data-toolset-detail-trigger="browser"]');
  await detailTrigger.click();
  const dialog = page.getByRole('dialog', { name: '浏览器工具' });
  await expect(dialog).toContainText('Fixture Pro');
  await expect(dialog.getByRole('switch')).toHaveCount(0);
  await capture(page, 'settings-toolsets-detail-dark-zh-medium.png', true);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(detailTrigger).toBeFocused();

  const settings = await openSettings(page, 'mcp');
  const storefront = settings.locator('[data-connector-storefront]');
  await storefront.getByRole('radio', { name: /^已安装/u }).click();
  const servers = storefront.locator('[data-capability-tier="mcp"] [data-connector-card]');
  await expect(servers).toHaveCount(2);
  await expect(servers.filter({ hasText: 'filesystem' })).toBeVisible();
  await expect(servers.filter({ hasText: 'project-search' })).toBeVisible();
  await capture(page, 'settings-capability-mcp-rows-dark-zh-medium.png', true);
  await servers.filter({ hasText: 'filesystem' }).getByRole('button').first().click();
  const details = page
    .getByRole('dialog')
    .filter({ has: page.getByRole('button', { name: '停用', exact: true }) });
  await expect(details.getByRole('button', { name: '停用', exact: true })).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(details).toHaveCount(0);
  await expect(settings).toBeVisible();

  await navigateSettings(settings, 'automations');
  const cronRows = settings.locator(
    '[data-oria-core-cron-row-stack] > [data-settings-row-stack] > [data-settings-row="default"]'
  );
  await expect(cronRows).toHaveCount(2);
  await expect(cronRows.nth(0).getByRole('switch')).toHaveCount(1);
  await capture(page, 'settings-capability-automation-rows-dark-zh-medium.png');
});

test('captures deterministic dirty model-provider draft', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 720 });
  await installSettingsFixture(page, { language: 'zh', theme: 'dark' });
  const settings = await openSettings(page, 'models');
  await settings.locator('[data-model-center-add-provider]').click();
  await settings.locator('[data-model-center-create-custom-provider]').click();
  const draft = settings.locator('[data-model-center-custom-form]');
  await expect(draft).toBeVisible();
  await draft.getByLabel('服务商名称').fill('本地测试服务商');
  await capture(page, 'settings-state-dirty-dark-zh-medium.png');
});

test('captures Permissions and Memory shared-row baselines', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 720 });
  await installSettingsFixture(page, { language: 'zh', theme: 'dark' });
  const settings = await openSettings(page, 'permissions');
  await expect(
    settings.locator('[data-settings-view="permissions"] [data-settings-card]').first()
  ).toBeVisible();
  await capture(page, 'settings-permissions-dark-zh-medium.png');

  await navigateSettings(settings, 'memory-context');
  await expect(settings.locator('[data-settings-view="memory-context"]')).toBeVisible();
  await capture(page, 'settings-memory-dark-zh-medium.png');
});

test('captures the ready Memory switch and Nightly Dream controls', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 720 });
  await installSettingsFixture(page, { language: 'zh', theme: 'dark', draftMode: 'memory-ready' });
  const settings = await openSettings(page, 'memory-context');
  const memory = settings.locator('[data-oria-core-memory-settings]');
  const stack = memory.locator('[data-settings-row-stack]').filter({
    has: page.locator('[data-memory-field="memoryEnabled"]'),
  });
  await expect(stack).toBeVisible();
  await expect(settings.getByRole('switch', { name: '持久记忆' })).toHaveAttribute(
    'aria-checked',
    'true'
  );
  await expect(stack.getByRole('switch')).toHaveCount(1);
  const dream = memory.getByRole('group', { name: '夜间灵感' });
  await expect(dream.getByRole('button')).toHaveCount(3);
  await expect(dream.getByRole('button', { name: '关闭' })).toHaveAttribute('aria-pressed', 'true');
  await capture(page, 'settings-memory-ready-dark-zh-medium.png');
});

test('captures project directory, masked credential editor and active terminal backend', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 720 });
  await installSettingsFixture(page, {
    language: 'zh',
    theme: 'dark',
    draftMode: 'oria-core-settings',
  });
  const settings = await openSettings(page, 'projects-workspaces');
  const projectDir = settings.locator('[data-default-project-dir="block"]');
  const current = projectDir.locator('[data-default-project-dir="value"]');
  await expect(current).toHaveText('/fixtures/workspace');
  const choose = projectDir.getByRole('button', { name: '更改', exact: true });
  await choose.click();
  await expect(choose).toBeEnabled();
  await expect(current).toHaveText('/fixtures/workspace');
  await capture(page, 'settings-workspace-ready-dark-zh-medium.png', true);
  await navigateSettings(settings, 'environments');
  const credentials = settings.locator('[data-oria-core-env-credentials-settings]');
  await credentials.getByRole('button', { name: '编辑 FIXTURE_TOKEN', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '编辑 FIXTURE_TOKEN' });
  const editor = dialog.locator('[data-credential-editor-input]');
  await fillCredentialSecret(editor);
  await expect(editor).toHaveAttribute('type', 'password');
  await expect(editor).toHaveValue(/^.{18}$/u);
  await capture(page, 'settings-credentials-ready-dark-zh-medium.png', true);
  await dialog.getByRole('button', { name: '关闭', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await navigateSettings(settings, 'terminal-execution');
  const runtime = settings.locator('[data-oria-core-runtime-settings]');
  await expect(runtime.locator('[data-settings-card]')).toHaveCount(2);
  const backend = runtime.locator('[data-terminal-backend="local"]');
  await expect(backend).toHaveAttribute('data-terminal-active', 'true');
  await expect(
    runtime.locator('[data-advanced-runtime-parameters], [data-advanced-field]')
  ).toHaveCount(0);
  expect(await page.evaluate(() => Reflect.get(window, '__settingsAdvancedRead'))).toBeUndefined();
  await backend.scrollIntoViewIfNeeded();
  await expect(backend.getByRole('button', { name: '当前', exact: true })).toBeDisabled();
  await capture(page, 'settings-runtime-ready-dark-zh-medium.png');
});

test('captures deterministic Credentials delete confirmation', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 720 });
  await installSettingsFixture(page, {
    language: 'zh',
    theme: 'dark',
    draftMode: 'oria-core-settings',
  });
  const settings = await openSettings(page, 'environments');
  await settings
    .locator('[data-oria-core-env-credentials-settings]')
    .getByRole('button', { name: '删除 FIXTURE_TOKEN', exact: true })
    .click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('FIXTURE_TOKEN');
  await expect(dialog).not.toContainText('••••••••');
  await expect(page.locator('[data-global-confirm-dialog-primary]')).toHaveClass(/bg-danger/);
  await capture(page, 'settings-credentials-delete-confirmation-dark-zh-medium.png');
});

test('captures deterministic Runtime gateway restart confirmation', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 720 });
  await installSettingsFixture(page, {
    language: 'zh',
    theme: 'dark',
    draftMode: 'oria-core-settings',
  });
  const settings = await openSettings(page, 'terminal-execution');
  const restart = settings.locator('[data-settings-dangerous-action="restart-oria-core-gateway"]');
  await restart.scrollIntoViewIfNeeded();
  await expect(restart).toHaveClass(/border-danger/);
  await restart.click();
  await expect(page.getByRole('alertdialog')).toBeVisible();
  await expect(page.locator('[data-global-confirm-dialog-primary]')).toHaveClass(/bg-danger/);
  await expect(
    page.getByRole('alertdialog').getByRole('button', { name: '取消', exact: true })
  ).toBeVisible();
  await capture(page, 'settings-runtime-gateway-restart-confirmation-dark-zh-medium.png');
});

test('captures deterministic Credentials ready-refresh error while retaining rows', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 720 });
  await installSettingsFixture(page, {
    language: 'zh',
    theme: 'dark',
    draftMode: 'oria-core-settings',
  });
  const settings = await openSettings(page, 'environments');
  const credentials = settings.locator('[data-oria-core-env-credentials-settings]');
  // Start the refresh while its button is still reachable. The credential
  // editor is a modal, so attempting to click through it is not a user flow.
  await page.evaluate(() => {
    Reflect.set(window, '__settingsEnvRefreshShouldFail', true);
  });
  await credentials.getByRole('button', { name: '刷新', exact: true }).click();
  await page.waitForFunction(
    () => typeof Reflect.get(window, '__settingsReleaseEnvRefresh') === 'function'
  );
  await credentials.getByRole('button', { name: '编辑 FIXTURE_TOKEN', exact: true }).click();
  const editor = page
    .getByRole('dialog', { name: '编辑 FIXTURE_TOKEN' })
    .locator('[data-credential-editor-input]');
  await fillCredentialSecret(editor);
  await page.evaluate(() => Reflect.get(window, '__settingsReleaseEnvRefresh')());
  await expect(credentials.getByRole('alert')).toContainText('凭据刷新失败');
  await expect(credentials.getByText('FIXTURE_TOKEN', { exact: true })).toBeVisible();
  await expect(editor).toBeVisible();
  expect(await editor.evaluate((element: HTMLInputElement) => element.value.length)).toBe(18);
  await capture(page, 'settings-credentials-ready-refresh-error-dark-zh-medium.png');
});

test('captures deterministic destructive model-provider confirmation', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 720 });
  await installSettingsFixture(page, { language: 'zh', theme: 'dark' });
  const settings = await openSettings(page, 'models');
  const provider = settings.locator('[data-provider-option="fixture-cloud"]');
  await provider.click();
  await expect(provider).toHaveAttribute('aria-expanded', 'true');
  await settings.locator('[data-model-center-delete-provider="fixture-cloud"]').click();
  await expect(page.getByRole('alertdialog')).toBeVisible();
  await capture(page, 'settings-state-destructive-confirmation-dark-zh-medium.png');
});

test('captures focused input and hovered navigation rows', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 720 });
  await installSettingsFixture(page, {
    language: 'zh',
    theme: 'dark',
    draftMode: 'oria-core-settings',
  });
  const settings = await openSettings(page, 'projects-workspaces');
  const search = settings.getByRole('searchbox', { name: '搜索设置', exact: true });
  await search.focus();
  await expect(search).toBeFocused();
  await capture(page, 'settings-state-focus-dark-zh-medium.png');
  const memoryNav = settings.locator('[data-settings-nav-item="memory-context"]');
  await memoryNav.hover();
  await expect(page).toHaveScreenshot('settings-state-hover-dark-zh-medium.png', {
    fullPage: false,
  });
});

test('captures pending, saved and rejected default project directory changes', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 720 });
  await installSettingsFixture(page, {
    language: 'zh',
    theme: 'dark',
    draftMode: 'oria-core-settings',
  });
  // The runtime intentionally no longer exposes advanced engine knobs.
  // Exercise pending, committed and rejected saves through the directory picker.
  const settings = await openSettings(page, 'projects-workspaces');
  const projectDir = settings.locator('[data-default-project-dir="block"]');
  const current = projectDir.locator('[data-default-project-dir="value"]');
  await expect(current).toHaveText('/fixtures/workspace');
  const change = projectDir.getByRole('button', { name: '更改', exact: true });
  const clear = projectDir.getByRole('button', { name: '清除', exact: true });
  await page.evaluate(() => {
    Reflect.set(window, '__settingsPickedDir', '/fixtures/selected');
    Reflect.set(window, '__settingsSaveGate', true);
  });
  await change.click();
  await page.waitForFunction(
    () => typeof Reflect.get(window, '__settingsSaveResolve') === 'function'
  );
  await expect(change).toBeDisabled();
  await expect(clear).toBeDisabled();
  await expect(current).toHaveText('/fixtures/workspace');
  await capture(page, 'settings-state-saving-dark-zh-medium.png', true);
  await page.evaluate(() => {
    Reflect.set(window, '__settingsSaveGate', false);
    Reflect.get(window, '__settingsSaveResolve')();
  });
  await expect(projectDir.getByText('默认项目目录已更新', { exact: true })).toBeVisible();
  await expect(current).toHaveText('/fixtures/selected');
  await expect(change).toBeEnabled();
  await capture(page, 'settings-state-saved-dark-zh-medium.png', true);
  await page.evaluate(() => {
    Reflect.set(window, '__settingsPickedDir', '/fixtures/rejected');
    Reflect.set(window, '__settingsDirShouldFail', true);
  });
  await change.click();
  await expect(projectDir.getByRole('alert')).toContainText('目录保存失败（确定性测试）');
  await expect(current).toHaveText('/fixtures/selected');
  await expect(change).toBeEnabled();
  await capture(page, 'settings-state-save-failure-dark-zh-medium.png', true);
  await page.evaluate(() => Reflect.set(window, '__settingsDirShouldFail', false));
  await clear.click();
  await expect(current).toHaveText('未设置');
  await expect(projectDir.locator('[data-default-project-dir="description"]')).toContainText(
    '/fixtures/home'
  );
  await expect(projectDir.getByRole('alert')).toHaveCount(0);
});

test('captures credentials disabled save and no-match search states', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 720 });
  await installSettingsFixture(page, {
    language: 'zh',
    theme: 'dark',
    draftMode: 'oria-core-settings',
  });
  const settings = await openSettings(page, 'environments');
  const credentials = settings.locator('[data-oria-core-env-credentials-settings]');
  const search = credentials.getByPlaceholder('搜索凭据或变量');
  await search.fill('zzz-no-such-var');
  await expect(credentials.getByText('没有匹配的环境变量。', { exact: true })).toBeVisible();
  await capture(page, 'settings-state-no-match-dark-zh-medium.png', true);
  await search.fill('');
  await credentials.getByRole('button', { name: '编辑 FIXTURE_TOKEN', exact: true }).click();
  const save = page
    .getByRole('dialog', { name: '编辑 FIXTURE_TOKEN' })
    .getByRole('button', { name: '保存', exact: true });
  await expect(save).toBeDisabled();
  await capture(page, 'settings-state-disabled-dark-zh-medium.png');
});

test('captures selected capability radio state', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 720 });
  await installSettingsFixture(page, { language: 'zh', theme: 'dark' });
  const settings = await openSettings(page, 'skills-plugins');
  await settings.getByRole('radio', { name: '技能市场', exact: true }).click();
  await expect(settings.getByRole('radio', { name: '技能市场', exact: true })).toBeChecked();
  await expect(settings.getByText('这里是可下载的技能市场', { exact: false })).toBeVisible();
  await capture(page, 'settings-state-selected-dark-zh-medium.png');
});

test('captures dirty-leave discard confirmation', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 720 });
  await installSettingsFixture(page, { language: 'zh', theme: 'dark' });
  const settings = await openSettings(page, 'general');
  const reasoning = settings.locator('[data-chat-field="showReasoning"]').getByRole('switch');
  const enabled = await reasoning.isChecked();
  await reasoning.click();
  await expect(reasoning).toBeChecked({ checked: !enabled });
  await settings.locator('[data-settings-tab="appearance"]').click();
  await expect(page.getByRole('alertdialog')).toBeVisible();
  // Codex 26.818 资产文案 settings.unsavedChanges.discardTitle（契约 §settings-shell-contract）。
  await expect(page.getByText('放弃更改？', { exact: true })).toBeVisible();
  await capture(page, 'settings-state-discard-confirmation-dark-zh-medium.png');
});

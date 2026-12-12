import { createInterface } from 'node:readline';
import { createHash } from 'node:crypto';
import { Buffer } from 'node:buffer';
import process from 'node:process';
import { setImmediate, setTimeout } from 'node:timers';
import {
  appendFileSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  unwatchFile,
  watchFile,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { URL } from 'node:url';
import path from 'node:path';

const mode = process.env.FAKE_ORIA_CORE_MODE ?? 'ready';
const write = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
const fixtureStatePath =
  process.env.FAKE_ORIA_CORE_STATE_PATH ?? process.env.NEW_CC_E2E_ORIA_CORE_STATE_PATH;
// A `crash now` turn arms this marker; the marker survives the app's automatic
// gateway restart so every respawn emulates a runtime that cannot come back.
// The bounded soft-restart ladder then saturates and the app surfaces the
// repair gate (`crashed`), matching the product's crash-loop semantics.
const crashLoopMarkerPath = fixtureStatePath ? `${fixtureStatePath}.crash-loop` : null;
const crashLoopArmed = (() => {
  if (!crashLoopMarkerPath) return false;
  try {
    return readFileSync(crashLoopMarkerPath, 'utf8').trim() === '1';
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
    return false;
  }
})();
const fixtureRepoRoot =
  process.env.FAKE_ORIA_CORE_PROJECT_REPO_ROOT ??
  process.env.NEW_CC_E2E_ORIA_CORE_PROJECT_REPO_ROOT;
const fixtureZeroSessionRoot =
  process.env.FAKE_ORIA_CORE_ZERO_SESSION_PROJECT_ROOT ??
  process.env.NEW_CC_E2E_ORIA_CORE_ZERO_SESSION_PROJECT_ROOT;
const fixtureProfile =
  process.env.FAKE_ORIA_CORE_PROJECT_PROFILE ??
  process.env.NEW_CC_E2E_ORIA_CORE_PROJECT_PROFILE ??
  null;
const profileHandoffMode = mode === 'profile-handoff-workflows';
const modelAuthorityMode = mode === 'model-authority';
const agentsAndChannelsMode = mode === 'agents-and-channels';
const firstMessageWelcomeFlashMode = mode === 'first-message-welcome-flash';
const profileHandoffCrashMarkerPath =
  process.env.FAKE_ORIA_CORE_HANDOFF_CRASH_MARKER_PATH ??
  process.env.NEW_CC_E2E_ORIA_CORE_HANDOFF_CRASH_MARKER_PATH;
const turnQueueMode = mode === 'turn-queue';
const initialState = (() => {
  if (fixtureStatePath) {
    try {
      return JSON.parse(readFileSync(fixtureStatePath, 'utf8'));
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
  }
  const projects = [];
  const sessions = [];
  if (fixtureRepoRoot) {
    projects.push({
      id: fixtureRepoRoot,
      path: fixtureRepoRoot,
      label: path.basename(fixtureRepoRoot),
      profile: null,
      is_auto: true,
      visible: true,
    });
    sessions.push({
      session_id: turnQueueMode ? 'fixture-shared-public' : 'fixture-stored-root',
      ...(turnQueueMode ? { stored_session_id: 'fixture-stored-root' } : {}),
      title: 'Fixture conversation',
      cwd: fixtureRepoRoot,
      profile: null,
      updated_at: '2026-08-13T00:00:00.000Z',
      archived: false,
      pinned: false,
      messages: [{ role: 'assistant', content: 'Fixture conversation remains durable.' }],
      semanticArchive: null,
    });
    if (fixtureProfile) {
      projects.push({
        id: 'p_fixture_named',
        path: fixtureRepoRoot,
        label: 'Named profile project',
        profile: fixtureProfile,
        is_auto: false,
        visible: true,
      });
      sessions.push({
        session_id: turnQueueMode ? 'fixture-shared-public' : 'fixture-stored-named',
        ...(turnQueueMode ? { stored_session_id: 'fixture-stored-named' } : {}),
        title: 'Named profile conversation',
        cwd: fixtureRepoRoot,
        profile: fixtureProfile,
        updated_at: '2026-08-13T00:00:00.000Z',
        archived: false,
        pinned: false,
        messages: [{ role: 'assistant', content: 'Named profile route remains isolated.' }],
        semanticArchive: null,
      });
    }
    if (turnQueueMode) {
      sessions.push({
        session_id: 'fixture-cold-sidebar',
        stored_session_id: 'fixture-cold-sidebar',
        title: 'Cold queue hydration',
        cwd: fixtureRepoRoot,
        profile: null,
        updated_at: '2026-08-12T00:00:00.000Z',
        archived: false,
        pinned: false,
        messages: [{ role: 'assistant', content: 'Cold queue remains inactive.' }],
        semanticArchive: null,
      });
      for (const [sessionId, title] of [
        ['fixture-recovery-prepared', 'Recovery prepared'],
        ['fixture-recovery-proven', 'Recovery proven'],
        ['fixture-recovery-uncertain', 'Recovery uncertain'],
      ]) {
        sessions.push({
          session_id: sessionId,
          title,
          cwd: fixtureRepoRoot,
          profile: null,
          updated_at: '2026-08-13T00:00:00.000Z',
          archived: false,
          pinned: false,
          messages: [{ role: 'assistant', content: `${title} remains durable.` }],
          semanticArchive: null,
        });
      }
    }
  }
  if (fixtureZeroSessionRoot) {
    projects.push({
      id: 'p_fixture_zero',
      path: fixtureZeroSessionRoot,
      label: 'Zero session project',
      profile: null,
      is_auto: false,
      visible: true,
    });
  }
  if (modelAuthorityMode) {
    sessions.push(
      {
        session_id: 'fixture-legacy-unique',
        title: 'Legacy unique identity',
        cwd: null,
        workspace_kind: 'projectless',
        profile: null,
        updated_at: '2026-08-15T12:00:00.000Z',
        archived: false,
        pinned: false,
        messages: [],
        model_provider: 'openai-compatible-1001',
        model: 'legacy-only',
        legacy_base_url: 'https://legacy-canonical.example/v1',
      },
      {
        session_id: 'fixture-legacy-ambiguous',
        title: 'Legacy ambiguous identity',
        cwd: null,
        workspace_kind: 'projectless',
        profile: null,
        updated_at: '2026-08-15T12:01:00.000Z',
        archived: false,
        pinned: false,
        messages: [],
        model_provider: 'openai-compatible-2002',
        model: 'shared-ambiguous',
      }
    );
  }
  return { nextSession: 1, projects, sessions };
})();
const fixtureProjects = initialState.projects ?? [];
// A real gateway keeps a project's display label when it is removed and then
// re-added (the renderer's upsertProjectPath never carries a name). Persisted
// across restarts so relaunch-after-re-add flows see the durable label.
const projectLabelMemory = new Map(
  Object.entries(initialState.projectLabelMemory ?? {}).map(([key, label]) => [key, label])
);
const projectLabelKey = (profile, projectPath) => `${profile ?? 'default'}\0${projectPath}`;
const rememberProjectLabel = (profile, projectPath, label) => {
  projectLabelMemory.set(projectLabelKey(profile, projectPath), label);
};
const durableSessions = new Map(
  (initialState.sessions ?? []).map((session) => {
    const workspace_kind =
      session.workspace_kind ??
      (typeof session.cwd === 'string' && session.cwd ? 'project' : 'projectless');
    const project_id =
      workspace_kind === 'project'
        ? (session.project_id ??
          fixtureProjects.find(
            (project) =>
              project.profile === (session.profile ?? null) && project.path === session.cwd
          )?.id ??
          session.cwd)
        : null;
    return [
      turnQueueMode ? (session.stored_session_id ?? session.session_id) : session.session_id,
      {
        ...session,
        workspace_kind,
        project_id,
        cwd: workspace_kind === 'project' ? session.cwd : null,
      },
    ];
  })
);
const projectTreeResponses = Array.isArray(initialState.projectTreeResponses)
  ? [...initialState.projectTreeResponses]
  : [];
const liveSessions = new Map();
const ephemeralManagedRoot = fixtureStatePath
  ? null
  : mkdtempSync(path.join(tmpdir(), 'oria-core-fake-'));
const projectlessManagedRoot =
  ephemeralManagedRoot ?? path.join(path.dirname(fixtureStatePath), 'managed-projectless');
const managedProjectlessWorkspaces = new Map(
  (initialState.managedProjectlessWorkspaces ?? []).map((entry) => [entry.storedSessionId, entry])
);
const managedProjectlessWorkspace = (storedSessionId) => {
  let managed = managedProjectlessWorkspaces.get(storedSessionId);
  if (!managed) {
    const root = path.join(projectlessManagedRoot, storedSessionId);
    managed = {
      storedSessionId,
      work: path.join(root, 'work'),
      outputs: path.join(root, 'outputs'),
    };
    managedProjectlessWorkspaces.set(storedSessionId, managed);
  }
  mkdirSync(managed.work, { recursive: true });
  mkdirSync(managed.outputs, { recursive: true });
  return managed;
};
for (const session of durableSessions.values()) {
  if (session.workspace_kind === 'projectless') managedProjectlessWorkspace(session.session_id);
}
const semanticArchiveKey = (profile, storedSessionId) =>
  JSON.stringify([profile ?? null, storedSessionId]);
const goalStateKey = (live) => JSON.stringify([live.profile ?? null, live.storedSessionId]);
const publicGoalSnapshot = (liveSessionId, live) => {
  const state = goalStates[goalStateKey(live)];
  if (!state) return null;
  return {
    session_id: liveSessionId,
    objective: state.objective,
    status: state.status,
    turns_used: state.turns_used ?? 0,
    max_turns: state.max_turns ?? 20,
    paused_reason: state.paused_reason ?? null,
  };
};
const semanticArchives = new Map(
  (initialState.sessions ?? [])
    .filter((session) => session.semanticArchive)
    .map((session) => [
      semanticArchiveKey(session.profile, session.stored_session_id ?? session.session_id),
      session.semanticArchive,
    ])
);
const semanticPreviews = new Map(
  (initialState.semanticPreviews ?? []).map((record) => [record.preview.preview_token, record])
);
const queueControllers = new Map(
  (initialState.queueControllers ?? []).map((controller) => [
    JSON.stringify([controller.profile ?? null, controller.stored_session_id]),
    controller,
  ])
);
const idempotencyLedgers = initialState.idempotencyLedgers ?? [];
const rpcCalls = initialState.rpcCalls ?? [];
const turnStarts = initialState.turnStarts ?? [];
const reconciliations = initialState.reconciliations ?? [];
const staleTokenRejections = initialState.staleTokenRejections ?? [];
const goalStates = initialState.goalStates ?? {};
const permissionModes = initialState.permissionModes ?? {};
const executionPolicies = initialState.executionPolicies ?? {};
const modePolicies = { default: 'strict', accept_edits: 'balanced', dont_ask: 'trusted' };
let processStarts = Number(initialState.processStarts) || 0;
let nextRpcSequence = Number(initialState.nextRpcSequence) || 1;
let nextQueueItem = Number(initialState.nextQueueItem) || 1;
let nextDispatch = Number(initialState.nextDispatch) || 1;
let nextTurn = Number(initialState.nextTurn) || 1;
let crashRequests = Number(initialState.crashRequests) || 0;
let recoveryPending = initialState.recoveryPending === true;
let nextSession = Number(initialState.nextSession) || 1;
let nextSemanticPreview = Number(initialState.nextSemanticPreview) || 1;
let nextSemanticArchive = Number(initialState.nextSemanticArchive) || 1;
let nextProfileHandoff = Number(initialState.nextProfileHandoff) || 1;
let nextApproval = 1;
const pendingApprovals = new Map();
// Line R: the long authored business failure used to exercise the wrapped
// error rail (wrap, never truncate) in the stacked-rails state.
const LINE_R_LONG_CONFLICT_MESSAGE =
  'Revision conflict while saving the turn: the session moved on with 4 newer revisions while this renderer held revision 17. Reopen the conversation to continue, or retry the send after the latest revision has been loaded into this window without losing context.';
// Line R: armed by the clarify-prompt trigger. While the clarify turn stays in
// flight the renderer queues fresh composer sends (InputArea runningSubmit),
// so the error side of the combined state is raised the product's own way:
// useOriaCoreChat's scheduleApprovalRefresh failure (approval.list) sets
// chat.error without clearing projection.pendingPrompt.
let approvalListFailureMessage = null;
let deleteRequestCount = 0;
let closeRequestCount = 0;
const pendingReads = new Map();
const markerPath = process.env.NEW_CC_ORIA_CORE_FIXTURE_MARKER_PATH;
const profileHandoffs = initialState.profileHandoffs ?? [];
const profileHandoffTombstones = initialState.profileHandoffTombstones ?? [];
const profileHandoffCrashEvents = initialState.profileHandoffCrashEvents ?? [];
const profileHandoffWorkflowArchives = initialState.profileHandoffWorkflowArchives ?? {};

const modelOption = (
  id,
  name,
  {
    featured = false,
    fast = false,
    reasoning = false,
    context = null,
    input = null,
    output = null,
    warning = null,
  } = {}
) => ({
  id,
  name,
  featured,
  supports_fast: fast,
  supports_reasoning: reasoning,
  ...(reasoning ? { reasoning_efforts: ['none', 'low', 'medium', 'high'] } : {}),
  context_window: context,
  input_price: input,
  output_price: output,
  warning,
});

const createModelAuthorityState = () => ({
  profiles: {
    main: {
      profile: null,
      current: { provider: 'openai', model: 'gpt-5-fast' },
      providers: [
        {
          slug: 'openai',
          name: 'OpenAI',
          source: 'built-in',
          configured: true,
          authenticated: true,
          available: true,
          is_user_defined: false,
          auth_type: 'api_key',
          warning: null,
          models: [
            modelOption('gpt-5-fast', 'GPT-5 Fast', {
              featured: true,
              fast: true,
              context: 128_000,
              input: 1.25,
              output: 5,
            }),
            modelOption('gpt-5-pro', 'GPT-5 Pro', {
              reasoning: true,
              context: 256_000,
              input: 12,
              output: 48,
              warning: 'Higher fixture cost',
            }),
            modelOption('fail-model', 'Failure Model'),
          ],
        },
        {
          slug: 'ollama',
          name: 'Ollama Local',
          source: 'built-in',
          configured: true,
          authenticated: true,
          available: true,
          is_user_defined: false,
          auth_type: 'local',
          api_url: 'http://127.0.0.1:11434/v1',
          warning: null,
          models: [modelOption('llama-3.3', 'Llama 3.3', { context: 32_000 })],
        },
        {
          slug: 'legacy-canonical',
          name: 'Legacy Canonical',
          source: 'built-in',
          configured: true,
          authenticated: true,
          available: true,
          is_user_defined: false,
          auth_type: 'api_key',
          warning: null,
          models: [
            modelOption('legacy-only', 'Legacy Only'),
            modelOption('shared-ambiguous', 'Shared Ambiguous'),
          ],
        },
        {
          slug: 'ambiguous-peer',
          name: 'Ambiguous Peer',
          source: 'built-in',
          configured: true,
          authenticated: true,
          available: true,
          is_user_defined: false,
          auth_type: 'api_key',
          warning: null,
          models: [modelOption('shared-ambiguous', 'Shared Ambiguous')],
        },
        {
          slug: 'anthropic',
          name: 'Anthropic',
          source: 'canonical',
          configured: false,
          authenticated: false,
          available: true,
          is_user_defined: false,
          auth_type: 'api_key',
          warning: null,
          models: [
            modelOption('claude-sonnet-4-6', 'Claude Sonnet 4.6', {
              reasoning: true,
              context: 200_000,
              input: 3,
              output: 15,
            }),
          ],
        },
        {
          slug: 'github-copilot',
          name: 'GitHub Copilot',
          source: 'canonical',
          configured: false,
          authenticated: false,
          available: true,
          is_user_defined: false,
          auth_type: 'oauth',
          warning: null,
          models: [modelOption('copilot-chat', 'Copilot Chat')],
        },
      ],
    },
    qa: {
      profile: 'qa',
      current: { provider: 'qa-native', model: 'qa-fast' },
      providers: [
        {
          slug: 'qa-native',
          name: 'QA Native',
          source: 'built-in',
          configured: true,
          authenticated: true,
          available: true,
          is_user_defined: false,
          auth_type: 'api_key',
          warning: null,
          models: [
            modelOption('qa-fast', 'QA Fast', {
              featured: true,
              fast: true,
              context: 64_000,
              input: 0.5,
              output: 1.5,
            }),
            modelOption('qa-reasoner', 'QA Reasoner', {
              reasoning: true,
              context: 96_000,
              input: 2,
              output: 8,
            }),
          ],
        },
        {
          slug: 'qa-local',
          name: 'QA Local',
          source: 'built-in',
          configured: true,
          authenticated: true,
          available: true,
          is_user_defined: false,
          auth_type: 'local',
          api_url: 'http://127.0.0.1:11435/v1',
          warning: null,
          models: [modelOption('qa-local-model', 'QA Local Model')],
        },
        {
          slug: 'qa-oauth',
          name: 'QA OAuth',
          source: 'canonical',
          configured: false,
          authenticated: false,
          available: true,
          is_user_defined: false,
          auth_type: 'oauth',
          warning: null,
          models: [modelOption('qa-oauth-model', 'QA OAuth Model')],
        },
      ],
    },
  },
  requests: [],
  authAttempts: [],
  nextAuthAttempt: 1,
  deleteRevision: 1,
});

const modelAuthority = modelAuthorityMode
  ? (initialState.modelAuthority ?? createModelAuthorityState())
  : null;

const createAgentsAndChannelsState = () => ({
  activeProfile: 'default',
  profiles: {
    default: {
      soul: '',
      soulExists: false,
      platforms: {},
      pairings: { pending: [], approved: [] },
    },
    work: {
      soul: 'Work fixture identity',
      soulExists: true,
      platforms: {
        feishu: {
          enabled: false,
          connected: false,
          restartGeneration: null,
          fieldSet: { app_id: true, app_secret: false },
        },
      },
      pairings: {
        pending: [
          {
            platform: 'feishu',
            request_id: 'a1b2c3d4e5f60718',
            user_id: 'fixture-user',
            user_name: 'Fixture requester',
          },
        ],
        approved: [],
      },
    },
    research: {
      soul: 'Research fixture identity',
      soulExists: true,
      platforms: {},
      pairings: { pending: [], approved: [] },
    },
  },
  exportedProfile: null,
});

const agentsAndChannels = agentsAndChannelsMode
  ? (initialState.agentsAndChannels ?? createAgentsAndChannelsState())
  : null;

const cloneFixtureValue = (value) => JSON.parse(JSON.stringify(value));
const cloneAgentProfileState = (source) => {
  const clone = cloneFixtureValue(source);
  clone.pairings = { pending: [], approved: [] };
  for (const platform of Object.values(clone.platforms)) {
    platform.connected = false;
    platform.restartGeneration = null;
  }
  return clone;
};
const exportAgentProfileState = (source) => {
  const exported = cloneFixtureValue(source);
  for (const platform of Object.values(exported.platforms)) {
    platform.connected = false;
    platform.restartGeneration = null;
    platform.fieldSet = Object.fromEntries(
      Object.keys(platform.fieldSet).map((field) => [field, false])
    );
  }
  return exported;
};
const agentProfileState = (profile) => agentsAndChannels?.profiles?.[profile] ?? null;
const agentProfilePath = (profile) => `/fixture/profiles/${profile}`;
const agentProfileCatalogRow = (profile) => ({
  name: profile,
  path: agentProfilePath(profile),
  is_default: profile === 'default',
  gateway_running: true,
  model: null,
  provider: null,
  skill_count: 0,
  description: profile === 'default' ? 'Default fixture Agent' : `${profile} fixture Agent`,
  description_auto: true,
});
const richProfileListRow = (profile, catalogRow = agentProfileCatalogRow(profile)) => ({
  ...catalogRow,
  display_name: '',
  has_avatar: false,
  ui_meta_revisions: {},
  last_session: null,
  worker_session: null,
});
const agentPlatformState = (profile, platform) => {
  const profileState = agentProfileState(profile);
  if (!profileState) return null;
  profileState.platforms[platform] ??= {
    enabled: false,
    connected: false,
    restartGeneration: null,
    fieldSet: { app_id: false, app_secret: false },
  };
  return profileState.platforms[platform];
};
const configuredAgentPlatform = (state) =>
  state.fieldSet.app_id === true && state.fieldSet.app_secret === true;
const publicAgentPlatformState = (state) => {
  if (!state.enabled) return 'disabled';
  if (!configuredAgentPlatform(state)) return 'not_configured';
  return state.connected ? 'connected' : 'pending_restart';
};
const publicAgentPlatform = (profile, platform = 'feishu') => {
  const state = agentPlatformState(profile, platform);
  return {
    id: platform,
    name: 'Feishu / Lark',
    enabled: state.enabled,
    configured: configuredAgentPlatform(state),
    state: publicAgentPlatformState(state),
    gateway_running: true,
    error_message: null,
    restart_generation: state.restartGeneration ?? null,
    fields: [
      {
        key: 'app_id',
        label: 'App ID',
        description: 'Identifies this Agent channel.',
        required: true,
        advanced: false,
        is_set: state.fieldSet.app_id === true,
      },
      {
        key: 'app_secret',
        label: 'App secret',
        description: 'Used to connect this Agent channel.',
        required: true,
        advanced: false,
        is_set: state.fieldSet.app_secret === true,
      },
    ],
  };
};
const pendingAgentPairingCount = (profile) =>
  agentProfileState(profile)?.pairings?.pending?.length ?? 0;

const modelProfileKey = (profile) => (profile === null || profile === undefined ? 'main' : profile);
const modelProfile = (profile) => modelAuthority?.profiles?.[modelProfileKey(profile)] ?? null;
const modelAuthorityProfileCatalogRow = (profile) => {
  const identity = modelProfile(profile === 'default' ? null : profile)?.current ?? null;
  return {
    name: profile,
    path: `/fixture/profiles/${profile}`,
    is_default: profile === 'default',
    gateway_running: true,
    model: identity?.model ?? null,
    provider: identity?.provider ?? null,
    skill_count: 0,
    description: `${profile} model authority fixture Profile`,
    description_auto: true,
  };
};
const modelProvider = (profile, slug) =>
  modelProfile(profile)?.providers.find((provider) => provider.slug === slug) ?? null;
const modelProviderHasModel = (provider, model) =>
  provider?.models.some((entry) => (typeof entry === 'string' ? entry : entry.id) === model) ===
  true;
const privateProviderPattern = /^openai-compatible-\d+$/u;
const customProviderSlug = (name) =>
  String(name ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '') || 'custom-provider';
const allocateCustomProviderSlug = (profile, name) => {
  const base = customProviderSlug(name);
  let candidate = base;
  let suffix = 2;
  while (modelProvider(profile, candidate)) candidate = `${base}-${suffix++}`;
  return candidate;
};

const sanitizedModelParams = (params = {}) => {
  const sanitized = { ...params };
  if ('api_key' in sanitized) {
    delete sanitized.api_key;
    sanitized.api_key_submitted = true;
  }
  if ('authorization_code' in sanitized) {
    delete sanitized.authorization_code;
    sanitized.authorization_code_submitted = true;
  }
  return sanitized;
};

const recordModelAuthorityRequest = (request) => {
  if (!modelAuthority) return;
  if (
    !request.method.startsWith('model.') &&
    request.method !== 'session.create' &&
    request.method !== 'config.set'
  )
    return;
  modelAuthority.requests.push({
    method: request.method,
    params: sanitizedModelParams(request.params),
  });
};

const publicModelProvider = (provider, current) => ({
  ...provider,
  is_current: provider.slug === current.provider,
  models: provider.models.map((model) => (typeof model === 'string' ? model : { ...model })),
  ...(provider.custom_config ? { custom_config: { ...provider.custom_config } } : {}),
});

const modelCatalog = (profile, sessionId, includeUnconfigured) => {
  const catalog = modelProfile(profile);
  const live = sessionId ? liveSessions.get(sessionId) : null;
  const session = live ? durableSessions.get(live.storedSessionId) : null;
  const sessionCurrent =
    session?.model_provider && session?.model
      ? { provider: session.model_provider, model: session.model }
      : null;
  return {
    profile: catalog.profile,
    current: { ...catalog.current },
    session_current: sessionCurrent,
    deferred: session?.deferred_model ? { ...session.deferred_model } : null,
    providers: catalog.providers
      .filter((provider) => includeUnconfigured || provider.configured)
      .map((provider) => publicModelProvider(provider, catalog.current)),
    refreshed_at: new Date().toISOString(),
  };
};

const persistFixtureState = () => {
  if (!fixtureStatePath) return;
  // A second process may read this state while the gateway is saving it.
  const temporary = `${fixtureStatePath}.${process.pid}.tmp`;
  writeFileSync(
    temporary,
    `${JSON.stringify({
      nextSession,
      nextSemanticPreview,
      nextSemanticArchive,
      nextProfileHandoff,
      nextRpcSequence,
      nextQueueItem,
      nextDispatch,
      nextTurn,
      processStarts,
      crashRequests,
      recoveryPending,
      projects: fixtureProjects,
      projectLabelMemory: Object.fromEntries(projectLabelMemory),
      sessions: [...durableSessions.values()].map((session) => ({
        ...session,
        semanticArchive:
          semanticArchives.get(
            semanticArchiveKey(session.profile, session.stored_session_id ?? session.session_id)
          ) ?? null,
      })),
      managedProjectlessWorkspaces: [...managedProjectlessWorkspaces.values()],
      semanticPreviews: [...semanticPreviews.values()],
      profileHandoffs,
      profileHandoffTombstones,
      profileHandoffCrashEvents,
      profileHandoffWorkflowArchives,
      ...(modelAuthority ? { modelAuthority } : {}),
      ...(agentsAndChannels ? { agentsAndChannels } : {}),
      queueControllers: [...queueControllers.values()],
      idempotencyLedgers,
      goalStates,
      permissionModes,
      executionPolicies,
      rpcCalls,
      turnStarts,
      reconciliations,
      staleTokenRejections,
    })}\n`
  );
  renameSync(temporary, fixtureStatePath);
};
const durableSessionForRequest = (params) => {
  const session = durableSessions.get(params?.session_id);
  return session?.profile === (params?.profile ?? null) ? session : null;
};
const permissionModeOptions = [
  {
    id: 'default',
    name: 'Strict',
    description: 'Ask before edits and shell commands.',
  },
  {
    id: 'accept_edits',
    name: 'Standard',
    description: 'Allow edits while asking for riskier actions.',
  },
  {
    id: 'dont_ask',
    name: 'Full access',
    description: 'Allow this Hermes session to proceed without prompts.',
  },
];
const permissionModeKey = (live) => JSON.stringify([live.profile ?? null, live.storedSessionId]);
const publicPermissionModeState = (live) => ({
  current_mode_id: permissionModes[permissionModeKey(live)] ?? 'default',
  execution_policy: executionPolicies[permissionModeKey(live)],
  available_modes: permissionModeOptions,
});
const projectFor = (id, projectPath, profile) =>
  fixtureProjects.find(
    (project) =>
      project.id === id && project.path === projectPath && project.profile === (profile ?? null)
  );
const publicProject = (project) => ({
  id: project.id,
  path: project.path,
  label: project.label,
  profile: project.profile,
  is_auto: project.is_auto,
  session_count: [...durableSessions.values()].filter(
    (session) => session.cwd === project.path && session.profile === project.profile
  ).length,
  last_active: '2026-08-13T00:00:00.000Z',
});

const response = (request, result = { ok: true }) =>
  write({ jsonrpc: '2.0', id: request.id, result });
const errorResponse = (request, code, message, data) =>
  write({
    jsonrpc: '2.0',
    id: request.id,
    error: { code, message, ...(data === undefined ? {} : { data }) },
  });
const emit = (type, sessionId, payload) =>
  write({
    jsonrpc: '2.0',
    method: 'event',
    params: { type, session_id: sessionId, payload },
  });
const mark = (entry) => {
  if (!markerPath) return;
  appendFileSync(markerPath, `${JSON.stringify(entry)}\n`);
};
const queueOwnerKey = (profile, storedSessionId) =>
  JSON.stringify([profile ?? null, storedSessionId]);
const controllerFor = (profile, storedSessionId) => {
  const key = queueOwnerKey(profile, storedSessionId);
  let controller = queueControllers.get(key);
  if (!controller) {
    controller = {
      profile: profile ?? null,
      stored_session_id: storedSessionId,
      state: 'active',
      revision: 0,
      pause_reason: null,
      items: [],
    };
    queueControllers.set(key, controller);
  }
  return controller;
};
const idempotencyLedgerEntry = (profile, storedSessionId, idempotencyKey) =>
  idempotencyLedgers.find(
    (entry) =>
      (entry.profile ?? null) === (profile ?? null) &&
      entry.stored_session_id === storedSessionId &&
      entry.idempotency_key === idempotencyKey
  );
const publicQueueSnapshot = (controller) => ({
  profile: controller.profile ?? null,
  stored_session_id: controller.stored_session_id,
  state: controller.state,
  revision: controller.revision,
  pause_reason: controller.pause_reason ?? null,
  items: [...controller.items]
    .sort((left, right) => left.position - right.position)
    .map((item) => ({
      queue_item_id: item.queue_item_id,
      position: item.position,
      text: item.text,
      status: item.status,
      dispatch_token: item.dispatch_token ?? null,
      turn_id: item.turn_id ?? null,
      created_at: item.created_at,
      updated_at: item.updated_at,
    })),
});
const normalizeQueuePositions = (controller) => {
  controller.items
    .sort((left, right) => left.position - right.position)
    .forEach((item, position) => {
      item.position = position;
    });
};
const emitQueueUpdated = (sessionId, controller) =>
  emit('session.queue.updated', sessionId, publicQueueSnapshot(controller));
const queueTarget = (request) => {
  const sessionId = request.params?.session_id;
  const live = liveSessions.get(sessionId);
  if (!live) {
    errorResponse(request, 4404, 'turn queue owner is not active', {
      kind: 'turn_queue_owner_mismatch',
    });
    return null;
  }
  const requestedProfile = request.params?.profile ?? null;
  if ((requestedProfile ?? 'default') !== (live.profile ?? 'default')) {
    errorResponse(request, 4404, 'turn queue profile does not match the live session', {
      kind: 'turn_queue_owner_mismatch',
    });
    return null;
  }
  return {
    sessionId,
    live,
    controller: controllerFor(live.profile ?? null, live.storedSessionId),
  };
};
const durableQueueTarget = (request) => {
  const storedSessionId = request.params?.stored_session_id;
  const durable = durableSessions.get(storedSessionId);
  if (!durable) {
    errorResponse(request, 4404, 'durable turn queue owner does not exist', {
      kind: 'turn_queue_owner_mismatch',
    });
    return null;
  }
  const requestedProfile = request.params?.profile ?? null;
  if ((requestedProfile ?? 'default') !== (durable.profile ?? 'default')) {
    errorResponse(request, 4404, 'turn queue profile does not match the durable session', {
      kind: 'turn_queue_owner_mismatch',
    });
    return null;
  }
  const controller = queueControllers.get(queueOwnerKey(durable.profile, storedSessionId)) ?? {
    profile: durable.profile ?? null,
    stored_session_id: storedSessionId,
    state: 'active',
    revision: 0,
    pause_reason: null,
    items: [],
  };
  return { controller };
};
const acceptExpectedRevision = (request, controller) => {
  if (request.params?.expected_revision === controller.revision) return true;
  errorResponse(request, 4409, 'turn queue revision conflict', {
    kind: 'turn_queue_revision_conflict',
    queue: publicQueueSnapshot(controller),
  });
  return false;
};
const queueRejected = (request, controller, message) =>
  errorResponse(request, 4402, message, {
    kind: 'turn_queue_rejected',
    queue: publicQueueSnapshot(controller),
  });
const recordTurnStart = ({ source, live, item = null, text, turnId = null }) => {
  const resolvedTurnId = turnId ?? `fixture-turn-${nextTurn++}`;
  turnStarts.push({
    sequence: turnStarts.length + 1,
    source,
    profile: live.profile ?? null,
    storedSessionId: live.storedSessionId,
    queueItemId: item?.queue_item_id ?? null,
    dispatchToken: item?.dispatch_token ?? null,
    turnId: resolvedTurnId,
    text,
  });
  live.activeTurnId = resolvedTurnId;
  live.activeQueueItemId = item?.queue_item_id ?? null;
  live.activeText = text;
  const durable = durableSessions.get(live.storedSessionId);
  if (durable) {
    durable.active = true;
    durable.active_turn_id = resolvedTurnId;
    durable.active_queue_item_id = item?.queue_item_id ?? null;
    durable.active_text = text;
  }
  persistFixtureState();
  return resolvedTurnId;
};
const completeTurnQueueItem = (sessionId, live, controller, item, status = 'complete') => {
  emit('message.complete', sessionId, { text: `Completed ${item.text}`, status });
  const durable = durableSessions.get(live.storedSessionId);
  if (durable) {
    durable.active = false;
    durable.active_turn_id = null;
    durable.active_queue_item_id = null;
    durable.active_text = null;
  }
  controller.items = controller.items.filter(
    (candidate) => candidate.queue_item_id !== item.queue_item_id
  );
  normalizeQueuePositions(controller);
  controller.revision += 1;
  live.activeTurnId = null;
  live.activeQueueItemId = null;
  live.activeText = null;
  persistFixtureState();
  emitQueueUpdated(sessionId, controller);
};
const acceptDispatchToken = (controller, item, dispatchToken) => {
  if (item.dispatch_token === dispatchToken) return true;
  staleTokenRejections.push({
    code: 4402,
    kind: 'turn_queue_rejected',
    message: 'stale dispatch token',
    storedSessionId: controller.stored_session_id,
    queueItemId: item.queue_item_id,
    dispatchToken,
  });
  persistFixtureState();
  return false;
};
const startClaimedQueueItem = (sessionId, live, controller, item, source) => {
  recordTurnStart({ source, live, item, text: item.text, turnId: item.turn_id });
  emit('message.delta', sessionId, { text: `Running ${item.text}` });
  if (item.text.includes('[hold]')) return;
  completeTurnQueueItem(sessionId, live, controller, item);
  if (controller.state === 'active') dispatchQueueHead(sessionId, live, controller);
};
const claimQueueItem = (controller, item) => {
  item.status = 'dispatching';
  item.dispatch_token = `fixture-dispatch-${nextDispatch++}`;
  item.turn_id = `fixture-turn-${nextTurn++}`;
  item.dispatch_phase = 'started';
  item.terminal_status = null;
  item.updated_at = 1_786_492_800 + nextDispatch;
  controller.revision += 1;
};
function dispatchQueueHead(sessionId, live, controller) {
  const item = [...controller.items]
    .sort((left, right) => left.position - right.position)
    .find((candidate) => candidate.status === 'queued');
  if (!item || controller.state !== 'active') return;
  claimQueueItem(controller, item);
  persistFixtureState();
  emitQueueUpdated(sessionId, controller);
  startClaimedQueueItem(sessionId, live, controller, item, 'queue-continue');
}
const seedRecoveryControllers = () => {
  const fixtures = [
    ['fixture-recovery-prepared', 'prepared', 'Prepared recovery turn'],
    ['fixture-recovery-proven', 'proven', 'Proven recovery turn'],
    ['fixture-recovery-uncertain', 'uncertain', 'Uncertain recovery turn'],
  ];
  for (const [storedSessionId, recoveryKind, text] of fixtures) {
    const controller = controllerFor(null, storedSessionId);
    const queueItemId = `fixture-recovery-${recoveryKind}`;
    const dispatchToken = `fixture-recovery-token-${recoveryKind}`;
    const turnId = `fixture-recovery-turn-${recoveryKind}`;
    controller.state = 'active';
    controller.pause_reason = null;
    controller.revision += 1;
    controller.items = [
      {
        queue_item_id: queueItemId,
        position: 0,
        text,
        status: 'dispatching',
        dispatch_token: dispatchToken,
        turn_id: turnId,
        created_at: 1_786_492_800,
        updated_at: 1_786_492_801,
        dispatch_phase: recoveryKind === 'prepared' ? 'prepared' : 'started',
        terminal_status: null,
        recovery_kind: recoveryKind,
      },
    ];
    if (recoveryKind !== 'prepared') {
      turnStarts.push({
        sequence: turnStarts.length + 1,
        source: `recovery-${recoveryKind}`,
        profile: null,
        storedSessionId,
        queueItemId,
        dispatchToken,
        turnId,
        text,
      });
    }
  }
  recoveryPending = true;
  crashRequests += 1;
  persistFixtureState();
};
const reconcileRecoveryControllers = () => {
  if (!turnQueueMode || !recoveryPending) return;
  for (const storedSessionId of [
    'fixture-recovery-prepared',
    'fixture-recovery-proven',
    'fixture-recovery-uncertain',
  ]) {
    const controller = controllerFor(null, storedSessionId);
    const item = controller.items[0];
    const recoveryKind = item?.recovery_kind;
    if (recoveryKind === 'prepared') {
      item.status = 'queued';
      item.terminal_status = 'not-started';
      controller.revision += 1;
      reconciliations.push({ storedSessionId, verdict: 'not-started' });
    } else if (recoveryKind === 'proven') {
      controller.items = [];
      controller.revision += 1;
      reconciliations.push({ storedSessionId, verdict: 'turn-exists' });
    } else if (recoveryKind === 'uncertain') {
      acceptDispatchToken(controller, item, `${item.dispatch_token}-stale`);
      controller.state = 'paused-by-error';
      controller.pause_reason = 'uncertain-dispatch';
      controller.revision += 1;
      reconciliations.push({ storedSessionId, verdict: 'uncertain' });
    }
  }
  recoveryPending = false;
};
const seedProfileIsolationControllers = () => {
  if (!turnQueueMode || !fixtureProfile) return;
  for (const [profile, text] of [
    [null, 'Launch shared-stored sentinel'],
    [fixtureProfile, 'Named shared-stored sentinel'],
  ]) {
    const controller = controllerFor(profile, 'fixture-shared-stored-pressure');
    if (controller.revision !== 0 || controller.items.length !== 0) continue;
    controller.revision = 1;
    controller.items = [
      {
        queue_item_id: `fixture-shared-stored-${profile ?? 'launch'}`,
        position: 0,
        text,
        status: 'queued',
        dispatch_token: null,
        turn_id: null,
        created_at: 1_786_492_800,
        updated_at: 1_786_492_800,
        idempotency_key: `fixture-shared-stored-${profile ?? 'launch'}`,
        dispatch_phase: null,
        terminal_status: null,
      },
    ];
  }
};
const seedInactiveHydrationController = () => {
  if (!turnQueueMode) return;
  const controller = controllerFor(null, 'fixture-cold-sidebar');
  if (controller.revision !== 0 || controller.items.length !== 0) return;
  controller.state = 'paused-by-stop';
  controller.pause_reason = 'user-paused';
  controller.revision = 1;
  controller.items = [
    {
      queue_item_id: 'fixture-cold-sidebar-1',
      position: 0,
      text: 'Cold queued one',
      status: 'queued',
      dispatch_token: null,
      turn_id: null,
      created_at: 1_786_492_700,
      updated_at: 1_786_492_701,
    },
    {
      queue_item_id: 'fixture-cold-sidebar-2',
      position: 1,
      text: 'Cold queued two',
      status: 'queued',
      dispatch_token: null,
      turn_id: null,
      created_at: 1_786_492_702,
      updated_at: 1_786_492_703,
    },
  ];
};
const replayActiveQueueTurn = (sessionId) => {
  const live = liveSessions.get(sessionId);
  if (!turnQueueMode || !live) return;
  if (live.activeTurnId && live.activeText) {
    emit('message.delta', sessionId, { text: `Running ${live.activeText}` });
    return;
  }
  const controller = controllerFor(live.profile ?? null, live.storedSessionId);
  if (controller.state !== 'active') return;
  const item = controller.items.find((candidate) => candidate.status === 'dispatching');
  if (!item) return;
  live.activeTurnId = item.turn_id;
  live.activeQueueItemId = item.queue_item_id;
  live.activeText = item.text;
  const durable = durableSessions.get(live.storedSessionId);
  if (durable) {
    durable.active = true;
    durable.active_turn_id = item.turn_id;
    durable.active_queue_item_id = item.queue_item_id;
    durable.active_text = item.text;
  }
  persistFixtureState();
  emit('message.delta', sessionId, { text: `Running ${item.text}` });
};
const requestRead = (kind, sessionId, requestId, payload = {}) => {
  const current = pendingReads.get(requestId);
  if (!current) {
    pendingReads.set(requestId, { kind, sessionId, responses: 0, expired: false });
  }
  mark({ phase: 'request', kind, sessionId, requestId, payload });
  emit(`${kind}.read.request`, sessionId, { request_id: requestId, ...payload });
};
const expireRead = (kind, sessionId, requestId) => {
  const pending = pendingReads.get(requestId);
  if (pending && pending.kind === kind && pending.sessionId === sessionId) pending.expired = true;
  mark({ phase: 'expiry', kind, sessionId, requestId });
  emit(`${kind}.read.expire`, sessionId, { request_id: requestId });
};
const respondRead = (request, kind) => {
  const requestId = request.params?.request_id;
  const pending = typeof requestId === 'string' ? pendingReads.get(requestId) : undefined;
  if (
    !pending ||
    pending.kind !== kind ||
    pending.responses !== 0 ||
    pending.expired ||
    typeof request.params?.text !== 'string'
  ) {
    mark({
      phase: 'rejection',
      kind,
      requestId: typeof requestId === 'string' ? requestId : null,
      sessionId: pending?.sessionId ?? null,
      code: 4009,
    });
    errorResponse(
      request,
      4009,
      'desktop read response is unknown, mismatched, expired, or duplicate'
    );
    return;
  }
  pending.responses += 1;
  mark({
    phase: 'response',
    kind,
    sessionId: pending.sessionId,
    requestId,
    text: request.params.text,
  });
  response(request);
};
const completeDesktopStep = (sessionId, text) =>
  emit('message.complete', sessionId, { text, status: 'complete' });
const approvalRecord = () => ({
  approval_id: `fixture-approval-${nextApproval++}`,
  command: 'rm -f /tmp/hermes-fixture-artifact',
  description: 'Delete the Hermes fixture artifact',
  choices: ['once', 'session', 'always', 'deny'],
  created_at: 1_786_492_800,
  expires_at: 1_786_493_100,
  status: 'pending',
  tool_id: 'approval-tool',
  tool_name: 'terminal',
  cwd: '/tmp',
});
const liveSessionByTitle = (title) =>
  [...liveSessions.entries()].find(([, session]) => session.title === title)?.[0] ?? null;

const semanticContent = {
  schema_version: 1,
  overview: 'Hermes fixture semantic archive',
  current_state: 'The archived task is ready to continue from a lossy semantic snapshot.',
  facts_and_constraints: ['Hermes remains the runtime and persistence authority.'],
  decisions: ['Keep the semantic archive after purging the original source.'],
  completed_actions: ['Archived the conversation from the active sidebar.'],
  artifacts: [{ path: 'tests/fixtures/oria-core/fake-tui-gateway.mjs' }],
  technical_details: [{ state: 'committed', grace_days: 30 }],
  subagent_results: [],
  unresolved_work: ['Continue in a distinct task if more work is needed.'],
  timeline: ['Archived', 'Refined', 'Reviewed'],
  coverage: {
    source_session_ids: [],
    source_message_count: 12,
    sections_generated: [],
    omitted_material_warning: 'Conversational phrasing was omitted.',
  },
};

const semanticSummary = (archive) =>
  archive
    ? {
        state: archive.state,
        archive_id: archive.archive_id,
        generated_at: archive.generated_at,
        purge_after: archive.purge_after,
        retain_source: archive.retain_source,
        source_purged_at: archive.source_purged_at,
        stale_reason: archive.stale_reason,
        source_message_count: archive.source_message_count,
        source_cleanup_error: archive.source_cleanup_error,
        memory_sync_state: archive.memory_sync_state,
        memory_sync_error: archive.memory_sync_error,
      }
    : null;

const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const profileIdentityMatches = (identity, profile, storedSessionId) =>
  identity?.profile === (profile ?? null) && identity?.stored_session_id === storedSessionId;
const profileHandoffContext = (targetProfile, attachments) => ({
  schema_version: 1,
  objective:
    targetProfile === 'compliance'
      ? 'Review approved launch claims'
      : 'Verify the compliance handoff outcome',
  original_request: 'Continue the reviewed work in the target Profile',
  facts: ['Profile authority must remain isolated'],
  decisions: ['Transfer only the reviewed structured package'],
  completed: targetProfile === 'qa' ? ['Compliance review completed'] : [],
  remaining: targetProfile === 'qa' ? ['Run regression verification'] : ['Review claims'],
  risks: ['Do not import source Profile memory or credentials'],
  workspace: null,
  attachments: attachments.map(({ id, filename }) => ({ id, filename })),
});
const profileHandoffWorkflowId = (source) => {
  const incoming = profileHandoffs.find(
    (handoff) =>
      handoff.status === 'committed' &&
      profileIdentityMatches(handoff.target, source.profile, source.session_id)
  );
  if (incoming) return incoming.workflow_id;
  const outgoing = profileHandoffs.find(
    (handoff) =>
      handoff.status === 'committed' &&
      profileIdentityMatches(handoff.source, source.profile, source.session_id)
  );
  return outgoing?.workflow_id ?? `workflow-${source.session_id}`;
};
const profileHandoffWorkflowTitle = (workflowId, source) => {
  const existing = profileHandoffs.find((handoff) => handoff.workflow_id === workflowId);
  return existing?.title ?? source.title ?? 'Hermes Profile handoff';
};
const profileHandoffCatalog = () => {
  const committed = profileHandoffs.filter((handoff) => handoff.status === 'committed');
  const latestByWorkflow = new Map();
  for (const handoff of committed) latestByWorkflow.set(handoff.workflow_id, handoff);
  return {
    workflows: [...latestByWorkflow.values()].map((handoff) => ({
      ...handoff,
      archived: profileHandoffWorkflowArchives[handoff.workflow_id] === true,
    })),
    handoffs: committed.map((handoff) => ({
      ...handoff,
      archived: profileHandoffWorkflowArchives[handoff.workflow_id] === true,
    })),
    tombstones: profileHandoffTombstones,
  };
};
const profileHandoffLiveTarget = (receipt) => {
  const stored = receipt.target ? durableSessions.get(receipt.target.stored_session_id) : undefined;
  if (!stored || stored.profile !== receipt.target?.profile) return null;
  const sessionId = `fake-live-${nextSession++}`;
  liveSessions.set(sessionId, {
    storedSessionId: stored.session_id,
    title: stored.title,
    cwd:
      stored.workspace_kind === 'project'
        ? stored.cwd
        : managedProjectlessWorkspace(stored.session_id).work,
    workspace_kind: stored.workspace_kind,
    project_id: stored.project_id,
    profile: stored.profile,
  });
  return {
    session_id: sessionId,
    stored_session_id: stored.session_id,
    profile: stored.profile,
    workspace_kind: stored.workspace_kind,
    project_id: stored.project_id,
    cwd: stored.workspace_kind === 'project' ? stored.cwd : null,
    // The desktop commit handler reads projectless scope details from the
    // response's `info` object, mirroring the real gateway contract.
    info:
      stored.workspace_kind === 'projectless'
        ? {
            cwd: managedProjectlessWorkspace(stored.session_id).work,
            projectless_output_directory: managedProjectlessWorkspace(stored.session_id).outputs,
          }
        : { cwd: stored.cwd },
    context: stored.handoff_context,
    workflow: {
      workflow_id: receipt.workflow_id,
      title: receipt.title,
      archived: profileHandoffWorkflowArchives[receipt.workflow_id] === true,
    },
    handoff: { handoff_id: receipt.handoff_id, workflow_id: receipt.workflow_id },
  };
};
const consumeProfileHandoffCrashMarker = () => {
  if (!profileHandoffCrashMarkerPath) return false;
  try {
    const marker = JSON.parse(readFileSync(profileHandoffCrashMarkerPath, 'utf8'));
    if (marker?.armed !== true) return false;
    writeFileSync(profileHandoffCrashMarkerPath, '{"armed":false,"consumed":true}\n');
    return true;
  } catch (error) {
    if (error?.code === 'ENOENT') return false;
    throw error;
  }
};

process.on('exit', (code) => {
  if (ephemeralManagedRoot) rmSync(ephemeralManagedRoot, { recursive: true, force: true });
  if (process.env.FAKE_ORIA_CORE_EXIT_MARKER) {
    writeFileSync(process.env.FAKE_ORIA_CORE_EXIT_MARKER, String(code));
  }
});

seedProfileIsolationControllers();
seedInactiveHydrationController();
processStarts += 1;
reconcileRecoveryControllers();
persistFixtureState();

if (mode !== 'no-ready') {
  write({
    jsonrpc: '2.0',
    method: 'event',
    params: { type: 'gateway.ready', payload: { skin: 'test', change_events: true } },
  });
}
if (mode === 'crash-after-ready' || crashLoopArmed) {
  process.stderr.write('fixture crash evidence\n');
  setTimeout(() => process.exit(9), 25);
}

createInterface({ input: process.stdin }).on('line', (line) => {
  const request = JSON.parse(line);
  recordModelAuthorityRequest(request);
  if (modelAuthority && request.method === 'config.set') {
    const live = liveSessions.get(request.params?.session_id);
    const session = live ? durableSessions.get(live.storedSessionId) : null;
    const key = request.params?.key;
    const value = request.params?.value;
    if (!live || !session) {
      persistFixtureState();
      errorResponse(request, 4007, 'config session not found');
      return;
    }
    if (key === 'fast' && (value === 'fast' || value === 'normal')) {
      session.fast = value === 'fast';
    } else if (key === 'reasoning' && (value === 'none' || value === 'medium')) {
      session.reasoning_effort = value;
    } else {
      persistFixtureState();
      errorResponse(request, 4002, 'unsupported session model capability');
      return;
    }
    session.updated_at = new Date().toISOString();
    persistFixtureState();
    response(request, { key, value });
    return;
  }
  if (modelAuthority && request.method.startsWith('model.')) {
    const profile = request.params?.profile ?? null;
    const catalog = modelProfile(profile);
    const providerSlug = request.params?.provider;
    if (!catalog) {
      persistFixtureState();
      errorResponse(request, 4007, 'model Profile not found');
      return;
    }
    if (typeof providerSlug === 'string' && privateProviderPattern.test(providerSlug)) {
      persistFixtureState();
      errorResponse(request, 4017, 'application-private provider ids are rejected');
      return;
    }

    if (request.method === 'model.options') {
      const sessionId = request.params?.session_id;
      if (sessionId) {
        const live = liveSessions.get(sessionId);
        if (!live || live.profile !== profile) {
          persistFixtureState();
          errorResponse(request, 4007, 'model session not found for Profile');
          return;
        }
      }
      const result = modelCatalog(
        profile,
        sessionId,
        request.params?.include_unconfigured === true
      );
      persistFixtureState();
      response(request, result);
      return;
    }

    if (request.method === 'model.set') {
      const provider = modelProvider(profile, providerSlug);
      const targetModel = request.params?.model;
      const scope = request.params?.scope;
      if (
        !provider?.configured ||
        typeof targetModel !== 'string' ||
        !modelProviderHasModel(provider, targetModel) ||
        !['profile', 'session', 'once'].includes(scope)
      ) {
        persistFixtureState();
        errorResponse(request, 4018, 'canonical configured model identity required');
        return;
      }
      if (targetModel === 'fail-model') {
        persistFixtureState();
        errorResponse(request, 5038, 'fixture model switch failure');
        return;
      }
      if (targetModel === 'gpt-5-pro' && request.params?.confirm_expensive_model !== true) {
        persistFixtureState();
        response(request, {
          provider: providerSlug,
          model: targetModel,
          scope,
          deferred: false,
          confirmation_required: true,
          message: 'Higher fixture cost',
        });
        return;
      }
      if (scope === 'profile') {
        if (request.params?.session_id !== undefined) {
          persistFixtureState();
          errorResponse(request, 4019, 'Profile model scope does not accept a session');
          return;
        }
        catalog.current = { provider: providerSlug, model: targetModel };
        persistFixtureState();
        response(request, {
          provider: providerSlug,
          model: targetModel,
          scope,
          deferred: false,
          confirmation_required: false,
          message: null,
        });
        return;
      }
      const live = liveSessions.get(request.params?.session_id);
      const session = live ? durableSessions.get(live.storedSessionId) : null;
      if (!live || !session || live.profile !== profile || session.profile !== profile) {
        persistFixtureState();
        errorResponse(request, 4007, 'model session not found for Profile');
        return;
      }
      if (scope === 'once') {
        session.once_model = { provider: providerSlug, model: targetModel };
        persistFixtureState();
        response(request, {
          provider: providerSlug,
          model: targetModel,
          scope,
          deferred: false,
          confirmation_required: false,
          message: null,
        });
        return;
      }
      const deferred = session.active === true;
      if (deferred) {
        session.deferred_model = { provider: providerSlug, model: targetModel };
      } else {
        session.model_provider = providerSlug;
        session.model = targetModel;
        session.deferred_model = null;
      }
      persistFixtureState();
      response(request, {
        provider: providerSlug,
        model: targetModel,
        scope,
        deferred,
        confirmation_required: false,
        message: null,
      });
      return;
    }

    if (request.method === 'model.save_key') {
      const provider = modelProvider(profile, providerSlug);
      if (!provider || typeof request.params?.api_key !== 'string' || !request.params.api_key) {
        persistFixtureState();
        errorResponse(request, 4020, 'provider key input invalid');
        return;
      }
      provider.configured = true;
      provider.authenticated = true;
      provider.available = true;
      persistFixtureState();
      response(request);
      return;
    }

    if (request.method === 'model.disconnect') {
      const provider = modelProvider(profile, providerSlug);
      if (!provider?.configured || provider.slug === catalog.current.provider) {
        persistFixtureState();
        errorResponse(request, 4021, 'provider cannot be disconnected');
        return;
      }
      provider.configured = false;
      provider.authenticated = false;
      persistFixtureState();
      response(request);
      return;
    }

    if (request.method === 'model.auth.start') {
      const provider = modelProvider(profile, providerSlug);
      if (!provider || provider.auth_type !== 'oauth') {
        persistFixtureState();
        errorResponse(request, 4022, 'OAuth provider not found');
        return;
      }
      const attempt = {
        attempt_id: `fixture-oauth-${modelAuthority.nextAuthAttempt++}`,
        profile,
        provider: providerSlug,
        status: 'pending',
      };
      modelAuthority.authAttempts.push(attempt);
      persistFixtureState();
      response(request, {
        attempt_id: attempt.attempt_id,
        kind: 'browser',
        authorization_url: `https://auth.fixture.example/${attempt.attempt_id}`,
        user_code: `CODE-${attempt.attempt_id}`,
        expires_at: new Date(Date.now() + 10 * 60_000).toISOString(),
      });
      return;
    }

    if (
      request.method === 'model.auth.status' ||
      request.method === 'model.auth.complete' ||
      request.method === 'model.auth.cancel'
    ) {
      const attempt = modelAuthority.authAttempts.find(
        (candidate) => candidate.attempt_id === request.params?.attempt_id
      );
      if (!attempt || attempt.profile !== profile || attempt.provider !== providerSlug) {
        persistFixtureState();
        errorResponse(request, 4023, 'OAuth attempt not found');
        return;
      }
      if (request.method === 'model.auth.complete') {
        if (
          attempt.status !== 'pending' ||
          typeof request.params?.authorization_code !== 'string' ||
          !request.params.authorization_code
        ) {
          persistFixtureState();
          errorResponse(request, 4024, 'OAuth completion rejected');
          return;
        }
        attempt.status = 'connected';
        const provider = modelProvider(profile, providerSlug);
        provider.configured = true;
        provider.authenticated = true;
        provider.available = true;
      } else if (request.method === 'model.auth.cancel') {
        if (attempt.status !== 'pending') {
          persistFixtureState();
          errorResponse(request, 4025, 'OAuth attempt is terminal');
          return;
        }
        attempt.status = 'cancelled';
      }
      persistFixtureState();
      if (request.method === 'model.auth.cancel') response(request);
      else response(request, { attempt_id: attempt.attempt_id, status: attempt.status });
      return;
    }

    if (request.method === 'model.custom.test' || request.method === 'model.custom.upsert') {
      const models = request.params?.models;
      if (
        typeof request.params?.name !== 'string' ||
        typeof request.params?.base_url !== 'string' ||
        !/^https?:\/\//u.test(request.params.base_url) ||
        !['chat_completions', 'anthropic_messages'].includes(request.params?.api_mode) ||
        !Array.isArray(models) ||
        !models.length ||
        !models.includes(request.params?.default_model) ||
        typeof request.params?.discovery !== 'boolean'
      ) {
        persistFixtureState();
        errorResponse(request, 4026, 'custom provider input invalid');
        return;
      }
      if (request.method === 'model.custom.test') {
        persistFixtureState();
        response(request, { ok: true, reachable: true, models });
        return;
      }
      let provider = modelProvider(profile, providerSlug);
      if (providerSlug !== undefined && (!provider || provider.is_user_defined !== true)) {
        persistFixtureState();
        errorResponse(request, 4027, 'custom provider identity not found');
        return;
      }
      if (!provider) {
        provider = {
          slug: allocateCustomProviderSlug(profile, request.params.name),
          name: request.params.name,
          source: 'user-config',
          configured: false,
          authenticated: false,
          available: true,
          is_user_defined: true,
          auth_type: 'api_key',
          warning: null,
          models: [],
        };
        catalog.providers.push(provider);
      }
      provider.name = request.params.name;
      provider.source = 'user-config';
      provider.configured = true;
      provider.authenticated = true;
      provider.available = true;
      provider.auth_type = 'api_key';
      provider.custom_config = {
        base_url: request.params.base_url,
        api_mode: request.params.api_mode,
        default_model: request.params.default_model,
        models: [...models],
        discovery: request.params.discovery,
      };
      provider.models = models.map((model) => modelOption(model, model));
      persistFixtureState();
      response(request, { provider: publicModelProvider(provider, catalog.current) });
      return;
    }

    if (request.method === 'model.custom.preflight_delete') {
      const provider = modelProvider(profile, providerSlug);
      if (!provider?.configured || provider.is_user_defined !== true) {
        persistFixtureState();
        errorResponse(request, 4028, 'custom provider not found');
        return;
      }
      const revision = `fixture-delete-${modelAuthority.deleteRevision}`;
      persistFixtureState();
      response(request, {
        provider: providerSlug,
        profile_default: provider.slug === catalog.current.provider,
        session_count: 2,
        automation_count: 0,
        fallback_count: 1,
        auxiliary_count: 0,
        requires_confirmation: true,
        revision,
      });
      return;
    }

    if (request.method === 'model.custom.delete') {
      const providerIndex = catalog.providers.findIndex(
        (provider) => provider.slug === providerSlug && provider.is_user_defined === true
      );
      const expectedRevision = `fixture-delete-${modelAuthority.deleteRevision}`;
      if (
        providerIndex < 0 ||
        request.params?.revision !== expectedRevision ||
        request.params?.confirm !== true
      ) {
        persistFixtureState();
        errorResponse(request, 4029, 'custom provider delete revision rejected');
        return;
      }
      catalog.providers.splice(providerIndex, 1);
      modelAuthority.deleteRevision += 1;
      persistFixtureState();
      response(request);
      return;
    }

    if (
      request.method === 'model.profile.copy_preflight' ||
      request.method === 'model.profile.copy'
    ) {
      const source = modelProfile(request.params?.source_profile ?? null);
      const target = modelProfile(request.params?.target_profile ?? null);
      const providers = request.params?.providers;
      if (!source || !target || !Array.isArray(providers)) {
        persistFixtureState();
        errorResponse(request, 4030, 'Profile copy input invalid');
        return;
      }
      const results = providers.map((slug) => {
        const provider = source.providers.find(
          (candidate) => candidate.slug === slug && candidate.configured
        );
        if (!provider) {
          return {
            provider: slug,
            ok: false,
            credential_effect: 'unchanged',
            error: 'source_provider_missing',
          };
        }
        if (request.method === 'model.profile.copy') {
          const existing = target.providers.findIndex((candidate) => candidate.slug === slug);
          const clone = JSON.parse(JSON.stringify(provider));
          if (existing >= 0) target.providers.splice(existing, 1, clone);
          else target.providers.push(clone);
        }
        return {
          provider: slug,
          ok: true,
          credential_effect: provider.authenticated ? 'copied_by_hermes' : 'requires_auth',
        };
      });
      persistFixtureState();
      response(request, { providers: results, continuous_sync: false });
      return;
    }

    if (request.method === 'model.session.repair') {
      const session = durableSessions.get(request.params?.session_id);
      const provider = modelProvider(profile, providerSlug);
      if (
        !session ||
        session.profile !== profile ||
        !provider?.configured ||
        !modelProviderHasModel(provider, session.model)
      ) {
        persistFixtureState();
        errorResponse(request, 4031, 'provider_identity_missing');
        return;
      }
      session.model_provider = providerSlug;
      persistFixtureState();
      response(request, {
        status: 'repaired',
        profile,
        session_id: session.session_id,
        provider: providerSlug,
        model: session.model,
      });
      return;
    }
  }
  rpcCalls.push({
    sequence: nextRpcSequence++,
    method: request.method,
    params:
      request.method === 'messaging.platforms.update'
        ? {
            ...(request.params ?? {}),
            fields: Object.fromEntries(
              Object.keys(request.params?.fields ?? {}).map((field) => [field, '[redacted]'])
            ),
          }
        : (request.params ?? {}),
  });
  persistFixtureState();
  if (agentsAndChannels && request.method === 'model.options') {
    const profile = request.params?.profile ?? null;
    response(request, {
      profile,
      current: { provider: 'fixture', model: 'fixture-model' },
      session_current: null,
      deferred: null,
      providers: [
        {
          slug: 'fixture',
          name: 'Fixture model provider',
          source: 'built-in',
          configured: true,
          authenticated: true,
          available: true,
          is_current: true,
          is_user_defined: false,
          auth_type: 'api_key',
          warning: null,
          models: [modelOption('fixture-model', 'Fixture model')],
        },
      ],
      refreshed_at: new Date().toISOString(),
    });
    return;
  }
  if (modelAuthority && request.method === 'newcc.profiles.active.get') {
    response(request, { active: 'default' });
    return;
  }
  if (modelAuthority && request.method === 'newcc.profiles.catalog') {
    response(request, {
      profiles: ['default', 'qa'].map(modelAuthorityProfileCatalogRow),
    });
    return;
  }
  if (agentsAndChannels && ['profiles.describe', 'profiles.configure'].includes(request.method)) {
    const { name, ...changes } = request.params;
    const profile = agentProfileState(name);
    if (!profile) {
      errorResponse(request, 4004, 'unknown profile');
      return;
    }
    if (request.method === 'profiles.describe') {
      response(request, {
        name,
        description: profile.description ?? agentProfileCatalogRow(name).description,
        soul: profile.soul,
        reasoning_effort: 'medium',
        model: {
          provider: profile.provider ?? 'fixture',
          default: profile.model ?? 'fixture-model',
        },
        skills: [],
        toolsets: [],
        mcp_servers: [],
      });
      return;
    }
    const applied = {};
    for (const field of ['description', 'soul', 'model', 'provider']) {
      if (typeof changes[field] !== 'string') continue;
      profile[field] = changes[field];
      applied[field] = true;
    }
    persistFixtureState();
    response(request, { ok: true, applied });
    return;
  }
  if (agentsAndChannels && request.method === 'profiles.list') {
    response(request, {
      profiles: Object.keys(agentsAndChannels.profiles).map((profile) =>
        richProfileListRow(profile)
      ),
      bot_mode_protocol: true,
    });
    return;
  }
  if (agentsAndChannels && request.method === 'newcc.profiles.active.get') {
    response(request, { active: agentsAndChannels.activeProfile });
    return;
  }
  if (agentsAndChannels && request.method === 'newcc.profiles.active.set') {
    const profile = request.params?.profile;
    if (!agentProfileState(profile)) {
      errorResponse(request, 4007, 'Profile not found');
      return;
    }
    agentsAndChannels.activeProfile = profile;
    persistFixtureState();
    response(request, { active: profile });
    return;
  }
  if (agentsAndChannels && request.method === 'newcc.profiles.catalog') {
    response(request, {
      profiles: Object.keys(agentsAndChannels.profiles).map(agentProfileCatalogRow),
    });
    return;
  }
  if (agentsAndChannels && request.method === 'profiles.create') {
    const profile = request.params?.name;
    const cloneFrom = request.params?.clone_from;
    if (typeof profile !== 'string' || agentsAndChannels.profiles[profile]) {
      errorResponse(request, 4008, 'Profile already exists');
      return;
    }
    const source = cloneFrom === null ? null : agentProfileState(cloneFrom);
    agentsAndChannels.profiles[profile] = source
      ? cloneAgentProfileState(source)
      : {
          soul: '',
          soulExists: false,
          platforms: {},
          pairings: { pending: [], approved: [] },
        };
    persistFixtureState();
    response(request, { ok: true, name: profile, path: agentProfilePath(profile) });
    return;
  }
  if (agentsAndChannels && request.method === 'newcc.profiles.rename') {
    const profile = request.params?.profile;
    const newName = request.params?.new_name;
    const state = agentProfileState(profile);
    if (!state || typeof newName !== 'string' || agentsAndChannels.profiles[newName]) {
      errorResponse(request, 4007, 'Profile cannot be renamed');
      return;
    }
    agentsAndChannels.profiles[newName] = state;
    delete agentsAndChannels.profiles[profile];
    if (agentsAndChannels.activeProfile === profile) agentsAndChannels.activeProfile = newName;
    persistFixtureState();
    response(request, { profile: agentProfileCatalogRow(newName) });
    return;
  }
  if (agentsAndChannels && request.method === 'newcc.profiles.delete') {
    const profile = request.params?.profile;
    if (!agentProfileState(profile) || profile === 'default') {
      errorResponse(request, 4007, 'Profile cannot be deleted');
      return;
    }
    delete agentsAndChannels.profiles[profile];
    if (agentsAndChannels.activeProfile === profile) agentsAndChannels.activeProfile = 'default';
    persistFixtureState();
    response(request, { name: profile, path: agentProfilePath(profile) });
    return;
  }
  if (agentsAndChannels && request.method === 'newcc.profiles.soul.get') {
    const profile = request.params?.profile;
    const state = agentProfileState(profile);
    if (!state) {
      errorResponse(request, 4007, 'Profile not found');
      return;
    }
    response(request, { profile, content: state.soul, exists: state.soulExists });
    return;
  }
  if (agentsAndChannels && request.method === 'newcc.profiles.soul.set') {
    const profile = request.params?.profile;
    const state = agentProfileState(profile);
    if (!state || typeof request.params?.content !== 'string') {
      errorResponse(request, 4007, 'Profile not found');
      return;
    }
    state.soul = request.params.content;
    state.soulExists = true;
    persistFixtureState();
    response(request, { profile, content: state.soul });
    return;
  }
  if (agentsAndChannels && request.method === 'newcc.profiles.export') {
    const profile = request.params?.profile;
    const state = agentProfileState(profile);
    if (!state || typeof request.params?.output_path !== 'string') {
      errorResponse(request, 4007, 'Profile not found');
      return;
    }
    agentsAndChannels.exportedProfile = {
      name: profile,
      path: request.params.output_path,
      state: exportAgentProfileState(state),
    };
    persistFixtureState();
    response(request, { path: request.params.output_path });
    return;
  }
  if (agentsAndChannels && request.method === 'newcc.profiles.import') {
    const exported = agentsAndChannels.exportedProfile;
    if (!exported || request.params?.archive_path !== exported.path) {
      errorResponse(request, 4007, 'Profile archive not found');
      return;
    }
    const profile = request.params?.name ?? exported.name;
    if (agentsAndChannels.profiles[profile]) {
      errorResponse(request, 4007, 'Profile already exists');
      return;
    }
    agentsAndChannels.profiles[profile] = cloneFixtureValue(exported.state);
    persistFixtureState();
    response(request, { profile: agentProfileCatalogRow(profile) });
    return;
  }
  if (agentsAndChannels && request.method === 'messaging.platforms.list') {
    const profile = request.params?.profile;
    if (!agentProfileState(profile)) {
      errorResponse(request, 4007, 'Profile not found');
      return;
    }
    response(request, {
      profile,
      platforms: [publicAgentPlatform(profile)],
      pending_pairing_count: pendingAgentPairingCount(profile),
    });
    return;
  }
  if (agentsAndChannels && request.method === 'messaging.platforms.update') {
    const profile = request.params?.profile;
    const platform = request.params?.platform_id;
    const state = agentPlatformState(profile, platform);
    if (!state) {
      errorResponse(request, 4007, 'Profile not found');
      return;
    }
    if (typeof request.params?.enabled === 'boolean') state.enabled = request.params.enabled;
    for (const field of Object.keys(request.params?.fields ?? {})) state.fieldSet[field] = true;
    for (const field of request.params?.clear_fields ?? []) state.fieldSet[field] = false;
    state.connected = false;
    state.restartGeneration = (nextRpcSequence - 1).toString(16).padStart(16, '0');
    persistFixtureState();
    response(request, {
      ok: true,
      profile,
      platform,
      generation: state.restartGeneration,
    });
    return;
  }
  if (agentsAndChannels && request.method === 'messaging.gateway.restart') {
    const profile = request.params?.profile;
    const platform = request.params?.platform_id;
    const generation = request.params?.generation;
    const state = agentPlatformState(profile, platform);
    if (!state || generation !== state.restartGeneration) {
      errorResponse(request, 4007, 'Restart generation is stale');
      return;
    }
    state.connected = state.enabled && configuredAgentPlatform(state);
    state.restartGeneration = null;
    persistFixtureState();
    response(request, { ok: true, profile, platform, generation });
    return;
  }
  if (agentsAndChannels && request.method === 'messaging.platforms.test') {
    const profile = request.params?.profile;
    const platform = request.params?.platform_id;
    const state = agentPlatformState(profile, platform);
    if (!state) {
      errorResponse(request, 4007, 'Profile not found');
      return;
    }
    const stateName = publicAgentPlatformState(state);
    const ok = stateName === 'connected';
    const message =
      stateName === 'connected'
        ? 'Channel is connected.'
        : stateName === 'disabled'
          ? 'Channel is disabled.'
          : stateName === 'not_configured'
            ? 'Channel setup is incomplete.'
            : 'Channel is waiting for a gateway restart.';
    response(request, {
      ok,
      profile,
      platform,
      state: stateName,
      message,
    });
    return;
  }
  if (agentsAndChannels && request.method === 'messaging.pairing.list') {
    const profile = request.params?.profile;
    const state = agentProfileState(profile);
    if (!state) {
      errorResponse(request, 4007, 'Profile not found');
      return;
    }
    response(request, {
      profile,
      pending: state.pairings.pending,
      approved: state.pairings.approved,
    });
    return;
  }
  if (agentsAndChannels && request.method === 'messaging.pairing.approve') {
    const profile = request.params?.profile;
    const state = agentProfileState(profile);
    const index = state?.pairings.pending.findIndex(
      (pairing) =>
        pairing.platform === request.params?.platform &&
        pairing.request_id === request.params?.request_id &&
        pairing.user_id === request.params?.user_id
    );
    if (!state || index < 0) {
      errorResponse(request, 4007, 'Pairing request not found');
      return;
    }
    const [pairing] = state.pairings.pending.splice(index, 1);
    state.pairings.approved.push({ ...pairing, request_id: '' });
    persistFixtureState();
    response(request, {
      ok: true,
      profile,
      platform: pairing.platform,
      request_id: pairing.request_id,
      user_id: pairing.user_id,
    });
    return;
  }
  if (agentsAndChannels && request.method === 'messaging.pairing.revoke') {
    const profile = request.params?.profile;
    const state = agentProfileState(profile);
    const index = state?.pairings.approved.findIndex(
      (pairing) =>
        pairing.platform === request.params?.platform && pairing.user_id === request.params?.user_id
    );
    if (!state || index < 0) {
      errorResponse(request, 4007, 'Approved pairing not found');
      return;
    }
    const [pairing] = state.pairings.approved.splice(index, 1);
    persistFixtureState();
    response(request, {
      ok: true,
      profile,
      platform: pairing.platform,
      user_id: pairing.user_id,
    });
    return;
  }
  if (request.method === 'profiles.list') {
    const names = modelAuthorityMode
      ? ['default', 'qa']
      : profileHandoffMode
        ? ['default', 'compliance', 'qa']
        : fixtureProfile
          ? ['default', fixtureProfile]
          : ['default'];
    response(request, {
      profiles: [...new Set(names)].map((profile) =>
        richProfileListRow(
          profile,
          modelAuthorityMode
            ? modelAuthorityProfileCatalogRow(profile)
            : agentProfileCatalogRow(profile)
        )
      ),
      bot_mode_protocol: true,
    });
    return;
  }
  if (request.method === 'projects.tree') {
    const requestedProfile = request.params?.profile ?? null;
    const fixtureResponse = projectTreeResponses.shift() ?? 'ready';
    if (fixtureResponse === 'error') {
      errorResponse(request, 5037, 'sidebar fixture project list failure');
      return;
    }
    const result = {
      projects: fixtureProjects
        .filter(
          (project) =>
            fixtureResponse !== 'empty' && project.visible && project.profile === requestedProfile
        )
        .map(publicProject),
      active_id: null,
      scoped_session_ids: [],
    };
    if (fixtureResponse === 'delay') {
      setTimeout(() => response(request, result), 10_000);
      return;
    }
    response(request, result);
    return;
  }
  if (request.method === 'projects.path.upsert') {
    const projectPath = request.params?.path;
    const profile = request.params?.profile ?? null;
    let project = fixtureProjects.find(
      (candidate) => candidate.path === projectPath && candidate.profile === profile
    );
    if (!project) {
      project = {
        id: `p_fixture_${fixtureProjects.length + 1}`,
        path: projectPath,
        label:
          request.params?.name ??
          projectLabelMemory.get(projectLabelKey(profile, projectPath)) ??
          path.basename(projectPath),
        profile,
        is_auto: false,
        visible: true,
      };
      fixtureProjects.push(project);
    } else {
      project.visible = true;
      project.is_auto = false;
      if (request.params?.name) project.label = request.params.name;
    }
    rememberProjectLabel(profile, projectPath, project.label);
    persistFixtureState();
    response(request, { project: publicProject(project) });
    return;
  }
  if (request.method === 'projects.rename') {
    let project = projectFor(
      request.params?.id,
      request.params?.path,
      request.params?.profile ?? null
    );
    if (!project) {
      errorResponse(request, 4007, 'no such project');
      return;
    }
    if (request.params?.is_auto === true) {
      project.id = `p_fixture_promoted_${fixtureProjects.indexOf(project) + 1}`;
      project.is_auto = false;
    }
    project.label = request.params?.name;
    rememberProjectLabel(project.profile, project.path, project.label);
    persistFixtureState();
    response(request, { project: publicProject(project) });
    return;
  }
  if (request.method === 'projects.remove') {
    const project = projectFor(
      request.params?.id,
      request.params?.path,
      request.params?.profile ?? null
    );
    if (!project) {
      errorResponse(request, 4007, 'no such project');
      return;
    }
    rememberProjectLabel(project.profile, project.path, project.label);
    project.visible = false;
    persistFixtureState();
    response(request, { removed: true });
    return;
  }
  if (request.method === 'projects.resolve') {
    const project = projectFor(
      request.params?.id,
      request.params?.path,
      request.params?.profile ?? null
    );
    if (!project?.visible) {
      errorResponse(request, 4007, 'no such project');
      return;
    }
    response(request, {
      project_id: project.id,
      profile: project.profile,
      root: realpathSync(project.path),
      is_auto: project.is_auto,
    });
    return;
  }
  if (mode === 'capabilities' && request.method === 'gateway.capabilities') {
    response(request, { per_session_exclusive_submit: true });
    return;
  }
  if (mode === 'capabilities' && request.method === 'client.capabilities') {
    if (request.params?.server_requests !== false || request.params?.desktop_local !== false) {
      errorResponse(request, -32602, 'Unexpected transport claim');
      return;
    }
    response(request, { declines_not_shown: true, canonical_clarify_batch: true });
    return;
  }
  if (request.method === 'session.list') {
    const archived = request.params?.archived ?? 'exclude';
    const profile = request.params?.profile ?? null;
    response(request, {
      sessions: [...durableSessions.values()]
        .filter((session) => {
          if (session.profile !== profile) return false;
          if (archived === 'include') return true;
          if (archived === 'only') return session.archived;
          return !session.archived;
        })
        .map((session) => {
          const listed = {
            ...session,
            pinned: session.pinned === true,
            semantic_archive: semanticSummary(
              semanticArchives.get(semanticArchiveKey(session.profile, session.session_id))
            ),
          };
          delete listed.semanticArchive;
          if (modelAuthorityMode && privateProviderPattern.test(listed.model_provider ?? '')) {
            delete listed.model_provider;
            delete listed.legacy_base_url;
          }
          return listed;
        }),
    });
    return;
  }
  if (request.method === 'session.create') {
    if (mode === 'create-error' && request.params?.title === undefined) {
      errorResponse(request, 5034, 'fixture create failure');
      return;
    }
    const createProfile = request.params?.profile ?? null;
    const createCatalog = modelAuthority ? modelProfile(createProfile) : null;
    const explicitProvider = request.params?.provider;
    const explicitModel = request.params?.model;
    if (
      modelAuthority &&
      ((explicitProvider === undefined) !== (explicitModel === undefined) ||
        (explicitProvider !== undefined &&
          (privateProviderPattern.test(explicitProvider) ||
            !modelProvider(createProfile, explicitProvider)?.configured ||
            !modelProviderHasModel(modelProvider(createProfile, explicitProvider), explicitModel))))
    ) {
      persistFixtureState();
      errorResponse(request, 4032, 'session create requires a committed canonical model identity');
      return;
    }
    const createIdentity =
      explicitProvider === undefined
        ? createCatalog?.current
        : { provider: explicitProvider, model: explicitModel };
    const suffix = nextSession++;
    const session_id = `fake-live-${suffix}`;
    const stored_session_id = `fake-stored-${suffix}`;
    const workspace_kind = request.params?.workspace_kind;
    const project_id = request.params?.project_id ?? null;
    const publicCwd = request.params?.cwd ?? null;
    if (
      (workspace_kind === 'project' && (!publicCwd || !project_id)) ||
      (workspace_kind === 'projectless' && (publicCwd || project_id)) ||
      (workspace_kind !== 'project' && workspace_kind !== 'projectless')
    ) {
      errorResponse(request, 4000, 'invalid desktop session scope');
      return;
    }
    const managed =
      workspace_kind === 'projectless' ? managedProjectlessWorkspace(stored_session_id) : null;
    const cwd = workspace_kind === 'project' ? publicCwd : managed.work;
    liveSessions.set(session_id, {
      storedSessionId: stored_session_id,
      title:
        request.params?.title ??
        (mode === 'create-hydrate-error' || mode === 'create-hydrate-error-rollback-delay'
          ? 'Create hydrate failure fixture'
          : mode === 'create-submit-error-rollback-delay'
            ? 'Create submit failure fixture'
            : 'Hermes fixture'),
      cwd,
      workspace_kind,
      project_id,
      profile: createProfile,
      ...(createIdentity
        ? { model_provider: createIdentity.provider, model: createIdentity.model }
        : {}),
      updated_at: new Date().toISOString(),
      archived: false,
      semanticArchive: null,
    });
    // Semantics of the real gateway: a session created by a managed-worktree
    // authorization is durable immediately (it never receives a prompt, but it
    // must survive restarts and be visible in the sidebar), while ordinary
    // sessions remain transient until their first prompt — a rejected first
    // prompt must leave no durable row behind for the desktop to reconcile.
    if (
      request.params?.managed_worktree_authorization !== undefined &&
      !durableSessions.has(stored_session_id)
    ) {
      durableSessions.set(stored_session_id, {
        session_id: stored_session_id,
        title: liveSessions.get(session_id)?.title ?? 'Hermes fixture',
        cwd: workspace_kind === 'project' ? cwd : null,
        workspace_kind,
        project_id,
        profile: createProfile,
        ...(workspace_kind === 'projectless'
          ? {
              projectless_output_directory: managedProjectlessWorkspace(stored_session_id).outputs,
            }
          : {}),
        ...(createIdentity
          ? { model_provider: createIdentity.provider, model: createIdentity.model }
          : {}),
        deferred_model: null,
        once_model: null,
        prompts: [],
        messages: [],
        updated_at: new Date().toISOString(),
        archived: false,
        pinned: false,
        semanticArchive: null,
      });
    }
    persistFixtureState();
    const createResult = {
      session_id,
      stored_session_id,
      workspace_kind,
      project_id,
      cwd: workspace_kind === 'project' ? cwd : null,
      info: { cwd, profile_name: createProfile },
    };
    if (firstMessageWelcomeFlashMode) {
      setTimeout(() => response(request, createResult), 200);
    } else if (mode === 'create-response-delay') {
      setTimeout(() => response(request, createResult), 250);
    } else response(request, createResult);
    return;
  }
  if (request.method === 'session.branch') {
    const parent = liveSessions.get(request.params?.session_id);
    const source = parent ? durableSessions.get(parent.storedSessionId) : null;
    if (!parent || !source) {
      errorResponse(request, 4007, 'session not found');
      return;
    }
    if ((source.messages ?? []).length === 0) {
      errorResponse(request, 4008, 'nothing to branch — send a message first');
      return;
    }
    const suffix = nextSession++;
    const session_id = `fake-live-${suffix}`;
    const stored_session_id = `fake-stored-${suffix}`;
    const title = request.params?.name || `${source.title ?? 'branch'} (branch)`;
    const managed =
      source.workspace_kind === 'projectless'
        ? managedProjectlessWorkspaces.get(parent.storedSessionId)
        : null;
    if (source.workspace_kind === 'projectless' && !managed) {
      errorResponse(request, 5008, 'projectless branch source has no managed workspace');
      return;
    }
    if (managed) {
      managedProjectlessWorkspaces.set(stored_session_id, {
        storedSessionId: stored_session_id,
        work: managed.work,
        outputs: managed.outputs,
      });
    }
    durableSessions.set(stored_session_id, {
      ...source,
      session_id: stored_session_id,
      parent_session_id: parent.storedSessionId,
      title,
      messages: (source.messages ?? []).map((message) => ({ ...message })),
      prompts: (source.prompts ?? []).map((prompt) => ({ ...prompt })),
      updated_at: new Date().toISOString(),
      archived: false,
      pinned: false,
    });
    const effectiveCwd = source.workspace_kind === 'project' ? source.cwd : managed.work;
    liveSessions.set(session_id, {
      storedSessionId: stored_session_id,
      title,
      cwd: effectiveCwd,
      workspace_kind: source.workspace_kind,
      project_id: source.project_id ?? null,
      profile: source.profile ?? null,
      ...(source.model_provider
        ? { model_provider: source.model_provider, model: source.model }
        : {}),
    });
    persistFixtureState();
    response(request, {
      session_id,
      stored_session_id,
      title,
      parent: parent.storedSessionId,
      workspace_kind: source.workspace_kind,
      project_id: source.project_id ?? null,
      cwd: source.workspace_kind === 'project' ? source.cwd : null,
      message_count: (source.messages ?? []).length,
      messages: (source.messages ?? []).map((message) => ({ ...message })),
      info: {
        cwd: effectiveCwd,
        title,
        profile_name: source.profile ?? null,
      },
    });
    return;
  }
  if (request.method === 'session.branch.discard') {
    const sessionId = request.params?.session_id;
    const branch = liveSessions.get(sessionId);
    const durable = branch ? durableSessions.get(branch.storedSessionId) : null;
    if (!branch || !durable?.parent_session_id) {
      errorResponse(request, 4007, 'branch session not found');
      return;
    }
    liveSessions.delete(sessionId);
    durableSessions.delete(branch.storedSessionId);
    managedProjectlessWorkspaces.delete(branch.storedSessionId);
    persistFixtureState();
    response(request, { discarded: true, session_id: sessionId });
    return;
  }
  if (request.method === 'session.resume') {
    const storedSessionId = request.params?.session_id;
    const stored = durableSessionForRequest(request.params);
    if (!stored) {
      errorResponse(request, 4007, 'session not found');
      return;
    }
    if (modelAuthority && privateProviderPattern.test(stored.model_provider ?? '')) {
      if (
        stored.legacy_base_url === 'https://legacy-canonical.example/v1' &&
        stored.model === 'legacy-only'
      ) {
        stored.model_provider = 'legacy-canonical';
        delete stored.legacy_base_url;
        persistFixtureState();
      } else {
        persistFixtureState();
        errorResponse(request, 4091, 'provider_identity_ambiguous');
        return;
      }
    }
    if (stored.title === 'Activate failure fixture') {
      errorResponse(request, 5035, 'fixture activate failure');
      return;
    }
    const session_id = `fake-live-${nextSession++}`;
    const workspace_kind = stored.workspace_kind;
    const effectiveCwd =
      workspace_kind === 'project' ? stored.cwd : managedProjectlessWorkspace(storedSessionId).work;
    liveSessions.set(session_id, {
      storedSessionId,
      title: stored.title,
      cwd: effectiveCwd,
      workspace_kind,
      project_id: stored.project_id,
      profile: stored.profile,
      activeTurnId: stored.active_turn_id ?? null,
      activeQueueItemId: stored.active_queue_item_id ?? null,
      activeText: stored.active_text ?? null,
    });
    response(request, {
      session_id,
      workspace_kind,
      project_id: stored.project_id,
      cwd: workspace_kind === 'project' ? stored.cwd : null,
      info: { cwd: effectiveCwd, title: stored.title, profile: stored.profile },
    });
    setImmediate(() => replayActiveQueueTurn(session_id));
    return;
  }
  if (request.method === 'session.history') {
    const live = liveSessions.get(request.params?.session_id);
    if (!live) {
      errorResponse(request, 4007, 'session not found');
      return;
    }
    if (live.title === 'Create hydrate failure fixture') {
      errorResponse(request, 5037, 'fixture create hydrate failure');
      return;
    }
    const delayMs =
      live.title === 'Race slow fixture'
        ? 120
        : live.title === 'Delete hydrate fixture'
          ? 1000
          : live.title === 'Init slow fixture'
            ? 250
            : firstMessageWelcomeFlashMode
              ? 500
              : 0;
    const stored = durableSessions.get(live.storedSessionId);
    const messages =
      live.title === 'Desktop surface fixture'
        ? [
            {
              role: 'assistant',
              content: 'Durable reaction target',
              row_id: 7001,
              timestamp: '2026-08-11T12:00:00.000Z',
            },
          ]
        : (stored?.messages ?? []);
    setTimeout(() => response(request, { messages }), delayMs);
    return;
  }
  if (request.method === 'session.activate') {
    const sessionId = request.params?.session_id;
    if (!liveSessions.has(sessionId)) {
      errorResponse(request, 4007, 'session not found');
      return;
    }
    response(request);
    setImmediate(() => replayActiveQueueTurn(sessionId));
    return;
  }
  if (request.method === 'session.mode.get' || request.method === 'session.mode.set') {
    const sessionId = request.params?.session_id;
    const live = liveSessions.get(sessionId);
    if (!live) {
      errorResponse(request, 4007, 'session not found');
      return;
    }
    if (request.method === 'session.mode.set') {
      const modeId = request.params?.mode_id;
      if (!permissionModeOptions.some((option) => option.id === modeId)) {
        errorResponse(request, 4004, 'unknown session mode');
        return;
      }
      // Match the standard Gateway. A policy must agree with its mode before
      // the first prompt can be admitted, including the two dont_ask variants.
      const policy = request.params.execution_policy ?? modePolicies[modeId];
      if (policy !== modePolicies[modeId] && !(modeId === 'dont_ask' && policy === 'full-auto')) {
        errorResponse(request, 4004, 'invalid execution policy for session mode');
        return;
      }
      permissionModes[permissionModeKey(live)] = modeId;
      executionPolicies[permissionModeKey(live)] = policy;
      persistFixtureState();
    }
    response(request, publicPermissionModeState(live));
    return;
  }
  if (request.method === 'session.resume') {
    response(request, {
      session_id: request.params?.session_id,
      resumed: request.params?.session_id,
    });
    return;
  }
  if (request.method === 'session.close') {
    const sessionId = request.params?.session_id;
    const live = liveSessions.get(sessionId);
    if (!live) {
      errorResponse(request, 4007, 'session not found');
      return;
    }
    closeRequestCount += 1;
    if (process.env.FAKE_ORIA_CORE_CLOSE_COUNT_FILE) {
      writeFileSync(process.env.FAKE_ORIA_CORE_CLOSE_COUNT_FILE, String(closeRequestCount));
    }
    const finishClose = () => {
      liveSessions.delete(sessionId);
      if (process.env.FAKE_ORIA_CORE_CLOSE_COMPLETE_COUNT_FILE) {
        writeFileSync(
          process.env.FAKE_ORIA_CORE_CLOSE_COMPLETE_COUNT_FILE,
          String(closeRequestCount)
        );
      }
      response(request);
    };
    if (
      (mode === 'create-hydrate-error-rollback-delay' &&
        live.title === 'Create hydrate failure fixture') ||
      (mode === 'create-submit-error-rollback-delay' &&
        live.title === 'Create submit failure fixture')
    ) {
      setTimeout(finishClose, 250);
    } else {
      finishClose();
    }
    return;
  }
  if (request.method === 'session.delete') {
    deleteRequestCount += 1;
    if (process.env.FAKE_ORIA_CORE_DELETE_COUNT_FILE) {
      writeFileSync(process.env.FAKE_ORIA_CORE_DELETE_COUNT_FILE, String(deleteRequestCount));
    }
    const storedSessionId = request.params?.session_id;
    const stored = durableSessionForRequest(request.params);
    if (!stored) {
      errorResponse(request, 4007, 'session not found');
      return;
    }
    if ([...liveSessions.values()].some((live) => live.storedSessionId === storedSessionId)) {
      errorResponse(request, 4023, 'session is active');
      return;
    }
    if (stored.title === 'Delete refusal fixture') {
      errorResponse(request, 5036, 'delete failed: Refusing synthetic protected session deletion');
      return;
    }
    if (stored.title === 'Delete failure fixture') {
      errorResponse(request, 5036, 'fixture delete failure');
      return;
    }
    if (stored.title === 'Batch archive failure') {
      errorResponse(request, 5036, 'fixture batch permanent delete failure');
      return;
    }
    const finishDelete = () => {
      durableSessions.delete(storedSessionId);
      semanticArchives.delete(semanticArchiveKey(stored.profile, storedSessionId));
      persistFixtureState();
      response(request);
    };
    if (stored.title === 'Delete current fixture') setTimeout(finishDelete, 180);
    else finishDelete();
    return;
  }
  if (request.method === 'session.archive') {
    const session = durableSessionForRequest(request.params);
    if (!session) {
      errorResponse(request, 4007, 'session not found');
      return;
    }
    const finishArchive = () => {
      session.archived = request.params?.archived === true;
      persistFixtureState();
      response(request, {
        session_id: request.params?.session_id,
        archived: request.params?.archived === true,
      });
    };
    if (session?.title === 'Archive current fixture') setTimeout(finishArchive, 180);
    else finishArchive();
    return;
  }
  if (request.method === 'session.metadata.update') {
    const session = durableSessionForRequest(request.params);
    if (!session) {
      errorResponse(request, 4007, 'session not found');
      return;
    }
    if (typeof request.params?.title === 'string') session.title = request.params.title;
    if (typeof request.params?.pinned === 'boolean') session.pinned = request.params.pinned;
    session.updated_at = new Date().toISOString();
    persistFixtureState();
    response(request, {
      session: {
        id: session.session_id,
        title: session.title,
        pinned: session.pinned === true,
      },
    });
    return;
  }
  if (request.method === 'session.export') {
    const session = durableSessionForRequest(request.params);
    if (!session) {
      errorResponse(request, 4007, 'session not found');
      return;
    }
    if (session.title === 'Batch archive failure') {
      errorResponse(request, 5039, 'fixture batch export failure');
      return;
    }
    response(request, {
      export: {
        schema_version: 1,
        exported_at: new Date().toISOString(),
        session: {
          id: session.session_id,
          title: session.title,
          cwd: session.cwd ?? null,
          profile: session.profile ?? 'default',
          source: 'desktop',
          started_at: session.started_at ?? session.updated_at,
          updated_at: session.updated_at,
          archived: session.archived === true,
          pinned: session.pinned === true,
        },
        messages: session.messages ?? [],
      },
    });
    return;
  }
  if (request.method === 'session.handoff.prepare') {
    if (!profileHandoffMode) {
      errorResponse(request, -32601, 'method not found: session.handoff.prepare');
      return;
    }
    const allowedKeys = new Set([
      'profile',
      'source_session_id',
      'target_profile',
      'goal',
      'attachments',
    ]);
    if (Object.keys(request.params ?? {}).some((key) => !allowedKeys.has(key))) {
      errorResponse(request, 4002, 'caller-supplied durable target identity is forbidden');
      return;
    }
    const source = durableSessions.get(request.params?.source_session_id);
    const targetProfile = request.params?.target_profile ?? null;
    if (!source || source.profile !== (request.params?.profile ?? null)) {
      errorResponse(request, 4007, 'profile-qualified source session not found');
      return;
    }
    if (!['compliance', 'qa'].includes(targetProfile) || source.profile === targetProfile) {
      errorResponse(request, 4008, 'target Profile is unavailable or matches the source');
      return;
    }
    const attachments = Array.isArray(request.params?.attachments)
      ? request.params.attachments
      : [];
    for (const attachment of attachments) {
      const bytes = Buffer.from(String(attachment?.bytes_base64 ?? ''), 'base64');
      if (
        !/^sha256:[a-f0-9]{64}$/.test(String(attachment?.id ?? '')) ||
        attachment.id !== `sha256:${sha256(bytes)}` ||
        typeof attachment.filename !== 'string' ||
        !attachment.filename
      ) {
        errorResponse(request, 4002, 'invalid profile handoff attachment');
        return;
      }
    }
    const workflowId = profileHandoffWorkflowId(source);
    const committedCount = profileHandoffs.filter(
      (handoff) => handoff.workflow_id === workflowId && handoff.status === 'committed'
    ).length;
    const handoffId = `fixture-handoff-${nextProfileHandoff++}`;
    const packageJson = profileHandoffContext(targetProfile, attachments);
    const packageHash = sha256(JSON.stringify(packageJson));
    const sourceRevision = sha256(JSON.stringify(source.messages ?? []));
    const now = Date.now() / 1000;
    const receipt = {
      handoff_id: handoffId,
      workflow_id: workflowId,
      source: { profile: source.profile ?? null, stored_session_id: source.session_id },
      target_profile: targetProfile,
      target: null,
      handoff_ordinal: committedCount + 1,
      package_json: packageJson,
      package_hash: packageHash,
      source_revision: sourceRevision,
      title: profileHandoffWorkflowTitle(workflowId, source),
      status: 'prepared',
      error: null,
      prepared_at: now,
      committing_at: null,
      committed_at: null,
      cancelled_at: null,
      recovery_required_at: null,
      archived: false,
      source_tombstone_title: null,
      staged_attachments: attachments.map(({ id, filename, mime, bytes_base64 }) => ({
        id,
        filename,
        mime,
        bytes_base64,
      })),
    };
    profileHandoffs.push(receipt);
    persistFixtureState();
    response(request, {
      preview: {
        preview_token: handoffId,
        handoff_id: handoffId,
        workflow_id: workflowId,
        source: receipt.source,
        target_profile: targetProfile,
        package: packageJson,
        package_hash: packageHash,
        source_revision: sourceRevision,
        expires_at: now + 3600,
        capabilities: { profile_available: true, same_workspace: true },
      },
    });
    return;
  }
  if (request.method === 'session.handoff.cancel') {
    const receipt = profileHandoffs.find(
      (candidate) => candidate.handoff_id === request.params?.preview_token
    );
    if (!receipt || receipt.status === 'committed' || receipt.status === 'committing') {
      errorResponse(request, 4007, 'profile handoff preview not found');
      return;
    }
    receipt.status = 'cancelled';
    receipt.cancelled_at = Date.now() / 1000;
    delete receipt.staged_attachments;
    persistFixtureState();
    response(request, { cancelled: true });
    return;
  }
  if (request.method === 'session.handoff.commit') {
    if (Object.keys(request.params ?? {}).some((key) => key !== 'preview_token')) {
      errorResponse(request, 4002, 'caller-supplied durable target identity is forbidden');
      return;
    }
    const receipt = profileHandoffs.find(
      (candidate) => candidate.handoff_id === request.params?.preview_token
    );
    if (!receipt || receipt.status === 'cancelled') {
      errorResponse(request, 4007, 'profile handoff preview not found');
      return;
    }
    if (!receipt.target) {
      const targetStoredSessionId = `fixture-handoff-target-${receipt.handoff_ordinal}`;
      if (durableSessions.has(targetStoredSessionId)) {
        errorResponse(request, 4092, 'conflicting target identity');
        return;
      }
      const targetTitle =
        receipt.target_profile === 'compliance' ? 'Compliance review' : 'QA verification';
      const targetSession = {
        session_id: targetStoredSessionId,
        title: targetTitle,
        cwd: null,
        workspace_kind: 'projectless',
        project_id: null,
        profile: receipt.target_profile,
        updated_at: new Date().toISOString(),
        archived: false,
        pinned: false,
        messages: [],
        semanticArchive: null,
        workflow_id: receipt.workflow_id,
        handoff_id: receipt.handoff_id,
        handoff_from: receipt.source,
        handoff_ordinal: receipt.handoff_ordinal,
        handoff_context: receipt.package_json,
        attachment_ids: (receipt.staged_attachments ?? []).map((attachment) => attachment.id),
        attachment_payloads: (receipt.staged_attachments ?? []).map(
          ({ id, filename, mime, bytes_base64 }) => ({ id, filename, mime, bytes_base64 })
        ),
        profile_authority: {
          system_prompt: `fixture-system:${receipt.target_profile}`,
          memory: `fixture-memory:${receipt.target_profile}`,
        },
      };
      durableSessions.set(targetStoredSessionId, targetSession);
      receipt.target = {
        profile: receipt.target_profile,
        stored_session_id: targetStoredSessionId,
      };
      receipt.status = 'committing';
      receipt.committing_at = Date.now() / 1000;
      delete receipt.staged_attachments;
      persistFixtureState();
      if (consumeProfileHandoffCrashMarker()) {
        profileHandoffCrashEvents.push({
          handoff_id: receipt.handoff_id,
          phase: 'after-target-row',
          target_stored_session_id: targetStoredSessionId,
        });
        persistFixtureState();
        errorResponse(request, 5099, 'fixture lost response after target row creation');
        return;
      }
    }
    receipt.status = 'committed';
    receipt.committed_at ??= Date.now() / 1000;
    const target = profileHandoffLiveTarget(receipt);
    if (!target) {
      errorResponse(request, 4093, 'profile handoff target requires recovery');
      return;
    }
    persistFixtureState();
    response(request, target);
    return;
  }
  if (request.method === 'session.handoff.reconcile') {
    const repaired = [];
    for (const receipt of profileHandoffs) {
      if (
        receipt.status === 'committing' &&
        receipt.target &&
        durableSessions.get(receipt.target.stored_session_id)?.profile === receipt.target.profile
      ) {
        receipt.status = 'committed';
        receipt.committed_at ??= Date.now() / 1000;
        repaired.push(receipt);
      }
    }
    persistFixtureState();
    response(request, { repaired, recovery_required: [] });
    return;
  }
  if (request.method === 'session.handoff.list') {
    response(request, profileHandoffCatalog());
    return;
  }
  if (request.method === 'session.handoff.workflow.rename') {
    const receipts = profileHandoffs.filter(
      (handoff) => handoff.workflow_id === request.params?.workflow_id
    );
    if (!receipts.length) {
      errorResponse(request, 4007, 'profile handoff workflow not found');
      return;
    }
    receipts.forEach((receipt) => {
      receipt.title = request.params?.title;
    });
    persistFixtureState();
    response(request, { workflow: receipts.at(-1) });
    return;
  }
  if (request.method === 'session.handoff.workflow.archive') {
    const workflowId = request.params?.workflow_id;
    if (!profileHandoffs.some((handoff) => handoff.workflow_id === workflowId)) {
      errorResponse(request, 4007, 'profile handoff workflow not found');
      return;
    }
    profileHandoffWorkflowArchives[workflowId] = request.params?.archived === true;
    persistFixtureState();
    response(request, { workflow: profileHandoffCatalog().workflows.at(-1) });
    return;
  }
  if (request.method === 'session.handoff.tombstone') {
    const profile = request.params?.profile ?? null;
    const storedSessionId = request.params?.stored_session_id;
    const existing = profileHandoffTombstones.find(
      (entry) => entry.profile === profile && entry.stored_session_id === storedSessionId
    );
    if (existing) {
      response(request, { tombstone: existing });
      return;
    }
    const relevant = profileHandoffs.some(
      (handoff) =>
        ['committed', 'recovery_required'].includes(handoff.status) &&
        (profileIdentityMatches(handoff.source, profile, storedSessionId) ||
          profileIdentityMatches(handoff.target, profile, storedSessionId))
    );
    if (!relevant) {
      errorResponse(request, 4007, 'profile handoff session not found');
      return;
    }
    const stored = durableSessions.get(storedSessionId);
    if (stored?.profile === profile) {
      errorResponse(request, 4090, 'profile handoff session must be deleted before tombstoning');
      return;
    }
    const tombstone = {
      profile,
      stored_session_id: storedSessionId,
      title: null,
      recorded_at: Date.now() / 1000,
    };
    profileHandoffTombstones.push(tombstone);
    for (const handoff of profileHandoffs) {
      if (profileIdentityMatches(handoff.source, profile, storedSessionId)) {
        handoff.source_tombstone_title ??= tombstone.title;
      }
    }
    persistFixtureState();
    response(request, { tombstone });
    return;
  }
  if (request.method === 'session.semantic_archive.create') {
    const sessionId = request.params?.session_id;
    const session = durableSessionForRequest(request.params);
    if (!session) {
      errorResponse(request, 4007, 'session not found');
      return;
    }
    if (session.title === 'Batch archive failure') {
      errorResponse(request, 5038, 'fixture batch semantic archive failure');
      return;
    }
    const profile = request.params?.profile ?? null;
    const operationId = request.params?.operation_id || `semantic-operation-${nextSemanticPreview}`;
    const previewToken = `semantic-preview-${nextSemanticPreview++}`;
    const now = Date.now();
    const preview = {
      preview_token: previewToken,
      logical_session_id: sessionId,
      source_session_ids: [sessionId],
      source_message_count: 12,
      content: {
        ...semanticContent,
        coverage: {
          ...semanticContent.coverage,
          source_session_ids: [sessionId],
        },
      },
      created_at: now,
      expires_at: now + 86_400_000,
      generator_provider: 'fixture',
      generator_model: 'fixture-semantic-model',
      memory_sync_state: 'disabled',
      memory_sync_error: 'Memory is disabled in the deterministic fixture.',
    };
    semanticPreviews.set(previewToken, { profile, storedSessionId: sessionId, preview });
    persistFixtureState();
    emit('semantic_archive.progress', sessionId, {
      operation_id: operationId,
      status: 'generating',
    });
    emit('semantic_archive.progress', sessionId, {
      operation_id: operationId,
      status: 'validating',
    });
    response(request, {
      operation_id: operationId,
      state: 'preview',
      preview,
      warnings: [
        {
          kind: 'memory_sync_warning',
          message: 'Memory is disabled in the deterministic fixture.',
        },
      ],
    });
    return;
  }
  if (request.method === 'session.semantic_archive.get') {
    const previewRecord = semanticPreviews.get(request.params?.preview_token);
    if (previewRecord) {
      if (previewRecord.profile !== (request.params?.profile ?? null)) {
        errorResponse(request, 4007, 'semantic archive preview not found');
        return;
      }
      response(request, { state: 'preview', preview: previewRecord.preview });
      return;
    }
    const session = durableSessionForRequest(request.params);
    const archive = session
      ? semanticArchives.get(semanticArchiveKey(session.profile, session.session_id))
      : null;
    if (!session || !archive) {
      errorResponse(request, 4007, 'semantic archive not found');
      return;
    }
    response(request, {
      state: archive.state,
      archive,
    });
    return;
  }
  if (request.method === 'session.semantic_archive.commit') {
    const previewRecord = semanticPreviews.get(request.params?.preview_token);
    if (!previewRecord || previewRecord.profile !== (request.params?.profile ?? null)) {
      errorResponse(request, 4007, 'semantic archive preview not found');
      return;
    }
    const { preview, profile, storedSessionId } = previewRecord;
    const session = durableSessions.get(storedSessionId);
    if (!session || session.profile !== profile) {
      errorResponse(request, 4007, 'session not found');
      return;
    }
    const generatedAt = Date.now();
    const archive = {
      archive_id: `semantic-archive-${nextSemanticArchive++}`,
      logical_session_id: preview.logical_session_id,
      source_session_ids: preview.source_session_ids,
      source_message_count: preview.source_message_count,
      content: preview.content,
      searchable_text: JSON.stringify(preview.content),
      generated_at: generatedAt,
      purge_after: generatedAt + 30 * 86_400_000,
      retain_source: false,
      source_purged_at: null,
      stale_reason: null,
      source_cleanup_error: null,
      generator_provider: preview.generator_provider,
      generator_model: preview.generator_model,
      memory_sync_state: preview.memory_sync_state,
      memory_sync_error: preview.memory_sync_error,
      state: 'committed',
    };
    semanticArchives.set(semanticArchiveKey(profile, storedSessionId), archive);
    semanticPreviews.delete(request.params?.preview_token);
    persistFixtureState();
    response(request, { state: 'committed', archive });
    return;
  }
  if (request.method === 'session.semantic_archive.cancel') {
    const previewRecord = semanticPreviews.get(request.params?.preview_token);
    if (previewRecord && previewRecord.profile !== (request.params?.profile ?? null)) {
      errorResponse(request, 4007, 'semantic archive preview not found');
      return;
    }
    if (previewRecord) semanticPreviews.delete(request.params?.preview_token);
    const sessionId = request.params?.session_id ?? previewRecord?.storedSessionId;
    const profile = request.params?.profile ?? previewRecord?.profile ?? null;
    const session = durableSessions.get(sessionId);
    if (session && session.profile === profile && request.params?.session_id) {
      semanticArchives.delete(semanticArchiveKey(profile, sessionId));
    }
    persistFixtureState();
    response(request, { cancelled: true, logical_session_id: sessionId });
    return;
  }
  if (request.method === 'session.semantic_archive.retain_source') {
    const session = durableSessionForRequest(request.params);
    const archive = session
      ? semanticArchives.get(semanticArchiveKey(session.profile, session.session_id))
      : null;
    if (!session || !archive) {
      errorResponse(request, 4007, 'semantic archive not found');
      return;
    }
    archive.retain_source = request.params?.retain === true;
    persistFixtureState();
    response(request, {
      state: archive.state,
      archive,
    });
    return;
  }
  if (request.method === 'session.semantic_archive.purge_source') {
    const session = durableSessionForRequest(request.params);
    const archive = session
      ? semanticArchives.get(semanticArchiveKey(session.profile, session.session_id))
      : null;
    if (!session || !archive) {
      errorResponse(request, 4007, 'semantic archive not found');
      return;
    }
    if (session.title === 'Batch archive failure') {
      errorResponse(request, 5040, 'fixture batch semantic archive purge failure');
      return;
    }
    archive.state = 'semantic_only';
    archive.source_purged_at = Date.now();
    archive.purge_after = null;
    archive.retain_source = false;
    persistFixtureState();
    response(request, { result: { purged: true, status: 'purged' }, warnings: [] });
    return;
  }
  if (request.method === 'session.semantic_archive.purge_due') {
    response(request, { result: { processed: 0, purged: 0, results: [] } });
    return;
  }
  if (request.method === 'session.semantic_archive.search') {
    const profile = request.params?.profile ?? null;
    const query = String(request.params?.query ?? '')
      .trim()
      .toLocaleLowerCase();
    const limit = Number(request.params?.limit) || 200;
    const matches = [...durableSessions.values()]
      .filter((session) => session.profile === profile)
      .map(
        (session) => semanticArchives.get(semanticArchiveKey(profile, session.session_id)) ?? null
      )
      .filter((archive) => archive?.searchable_text?.toLocaleLowerCase().includes(query))
      .slice(0, limit)
      .map((archive) => ({
        archive_id: archive.archive_id,
        logical_session_id: archive.logical_session_id,
        searchable_text: archive.searchable_text,
        generated_at: archive.generated_at,
      }));
    response(request, { matches });
    return;
  }
  if (request.method === 'session.semantic_archive.export_source') {
    const session = durableSessionForRequest(request.params);
    if (!session) {
      errorResponse(request, 4007, 'session not found');
      return;
    }
    if (session.title === 'Batch archive failure') {
      errorResponse(request, 5039, 'fixture batch export failure');
      return;
    }
    response(request, {
      export: {
        schema_version: 1,
        logical_session_id: request.params?.session_id,
        sessions: [],
      },
    });
    return;
  }
  if (request.method === 'session.semantic_archive.continue') {
    const source = durableSessionForRequest(request.params);
    const sourceArchive = source
      ? semanticArchives.get(semanticArchiveKey(source.profile, source.session_id))
      : null;
    if (!source || !sourceArchive) {
      errorResponse(request, 4007, 'semantic archive not found');
      return;
    }
    const suffix = nextSession++;
    const session_id = `fake-live-${suffix}`;
    const stored_session_id = `fake-stored-${suffix}`;
    const title = `${source?.title ?? 'Archived task'} — from archive`;
    durableSessions.set(stored_session_id, {
      session_id: stored_session_id,
      title,
      cwd: source?.cwd ?? null,
      workspace_kind: source?.workspace_kind,
      project_id: source?.project_id ?? null,
      profile: source?.profile ?? null,
      updated_at: new Date().toISOString(),
      archived: false,
      semanticArchive: null,
    });
    liveSessions.set(session_id, {
      storedSessionId: stored_session_id,
      title,
      cwd: source?.cwd ?? null,
      workspace_kind: source?.workspace_kind,
      project_id: source?.project_id ?? null,
      profile: source?.profile ?? null,
    });
    response(request, {
      session_id,
      stored_session_id,
      archive_id: sourceArchive?.archive_id,
      continued_from_logical_session_id: request.params?.session_id,
      title,
      workspace_kind: source?.workspace_kind,
      project_id: source?.project_id ?? null,
      cwd: source?.workspace_kind === 'project' ? (source?.cwd ?? null) : null,
      messages: [],
      lossy: true,
      restored: false,
    });
    return;
  }
  if (request.method === 'session.queue.list') {
    if (request.params?.stored_session_id !== undefined) {
      const target = durableQueueTarget(request);
      if (!target) return;
      response(request, { queue: publicQueueSnapshot(target.controller) });
      return;
    }
    const target = queueTarget(request);
    if (!target) return;
    response(request, { queue: publicQueueSnapshot(target.controller) });
    setImmediate(() => replayActiveQueueTurn(target.sessionId));
    return;
  }
  if (request.method === 'session.queue.enqueue') {
    const target = queueTarget(request);
    if (!target) return;
    const text = String(request.params?.text ?? '').trim();
    const idempotencyKey = String(request.params?.idempotency_key ?? '');
    if (!text || !idempotencyKey) {
      queueRejected(request, target.controller, 'queued text and idempotency key are required');
      return;
    }
    const ledgerEntry = idempotencyLedgerEntry(
      target.live.profile ?? null,
      target.live.storedSessionId,
      idempotencyKey
    );
    if (ledgerEntry) {
      if (ledgerEntry.original_text !== text) {
        queueRejected(
          request,
          target.controller,
          'idempotency key was already used for different text'
        );
        return;
      }
      response(request, { queue: publicQueueSnapshot(target.controller) });
      emitQueueUpdated(target.sessionId, target.controller);
      return;
    }
    if (!acceptExpectedRevision(request, target.controller)) return;
    const suffix = nextQueueItem++;
    const queueItemId = `fixture-queue-${suffix}`;
    target.controller.items.push({
      queue_item_id: queueItemId,
      position: target.controller.items.length,
      text,
      status: 'queued',
      dispatch_token: null,
      turn_id: null,
      created_at: 1_786_492_800 + suffix,
      updated_at: 1_786_492_800 + suffix,
      idempotency_key: idempotencyKey,
      dispatch_phase: null,
    });
    idempotencyLedgers.push({
      profile: target.live.profile ?? null,
      stored_session_id: target.live.storedSessionId,
      idempotency_key: idempotencyKey,
      original_text: text,
      queue_item_id: queueItemId,
      created_at: 1_786_492_800 + suffix,
    });
    target.controller.revision += 1;
    persistFixtureState();
    response(request, { queue: publicQueueSnapshot(target.controller) });
    emitQueueUpdated(target.sessionId, target.controller);
    return;
  }
  if (request.method === 'session.queue.edit') {
    const target = queueTarget(request);
    if (!target || !acceptExpectedRevision(request, target.controller)) return;
    const item = target.controller.items.find(
      (candidate) => candidate.queue_item_id === request.params?.queue_item_id
    );
    const text = String(request.params?.text ?? '').trim();
    if (!item || item.status !== 'queued' || !text) {
      queueRejected(request, target.controller, 'queued item cannot be edited');
      return;
    }
    item.text = text;
    item.updated_at += 1;
    target.controller.revision += 1;
    persistFixtureState();
    response(request, { queue: publicQueueSnapshot(target.controller) });
    if (!text.includes('[conflict-winner]')) {
      emitQueueUpdated(target.sessionId, target.controller);
    }
    return;
  }
  if (request.method === 'session.queue.move') {
    const target = queueTarget(request);
    if (!target || !acceptExpectedRevision(request, target.controller)) return;
    const queued = target.controller.items
      .filter((item) => item.status === 'queued')
      .sort((left, right) => left.position - right.position);
    const index = queued.findIndex(
      (candidate) => candidate.queue_item_id === request.params?.queue_item_id
    );
    const offset = request.params?.direction === 'up' ? -1 : 1;
    const other = queued[index + offset];
    if (index < 0 || !other) {
      queueRejected(request, target.controller, 'queued item cannot move in that direction');
      return;
    }
    const position = queued[index].position;
    queued[index].position = other.position;
    other.position = position;
    normalizeQueuePositions(target.controller);
    target.controller.revision += 1;
    persistFixtureState();
    response(request, { queue: publicQueueSnapshot(target.controller) });
    emitQueueUpdated(target.sessionId, target.controller);
    return;
  }
  if (request.method === 'session.queue.remove') {
    const target = queueTarget(request);
    if (!target || !acceptExpectedRevision(request, target.controller)) return;
    const item = target.controller.items.find(
      (candidate) => candidate.queue_item_id === request.params?.queue_item_id
    );
    if (!item || item.status !== 'queued') {
      queueRejected(request, target.controller, 'queued item cannot be removed');
      return;
    }
    target.controller.items = target.controller.items.filter(
      (candidate) => candidate.queue_item_id !== item.queue_item_id
    );
    normalizeQueuePositions(target.controller);
    target.controller.revision += 1;
    persistFixtureState();
    response(request, { queue: publicQueueSnapshot(target.controller) });
    emitQueueUpdated(target.sessionId, target.controller);
    return;
  }
  if (request.method === 'session.queue.send_now') {
    const target = queueTarget(request);
    if (!target || !acceptExpectedRevision(request, target.controller)) return;
    const item = target.controller.items.find(
      (candidate) => candidate.queue_item_id === request.params?.queue_item_id
    );
    if (!item || item.status !== 'queued' || target.live.activeTurnId) {
      queueRejected(request, target.controller, 'queued item cannot be sent now');
      return;
    }
    claimQueueItem(target.controller, item);
    persistFixtureState();
    response(request, { queue: publicQueueSnapshot(target.controller) });
    emitQueueUpdated(target.sessionId, target.controller);
    startClaimedQueueItem(target.sessionId, target.live, target.controller, item, 'queue-send-now');
    return;
  }
  if (request.method === 'session.queue.pause') {
    const target = queueTarget(request);
    if (!target || !acceptExpectedRevision(request, target.controller)) return;
    target.controller.state = 'paused-by-stop';
    target.controller.pause_reason = 'user-paused';
    target.controller.revision += 1;
    persistFixtureState();
    response(request, { queue: publicQueueSnapshot(target.controller) });
    emitQueueUpdated(target.sessionId, target.controller);
    return;
  }
  if (request.method === 'session.queue.resume') {
    const target = queueTarget(request);
    if (!target || !acceptExpectedRevision(request, target.controller)) return;
    target.controller.state = 'active';
    target.controller.pause_reason = null;
    target.controller.revision += 1;
    const item = [...target.controller.items]
      .sort((left, right) => left.position - right.position)
      .find((candidate) => candidate.status === 'queued');
    if (item && !target.live.activeTurnId) claimQueueItem(target.controller, item);
    persistFixtureState();
    response(request, { queue: publicQueueSnapshot(target.controller) });
    emitQueueUpdated(target.sessionId, target.controller);
    if (item && item.status === 'dispatching') {
      startClaimedQueueItem(
        target.sessionId,
        target.live,
        target.controller,
        item,
        'queue-continue'
      );
    }
    return;
  }
  if (request.method === 'prompt.submit') {
    const sessionId = request.params?.session_id;
    const text = String(request.params?.text ?? '');
    const live = liveSessions.get(sessionId);
    if (!live) {
      errorResponse(request, 4007, 'session not found');
      return;
    }
    if (mode === 'composer-parity' && text === 'trigger typed composer failure') {
      errorResponse(request, 4404, 'turn queue owner is not active', {
        kind: 'turn_queue_owner_mismatch',
      });
      return;
    }
    // Line R: a long authored business failure. The friendly rail keeps the
    // message readable (wraps, never truncates), so the error band grows tall
    // enough to run into the pending-prompt rail when the two float at the
    // same bottom offset — the exact overlap the stacking dock must prevent.
    if (mode === 'composer-parity' && text === 'trigger long composer failure') {
      errorResponse(request, 4409, LINE_R_LONG_CONFLICT_MESSAGE);
      return;
    }
    // Line R: plant a pending clarify prompt (the ApprovalPrompt rail)
    // and arm the failing approval refresh that raises the error rail beside
    // it. The request is accepted without starting a fresh turn so the
    // projection keeps `pendingPrompt` set; the armed approval.list failure is
    // then surfaced by the product's own scheduleApprovalRefresh catch (the
    // reachable combined state — chat.error without clearing pendingPrompt).
    // R11-D06: the clarify.request is emitted BEFORE the prompt.submit
    // response — the real gateway can deliver it in the same tick as the
    // response, so the event deterministically reaches the renderer before
    // the created conversation is committed as active (the first-send race
    // the pendingPromptBuffer/replay now survives).
    if (mode === 'composer-parity' && text === 'trigger pending clarify prompt') {
      approvalListFailureMessage = LINE_R_LONG_CONFLICT_MESSAGE;
      emit('clarify.request', sessionId, {
        request_id: 'fixture-clarify-1',
        question: 'Which environment should this change deploy to — staging or production?',
      });
      response(request, { accepted: true });
      return;
    }
    if (
      mode === 'create-submit-error-rollback-delay' &&
      live.title === 'Create submit failure fixture'
    ) {
      errorResponse(request, 5038, 'fixture first prompt failure');
      return;
    }
    if (!durableSessions.has(live.storedSessionId)) {
      durableSessions.set(live.storedSessionId, {
        session_id: live.storedSessionId,
        title: live.title,
        cwd: live.workspace_kind === 'project' ? live.cwd : null,
        workspace_kind: live.workspace_kind,
        project_id: live.project_id ?? null,
        profile: live.profile,
        ...(live.workspace_kind === 'projectless'
          ? {
              projectless_output_directory: managedProjectlessWorkspace(live.storedSessionId)
                .outputs,
            }
          : {}),
        ...(live.model_provider ? { model_provider: live.model_provider, model: live.model } : {}),
        deferred_model: null,
        once_model: null,
        prompts: [],
        messages: [],
        updated_at: new Date().toISOString(),
        archived: false,
        pinned: false,
        semanticArchive: null,
      });
      persistFixtureState();
    }
    response(request, { accepted: true });
    if (mode === 'artifacts-inline-preview') {
      const root = live.cwd || managedProjectlessWorkspace(live.storedSessionId).work;
      mkdirSync(root, { recursive: true });
      const note = path.join(root, 'demo-note.md');
      const image = path.join(root, 'demo.png');
      const html = path.join(root, 'demo.html');
      const pdf = path.join(root, 'demo.pdf');
      const archive = path.join(root, 'demo.bin');
      writeFileSync(note, '# Demo note\nOriaCore artifact fixture');
      writeFileSync(
        image,
        Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
          'base64'
        )
      );
      writeFileSync(
        html,
        '<!doctype html><html><body><h1 data-demo-html>Hello UX-4</h1></body></html>'
      );
      copyFileSync(new URL('./text-and-jpeg2000.pdf', import.meta.url), pdf);
      writeFileSync(archive, Buffer.from([0, 1, 2, 3, 4, 5, 6, 7]));
      const outputs = [note, image, html, pdf, archive];
      for (const [index, output] of outputs.entries()) {
        const payload = {
          tool_id: `ux3-write-${index}`,
          name: 'write_file',
          args: { path: output },
        };
        setTimeout(() => emit('tool.start', sessionId, payload), 100 + index * 120);
        setTimeout(
          () => emit('tool.complete', sessionId, { ...payload, result: `Wrote ${output}` }),
          180 + index * 120
        );
      }
      setTimeout(
        () =>
          emit('message.complete', sessionId, {
            text: `![demo](${image})\n\n[demo-note.md](${note})\n\n[demo.html](${html})\n\n[demo.pdf](${pdf})`,
            status: 'complete',
          }),
        1000
      );
      return;
    }
    if (mode === 'streaming-tools-visibility') {
      const script = [
        [200, 'reasoning.delta', { text: 'Inspecting the workspace' }],
        [400, 'thinking.delta', { text: ' before answering' }],
        [
          600,
          'tool.start',
          { tool_id: 'ux2-read', name: 'read_file', args: { path: 'README.md' } },
        ],
        [1000, 'message.delta', { text: 'Checking ' }],
        [1600, 'message.delta', { text: 'the files' }],
        [2200, 'message.interim', { text: 'Checking the files' }],
        [
          2800,
          'tool.complete',
          { tool_id: 'ux2-read', name: 'read_file', result: 'Workspace contents' },
        ],
        [3400, 'message.delta', { text: 'The workspace ' }],
        [4200, 'message.delta', { text: 'is ready.' }],
        [5200, 'message.complete', { text: 'The workspace is ready.', status: 'complete' }],
      ];
      for (const [delay, type, payload] of script)
        setTimeout(() => emit(type, sessionId, payload), delay);
      return;
    }
    if (mode === 'streaming-tools-mac-dup') {
      const longCmd =
        "system_profiler SPPowerDataType | sed -n '/Battery/,/^$/p'; echo '=== 内存当前状态 ==='; vm_stat | head -8; echo '=== 单核 CPU 基准 (SHA256, 3秒) ==='; openssl speed -seconds 3 -evp sha256";
      const script = [
        [150, 'thinking.delta', { text: '规划补充采集步骤' }],
        [
          400,
          'message.delta',
          { text: '第 1 步：补充采集硬件信息。\n\n第 2 步：补充测试 CPU 基准性能。\n\n4.\n5.' },
        ],
        [
          900,
          'message.interim',
          { text: '第 1 步：补充采集硬件信息。\n\n第 2 步：补充测试 CPU 基准性能。\n\n4.\n5.' },
        ],
        [1100, 'tool.start', { tool_id: 'cmd-1', name: 'bash', args: { command: longCmd } }],
        [
          1600,
          'tool.complete',
          {
            tool_id: 'cmd-1',
            name: 'bash',
            args: { command: longCmd },
            result: '-seconds  openssl speed -evp sha256 ... sha256',
          },
        ],
        [
          1800,
          'tool.start',
          {
            tool_id: 'cmd-2',
            name: 'bash',
            args: { command: "system_profiler SPHardwareDataType | grep -E 'Model|Chip|Memory'" },
          },
        ],
        [
          2300,
          'tool.complete',
          {
            tool_id: 'cmd-2',
            name: 'bash',
            args: { command: "system_profiler SPHardwareDataType | grep -E 'Model|Chip|Memory'" },
            result: 'Chip: Apple M-series',
          },
        ],
        [2500, 'message.delta', { text: '4. 汇总电池信息\n5. 输出报告。' }],
        [3200, 'message.complete', { text: '4. 汇总电池信息\n5. 输出报告。', status: 'complete' }],
      ];
      for (const [delay, type, payload] of script)
        setTimeout(() => emit(type, sessionId, payload), delay);
      return;
    }
    if (firstMessageWelcomeFlashMode) {
      const durable = durableSessions.get(live.storedSessionId);
      if (durable) {
        setTimeout(() => {
          durable.messages = [
            ...(durable.messages ?? []),
            { role: 'user', content: text, timestamp: new Date().toISOString() },
          ];
          durable.updated_at = new Date().toISOString();
          persistFixtureState();
          emit('message.delta', sessionId, { text: 'Hermes ' });
        }, 700);
        setTimeout(() => {
          durable.messages = [
            ...(durable.messages ?? []),
            {
              role: 'assistant',
              content: 'Hermes fixture reply',
              timestamp: new Date().toISOString(),
            },
          ];
          durable.updated_at = new Date().toISOString();
          persistFixtureState();
          emit('message.complete', sessionId, {
            text: 'Hermes fixture reply',
            status: 'complete',
          });
        }, 900);
      }
      return;
    }
    if (agentsAndChannelsMode) {
      const durable = durableSessions.get(live.storedSessionId);
      if (durable) {
        const history = durable.messages ?? [];
        durable.messages = [
          ...history,
          { row_id: history.length + 1, role: 'user', content: text },
          { row_id: history.length + 2, role: 'assistant', content: 'Hermes fixture reply' },
        ];
        durable.updated_at = new Date().toISOString();
        if (durable.title === 'Hermes fixture') {
          durable.title = text;
          live.title = text;
        }
        persistFixtureState();
      }
    }
    if (modelAuthorityMode) {
      const durable = durableSessions.get(live.storedSessionId);
      if (durable) {
        const effectiveModel = durable.once_model ?? {
          provider: durable.model_provider,
          model: durable.model,
        };
        durable.prompts = [
          ...(durable.prompts ?? []),
          {
            text,
            provider: effectiveModel.provider,
            model: effectiveModel.model,
          },
        ];
        durable.messages = [
          ...(durable.messages ?? []),
          { role: 'user', content: text },
          { role: 'assistant', content: 'Hermes fixture reply' },
        ];
        durable.once_model = null;
        durable.updated_at = new Date().toISOString();
        if (durable.title === 'Hermes fixture') {
          durable.title = text;
          live.title = text;
        }
        if (text === '[model-authority] stay busy') {
          durable.active = true;
          persistFixtureState();
          emit('message.delta', sessionId, { text: 'Fixture task remains active' });
          return;
        }
        durable.active = false;
        persistFixtureState();
      }
    }
    if (profileHandoffMode) {
      const durable = durableSessions.get(live.storedSessionId);
      if (durable) {
        durable.messages = [
          ...(durable.messages ?? []),
          { role: 'user', content: text },
          { role: 'assistant', content: 'Oria Core profile handoff fixture reply.' },
        ];
        durable.updated_at = new Date().toISOString();
        persistFixtureState();
      }
    }
    if (turnQueueMode) {
      if (text === '[turn-queue] crash-recovery') {
        seedRecoveryControllers();
        setImmediate(() => process.exit(9));
        return;
      }
      recordTurnStart({ source: 'prompt', live, text });
      emit('message.delta', sessionId, { text: `Running ${text}` });
      if (text.includes('[hold]') || text.includes('interrupt')) return;
      const durable = durableSessions.get(live.storedSessionId);
      if (durable) {
        durable.active = false;
        durable.active_turn_id = null;
        durable.active_queue_item_id = null;
        durable.active_text = null;
      }
      live.activeTurnId = null;
      live.activeQueueItemId = null;
      live.activeText = null;
      persistFixtureState();
      emit('message.complete', sessionId, {
        text: `Completed ${text}`,
        status: 'complete',
      });
      const controller = controllerFor(live.profile ?? null, live.storedSessionId);
      if (controller.state === 'active') dispatchQueueHead(sessionId, live, controller);
      return;
    }
    if (text === '[worktree-fixture] stay active') {
      const durable = durableSessions.get(live.storedSessionId);
      if (durable) durable.active = true;
      persistFixtureState();
      emit('message.delta', sessionId, { text: 'Fixture task remains active' });
      return;
    }
    if (text === '[structured-activity] multi-tool') {
      const readArgs = { path: 'src/main.ts' };
      const testArgs = { command: 'npm test' };
      const structuredResult = {
        output: 'STRUCTURED_TEST_RESULT',
        turn_item: {
          itemId: 'fixture-outcomes',
          type: 'artifact',
          phase: 'complete',
          title: 'Structured outputs',
          targets: [
            {
              type: 'file',
              value: '/tmp/hermes-structured-report.md',
              title: 'Hermes report',
            },
            {
              type: 'url',
              value: 'https://example.com/hermes-structured-report',
              title: 'Published report',
            },
          ],
          status: 'complete',
        },
        diff_summary: {
          fileCount: 1,
          additions: 3,
          deletions: 1,
          hasChanges: true,
          reviewRequired: true,
          reviewStatus: 'pending',
          files: [
            {
              path: 'src/hermes-outcome.ts',
              kind: 'modified',
              additions: 3,
              deletions: 1,
            },
          ],
        },
      };
      const durable = durableSessions.get(live.storedSessionId);
      if (durable) {
        durable.messages = [
          { role: 'user', content: text },
          {
            role: 'tool',
            tool_id: 'fixture-read',
            name: 'read_file',
            context: 'src/main.ts',
            args: readArgs,
            result: 'STRUCTURED_READ_RESULT',
            status: 'complete',
          },
          {
            role: 'tool',
            tool_id: 'fixture-test',
            name: 'terminal',
            context: 'npm test',
            args: testArgs,
            result: structuredResult,
            status: 'complete',
          },
          { role: 'assistant', content: 'Structured activity complete' },
        ];
      }
      emit('tool.start', sessionId, {
        tool_id: 'fixture-read',
        name: 'read_file',
        context: 'src/main.ts',
        args: readArgs,
      });
      emit('tool.complete', sessionId, {
        tool_id: 'fixture-read',
        name: 'read_file',
        args: readArgs,
        result: 'STRUCTURED_READ_RESULT',
      });
      emit('tool.start', sessionId, {
        tool_id: 'fixture-test',
        name: 'terminal',
        context: 'npm test',
        args: testArgs,
      });
      emit('tool.complete', sessionId, {
        tool_id: 'fixture-test',
        name: 'terminal',
        args: testArgs,
        result: structuredResult,
      });
      setTimeout(
        () =>
          emit('message.complete', sessionId, {
            text: 'Structured activity complete',
            status: 'complete',
          }),
        800
      );
      return;
    }
    if (text === '[desktop-surface] terminal-read') {
      requestRead('terminal', sessionId, 'terminal-active', { start: 0, count: 200 });
      completeDesktopStep(sessionId, 'Desktop surface terminal read requested');
      return;
    }
    if (text.startsWith('[desktop-surface] preview-url ')) {
      const url = text.slice('[desktop-surface] preview-url '.length).trim();
      emit('preview.open', sessionId, { url, label: 'Hermes native preview' });
      setTimeout(
        () => requestRead('preview', sessionId, 'preview-url', { start: 8, count: 24 }),
        350
      );
      completeDesktopStep(sessionId, 'Desktop surface URL preview requested');
      return;
    }
    if (text === '[desktop-surface] preview-file') {
      emit('preview.open', sessionId, {
        url: './fixture-agent-preview.md',
        label: 'Agent fixture markdown',
      });
      setTimeout(
        () => requestRead('preview', sessionId, 'preview-file', { start: 0, count: 40 }),
        100
      );
      completeDesktopStep(sessionId, 'Desktop surface file preview requested');
      return;
    }
    if (text === '[desktop-surface] preview-binary') {
      emit('preview.open', sessionId, { url: './fixture-preview.bin', label: 'Fixture binary' });
      setTimeout(
        () => requestRead('preview', sessionId, 'preview-binary', { start: 0, count: 40 }),
        100
      );
      completeDesktopStep(sessionId, 'Desktop surface binary preview requested');
      return;
    }
    if (text === '[desktop-surface] preview-outside') {
      emit('preview.open', sessionId, { url: '../outside.md', label: 'Outside workspace' });
      completeDesktopStep(sessionId, 'Desktop surface outside preview requested');
      return;
    }
    if (text === '[desktop-surface] window-read') {
      requestRead('window', sessionId, 'window-active');
      completeDesktopStep(sessionId, 'Desktop surface window read requested');
      return;
    }
    if (text.startsWith('[desktop-surface] pane ')) {
      emit('pane.reveal', sessionId, { pane: text.slice('[desktop-surface] pane '.length).trim() });
      completeDesktopStep(sessionId, 'Desktop surface pane reveal emitted');
      return;
    }
    if (text.startsWith('[desktop-surface] background preview ')) {
      const backgroundSessionId = liveSessionByTitle('Desktop surface background fixture');
      if (backgroundSessionId) {
        const url = text.slice('[desktop-surface] background preview '.length).trim();
        emit('preview.open', backgroundSessionId, { url, label: 'Background preview' });
      }
      completeDesktopStep(sessionId, 'Desktop surface background preview emitted');
      return;
    }
    if (text.startsWith('[desktop-surface] background pane ')) {
      const backgroundSessionId = liveSessionByTitle('Desktop surface background fixture');
      if (backgroundSessionId) {
        const pane = text.slice('[desktop-surface] background pane '.length).trim();
        emit('pane.reveal', backgroundSessionId, { pane });
      }
      completeDesktopStep(sessionId, 'Desktop surface background pane emitted');
      return;
    }
    if (text === '[desktop-surface] background agent-output') {
      const backgroundSessionId = liveSessionByTitle('Desktop surface background fixture');
      if (backgroundSessionId) {
        emit('agent.terminal.output', backgroundSessionId, {
          process_id: 'background-agent',
          chunk: 'background output',
        });
      }
      completeDesktopStep(sessionId, 'Desktop surface background Agent output emitted');
      return;
    }
    if (text === '[desktop-surface] background terminal-close') {
      const backgroundSessionId = liveSessionByTitle('Desktop surface background fixture');
      if (backgroundSessionId) {
        emit('terminal.close', backgroundSessionId, { process_id: 'background-agent' });
      }
      completeDesktopStep(sessionId, 'Desktop surface background terminal close emitted');
      return;
    }
    if (text === '[desktop-surface] background reaction') {
      const backgroundSessionId = liveSessionByTitle('Desktop surface background fixture');
      if (backgroundSessionId) {
        emit('message.reaction', backgroundSessionId, {
          row_id: 7002,
          role: 'assistant',
          reactions: [{ emoji: '👀', author: 'agent', at: 1_786_407_601 }],
        });
      }
      completeDesktopStep(sessionId, 'Desktop surface background reaction emitted');
      return;
    }
    if (text === '[desktop-surface] agent-terminal-open') {
      emit('pane.reveal', sessionId, { pane: 'terminal' });
      emit('agent.terminal.output', sessionId, {
        process_id: 'agent-proc-1',
        chunk: 'Agent terminal evidence\n',
      });
      completeDesktopStep(sessionId, 'Desktop surface Agent terminal opened');
      return;
    }
    if (text === '[desktop-surface] agent-terminal-close') {
      emit('terminal.close', sessionId, { process_id: 'agent-proc-1' });
      completeDesktopStep(sessionId, 'Desktop surface Agent terminal closed');
      return;
    }
    if (text === '[desktop-surface] reaction') {
      emit('message.reaction', sessionId, {
        row_id: 7001,
        role: 'assistant',
        reactions: [{ emoji: '👍', author: 'agent', at: 1_786_407_600 }],
      });
      completeDesktopStep(sessionId, 'Desktop surface reaction emitted');
      return;
    }
    if (text === '[desktop-surface] strict-lifecycle') {
      const backgroundSessionId = liveSessionByTitle('Desktop surface background fixture');
      if (backgroundSessionId) {
        requestRead('terminal', backgroundSessionId, 'terminal-missing-reader', {
          start: 0,
          count: 20,
        });
      }
      requestRead('window', sessionId, 'window-duplicate');
      requestRead('window', sessionId, 'window-duplicate');
      requestRead('preview', sessionId, 'preview-expired-e2e', { start: 0, count: 20 });
      expireRead('preview', sessionId, 'preview-expired-e2e');
      requestRead('terminal', sessionId, 'response-rejected', { start: 0, count: 20 });
      requestRead('preview', sessionId, 'response-rejected', { start: 0, count: 20 });
      completeDesktopStep(sessionId, 'Desktop surface strict lifecycle emitted');
      return;
    }
    if (text === '[desktop-surface] explicit-expiry') {
      requestRead('preview', sessionId, 'preview-expired', { start: 0, count: 20 });
      expireRead('preview', sessionId, 'preview-expired');
      completeDesktopStep(sessionId, 'Desktop surface expiry emitted');
      return;
    }
    if (text.includes('approval')) {
      const approval = approvalRecord();
      pendingApprovals.set(approval.approval_id, { sessionId, approval });
      emit('tool.start', sessionId, {
        tool_id: 'approval-tool',
        name: 'terminal',
        context: 'Delete the Hermes fixture artifact',
        args: { command: approval.command, cwd: approval.cwd },
      });
      emit('approval.request', sessionId, approval);
      return;
    }
    emit('message.delta', sessionId, { text: 'Hermes ' });
    emit('message.delta', sessionId, { text: 'fixture reply' });
    if (text.includes('interrupt')) return;
    if (text.includes('crash')) {
      if (crashLoopMarkerPath) {
        try {
          writeFileSync(crashLoopMarkerPath, '1\n');
        } catch {
          // Marker write must not interfere with the crash itself.
        }
      }
      setTimeout(() => process.exit(9), 25);
      return;
    }
    emit('message.complete', sessionId, {
      text: 'Hermes fixture reply',
      status: 'complete',
    });
    return;
  }
  if (request.method === 'command.dispatch') {
    const sessionId = request.params?.session_id;
    const live = liveSessions.get(sessionId);
    if (!live) {
      errorResponse(request, 4007, 'session not found');
      return;
    }
    if (request.params?.name !== 'goal') {
      errorResponse(request, -32601, `method not found: ${request.params?.name ?? 'command'}`);
      return;
    }
    const arg = String(request.params?.arg ?? '').trim();
    const key = goalStateKey(live);
    if (!arg || arg === 'status') {
      response(request, {
        type: 'exec',
        output: goalStates[key] ? `Goal: ${goalStates[key].objective}` : 'No goal set',
        goal: publicGoalSnapshot(sessionId, live),
      });
      return;
    }
    if (arg === 'pause') {
      if (goalStates[key]) {
        goalStates[key] = {
          ...goalStates[key],
          status: 'paused',
          paused_reason: 'user-paused',
        };
      }
      persistFixtureState();
      response(request, {
        type: 'exec',
        output: 'Goal paused',
        goal: publicGoalSnapshot(sessionId, live),
      });
      return;
    }
    if (arg === 'resume') {
      if (goalStates[key]) {
        goalStates[key] = {
          ...goalStates[key],
          status: 'active',
          paused_reason: null,
        };
      }
      persistFixtureState();
      response(request, {
        type: 'exec',
        output: 'Goal resumed',
        goal: publicGoalSnapshot(sessionId, live),
      });
      return;
    }
    if (arg === 'clear') {
      delete goalStates[key];
      persistFixtureState();
      response(request, { type: 'exec', output: 'Goal cleared', goal: null });
      return;
    }
    const isDraft = arg.toLowerCase().startsWith('draft ');
    const objective = isDraft ? arg.slice(6).trim() : arg;
    goalStates[key] = {
      objective,
      status: 'active',
      turns_used: 0,
      max_turns: 20,
      paused_reason: null,
    };
    persistFixtureState();
    response(request, {
      type: 'send',
      notice: isDraft ? 'Goal drafted' : 'Goal set',
      message: objective,
      goal: publicGoalSnapshot(sessionId, live),
    });
    return;
  }
  if (request.method === 'approval.list') {
    const sessionId = request.params?.session_id;
    // Line R: the armed failing approval refresh — the renderer's
    // scheduleApprovalRefresh turns this into chat.error while the pending
    // clarify prompt stays on screen (combined stacked-rails state).
    if (mode === 'composer-parity' && approvalListFailureMessage) {
      errorResponse(request, 4409, approvalListFailureMessage);
      return;
    }
    response(request, {
      approvals: [...pendingApprovals.values()]
        .filter((pending) => pending.sessionId === sessionId)
        .map((pending) => pending.approval),
    });
    setImmediate(() => replayActiveQueueTurn(sessionId));
    return;
  }
  if (
    request.method === 'clarify.respond' &&
    mode === 'composer-parity' &&
    request.params?.request_id === 'fixture-clarify-1'
  ) {
    response(request, { status: 'resolved' });
    return;
  }
  if (request.method === 'approval.respond') {
    const approvalId = request.params?.approval_id;
    const pending = pendingApprovals.get(approvalId);
    const choice = request.params?.choice;
    if (
      !pending ||
      pending.sessionId !== request.params?.session_id ||
      !pending.approval.choices.includes(choice)
    ) {
      response(request, { resolved: 0, approval_id: approvalId, choice });
      return;
    }
    const sessionId = pending.sessionId;
    const status = {
      once: 'approved_once',
      session: 'approved_session',
      always: 'approved_always',
      deny: 'denied',
    }[choice];
    pendingApprovals.delete(approvalId);
    response(request, { resolved: 1, approval_id: approvalId, choice });
    emit('approval.resolved', sessionId, {
      ...pending.approval,
      status,
      choice,
    });
    emit('tool.complete', sessionId, {
      tool_id: 'approval-tool',
      name: 'terminal',
      result: choice,
    });
    const continuation = choice === 'deny' ? 'Denied continuation' : 'Approved continuation';
    emit('message.delta', sessionId, { text: continuation });
    emit('message.complete', sessionId, {
      text: continuation,
      status: 'complete',
    });
    return;
  }
  if (request.method === 'session.interrupt') {
    const sessionId = request.params?.session_id;
    const live = liveSessions.get(sessionId);
    if (turnQueueMode) {
      if (!live) {
        errorResponse(request, 4007, 'session not found');
        return;
      }
      if (live.activeText === '[hold] interrupt receipts' && fixtureStatePath) {
        const attempt = rpcCalls.filter(
          (call) => call.method === 'session.interrupt' && call.params.session_id === sessionId
        ).length;
        // Let the UI verify the pending state before releasing the first receipt.
        if (attempt === 1) {
          const release = `${fixtureStatePath}.release-interrupt`;
          watchFile(release, { interval: 20 }, (stat) => {
            if (stat.nlink === 0) return;
            unwatchFile(release);
            response(request, { status: 'rejected', reason: 'Fixture declined interrupt' });
          });
          return;
        }
        if (attempt === 2) {
          errorResponse(request, 4409, 'Fixture interrupt transport error');
          return;
        }
      }
      const controller = controllerFor(live.profile ?? null, live.storedSessionId);
      if (live.activeQueueItemId) {
        const item = controller.items.find(
          (candidate) => candidate.queue_item_id === live.activeQueueItemId
        );
        if (item && acceptDispatchToken(controller, item, item.dispatch_token)) {
          controller.items = controller.items.filter(
            (candidate) => candidate.queue_item_id !== item.queue_item_id
          );
          normalizeQueuePositions(controller);
        }
      }
      controller.state = 'paused-by-stop';
      controller.pause_reason = 'interrupted';
      controller.revision += 1;
      const durable = durableSessions.get(live.storedSessionId);
      if (durable) {
        durable.active = false;
        durable.active_turn_id = null;
        durable.active_queue_item_id = null;
        durable.active_text = null;
      }
      live.activeTurnId = null;
      live.activeQueueItemId = null;
      live.activeText = null;
      persistFixtureState();
      response(request, {
        status: 'interrupted',
        queue: publicQueueSnapshot(controller),
      });
      emit('message.complete', sessionId, {
        text: 'Hermes fixture reply',
        status: 'interrupted',
      });
      emitQueueUpdated(sessionId, controller);
      return;
    }
    const durable = live ? durableSessions.get(live.storedSessionId) : undefined;
    if (durable) {
      durable.active = false;
      if (modelAuthorityMode && durable.deferred_model) {
        durable.model_provider = durable.deferred_model.provider;
        durable.model = durable.deferred_model.model;
        durable.deferred_model = null;
      }
    }
    persistFixtureState();
    response(request, { status: 'interrupted' });
    emit('message.complete', sessionId, {
      text: 'Hermes fixture reply',
      status: 'interrupted',
    });
    return;
  }
  if (request.method === 'session.activity.tree') {
    const storedSessionId = request.params?.stored_session_id;
    const stored = durableSessions.get(storedSessionId);
    if (!stored) {
      errorResponse(request, 4007, 'session not found');
      return;
    }
    response(request, {
      active: stored.active === true,
      descendants: [],
    });
    return;
  }
  if (request.method === 'session.steer') {
    const sessionId = request.params?.session_id;
    const text = String(request.params?.text ?? '');
    if (turnQueueMode && text.includes('[reject-steer]')) {
      response(request, {
        status: 'rejected',
        reason: 'Fixture rejected steer',
        text,
      });
      return;
    }
    response(request, { status: 'queued', text });
    emit('message.delta', sessionId, { text });
    return;
  }
  if (
    request.method === 'terminal.read.respond' ||
    request.method === 'preview.read.respond' ||
    request.method === 'window.read.respond'
  ) {
    respondRead(request, request.method.split('.')[0]);
    return;
  }
  // The Hermes model catalog hook is always installed regardless of the mode;
  // modes without a modelAuthority config still poll it on mount. Respond with a
  // well-formed (non-null `current`) catalog so the poll succeeds.
  if (!modelAuthority && request.method === 'model.set') {
    const { session_id, profile, scope, provider, model } = request.params;
    const live = liveSessions.get(session_id);
    if (!live || (live.profile ?? 'default') !== (profile ?? 'default')) {
      errorResponse(request, 4007, 'model session not found for Profile');
      return;
    }
    if (scope !== 'session' || provider !== 'fixture' || model !== 'default') {
      errorResponse(request, 4018, 'canonical configured model identity required');
      return;
    }
    live.model = model;
    live.model_provider = provider;
    const stored = durableSessions.get(live.storedSessionId);
    if (stored) {
      stored.model = model;
      stored.model_provider = provider;
      persistFixtureState();
    }
    response(request, {
      provider,
      model,
      scope,
      deferred: false,
      confirmation_required: false,
      message: null,
    });
    return;
  }
  if (request.method === 'model.options' && !modelAuthority) {
    const live = liveSessions.get(request.params?.session_id);
    if (
      request.params?.session_id &&
      (!live || (live.profile ?? 'default') !== (request.params?.profile ?? 'default'))
    ) {
      errorResponse(request, 4007, 'model session not found for Profile');
      return;
    }
    const session = live && (durableSessions.get(live.storedSessionId) ?? live);
    response(request, {
      profile: request.params?.profile ?? null,
      current: { provider: 'fixture', model: 'default' },
      providers: [
        {
          slug: 'fixture',
          name: 'Fixture',
          configured: true,
          authenticated: true,
          is_current: true,
          models: ['default'],
        },
      ],
      session_current:
        session?.model_provider === 'fixture' && session.model === 'default'
          ? { provider: session.model_provider, model: session.model }
          : null,
      deferred: null,
      refreshed_at: new Date().toISOString(),
    });
    return;
  }
  errorResponse(request, -32601, `method not found: ${String(request.method)}`);
});

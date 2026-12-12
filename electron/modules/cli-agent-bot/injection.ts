import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CliAgentEngine, CliEngineConfig } from '../../../src/types/electron-api-features';
import { isLoopbackHost } from '../../shared/url-safety';
import { getProvider, getProviderAuth } from '../provider-catalog';
import { isModelCompatibleWithCliEngine } from './routing-policy';
import { resolveOriaCoreProvider, usableApiKey } from './oria-core-provider';

const cliKeyVariable = 'ORIA_CLI_API_KEY';

function validatedEndpoint(value: string): URL {
  const endpoint = URL.parse(value);
  if (
    !endpoint ||
    endpoint.username ||
    endpoint.password ||
    endpoint.search ||
    endpoint.hash ||
    !(
      endpoint.protocol === 'https:' ||
      (endpoint.protocol === 'http:' && isLoopbackHost(endpoint.hostname))
    )
  ) {
    throw new Error('The selected provider needs an HTTPS or localhost API endpoint.');
  }
  return endpoint;
}

function claudeEndpoint(endpoint: URL): string {
  // These first-party endpoints provide Messages on a different path from Chat Completions.
  if (
    endpoint.protocol === 'https:' &&
    !endpoint.port &&
    ['api.xiaomimimo.com', 'token-plan-cn.xiaomimimo.com', 'api.deepseek.com'].includes(
      endpoint.hostname
    ) &&
    ['/', '/v1', '/v1/'].includes(endpoint.pathname)
  ) {
    endpoint.pathname = '/anthropic';
  }
  if (endpoint.protocol === 'https:' && !endpoint.port) {
    const host = endpoint.hostname;
    const path = endpoint.pathname.replace(/\/$/, '');
    if (host === 'openrouter.ai' && path === '/api/v1') endpoint.pathname = '/api';
    if (/^api\.minimax\.(chat|io|com)$/.test(host) && ['', '/v1'].includes(path))
      endpoint.pathname = '/anthropic';
    if (/^api\.moonshot\.(ai|cn)$/.test(host) && ['', '/v1'].includes(path))
      endpoint.pathname = '/anthropic';
    if (host.endsWith('.aliyuncs.com') && ['/v1', '/compatible-mode/v1'].includes(path))
      endpoint.pathname = '/apps/anthropic';
    if (
      (host === 'open.bigmodel.cn' || host === 'api.z.ai') &&
      /^\/(?:api\/paas\/v4|api\/coding\/paas\/v4)\/?$/.test(endpoint.pathname)
    )
      endpoint.pathname = '/api/anthropic';
  }
  return endpoint.href.replace(/\/$/, '');
}

function isolatedConfig(prefix: string, setup: (directory: string) => void): () => void {
  const directory = mkdtempSync(join(tmpdir(), prefix));
  let removed = false;
  const cleanup = () => {
    if (removed) return;
    try {
      rmSync(directory, { recursive: true, force: true });
      removed = true;
    } catch {
      // The process close event can retry if a file is still in use.
    }
  };
  try {
    setup(directory);
    return cleanup;
  } catch {
    cleanup();
    throw new Error('Could not create temporary CLI settings.');
  }
}

function writeSettings(path: string, settings: unknown): void {
  writeFileSync(path, JSON.stringify(settings), { flag: 'wx', mode: 0o600 });
}

export async function applyModelInjection(
  engine: CliAgentEngine,
  config: CliEngineConfig,
  args: string[],
  env: NodeJS.ProcessEnv,
  profile?: string | null,
  routed = false
): Promise<(() => void) | undefined> {
  if (config.authMode !== 'oria-inject') return;
  if (!config.injectedProviderId || !config.injectedModelId) {
    throw new Error('Choose a provider and model in Engines & Routing.');
  }

  const { injectedProviderId, injectedModelId: modelId } = config;
  if (routed && !isModelCompatibleWithCliEngine(engine, injectedProviderId)) {
    throw new Error('The selected provider is incompatible with the CLI engine.');
  }
  const resolveLegacy = async () => {
    const { modelSettingsService } = await import('../model-settings/service');
    return modelSettingsService
      .getRuntimeConfig(injectedProviderId, modelId)
      .catch(() => undefined);
  };
  const legacy = profile && profile !== 'default' ? undefined : await resolveLegacy();
  const legacyKey = legacy?.providerId ? usableApiKey(legacy.apiKey) : undefined;
  // Routed models use the current Oria profile as the authority when it has credentials.
  const oriaCore =
    routed || !legacyKey ? await resolveOriaCoreProvider(injectedProviderId, profile) : undefined;
  const legacyAuth = legacy?.providerId ? getProviderAuth(legacy.providerId) : undefined;
  const rawLegacyKey =
    legacyAuth?.scheme === 'raw' ? usableApiKey(legacy?.headers?.[legacyAuth.header]) : undefined;
  const apiKey = oriaCore?.apiKey ?? legacyKey ?? rawLegacyKey;
  if (!apiKey) throw new Error('The selected provider does not have an API key.');
  const baseUrl = oriaCore ? oriaCore.baseUrl : legacy?.baseUrl;
  const providerId = oriaCore?.providerId ?? legacy?.providerId;

  if (engine === 'antigravity-cli') {
    const endpoint = validatedEndpoint(baseUrl ?? 'https://generativelanguage.googleapis.com');
    endpoint.pathname = endpoint.pathname.replace(/\/v1(?:beta\d*|alpha\d*)?(?:\/openai)?\/?$/, '');
    const base = endpoint.href.replace(/\/$/, '');
    const id = modelId.replace(/^models\//, '');
    // A custom model ID lets agy select pool entries outside its native catalog.
    const modelName = `gemini-api://${base.replace(/^https?:\/\//, '')}/models/${id}`;
    return isolatedConfig('oria-agy-', (directory) => {
      const settings = join(directory, '.gemini', 'antigravity-cli');
      mkdirSync(settings, { recursive: true, mode: 0o700 });
      writeSettings(join(settings, 'settings.json'), {
        modelProvider: 'gemini',
        customModelsConfig: { customModels: [{ modelName, label: id }] },
      });
      delete env.AGY_ADC_AUTH;
      env.HOME = env.USERPROFILE = directory;
      env.XDG_CONFIG_HOME = join(directory, '.config');
      env.XDG_CACHE_HOME = join(directory, '.cache');
      env.XDG_DATA_HOME = join(directory, '.local', 'share');
      env.GEMINI_API_KEY = apiKey;
      env.GOOGLE_GEMINI_BASE_URL = base;
      args.push('--model=' + modelName);
    });
  }

  if (engine === 'grok-cli') {
    const endpoint = validatedEndpoint(baseUrl ?? 'https://api.x.ai/v1').href.replace(/\/$/, '');
    return isolatedConfig('oria-grok-', (directory) => {
      const apiBackend = ['responses', 'codex_responses'].includes(oriaCore?.apiMode ?? '')
        ? 'responses'
        : 'chat_completions';
      writeFileSync(
        join(directory, 'config.toml'),
        [
          `[model.${JSON.stringify(modelId)}]`,
          `model = ${JSON.stringify(modelId)}`,
          `base_url = ${JSON.stringify(endpoint)}`,
          'env_key = "XAI_API_KEY"',
          `api_backend = "${apiBackend}"`,
        ].join('\n') + '\n',
        { flag: 'wx', mode: 0o600 }
      );
      env.GROK_HOME = directory;
      env.XAI_API_KEY = apiKey;
      env.GROK_XAI_API_BASE_URL = endpoint;
      delete env.GROK_MODELS_BASE_URL;
      delete env.GROK_MODELS_LIST_URL;
      args.push('--model=' + modelId);
    });
  }

  if (engine === 'claude-code') {
    delete env.CLAUDE_CODE_OAUTH_TOKEN;
    for (const name of Object.keys(env)) {
      if (name.startsWith('CLAUDE_CODE_USE_')) delete env[name];
    }
    const overrides = {
      ANTHROPIC_BASE_URL: claudeEndpoint(
        validatedEndpoint(baseUrl ?? getProvider(injectedProviderId)?.baseUrl ?? '')
      ),
      ANTHROPIC_AUTH_TOKEN: apiKey,
      ANTHROPIC_API_KEY: providerId === 'openrouter' ? '' : apiKey,
      ANTHROPIC_MODEL: modelId,
      ANTHROPIC_DEFAULT_SONNET_MODEL: modelId,
      ANTHROPIC_DEFAULT_OPUS_MODEL: modelId,
      ANTHROPIC_DEFAULT_HAIKU_MODEL: modelId,
    };
    Object.assign(env, overrides);
    const settingsIndex = args.indexOf('--settings') + 1;
    const settings = JSON.parse(args[settingsIndex]);
    args.push('--model=' + modelId);
    return isolatedConfig('oria-cli-settings-', (directory) => {
      const path = join(directory, 'settings.json');
      writeSettings(path, { ...settings, env: { ...settings.env, ...overrides } });
      env.CLAUDE_CONFIG_DIR = directory;
      args[settingsIndex] = path;
    });
  }

  if (
    ['anthropic', 'anthropic-compatible', 'gemini', 'ollama'].includes(providerId ?? '') ||
    ['anthropic', 'anthropic_messages'].includes(oriaCore?.apiMode ?? '')
  ) {
    throw new Error('Choose a provider that supports the OpenAI Responses API.');
  }
  const responsesEndpoint = validatedEndpoint(baseUrl ?? '');
  if (
    responsesEndpoint.origin === 'https://api.deepseek.com' &&
    /^\/v1\/?$/.test(responsesEndpoint.pathname)
  ) {
    responsesEndpoint.pathname = '/';
  }
  const endpoint = responsesEndpoint.href.replace(/\/$/, '');
  // The CLI reads the credential from the child environment. The command line
  // carries only a variable name and the non-secret provider settings.
  delete env.OPENAI_BASE_URL;
  delete env.OPENAI_API_KEY;
  delete env.CODEX_API_KEY;
  env[cliKeyVariable] = apiKey;
  const provider = 'model_providers.oria_inject';
  args.splice(
    args.length - 1,
    0,
    '--model=' + modelId,
    '-c',
    'model_provider="oria_inject"',
    '-c',
    `${provider}.name="Oria"`,
    '-c',
    `${provider}.base_url=${JSON.stringify(endpoint)}`,
    '-c',
    `${provider}.wire_api="responses"`,
    '-c',
    `${provider}.requires_openai_auth=false`,
    '-c',
    `${provider}.supports_websockets=false`,
    '-c',
    `${provider}.env_key="${cliKeyVariable}"`
  );
  return isolatedConfig('oria-codex-', (directory) => {
    env.CODEX_HOME = directory;
  });
}

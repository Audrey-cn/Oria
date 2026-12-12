import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { parseEnv } from 'node:util';
import { app } from 'electron';
import { parseDocument } from 'yaml';
import { resolveNewCCOriaCoreInstance } from '../oria-engine/instance';
import { loadOriaCoreInstanceSelection } from '../oria-engine/instance-selection';
import { profileEnvPath, profileSecretVault } from '../oria-engine/profile-secret-vault';
import { getProvider } from '../provider-catalog';

type ConfigRecord = Record<string, unknown>;

function record(value: unknown): ConfigRecord | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as ConfigRecord)
    : undefined;
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() || undefined : undefined;
}

export function usableApiKey(value: unknown): string | undefined {
  const key = nonEmptyString(value);
  if (!key || /\s/.test(key) || /^(?:\$|\[redacted\]$|\*+$)/i.test(key)) return undefined;
  for (const char of key) {
    if (char.charCodeAt(0) < 0x20 || char.charCodeAt(0) === 0x7f) return undefined;
  }
  return key;
}

async function readOptional(path: string): Promise<string> {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
    throw error;
  }
}

function providerSlug(value: unknown): string | undefined {
  return nonEmptyString(value)
    ?.toLowerCase()
    .replace(/^custom:/, '')
    .replaceAll(' ', '-');
}

function builtinId(value: unknown): string | undefined {
  const slug = nonEmptyString(value)?.toLowerCase();
  if (slug === 'mimo' || slug === 'xiaomi-mimo') return 'xiaomi';
  if (slug === 'deep-seek') return 'deepseek';
  if (slug === 'google' || slug === 'google-gemini' || slug === 'google-ai-studio') return 'gemini';
  if (slug === 'grok' || slug === 'x-ai') return 'xai';
  return slug;
}

// These profile providers have different identities in the legacy TS catalog.
const profileEndpoints: Record<string, { baseUrl: string; keyEnv?: string; baseEnv?: string }> = {
  alibaba: {
    baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
    keyEnv: 'DASHSCOPE_API_KEY',
    baseEnv: 'DASHSCOPE_BASE_URL',
  },
  'alibaba-coding-plan': {
    baseUrl: 'https://coding-intl.dashscope.aliyuncs.com/v1',
    keyEnv: 'DASHSCOPE_API_KEY',
  },
  zai: { baseUrl: 'https://api.z.ai/api/paas/v4' },
  'minimax-cn': { baseUrl: 'https://api.minimaxi.com/anthropic' },
  'kimi-coding': {
    baseUrl: 'https://api.moonshot.ai/v1',
    keyEnv: 'KIMI_API_KEY',
    baseEnv: 'KIMI_BASE_URL',
  },
  'kimi-coding-cn': { baseUrl: 'https://api.moonshot.cn/v1', keyEnv: 'KIMI_CN_API_KEY' },
};

export async function resolveOriaCoreProvider(
  providerId?: string,
  profile?: string | null
): Promise<
  | {
      apiKey: string;
      baseUrl?: string;
      apiMode?: string;
      providerId: string;
      modelId?: string;
    }
  | undefined
> {
  try {
    const { home } = await loadOriaCoreInstanceSelection(
      resolveNewCCOriaCoreInstance({ userDataPath: app.getPath('userData') })
    );
    const profileName = profile ?? 'default';
    const envPath = profileEnvPath(home, profileName);
    const configPath = join(dirname(envPath), 'config.yaml');
    const vault = profileSecretVault.isAvailable()
      ? profileSecretVault.getProfileSecrets(home, profileName)
      : {};
    const [rawConfig, rawEnv] = await Promise.all([
      readOptional(configPath),
      readOptional(envPath),
    ]);
    const document = parseDocument(rawConfig, { logLevel: 'silent' });
    if (document.errors.length) throw new Error();
    const config = record(document.toJS());
    const env = { ...parseEnv(rawEnv), ...vault };
    const envValue = (name: string) =>
      /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && Object.hasOwn(env, name)
        ? nonEmptyString(env[name])
        : undefined;
    const expand = (value: unknown) =>
      nonEmptyString(value)?.replace(
        /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g,
        (ref, name: string) => envValue(name) ?? ref
      );

    const model = record(config?.model);
    const selectedProvider = providerId ?? nonEmptyString(model?.provider);
    if (!selectedProvider) return undefined;
    const slug = providerSlug(selectedProvider);
    const canonicalId = builtinId(selectedProvider) ?? selectedProvider;
    const providers = record(config?.providers);
    const directEntry = Object.entries(providers ?? {}).find(
      ([key]) => providerSlug(key) === slug || builtinId(key) === canonicalId
    );
    const customProviders = Array.isArray(config?.custom_providers) ? config.custom_providers : [];
    const entry =
      record(directEntry?.[1]) ??
      customProviders
        .map(record)
        .find((item) => providerSlug(item?.provider_key ?? item?.name) === slug);
    const matchingModel = builtinId(model?.provider) === canonicalId ? model : undefined;
    if (entry?.enabled === false) return undefined;

    const catalog = getProvider(canonicalId === 'xiaomi' ? 'mimo' : canonicalId);
    const native = Object.hasOwn(profileEndpoints, canonicalId)
      ? profileEndpoints[canonicalId]
      : undefined;
    const prefix = canonicalId.toUpperCase().replace(/[^A-Z0-9]/g, '_');
    const explicitKey = (source?: ConfigRecord) => {
      const keyEnv = nonEmptyString(
        source?.key_env ?? source?.api_key_env ?? source?.keyEnv ?? source?.apiKeyEnv
      );
      return usableApiKey(
        (keyEnv && envValue(keyEnv)) ?? expand(source?.api_key ?? source?.apiKey)
      );
    };
    const apiKey =
      explicitKey(entry) ??
      explicitKey(matchingModel) ??
      usableApiKey(envValue(`${prefix}_API_KEY`)) ??
      usableApiKey(catalog?.apiKeyEnv ? envValue(catalog.apiKeyEnv) : undefined) ??
      usableApiKey(native?.keyEnv ? envValue(native.keyEnv) : undefined);
    if (!apiKey) return undefined;

    const endpoint = (source?: ConfigRecord) =>
      expand(source?.base_url ?? source?.baseUrl ?? source?.api ?? source?.url);
    return {
      apiKey,
      baseUrl:
        endpoint(entry) ??
        endpoint(matchingModel) ??
        envValue(`${prefix}_BASE_URL`) ??
        (native?.baseEnv ? envValue(native.baseEnv) : undefined) ??
        native?.baseUrl ??
        catalog?.baseUrl,
      apiMode: nonEmptyString(
        entry?.api_mode ?? entry?.apiMode ?? entry?.transport ?? matchingModel?.api_mode
      ),
      providerId: canonicalId,
      ...(!providerId && {
        modelId: nonEmptyString(matchingModel?.default ?? matchingModel?.model),
      }),
    };
  } catch {
    // Parser errors can contain portions of config.yaml or .env.
    throw new Error('Could not read the active Oria Core provider configuration.');
  }
}

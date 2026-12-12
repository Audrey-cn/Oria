import type { ProviderModelCapabilities } from '../../../types';

export const providerOptions = [
  { value: 'anthropic', label: 'Anthropic', labelZh: 'Anthropic' },
  { value: 'openai', label: 'OpenAI', labelZh: 'OpenAI' },
  { value: 'deepseek', label: 'DeepSeek', labelZh: 'DeepSeek' },
  { value: 'gemini', label: 'Gemini', labelZh: 'Gemini' },
  { value: 'openrouter', label: 'OpenRouter', labelZh: 'OpenRouter' },
  { value: 'mimo', label: 'Xiaomi MiMo', labelZh: '小米 MiMo' },
  { value: 'ollama', label: 'Ollama', labelZh: 'Ollama' },
  { value: 'lm-studio', label: 'LM Studio', labelZh: 'LM Studio' },
  {
    value: 'openai-compatible',
    label: 'Custom model',
    labelZh: '自定义模型',
    hint: 'Use this for any OpenAI-compatible API when you only know the URL and model ID.',
    hintZh: '适用于只知道 URL、Key 和模型 ID 的自定义服务。',
  },
];

export const compatibleProviderOptions = [
  {
    value: 'openai-compatible',
    label: 'Auto / OpenAI-compatible',
    labelZh: '自动识别 / OpenAI 兼容',
    hint: 'Default custom mode. Oria probes common OpenAI-compatible model-list endpoints automatically.',
    hintZh: '默认自定义模式。Oria 会自动轮查常见 OpenAI 兼容模型列表端点。',
  },
  {
    value: 'anthropic-compatible',
    label: 'Anthropic-compatible',
    labelZh: 'Anthropic 兼容',
    hint: 'Anthropic Messages-compatible proxy or gateway, e.g. https://api.anthropic.com.',
    hintZh: 'Anthropic Messages 兼容代理或网关，例如 https://api.anthropic.com。',
  },
  {
    value: 'vllm',
    label: 'vLLM',
    labelZh: 'vLLM',
    hint: 'vLLM OpenAI server, usually http://localhost:8000/v1.',
    hintZh: 'vLLM OpenAI 服务，通常是 http://localhost:8000/v1。',
  },
  {
    value: 'litellm',
    label: 'LiteLLM',
    labelZh: 'LiteLLM',
    hint: 'LiteLLM proxy, usually http://localhost:4000/v1.',
    hintZh: 'LiteLLM 代理服务，通常是 http://localhost:4000/v1。',
  },
  {
    value: 'one-api',
    label: 'One API / New API',
    labelZh: 'One API / New API',
    hint: 'One API or New API gateway, often http://localhost:3000/v1.',
    hintZh: 'One API 或 New API 网关，常见地址是 http://localhost:3000/v1。',
  },
  {
    value: 'ollama-openai',
    label: 'Ollama OpenAI API',
    labelZh: 'Ollama OpenAI API',
    hint: 'Ollama OpenAI-compatible endpoint, usually http://localhost:11434/v1.',
    hintZh: 'Ollama 的 OpenAI 兼容接口，通常是 http://localhost:11434/v1。',
  },
];

export const builtInProviderCards = ['ollama', 'lm-studio'];
const customCompatibleProfiles = ['vllm', 'litellm', 'one-api', 'ollama-openai'];
const anthropicCompatibleProfiles = ['anthropic-compatible'];
const apiKeyOptionalProviders = ['ollama', 'lm-studio', 'openai-compatible'];

export const fallbackModelOptions = [
  { value: 'claude-sonnet-4-20250514', label: 'Claude Sonnet 4' },
  { value: 'claude-3-5-sonnet-20241022', label: 'Claude 3.5 Sonnet' },
  { value: 'claude-3-5-haiku-20241022', label: 'Claude 3.5 Haiku' },
  { value: 'claude-3-opus-20240229', label: 'Claude 3 Opus' },
  { value: 'gpt-4o', label: 'GPT-4o' },
  { value: 'gpt-4o-mini', label: 'GPT-4o Mini' },
  { value: 'deepseek-v4-flash', label: 'DeepSeek V4 Flash' },
  { value: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro' },
  { value: 'gemini-2.0-flash', label: 'Gemini 2.0 Flash' },
  { value: 'qwen2.5', label: 'Qwen 2.5' },
  { value: 'local-model', label: 'Local model' },
];

export const fallbackModelByProvider: Record<string, string> = {
  anthropic: 'claude-sonnet-4-20250514',
  openai: 'gpt-4o',
  deepseek: 'deepseek-v4-flash',
  gemini: 'gemini-2.0-flash',
  openrouter: 'anthropic/claude-3.5-sonnet',
  ollama: 'qwen2.5',
  'lm-studio': 'local-model',
  'openai-compatible': 'custom-model',
  mimo: 'mimo-v2.5-pro',
};

export function defaultBaseUrl(providerId: string) {
  switch (providerId) {
    case 'anthropic':
      return 'https://api.anthropic.com/v1';
    case 'openai':
      return 'https://api.openai.com/v1';
    case 'deepseek':
      return 'https://api.deepseek.com';
    case 'gemini':
      return 'https://generativelanguage.googleapis.com/v1beta';
    case 'openrouter':
      return 'https://openrouter.ai/api/v1';
    case 'mimo':
      return 'https://api.xiaomimimo.com/v1';
    case 'ollama':
      return 'http://localhost:11434';
    case 'lm-studio':
      return 'http://localhost:1234/v1';
    case 'openai-compatible':
      return 'https://api.example.com/v1';
    case 'anthropic-compatible':
      return 'https://api.anthropic.com';
    case 'vllm':
      return 'http://localhost:8000/v1';
    case 'litellm':
      return 'http://localhost:4000/v1';
    case 'one-api':
      return 'http://localhost:3000/v1';
    case 'ollama-openai':
      return 'http://localhost:11434/v1';
    default:
      return '';
  }
}

export function providerRuntimeType(providerId: string) {
  if (customCompatibleProfiles.includes(providerId)) return 'openai-compatible';
  if (anthropicCompatibleProfiles.includes(providerId)) return 'anthropic-compatible';
  return providerId;
}

export function isApiKeyOptionalProvider(providerId?: string) {
  return Boolean(providerId && apiKeyOptionalProviders.includes(providerRuntimeType(providerId)));
}

export interface ProviderModelTemplate {
  id: string;
  name: string;
  capabilities?: ProviderModelCapabilities;
}

export interface ProviderTemplateConfig {
  providerId: string;
  providerType: string;
  displayName: string;
  baseUrl: string;
  models: ProviderModelTemplate[];
}

export const anthropicProviderTemplate: ProviderTemplateConfig = {
  providerId: 'anthropic',
  providerType: 'anthropic',
  displayName: 'Anthropic',
  baseUrl: 'https://api.anthropic.com/v1',
  models: [
    {
      id: 'claude-sonnet-4-20250514',
      name: 'Claude Sonnet 4',
      capabilities: {
        nativeThinking: true,
        nativeThinkingParameter: 'reasoning_effort',
        temperature: true,
        maxCompletionTokens: true,
        source: 'heuristic',
      },
    },
    {
      id: 'claude-3-5-sonnet-20241022',
      name: 'Claude 3.5 Sonnet',
      capabilities: {
        nativeThinking: true,
        nativeThinkingParameter: 'reasoning_effort',
        temperature: true,
        maxCompletionTokens: true,
        source: 'heuristic',
      },
    },
    {
      id: 'claude-3-5-haiku-20241022',
      name: 'Claude 3.5 Haiku',
      capabilities: {
        temperature: true,
        maxCompletionTokens: true,
        source: 'heuristic',
      },
    },
    {
      id: 'claude-3-opus-20240229',
      name: 'Claude 3 Opus',
      capabilities: {
        nativeThinking: true,
        nativeThinkingParameter: 'reasoning',
        temperature: true,
        maxTokens: true,
        source: 'heuristic',
      },
    },
  ],
};

export const openrouterProviderTemplate: ProviderTemplateConfig = {
  providerId: 'openrouter',
  providerType: 'openrouter',
  displayName: 'OpenRouter',
  baseUrl: 'https://openrouter.ai/api/v1',
  models: [
    {
      id: 'anthropic/claude-3.5-sonnet',
      name: 'Claude 3.5 Sonnet',
      capabilities: {
        nativeThinking: true,
        nativeThinkingParameter: 'reasoning_effort',
        temperature: true,
        maxCompletionTokens: true,
        source: 'heuristic',
      },
    },
    {
      id: 'openai/gpt-4o',
      name: 'GPT-4o',
      capabilities: {
        temperature: true,
        maxCompletionTokens: true,
        source: 'heuristic',
      },
    },
    {
      id: 'google/gemini-2.0-flash-exp',
      name: 'Gemini 2.0 Flash Exp',
      capabilities: {
        temperature: true,
        maxTokens: true,
        source: 'heuristic',
      },
    },
  ],
};

export const providerTemplateConfigs: Record<string, ProviderTemplateConfig> = {
  anthropic: anthropicProviderTemplate,
  openrouter: openrouterProviderTemplate,
};

export function defaultModelForProvider(providerId: string) {
  return fallbackModelByProvider[providerId] ?? fallbackModelOptions[0].value;
}

export function providerLabel(providerId: string, providerType?: string) {
  return (
    providerOptions.find((option) => option.value === (providerType || providerId))?.label ??
    compatibleProviderOptions.find((option) => option.value === (providerType || providerId))
      ?.label ??
    providerId
  );
}

export const providerTemplates = providerOptions.map((provider) => ({
  ...provider,
  defaultBaseUrl: defaultBaseUrl(provider.value),
}));

export const compatibleProviderTemplates = compatibleProviderOptions.map((provider) => ({
  ...provider,
  defaultBaseUrl: defaultBaseUrl(provider.value),
}));

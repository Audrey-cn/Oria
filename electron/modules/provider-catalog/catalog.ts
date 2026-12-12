/**
 * Unified provider catalog: preset base URLs, popular models, pricing, wire format,
 * and — crucially for the cross-provider cache-hit mechanism — each provider's cache
 * behavior (auto prefix-cache vs explicit markup vs none) and the usage fields it
 * reports cache tokens under.
 *
 * Pure data. Consumers: provider selector (preset URL/models), usage-tracker
 * (pricing), L2 transport (wireFormat), and the prompt-cache layer (cache metadata).
 * Prices are USD per 1K tokens; treat as best-effort defaults (providers change them).
 */

export type WireFormat = 'openai' | 'anthropic';

/** How a provider caches the prompt prefix. */
export type CacheMode =
  | 'auto' // automatic prefix cache (DeepSeek/OpenAI/Gemini-implicit) — just keep the prefix stable
  | 'explicit' // requires cache_control markup (Anthropic ephemeral breakpoints)
  | 'none'; // local / no caching (Ollama, LM Studio, vLLM)

export interface ModelPrice {
  inputPer1k: number;
  outputPer1k: number;
  cacheReadPer1k?: number;
  cacheWritePer1k?: number;
}

export interface ModelSpec {
  id: string;
  label: string;
  contextWindow?: number;
  price?: ModelPrice;
}

export interface ProviderCacheInfo {
  mode: CacheMode;
  /** Cache-read price as a fraction of input price (≈0.1 for DeepSeek/Anthropic, 0.5 OpenAI). */
  readDiscount?: number;
  /** Names of the usage fields this provider reports cache hit/miss tokens under. */
  usage?: { hit?: string; miss?: string };
}

export interface ProviderSpec {
  id: string;
  label: string;
  /** Preset base URL (OpenAI-compatible `…/v1` where applicable). */
  baseUrl: string;
  wireFormat: WireFormat;
  apiKeyRequired: boolean;
  /** Conventional env var for the key (for docs / auto-detect). */
  apiKeyEnv?: string;
  /** True for local servers (no key, no cache). */
  local?: boolean;
  cache: ProviderCacheInfo;
  models: ModelSpec[];
  docsUrl?: string;
  /**
   * Auth header override. Defaults to `{ header: 'Authorization', scheme: 'bearer' }`
   * (i.e. `Authorization: Bearer <key>`). Some OpenAI-compatible vendors (e.g.
   * Xiaomi MiMo) expect a custom header name with no `Bearer` prefix.
   */
  auth?: ProviderAuth;
}

export interface ProviderAuth {
  /** Header name, e.g. `Authorization` or `api-key`. */
  header: string;
  /** `bearer` (default) sends `Bearer <key>`; `raw` sends the key verbatim. */
  scheme?: 'bearer' | 'raw';
}

const OPENAI_USAGE = { hit: 'prompt_tokens_details.cached_tokens' };
const DEEPSEEK_USAGE = { hit: 'prompt_cache_hit_tokens', miss: 'prompt_cache_miss_tokens' };
const ANTHROPIC_USAGE = { hit: 'cache_read_input_tokens', miss: 'cache_creation_input_tokens' };

export const PROVIDER_CATALOG: ProviderSpec[] = [
  {
    id: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    wireFormat: 'openai',
    apiKeyRequired: true,
    apiKeyEnv: 'OPENAI_API_KEY',
    cache: { mode: 'auto', readDiscount: 0.5, usage: OPENAI_USAGE },
    docsUrl: 'https://platform.openai.com/docs',
    models: [
      {
        id: 'gpt-4o',
        label: 'GPT-4o',
        contextWindow: 128000,
        price: { inputPer1k: 0.0025, outputPer1k: 0.01, cacheReadPer1k: 0.00125 },
      },
      {
        id: 'gpt-4o-mini',
        label: 'GPT-4o mini',
        contextWindow: 128000,
        price: { inputPer1k: 0.00015, outputPer1k: 0.0006, cacheReadPer1k: 0.000075 },
      },
      {
        id: 'gpt-4.1',
        label: 'GPT-4.1',
        contextWindow: 1_047_576,
        price: { inputPer1k: 0.002, outputPer1k: 0.008, cacheReadPer1k: 0.0005 },
      },
      {
        id: 'o3-mini',
        label: 'o3-mini',
        contextWindow: 200000,
        price: { inputPer1k: 0.0011, outputPer1k: 0.0044, cacheReadPer1k: 0.00055 },
      },
    ],
  },
  {
    id: 'anthropic',
    label: 'Anthropic',
    baseUrl: 'https://api.anthropic.com',
    wireFormat: 'anthropic',
    apiKeyRequired: true,
    apiKeyEnv: 'ANTHROPIC_API_KEY',
    cache: { mode: 'explicit', readDiscount: 0.1, usage: ANTHROPIC_USAGE },
    docsUrl: 'https://docs.anthropic.com',
    models: [
      {
        id: 'claude-opus-4',
        label: 'Claude Opus 4',
        contextWindow: 200000,
        price: {
          inputPer1k: 0.015,
          outputPer1k: 0.075,
          cacheReadPer1k: 0.0015,
          cacheWritePer1k: 0.01875,
        },
      },
      {
        id: 'claude-sonnet-4',
        label: 'Claude Sonnet 4',
        contextWindow: 200000,
        price: {
          inputPer1k: 0.003,
          outputPer1k: 0.015,
          cacheReadPer1k: 0.0003,
          cacheWritePer1k: 0.00375,
        },
      },
      {
        id: 'claude-3-5-haiku',
        label: 'Claude 3.5 Haiku',
        contextWindow: 200000,
        price: { inputPer1k: 0.0008, outputPer1k: 0.004, cacheReadPer1k: 0.00008 },
      },
    ],
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    wireFormat: 'openai',
    apiKeyRequired: true,
    apiKeyEnv: 'DEEPSEEK_API_KEY',
    cache: { mode: 'auto', readDiscount: 0.1, usage: DEEPSEEK_USAGE },
    docsUrl: 'https://api-docs.deepseek.com',
    models: [
      {
        id: 'deepseek-v4-flash',
        label: 'DeepSeek V4 Flash',
        contextWindow: 1_000_000,
        price: { inputPer1k: 0.00027, outputPer1k: 0.0011, cacheReadPer1k: 0.00007 },
      },
      {
        id: 'deepseek-v4-pro',
        label: 'DeepSeek V4 Pro',
        contextWindow: 1_000_000,
        price: { inputPer1k: 0.00055, outputPer1k: 0.00219, cacheReadPer1k: 0.00014 },
      },
    ],
  },
  {
    id: 'gemini',
    label: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    wireFormat: 'openai',
    apiKeyRequired: true,
    apiKeyEnv: 'GEMINI_API_KEY',
    cache: { mode: 'auto', readDiscount: 0.25, usage: OPENAI_USAGE },
    docsUrl: 'https://ai.google.dev/gemini-api/docs',
    models: [
      {
        id: 'gemini-2.5-pro',
        label: 'Gemini 2.5 Pro',
        contextWindow: 1_048_576,
        price: { inputPer1k: 0.00125, outputPer1k: 0.01 },
      },
      {
        id: 'gemini-2.5-flash',
        label: 'Gemini 2.5 Flash',
        contextWindow: 1_048_576,
        price: { inputPer1k: 0.0003, outputPer1k: 0.0025 },
      },
    ],
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    wireFormat: 'openai',
    apiKeyRequired: true,
    apiKeyEnv: 'OPENROUTER_API_KEY',
    cache: { mode: 'auto', usage: OPENAI_USAGE }, // pass-through to the underlying model
    docsUrl: 'https://openrouter.ai/docs',
    models: [
      {
        id: 'anthropic/claude-sonnet-4',
        label: 'Claude Sonnet 4 (OR)',
        contextWindow: 200_000,
      },
      { id: 'deepseek/deepseek-chat', label: 'DeepSeek Chat (OR)' },
      { id: 'openai/gpt-4o', label: 'GPT-4o (OR)', contextWindow: 128_000 },
    ],
  },
  {
    id: 'xai',
    label: 'xAI (Grok)',
    baseUrl: 'https://api.x.ai/v1',
    wireFormat: 'openai',
    apiKeyRequired: true,
    apiKeyEnv: 'XAI_API_KEY',
    cache: { mode: 'auto', usage: OPENAI_USAGE },
    models: [
      { id: 'grok-4', label: 'Grok 4' },
      { id: 'grok-3-mini', label: 'Grok 3 mini' },
    ],
  },
  {
    id: 'moonshot',
    label: 'Moonshot (Kimi)',
    baseUrl: 'https://api.moonshot.cn/v1',
    wireFormat: 'openai',
    apiKeyRequired: true,
    apiKeyEnv: 'MOONSHOT_API_KEY',
    cache: { mode: 'auto', usage: OPENAI_USAGE },
    models: [
      { id: 'kimi-k2-0905-preview', label: 'Kimi K2', contextWindow: 262_144 },
      { id: 'moonshot-v1-128k', label: 'Moonshot v1 128k', contextWindow: 131_072 },
    ],
  },
  {
    id: 'zhipu',
    label: 'Zhipu (GLM)',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    wireFormat: 'openai',
    apiKeyRequired: true,
    apiKeyEnv: 'ZHIPU_API_KEY',
    cache: { mode: 'auto', usage: OPENAI_USAGE },
    models: [
      { id: 'glm-4.6', label: 'GLM-4.6', contextWindow: 200_000 },
      { id: 'glm-4.5-air', label: 'GLM-4.5 Air', contextWindow: 131_072 },
    ],
  },
  {
    id: 'dashscope',
    label: 'Alibaba (Qwen)',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    wireFormat: 'openai',
    apiKeyRequired: true,
    apiKeyEnv: 'DASHSCOPE_API_KEY',
    cache: { mode: 'auto', usage: OPENAI_USAGE },
    models: [
      { id: 'qwen-max', label: 'Qwen Max' },
      { id: 'qwen-plus', label: 'Qwen Plus', contextWindow: 1_000_000 },
      { id: 'qwen3-coder-plus', label: 'Qwen3 Coder Plus', contextWindow: 1_000_000 },
    ],
  },
  {
    id: 'minimax',
    label: 'MiniMax',
    baseUrl: 'https://api.minimax.chat/v1',
    wireFormat: 'openai',
    apiKeyRequired: true,
    apiKeyEnv: 'MINIMAX_API_KEY',
    cache: { mode: 'auto', usage: OPENAI_USAGE },
    models: [{ id: 'MiniMax-M2', label: 'MiniMax M2', contextWindow: 204_800 }],
  },
  {
    id: 'groq',
    label: 'Groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    wireFormat: 'openai',
    apiKeyRequired: true,
    apiKeyEnv: 'GROQ_API_KEY',
    cache: { mode: 'none' },
    models: [
      { id: 'llama-3.3-70b-versatile', label: 'Llama 3.3 70B', contextWindow: 131_072 },
      { id: 'moonshotai/kimi-k2-instruct', label: 'Kimi K2 (Groq)', contextWindow: 262_144 },
    ],
  },
  {
    id: 'mistral',
    label: 'Mistral',
    baseUrl: 'https://api.mistral.ai/v1',
    wireFormat: 'openai',
    apiKeyRequired: true,
    apiKeyEnv: 'MISTRAL_API_KEY',
    cache: { mode: 'auto', usage: OPENAI_USAGE },
    models: [
      { id: 'mistral-large-latest', label: 'Mistral Large', contextWindow: 131_072 },
      { id: 'codestral-latest', label: 'Codestral', contextWindow: 131_072 },
    ],
  },
  {
    id: 'together',
    label: 'Together AI',
    baseUrl: 'https://api.together.xyz/v1',
    wireFormat: 'openai',
    apiKeyRequired: true,
    apiKeyEnv: 'TOGETHER_API_KEY',
    cache: { mode: 'none' },
    models: [
      { id: 'deepseek-ai/DeepSeek-V3', label: 'DeepSeek V3 (Together)', contextWindow: 131_072 },
    ],
  },
  {
    id: 'fireworks',
    label: 'Fireworks',
    baseUrl: 'https://api.fireworks.ai/inference/v1',
    wireFormat: 'openai',
    apiKeyRequired: true,
    apiKeyEnv: 'FIREWORKS_API_KEY',
    cache: { mode: 'none' },
    models: [
      {
        id: 'accounts/fireworks/models/deepseek-v3',
        label: 'DeepSeek V3 (Fireworks)',
        contextWindow: 131_072,
      },
    ],
  },
  {
    id: 'perplexity',
    label: 'Perplexity',
    baseUrl: 'https://api.perplexity.ai',
    wireFormat: 'openai',
    apiKeyRequired: true,
    apiKeyEnv: 'PERPLEXITY_API_KEY',
    cache: { mode: 'none' },
    models: [{ id: 'sonar-pro', label: 'Sonar Pro', contextWindow: 200_000 }],
  },
  {
    id: 'mimo',
    label: 'Xiaomi MiMo',
    baseUrl: 'https://api.xiaomimimo.com/v1',
    wireFormat: 'openai',
    apiKeyRequired: true,
    apiKeyEnv: 'XIAOMI_MIMO_API_KEY',
    cache: { mode: 'auto', usage: OPENAI_USAGE },
    // MiMo's OpenAI-compatible API authenticates via the `api-key` header
    // (no `Bearer` prefix), per its published OpenAPI spec.
    auth: { header: 'api-key', scheme: 'raw' },
    docsUrl: 'https://platform.xiaomimimo.com/docs',
    models: [
      { id: 'mimo-v2.5-pro', label: 'MiMo V2.5 Pro', contextWindow: 1_000_000 },
      { id: 'mimo-v2.5', label: 'MiMo V2.5', contextWindow: 1_000_000 },
      { id: 'mimo-v2-pro', label: 'MiMo V2 Pro', contextWindow: 1_000_000 },
      { id: 'mimo-v2-omni', label: 'MiMo V2 Omni', contextWindow: 1_000_000 },
      { id: 'mimo-v2-flash', label: 'MiMo V2 Flash', contextWindow: 262_144 },
    ],
  },
  {
    id: 'ollama',
    label: 'Ollama',
    baseUrl: 'http://localhost:11434/v1',
    wireFormat: 'openai',
    apiKeyRequired: false,
    local: true,
    cache: { mode: 'none' },
    models: [],
  },
  {
    id: 'lm-studio',
    label: 'LM Studio',
    baseUrl: 'http://localhost:1234/v1',
    wireFormat: 'openai',
    apiKeyRequired: false,
    local: true,
    cache: { mode: 'none' },
    models: [],
  },
  {
    id: 'vllm',
    label: 'vLLM',
    baseUrl: 'http://localhost:8000/v1',
    wireFormat: 'openai',
    apiKeyRequired: false,
    local: true,
    cache: { mode: 'none' },
    models: [],
  },
  {
    id: 'litellm',
    label: 'LiteLLM',
    baseUrl: 'http://localhost:4000/v1',
    wireFormat: 'openai',
    apiKeyRequired: false,
    local: true,
    cache: { mode: 'none' },
    models: [],
  },
  {
    id: 'one-api',
    label: 'One API',
    baseUrl: 'http://localhost:3000/v1',
    wireFormat: 'openai',
    apiKeyRequired: false,
    local: true,
    cache: { mode: 'none' },
    models: [],
  },
  {
    id: 'ollama-openai',
    label: 'Ollama (OpenAI mode)',
    baseUrl: 'http://localhost:11434/v1',
    wireFormat: 'openai',
    apiKeyRequired: false,
    local: true,
    cache: { mode: 'none' },
    models: [],
  },
  {
    id: 'openai-compatible',
    label: 'OpenAI Compatible',
    baseUrl: 'https://api.openai.com/v1',
    wireFormat: 'openai',
    apiKeyRequired: false,
    cache: { mode: 'none' },
    models: [],
  },
];

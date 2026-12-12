export type ModelProviderId =
  'anthropic' | 'openai' | 'ollama' | 'lm-studio' | 'openrouter' | string;
export type ModelIntelligence = 'standard' | 'high';
export type ModelSpeed = 'standard' | 'fast';
export type ModelThinkingMode = 'auto' | 'on';

export interface ModelPreferences {
  intelligence: ModelIntelligence;
  speed: ModelSpeed;
  thinking: ModelThinkingMode;
}

export type ModelCapabilitySource = 'provider-metadata' | 'heuristic' | 'unknown';
export type ModelContextSource =
  'provider-metadata' | 'built-in-catalog' | 'manual-override' | 'fallback';
export type NativeThinkingParameter = 'reasoning_effort' | 'reasoning';

export interface ProviderModelCapabilities {
  nativeThinking?: boolean;
  nativeThinkingParameter?: NativeThinkingParameter;
  temperature?: boolean;
  maxTokens?: boolean;
  maxCompletionTokens?: boolean;
  /**
   * Whether the model supports native function-calling. When set, it overrides the
   * provider/model heuristic in the New-CC transport's tool-mode auto-detection
   * (`false` forces the prompt text-tool shim; `true` forces native tool calls).
   */
  nativeToolCalling?: boolean;
  source?: ModelCapabilitySource;
  notes?: string[];
}

export interface ModelProviderConfig {
  providerId: ModelProviderId;
  providerType?: string;
  displayName?: string;
  baseUrl?: string;
  modelListPath?: string;
  chatCompletionPath?: string;
  openRouterReferer?: string;
  openRouterTitle?: string;
  contextWindowOverride?: number;
  temperature?: number;
  maxTokens?: number;
  apiKeyConfigured: boolean;
  updatedAt?: string;
  models?: ProviderModel[];
}

export interface ProviderModel {
  id: string;
  name: string;
  capabilities?: ProviderModelCapabilities;
  contextWindowTokens?: number;
  maxOutputTokens?: number;
  contextWindowSource?: Exclude<ModelContextSource, 'manual-override' | 'fallback'>;
}

export interface ModelSettings {
  theme: 'light' | 'dark' | 'auto';
  modelProvider: string;
  modelName: string;
  temperature: number;
  maxTokens: number;
  modelIntelligence: ModelIntelligence;
  modelSpeed: ModelSpeed;
  modelThinkingMode: ModelThinkingMode;
  providers: Record<string, ModelProviderConfig>;
}

export interface RuntimeModelConfig {
  providerId: string;
  modelId: string;
  apiKey?: string;
  baseUrl?: string;
  chatCompletionPath?: string;
  temperature?: number;
  maxTokens?: number;
  contextWindowTokens?: number;
  contextWindowSource?: ModelContextSource;
  modelCapabilities?: ProviderModelCapabilities;
  headers?: Record<string, string>;
  modelOptions?: Record<string, unknown>;
}

export interface ModelContextProfile {
  providerId: string;
  modelId: string;
  contextWindowTokens: number;
  budgetTokens: number;
  contextWindowSource: ModelContextSource;
  maxOutputTokens?: number;
}

export interface ProviderConfigUpdate {
  providerId: string;
  providerType?: string;
  displayName?: string;
  baseUrl?: string;
  modelListPath?: string;
  chatCompletionPath?: string;
  openRouterReferer?: string;
  openRouterTitle?: string;
  contextWindowOverride?: number | null;
  temperature?: number | null;
  maxTokens?: number | null;
  apiKey?: string;
  clearApiKey?: boolean;
  models?: ProviderModel[];
}

export interface ProviderDiagnosticResult {
  ok: boolean;
  providerId: string;
  providerType?: string;
  baseUrl?: string;
  attemptedEndpoints: string[];
  modelCount: number;
  models?: ProviderModel[];
  latencyMs: number;
  checkedAt: string;
  error?: string;
}

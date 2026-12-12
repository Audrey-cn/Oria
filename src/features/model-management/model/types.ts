import type { ProviderModelCapabilities } from '../../../types';

export type ProviderHealthStatus = 'connected' | 'disconnected' | 'error' | 'unknown';

export interface ProviderModelOption {
  id: string;
  name: string;
  capabilities?: ProviderModelCapabilities;
  contextWindowTokens?: number;
  maxOutputTokens?: number;
  contextWindowSource?: 'provider-metadata' | 'built-in-catalog';
}

export interface ProviderConnectionState {
  providerId: string;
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
  models?: ProviderModelOption[];
  healthStatus?: ProviderHealthStatus;
  healthCheckedAt?: number;
  healthLatencyMs?: number;
  healthError?: string;
}

export interface ProviderFormState {
  providerId: string;
  providerType: string;
  displayName: string;
  baseUrl: string;
  modelListPath: string;
  chatCompletionPath: string;
  apiKey: string;
  manualModelId: string;
  contextWindowOverride: string;
  temperature: string;
  maxTokens: string;
}

export interface ProviderDiagnosticMessage {
  status: 'success' | 'error' | 'running';
  message: string;
}

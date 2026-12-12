# Provider Registry

## Responsibility

- Manage runtime LLM provider instances for Anthropic, OpenAI-compatible, OpenRouter, Gemini, and Ollama endpoints.
- Resolve a provider from a `providerId` + `RuntimeModelConfig`, creating the correct provider class on first use.
- Execute synchronous (non-streaming) `chatCompletion` calls, returning content, token usage, and finish reason.
- List available models and validate provider connectivity with latency measurement.

## Non-Goals

- Does not handle streaming chat completions; streaming is owned by the agent-bridge transport layer.
- Does not store API keys or provider configuration; that lives in `model-settings`.
- Does not maintain the provider metadata catalog; that is `provider-catalog`.
- Does not route or select models for agent runs; model routing is a separate concern.

## Public Entry

- `service.ts`: `providerRegistryService` — singleton `ProviderRegistryService` instance.
- `anthropic-provider.ts`: `AnthropicProvider` — Anthropic Messages API client with thinking mode support.
- `openrouter-provider.ts`: `OpenRouterProvider` — OpenRouter-specific client with referer headers.
- `types.ts`: `ProviderKind`, `LLMProvider`, `ChatCompletionOptions`, `ChatCompletionResult`, `ModelInfo`.
- `index.ts`: barrel export of all public symbols and IPC registration.

## IPC / Events

IPC handlers registered via `registerProviderRegistryIpc()` from `ipc.ts`:

- `provider-registry:list` — list registered providers (id + kind).
- `provider-registry:validate` — validate a registered provider's connectivity.
- `provider-registry:list-models` — list models for a registered provider.
- `provider-registry:chat-completion` — run a synchronous chat completion.
- `provider-registry:resolve` — resolve a providerId + config to its kind.

## Safety Boundary

- All provider calls are fire-and-forget from the renderer via IPC; the renderer never holds API keys directly.
- `chatCompletion` accepts an `AbortSignal` to support caller-initiated cancellation.
- Provider base URLs come from `provider-catalog` defaults or user-configured `RuntimeModelConfig`; no hardcoded secrets.

## Verification

- `npm run typecheck`
- `npm run lint`
- Manual: configure a provider in model settings, trigger a chat completion via IPC, verify response shape.

## Known Gaps

- Only non-streaming completions are implemented here; streaming is handled elsewhere and must stay in sync with the `ChatCompletionOptions` shape.
- `GeminiProvider` uses a native Gemini API wire format, while the catalog also lists a Gemini OpenAI-compatible endpoint; the two paths are distinct and not interchangeable.
- `OllamaProvider` uses the `/api/chat` endpoint, not the OpenAI-compatible `/v1` path that the catalog's `ollama-openai` entry targets.

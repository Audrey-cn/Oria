# Model Settings

## Responsibility

- Own desktop-side provider configuration, API key storage, and model list fetching.
- Clear saved provider API keys without deleting provider cards.

## Non-Goals

- Does not render Settings UI.
- Does not expose raw secrets to renderer code.

## Public Entry

- `index.ts`

## Capabilities

- Save provider Base URL, display name, provider type, and encrypted API Key.
- Clear a provider API Key through `clearApiKey` without deleting the provider card.
- Fetch model lists for OpenAI-compatible providers, DeepSeek, Ollama, and LM Studio.
- Return public provider configs without exposing decrypted secrets.

## Notes

- Renderer code uses `modelSettings.setProviderConfig({ clearApiKey: true })` for disconnect behavior.
- Secret values are never returned through IPC.
- Provider config writes, deletes, model fetches, ping and diagnostics accept only the registered main window; they persist credentials or send the stored API key to the configured base URL.
- A persisted remote base URL must be HTTPS. Plain HTTP is accepted only for loopback hosts, which the local-runtime defaults (Ollama, LM Studio, vLLM) rely on.

## Verification

- `cmd /c npm run -s typecheck`
- `cmd /c npm run -s build`

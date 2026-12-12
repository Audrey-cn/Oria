# Model Management

## Responsibility

- Own model provider cards, provider templates, model list fetching, default model selection, and API key state display.
- Present cloud providers, custom OpenAI-compatible providers, Ollama, and LM Studio through one card model.

## Non-Goals

- Does not own the Settings modal shell.
- Does not directly persist secrets; persistence stays behind Electron IPC.

## Current Status

- Boundary created in Phase 2.
- Provider templates, fallback model options, default base URLs, and default model helpers live in `model/providerConfig.ts`.
- Provider cards, edit form, model fetch action, active provider marker, and default model selector now live in `ui/ModelManagementSection.tsx`.
- Runtime state, localStorage preview fallback, Electron IPC handlers, provider save/fetch/delete actions, and key replacement confirmation now live in `model/useModelManagement.ts`.
- `SettingsPanel` should consume the hook result and should not own provider card state.
- Provider cards support edit, delete, health check, model fetch, and active-provider selection; stale or invalid keys are handled by errors plus edit/delete.
- Ollama and LM Studio are provider templates with default URLs; they should not render as default cards until the user saves/fetches them or selects them as the active provider.
- Temperature and max tokens are intentionally folded under an advanced model-parameter disclosure so everyday provider selection stays lightweight.

## Extraction Targets

- Preserve provider-specific display aliases such as DeepSeek Flash / Pro.
- Add richer per-provider diagnostics for last fetch time, last failure, and auth state.

## Verification

- `cmd /c npm run -s typecheck`
- `cmd /c npm run -s lint`
- `cmd /c npm run -s check:boundaries`
- `cmd /c npm run -s build`

# Composer Widget

## Responsibility

- Own the bottom input area, attachments menu, model selector placement, agent mode selector, send button, and voice pending affordance.

## Non-Goals

- Does not own agent execution or model provider persistence.

## Current Status

- Implementation moved to `widgets/composer/ui/InputArea.tsx`.
- The widget is imported through `widgets/composer`.
- `ModelSelector` remains inside chat-shell for now because provider/model menu behavior still needs a dedicated feature boundary.
- `AgentMode` is now consumed from `entities/session`.

## Extraction Target

- Extract `ModelSelector` to a model-selection feature.
- Keep provider/model persistence outside the widget.

## Verification

- `cmd /c npm run -s typecheck`
- `cmd /c npm run -s lint`
- `cmd /c npm run -s check:boundaries`
- `cmd /c npm run -s build`

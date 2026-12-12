# chat-shell

The **chat-shell** module is the primary composition layer for the chat interface. It assembles
widgets, features, and shared UI into the interactive workspace the user sees.

## Role

chat-shell owns the top-level chat layout: the main message column, sidebar panels, header
toolbar, overlays, and the orchestration hooks that wire them together. It is the "glue"
between lower-level building blocks (widgets, features, shared UI) and the user-facing shell.

## Structure

| Directory     | Purpose                                                                                                                              |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `components/` | UI components that compose the chat surface: message list, model selector, run blocks, tool cards, overlays, and layout scaffolding. |
| `hooks/`      | Orchestration hooks: session lifecycle, streaming, tool approval, workspace/terminal management, and layout control.                 |
| `model/`      | Pure data helpers: turn-item builders, narrative digest, attention state, and workspace cues.                                        |
| `services/`   | Backend-adjacent logic (assistant response handling, mock sessions).                                                                 |
| `types.ts`    | Shared type definitions for the module.                                                                                              |

## Import conventions

- chat-shell **may import from `widgets/`** -- this is intentional. As the composition layer,
  its job is to assemble widget-level pieces into the full shell.
- chat-shell **may import from `shared/ui/`** for atomic UI primitives (buttons, dialogs, etc.).
- chat-shell **should not be imported by `features/` or `widgets/`**. If a piece of logic is
  needed outside chat-shell, extract it to `shared/`.

## Key entry point

`components/ChatShell.tsx` is the root component that composes the entire chat workspace.

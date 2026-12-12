# Side Chat Widget

## Responsibility

- Own the compact right-side conversation surface for side questions.
- Keep side-chat messages visually and behaviorally separate from the main thread.
- Render a focused composer, local side-chat history, streaming assistant text, and clear/close controls.

## Boundaries

- Does not persist messages to the main conversation database.
- Does not own AgentBridge calls. The chat-shell module provides state and send handlers.
- Sends side-chat requests with `mode: "side-chat"` so Context Engine, not the renderer, owns the fork boundary and inherited parent-thread context.
- Does not open workspace tabs, files, terminals, or previews.

## Interaction Model

- Appears on the right side of the main conversation.
- Opens from the right or bottom workspace add menu and replaces that panel placement while open, so the user does not get competing workspace surfaces.
- The thread title menu should not expose this entry; side chat is a workspace panel action, not a thread-management action.
- Uses the current parent thread only as reference context through Context Engine parent-session loading.
- Must not write to the main thread history unless the user explicitly promotes the side-chat result in a future flow.

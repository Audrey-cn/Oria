# Panel Controller Widget

## Responsibility

- Own reusable right/bottom panel tab state.
- Provide Codex-style tab operations: open, close, activate, update, pin, and preview replacement.
- Keep panel state independent from tab content implementations.

## Current Status

- The first integration controls the right workspace panel used by `ChatShell`.
- Existing visual content still lives in `widgets/detail-panel`.
- Preview-tab replacement and pinning are available in the controller API for the next browser/artifact refactor.

## Non-Goals

- Does not render panel UI.
- Does not execute terminal commands.
- Does not fetch browser, diff, MCP, or artifact content.

## Next Extraction

- Move `DetailSidePanel` tabs into separate content modules.
- Move preview URL tabs from `DetailSidePanel` into this controller.
- Add a bottom panel instance for multi-terminal sessions.

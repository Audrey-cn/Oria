# Native Menu

## Responsibility

- Build and set the application's native menu bar using Electron's `Menu` API.
- Provide platform-appropriate menus: macOS app menu (About, Settings, Hide, Quit) is included only on Darwin.
- Define keyboard shortcuts for common actions: New Chat, Settings, Toggle Sidebar, Command Palette, Close Window.
- Forward menu actions to the renderer via `webContents.send` events.

## Non-Goals

- Does not manage context menus (right-click menus); those are owned by the renderer.
- Does not dynamically update menu items based on application state; the menu is built once at startup.
- Does not handle menu item visibility or enable/disable logic per window state.
- Does not own the command palette UI; it only triggers it via IPC.

## Public Entry

- `service.ts`: `buildApplicationMenu` -- returns a `Menu` instance ready to be set via `Menu.setApplicationMenu`.

## IPC / Events

This module does not register IPC handlers. It sends events to the renderer via `webContents.send`:

- `menu:new-chat` -- triggered by File > New Chat (Cmd/Ctrl+N).
- `menu:open-settings` -- triggered by app menu > Settings (Cmd/Ctrl+,) (macOS only).
- `menu:toggle-sidebar` -- triggered by View > Toggle Sidebar (Cmd/Ctrl+B).
- `menu:command-palette` -- triggered by View > Command Palette (Cmd/Ctrl+Shift+P).

## Safety Boundary

- External links (Documentation, Report Issue) open via `shell.openExternal`, which defers to the OS for URL handling.
- No user input is processed through the menu; all actions are static accelerator bindings.

## Verification

- Launch the application and verify the menu bar appears with the correct items for the current platform.
- On macOS, verify the app name menu contains About, Settings, Hide, and Quit.
- Press Cmd/Ctrl+N and verify the `menu:new-chat` event is received in the renderer.
- Run `npm run typecheck` to confirm type safety.

## Known Gaps

- Menu items are static after construction; toggling sidebar state or reflecting current zoom level in the menu label is not implemented.
- The Help menu links point to placeholder GitHub URLs that may not resolve.
- No Linux-specific menu adaptations; Linux uses the same template as Windows.

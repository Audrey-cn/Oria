# codex-shell

Codex-style application shell for Oria.

This module owns the primary frontend frame:

- left navigation rail
- thread header
- progress popover
- shared right/bottom workspace panel

It intentionally replaces the older Sidebar / TopBar / DetailPanel composition for the main app path. The older widgets may remain as legacy references until deletion is safe, but new shell behavior should be implemented here first.

## Mainline Contract

- Treat this package as the only active app-shell surface for primary chat, sidebar, header, progress, and workspace interactions.
- Keep shell behavior state in `modules/chat-shell` controllers/hooks, then pass concise props into this package.
- Do not add new main-shell behavior to `widgets/sidebar`, `widgets/topbar`, or the older `widgets/detail-panel` path unless it is a deliberate compatibility fix.
- Codex alignment should start here first: reduce default exposure, keep actions discoverable by context, and preserve user-opened surfaces across the current thread.

## Controller Boundary

- `useShellLayoutController` owns shell dimensions, resize limits, persisted layout ratios, and animated surface presence.
- `useWorkspaceController` owns the Codex-style workspace tab controller state, per-session workspace memory, side-chat placement, and preview creation requests. Legacy `view` / `openViews` values are projections for older call sites, not the source of truth.
- `ChatShell` should compose these controllers with session, Agent, terminal, and composer flows; avoid reintroducing duplicated panel state inside the component body.

## Workspace Panel Split

- `WorkspaceTabStrip`, `WorkspaceAddMenu`, `WorkspaceHome`, and `WorkspaceViewHost` own presentational structure for the tab strip, add menu, empty/home launcher, and mounted view container.
- Keep browser preview, terminal, files, context, and changes in workspace tabs. Timeline-style evidence stays inside the progress popover as a secondary "full activity" disclosure, not as a first-level workspace tab.

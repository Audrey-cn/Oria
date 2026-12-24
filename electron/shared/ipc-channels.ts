/**
 * Central registry of all IPC channel names used across the Electron bridge.
 *
 * This file is the single source of truth for channel names — both the
 * preload (renderer) API and the main-process handlers should reference
 * these constants so that any rename, addition, or removal is caught at
 * compile time rather than at runtime.
 *
 * Naming convention:
 *   <namespace>:<action>
 *
 * Each channel has a `type` field:
 *   - 'invoke'  → ipcRenderer.invoke / ipcMain.handle   (request-response)
 *   - 'send'    → ipcRenderer.send   / ipcMain.on       (fire-and-forget)
 *   - 'on'      → ipcRenderer.on     / webContents.send  (main→renderer event)
 *
 * The `preloadParamCount` field documents the number of parameters the
 * preload API passes *after* the channel name (i.e. args to invoke/send).
 * For `invoke` channels, the handler receives (event, ...args), so the
 * expected handler parameter count is preloadParamCount + 1 (for the event).
 */

// ─── Core ────────────────────────────────────────────────────────────────
export const COMPANION_SELECT_TARGET = 'companion:select-target';
export const COMPANION_TARGET_SELECTED = 'companion:target-selected';

export const PING = 'ping';
export const SANDBOX_COMPANION_SCREEN_SAVE_CREDENTIAL = 'sandbox:companion-screen-save-credential';
export const SANDBOX_COMPANION_SCREEN_CLEAR_CREDENTIAL =
  'sandbox:companion-screen-clear-credential';

export const INVOKE_CHANNELS = {
  'rsi:list-proposals': { type: 'invoke' as const, preloadParamCount: 0 },
  'rsi:scan-proposals': { type: 'invoke' as const, preloadParamCount: 0 },
  'rsi:resolve-proposal': { type: 'invoke' as const, preloadParamCount: 2 },
  // Daemon sync
  'daemon-sync:catch-up': { type: 'invoke' as const, preloadParamCount: 1 },
  'daemon-sync:mark-read': { type: 'invoke' as const, preloadParamCount: 1 },
  'daemon-sync:set-autostart': { type: 'invoke' as const, preloadParamCount: 1 },
  'daemon-sync:status': { type: 'invoke' as const, preloadParamCount: 0 },
  // Native Markdown memory vault
  'memory:vault-scan-agents': { type: 'invoke' as const, preloadParamCount: 0 },
  'memory:vault-import-agents': { type: 'invoke' as const, preloadParamCount: 0 },
  'memory:vault-list': { type: 'invoke' as const, preloadParamCount: 0 },
  'memory:vault-dream-run': { type: 'invoke' as const, preloadParamCount: 1 },
  'memory:vault-dream-snapshot': { type: 'invoke' as const, preloadParamCount: 0 },
  'memory:vault-sparks-list': { type: 'invoke' as const, preloadParamCount: 0 },
  'memory:vault-spark-dismiss': { type: 'invoke' as const, preloadParamCount: 1 },
  'memory:vault-save': { type: 'invoke' as const, preloadParamCount: 1 },
  'memory:vault-delete': { type: 'invoke' as const, preloadParamCount: 1 },
  'memory:vault-open-folder': { type: 'invoke' as const, preloadParamCount: 0 },
  'memory:vault-set-path': { type: 'invoke' as const, preloadParamCount: 1 },
  // External Markdown folders are independent of the native vault.
  'knowledge:list': { type: 'invoke' as const, preloadParamCount: 1 },
  'knowledge:preview': { type: 'invoke' as const, preloadParamCount: 1 },
  'knowledge:discard': { type: 'invoke' as const, preloadParamCount: 1 },
  'knowledge:attach': { type: 'invoke' as const, preloadParamCount: 3 },
  'knowledge:detach': { type: 'invoke' as const, preloadParamCount: 2 },
  'knowledge:search': { type: 'invoke' as const, preloadParamCount: 3 },
  'knowledge:read': { type: 'invoke' as const, preloadParamCount: 3 },
  'knowledge:create': { type: 'invoke' as const, preloadParamCount: 4 },
  // Workspace migration (full-workspace multi-agent source import)
  'workspace-migration:scan': { type: 'invoke' as const, preloadParamCount: 0 },
  'workspace-migration:import': { type: 'invoke' as const, preloadParamCount: 1 },
  // Group goals
  'bot-goals:list': { type: 'invoke' as const, preloadParamCount: 0 },
  'bot-goals:save': { type: 'invoke' as const, preloadParamCount: 3 },
  'bot-goals:remove': { type: 'invoke' as const, preloadParamCount: 1 },
  // Bot task ledger
  'bot-task:create': { type: 'invoke' as const, preloadParamCount: 1 },
  'bot-task:overview': { type: 'invoke' as const, preloadParamCount: 0 },
  'bot-task:list': { type: 'invoke' as const, preloadParamCount: 1 },
  'bot-task:get': { type: 'invoke' as const, preloadParamCount: 1 },
  'bot-task:events': { type: 'invoke' as const, preloadParamCount: 1 },
  'bot-task:cancel': { type: 'invoke' as const, preloadParamCount: 2 },
  'bot-task:pause': { type: 'invoke' as const, preloadParamCount: 2 },
  'bot-task:resume': { type: 'invoke' as const, preloadParamCount: 1 },
  'bot-task:steer': { type: 'invoke' as const, preloadParamCount: 2 },
  'bot-task-runner:retry-task': { type: 'invoke' as const, preloadParamCount: 1 },
  'bot-task:agent-proposals': { type: 'invoke' as const, preloadParamCount: 0 },
  'bot-task:agent-proposal-resolve': { type: 'invoke' as const, preloadParamCount: 2 },
  'bot-task:resolve-approval': { type: 'invoke' as const, preloadParamCount: 4 },
  'bot-task:acknowledge': { type: 'invoke' as const, preloadParamCount: 1 },
  // ── CLI agent bots ────────────────────────────────────────────────────
  'cli-agent:get-routing-policy': { type: 'invoke' as const, preloadParamCount: 0 },
  'cli-agent:save-routing-policy': { type: 'invoke' as const, preloadParamCount: 1 },
  'cli-agent:test-engine': { type: 'invoke' as const, preloadParamCount: 1 },
  'cli-agent-bot:detect': { type: 'invoke' as const, preloadParamCount: 0 },
  'cli-agent-bot:run': { type: 'invoke' as const, preloadParamCount: 1 },
  'cli-agent-bot:cancel': { type: 'invoke' as const, preloadParamCount: 1 },
  // ── RPE workflow ──────────────────────────────────────────────────────
  'rpe-workflow:component': { type: 'invoke' as const, preloadParamCount: 1 },
  'rpe-workflow:get-status': { type: 'invoke' as const, preloadParamCount: 0 },
  'rpe-workflow:set-enabled': { type: 'invoke' as const, preloadParamCount: 1 },
  'rpe-workflow:list': { type: 'invoke' as const, preloadParamCount: 0 },
  'rpe-workflow:start': { type: 'invoke' as const, preloadParamCount: 1 },
  'rpe-workflow:show': { type: 'invoke' as const, preloadParamCount: 1 },
  'rpe-workflow:confirm': { type: 'invoke' as const, preloadParamCount: 1 },
  'rpe-workflow:cancel': { type: 'invoke' as const, preloadParamCount: 1 },
  'rpe-workflow:reconcile': { type: 'invoke' as const, preloadParamCount: 1 },
  'rpe-workflow:precheck-attachment': { type: 'invoke' as const, preloadParamCount: 1 },
  'rpe-workflow:withdraw-rule': { type: 'invoke' as const, preloadParamCount: 1 },
  'rpe-workflow:get-rule-sharing': { type: 'invoke' as const, preloadParamCount: 1 },
  'rpe-workflow:set-rule-sharing': { type: 'invoke' as const, preloadParamCount: 1 },
  'rpe-workflow:execute': { type: 'invoke' as const, preloadParamCount: 1 },
  'rpe-workflow:handoff': { type: 'invoke' as const, preloadParamCount: 1 },
  'rpe-workflow:check-bot-receipt': { type: 'invoke' as const, preloadParamCount: 1 },
  'rpe-workflow:claim-bot-proposal': { type: 'invoke' as const, preloadParamCount: 1 },
  'rpe-workflow:list-reviews': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-core-initialization:status': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-core-initialization:initialize': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-core-initialization:cancel': { type: 'invoke' as const, preloadParamCount: 0 },
  'oria-core-initialization:set-backup-pinned': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-core-initialization:start-gateway': { type: 'invoke' as const, preloadParamCount: 0 },
  // ── App ──────────────────────────────────────────────────────────────
  'app:get-version': { type: 'invoke' as const, preloadParamCount: 0 },
  'app:open-data-directory': { type: 'invoke' as const, preloadParamCount: 0 },
  'app:open-external-url': { type: 'invoke' as const, preloadParamCount: 1 },
  'app:open-file-path': { type: 'invoke' as const, preloadParamCount: 2 },
  'app:show-item-in-folder': { type: 'invoke' as const, preloadParamCount: 2 },
  'app:open-thread-window': { type: 'invoke' as const, preloadParamCount: 1 },
  'quick:send-message': { type: 'invoke' as const, preloadParamCount: 1 },

  // Desktop Companion
  'companion:get-dock': { type: 'invoke' as const, preloadParamCount: 0 },
  'companion:get-layout-state': { type: 'invoke' as const, preloadParamCount: 0 },
  'companion:move-position': { type: 'invoke' as const, preloadParamCount: 1 },
  'companion:snap-to-edge': { type: 'invoke' as const, preloadParamCount: 1 },
  'companion:show-context-menu': { type: 'invoke' as const, preloadParamCount: 0 },
  'companion:set-half-hidden': { type: 'invoke' as const, preloadParamCount: 1 },
  'companion:set-orb-hovered': { type: 'invoke' as const, preloadParamCount: 1 },
  'companion:set-pinned': { type: 'invoke' as const, preloadParamCount: 1 },
  'companion:dismiss-dream-today': { type: 'invoke' as const, preloadParamCount: 0 },
  'companion:set-expanded': { type: 'invoke' as const, preloadParamCount: 1 },
  'companion:restore-main': { type: 'invoke' as const, preloadParamCount: 1 },
  'companion:set-quiet-mode': { type: 'invoke' as const, preloadParamCount: 1 },
  'companion:open-screen-privacy': { type: 'invoke' as const, preloadParamCount: 0 },
  'companion:screen-lookup': { type: 'invoke' as const, preloadParamCount: 1 },
  'companion:stage-drop': { type: 'invoke' as const, preloadParamCount: 1 },
  'companion:take-drop': { type: 'invoke' as const, preloadParamCount: 1 },
  'companion:cancel-quick-message': { type: 'invoke' as const, preloadParamCount: 1 },
  'companion:select-target': { type: 'invoke' as const, preloadParamCount: 1 },
  'companion:send-quick-message': { type: 'invoke' as const, preloadParamCount: 1 },
  'companion:get-mission-state': { type: 'invoke' as const, preloadParamCount: 0 },
  'companion:update-mission-state': { type: 'invoke' as const, preloadParamCount: 1 },
  'companion:set-chief-relay-ready': { type: 'invoke' as const, preloadParamCount: 1 },
  'companion:ack-chief-prompt': { type: 'invoke' as const, preloadParamCount: 2 },
  'companion:submit-approval-action': { type: 'invoke' as const, preloadParamCount: 1 },
  'companion:ack-mission-action': { type: 'invoke' as const, preloadParamCount: 2 },

  // ── Agent ────────────────────────────────────────────────────────────
  'agent:send-message': { type: 'invoke' as const, preloadParamCount: 1 },
  'agent:configure': { type: 'invoke' as const, preloadParamCount: 1 },
  'agent:estimate-strategy-costs': { type: 'invoke' as const, preloadParamCount: 1 },
  'agent:resolve-strategy-model': { type: 'invoke' as const, preloadParamCount: 1 },
  'agent:classify-model-tier': { type: 'invoke' as const, preloadParamCount: 1 },
  'agent:list-kernels': { type: 'invoke' as const, preloadParamCount: 0 },
  'agent:list-advisers': { type: 'invoke' as const, preloadParamCount: 1 },
  'agent:connect-adviser': { type: 'invoke' as const, preloadParamCount: 1 },
  'agent:choose-adviser-path': { type: 'invoke' as const, preloadParamCount: 1 },
  'agent:acknowledge-adviser': { type: 'invoke' as const, preloadParamCount: 1 },
  'agent:get-kernel-diagnostics': { type: 'invoke' as const, preloadParamCount: 0 },
  'agent:set-workspace-mode': { type: 'invoke' as const, preloadParamCount: 1 },
  'agent:cancel': { type: 'invoke' as const, preloadParamCount: 1 },
  'agent:steer-active-run': { type: 'invoke' as const, preloadParamCount: 2 },
  'agent:resume-active-run': { type: 'invoke' as const, preloadParamCount: 2 },
  'agent:goal-set': { type: 'invoke' as const, preloadParamCount: 2 },
  'agent:goal-get': { type: 'invoke' as const, preloadParamCount: 1 },
  'agent:goal-clear': { type: 'invoke' as const, preloadParamCount: 1 },
  'agent:set-evaluator-model': { type: 'invoke' as const, preloadParamCount: 1 },
  'agent:get-evaluator-model': { type: 'invoke' as const, preloadParamCount: 0 },
  'agent:get-thread-todos': { type: 'invoke' as const, preloadParamCount: 1 },
  'agent:replace-thread-todos': { type: 'invoke' as const, preloadParamCount: 2 },
  'agent:create-sub-task': { type: 'invoke' as const, preloadParamCount: 6 },
  'agent:start-sub-task': { type: 'invoke' as const, preloadParamCount: 1 },
  'agent:cancel-sub-task': { type: 'invoke' as const, preloadParamCount: 1 },
  'agent:get-sub-tasks': { type: 'invoke' as const, preloadParamCount: 1 },
  'agent:get-session-sub-tasks': { type: 'invoke' as const, preloadParamCount: 1 },
  'agent:get-active-sub-tasks': { type: 'invoke' as const, preloadParamCount: 0 },
  'agent:team-fan-out': { type: 'invoke' as const, preloadParamCount: 1 },
  'agent:team-status': { type: 'invoke' as const, preloadParamCount: 1 },

  // ── App Server ────────────────────────────────────────────────────────
  'app-server:start': { type: 'invoke' as const, preloadParamCount: 1 },
  'app-server:stop': { type: 'invoke' as const, preloadParamCount: 0 },
  'app-server:status': { type: 'invoke' as const, preloadParamCount: 0 },
  'app-server:get-config': { type: 'invoke' as const, preloadParamCount: 0 },
  'app-server:update-config': { type: 'invoke' as const, preloadParamCount: 1 },

  // ── Backend-driven product protocol ────────────────────────────────
  'app-protocol:get-snapshot': { type: 'invoke' as const, preloadParamCount: 0 },
  'app-protocol:list-threads': { type: 'invoke' as const, preloadParamCount: 0 },
  'app-protocol:get-thread': { type: 'invoke' as const, preloadParamCount: 1 },
  'app-protocol:get-capabilities': { type: 'invoke' as const, preloadParamCount: 0 },
  'app-protocol:reconnect': { type: 'invoke' as const, preloadParamCount: 1 },

  // ── Durable thread composer state ─────────────────────────────────
  'thread-state:get': { type: 'invoke' as const, preloadParamCount: 1 },
  'thread-state:set-pinned': { type: 'invoke' as const, preloadParamCount: 1 },
  'thread-state:put-draft': { type: 'invoke' as const, preloadParamCount: 1 },
  'thread-state:enqueue': { type: 'invoke' as const, preloadParamCount: 1 },
  'thread-state:move': { type: 'invoke' as const, preloadParamCount: 1 },
  'thread-state:remove': { type: 'invoke' as const, preloadParamCount: 1 },
  'thread-state:claim': { type: 'invoke' as const, preloadParamCount: 1 },
  'thread-state:release': { type: 'invoke' as const, preloadParamCount: 1 },
  'thread-state:ack': { type: 'invoke' as const, preloadParamCount: 1 },
  'thread-state:import-legacy': { type: 'invoke' as const, preloadParamCount: 1 },

  // ── Auto Updater ─────────────────────────────────────────────────────
  'auto-updater:check-for-updates': { type: 'invoke' as const, preloadParamCount: 0 },
  'auto-updater:download-update': { type: 'invoke' as const, preloadParamCount: 0 },
  'auto-updater:quit-and-install': { type: 'invoke' as const, preloadParamCount: 0 },
  'auto-updater:is-enabled': { type: 'invoke' as const, preloadParamCount: 0 },

  // ── Automations ──────────────────────────────────────────────────────
  'automations:list': { type: 'invoke' as const, preloadParamCount: 0 },
  'automations:add': { type: 'invoke' as const, preloadParamCount: 1 },
  'automations:update': { type: 'invoke' as const, preloadParamCount: 1 },
  'automations:set-enabled': { type: 'invoke' as const, preloadParamCount: 1 },
  'automations:remove': { type: 'invoke' as const, preloadParamCount: 1 },
  'automations:run': { type: 'invoke' as const, preloadParamCount: 1 },
  'automations:list-unattended-grants': { type: 'invoke' as const, preloadParamCount: 1 },
  'automations:preview-unattended': { type: 'invoke' as const, preloadParamCount: 1 },
  'automations:grant-unattended': { type: 'invoke' as const, preloadParamCount: 1 },
  'automations:revoke-unattended': { type: 'invoke' as const, preloadParamCount: 1 },
  'automations:read-memory': { type: 'invoke' as const, preloadParamCount: 1 },
  'automations:write-memory': { type: 'invoke' as const, preloadParamCount: 1 },
  'automations:check-health': { type: 'invoke' as const, preloadParamCount: 1 },

  // ── Browser ──────────────────────────────────────────────────────────
  'browser:create-tab': { type: 'invoke' as const, preloadParamCount: 2 },
  'browser:close-tab': { type: 'invoke' as const, preloadParamCount: 1 },
  'browser:list-tabs': { type: 'invoke' as const, preloadParamCount: 0 },
  'browser:activate-tab': { type: 'invoke' as const, preloadParamCount: 1 },
  'browser:navigate': { type: 'invoke' as const, preloadParamCount: 2 },
  'browser:click': { type: 'invoke' as const, preloadParamCount: 2 },
  'browser:fill': { type: 'invoke' as const, preloadParamCount: 3 },
  'browser:evaluate': { type: 'invoke' as const, preloadParamCount: 1 },
  'browser:initialize': { type: 'invoke' as const, preloadParamCount: 0 },
  'browser:close': { type: 'invoke' as const, preloadParamCount: 0 },
  'browser:list-capabilities': { type: 'invoke' as const, preloadParamCount: 0 },
  'browser:capture-screenshot': { type: 'invoke' as const, preloadParamCount: 1 },
  'browser:list-page-assets': { type: 'invoke' as const, preloadParamCount: 1 },
  'browser:set-viewport': { type: 'invoke' as const, preloadParamCount: 1 },
  'browser:set-visibility': { type: 'invoke' as const, preloadParamCount: 1 },
  'browser:get-state': { type: 'invoke' as const, preloadParamCount: 0 },
  'browser:is-available': { type: 'invoke' as const, preloadParamCount: 0 },
  'browser:get-playwright-auto-download': { type: 'invoke' as const, preloadParamCount: 0 },
  'browser:set-playwright-auto-download': { type: 'invoke' as const, preloadParamCount: 1 },
  'browser:check-readiness': { type: 'invoke' as const, preloadParamCount: 0 },
  'browser:take-over': { type: 'invoke' as const, preloadParamCount: 1 },
  'browser:hand-back': { type: 'invoke' as const, preloadParamCount: 1 },
  'browser:get-subagent-sessions': { type: 'invoke' as const, preloadParamCount: 0 },
  'browser:resume-subagent': { type: 'invoke' as const, preloadParamCount: 1 },
  'preview:cdp-console-logs': { type: 'invoke' as const, preloadParamCount: 0 },
  'preview:cdp-page-info': { type: 'invoke' as const, preloadParamCount: 0 },

  // ── Browser View ─────────────────────────────────────────────────────
  'browser-view:open': { type: 'invoke' as const, preloadParamCount: 1 },
  'browser-view:close': { type: 'invoke' as const, preloadParamCount: 1 },
  'browser-view:navigate': { type: 'invoke' as const, preloadParamCount: 1 },
  'browser-view:go-back': { type: 'invoke' as const, preloadParamCount: 1 },
  'browser-view:go-forward': { type: 'invoke' as const, preloadParamCount: 1 },
  'browser-view:reload': { type: 'invoke' as const, preloadParamCount: 1 },
  'browser-view:clear-site-data': { type: 'invoke' as const, preloadParamCount: 1 },
  'browser-view:capture-frame': { type: 'invoke' as const, preloadParamCount: 1 },
  'browser-view:stop': { type: 'invoke' as const, preloadParamCount: 1 },
  'browser-view:open-devtools': { type: 'invoke' as const, preloadParamCount: 1 },
  'browser-view:toggle-devtools': { type: 'invoke' as const, preloadParamCount: 1 },
  'browser-view:find-in-page': { type: 'invoke' as const, preloadParamCount: 1 },
  'browser-view:download-action': { type: 'invoke' as const, preloadParamCount: 1 },
  'browser-view:list-downloads': { type: 'invoke' as const, preloadParamCount: 1 },
  'browser-view:get-navigation-state': { type: 'invoke' as const, preloadParamCount: 1 },
  'browser-view:get-url': { type: 'invoke' as const, preloadParamCount: 1 },
  'browser-view:set-bounds': { type: 'invoke' as const, preloadParamCount: 1 },
  'browser:get-audio-muted': { type: 'invoke' as const, preloadParamCount: 1 },
  'browser:set-audio-muted': { type: 'invoke' as const, preloadParamCount: 1 },
  'browser-view:set-zoom': { type: 'invoke' as const, preloadParamCount: 1 },
  'browser-view:get-zoom': { type: 'invoke' as const, preloadParamCount: 1 },
  'browser-view:set-interactive': { type: 'invoke' as const, preloadParamCount: 1 },
  'browser-view:hit-test': { type: 'invoke' as const, preloadParamCount: 1 },
  'browser-view:start-element-picker': { type: 'invoke' as const, preloadParamCount: 1 },
  'browser-view:stop-element-picker': { type: 'invoke' as const, preloadParamCount: 1 },
  'browser-view:assist': { type: 'invoke' as const, preloadParamCount: 1 },
  'browser-view:cancel-assist': { type: 'invoke' as const, preloadParamCount: 1 },
  'browser-view:read': { type: 'invoke' as const, preloadParamCount: 1 },

  // ── Change Tracker / Checkpoint ──────────────────────────────────────
  'change-tracker:file-diff': { type: 'invoke' as const, preloadParamCount: 1 },
  'change-tracker:open-file': { type: 'invoke' as const, preloadParamCount: 1 },
  'change-tracker:accept-file': { type: 'invoke' as const, preloadParamCount: 1 },
  'change-tracker:revert-file': { type: 'invoke' as const, preloadParamCount: 1 },
  'change-tracker:accept-all': { type: 'invoke' as const, preloadParamCount: 1 },
  'change-tracker:revert-all': { type: 'invoke' as const, preloadParamCount: 1 },
  'change-tracker:get-state': { type: 'invoke' as const, preloadParamCount: 1 },
  'change-tracker:get-history': { type: 'invoke' as const, preloadParamCount: 1 },
  'change-tracker:parse-hunks': { type: 'invoke' as const, preloadParamCount: 1 },
  'change-tracker:accept-hunk': { type: 'invoke' as const, preloadParamCount: 1 },
  'change-tracker:revert-hunk': { type: 'invoke' as const, preloadParamCount: 1 },
  'change-tracker:stage-file': { type: 'invoke' as const, preloadParamCount: 1 },
  'change-tracker:unstage-file': { type: 'invoke' as const, preloadParamCount: 1 },
  'change-tracker:stage-state': { type: 'invoke' as const, preloadParamCount: 1 },
  'change-tracker:add-comment': { type: 'invoke' as const, preloadParamCount: 1 },
  'change-tracker:list-comments': { type: 'invoke' as const, preloadParamCount: 1 },
  'change-tracker:resolve-comment': { type: 'invoke' as const, preloadParamCount: 1 },
  'change-tracker:delete-comment': { type: 'invoke' as const, preloadParamCount: 1 },
  'checkpoint:create': { type: 'invoke' as const, preloadParamCount: 1 },
  'checkpoint:list': { type: 'invoke' as const, preloadParamCount: 1 },
  'checkpoint:restore': { type: 'invoke' as const, preloadParamCount: 1 },
  'checkpoint:delete': { type: 'invoke' as const, preloadParamCount: 1 },

  // ── Code Parser ──────────────────────────────────────────────────────
  'code-parser:parse-file': { type: 'invoke' as const, preloadParamCount: 1 },
  'code-parser:parse-directory': { type: 'invoke' as const, preloadParamCount: 2 },
  'code-parser:supported-extensions': { type: 'invoke' as const, preloadParamCount: 0 },
  'code-parser:list-directory': { type: 'invoke' as const, preloadParamCount: 1 },

  // ── Code Review ──────────────────────────────────────────────────────
  'code-review:start': { type: 'invoke' as const, preloadParamCount: 1 },
  'code-review:list-sessions': { type: 'invoke' as const, preloadParamCount: 0 },
  'code-review:get-findings': { type: 'invoke' as const, preloadParamCount: 1 },
  'code-review:update-finding': { type: 'invoke' as const, preloadParamCount: 1 },

  // ── Command Executor ─────────────────────────────────────────────────
  'command-executor:execute': { type: 'invoke' as const, preloadParamCount: 3 },
  'command-executor:cancel': { type: 'invoke' as const, preloadParamCount: 1 },
  'command-executor:get-status': { type: 'invoke' as const, preloadParamCount: 1 },
  'command-executor:list-active': { type: 'invoke' as const, preloadParamCount: 0 },
  'command-executor:update-config': { type: 'invoke' as const, preloadParamCount: 1 },
  'command-executor:get-config': { type: 'invoke' as const, preloadParamCount: 0 },

  // ── Computer Use ─────────────────────────────────────────────────────
  'computer-use:start': { type: 'invoke' as const, preloadParamCount: 1 },
  'computer-use:stop': { type: 'invoke' as const, preloadParamCount: 0 },
  'computer-use:get-state': { type: 'invoke' as const, preloadParamCount: 0 },
  'computer-use:update-screenshot': { type: 'invoke' as const, preloadParamCount: 1 },

  // ── Connector snapshots ──────────────────────────────────────────
  'connectors:cancel-mcp-oauth-flow': { type: 'invoke' as const, preloadParamCount: 1 },
  'connector:get-snapshot': { type: 'invoke' as const, preloadParamCount: 0 },
  'connector:grant-hook-consent': { type: 'invoke' as const, preloadParamCount: 1 },
  'connector:revoke-hook-consent': { type: 'invoke' as const, preloadParamCount: 1 },
  'connector:get-hook-audit': { type: 'invoke' as const, preloadParamCount: 1 },
  'connector:preview-install': { type: 'invoke' as const, preloadParamCount: 1 },
  'connector:get-disabled-tools': { type: 'invoke' as const, preloadParamCount: 1 },
  'connector:set-disabled-tools': { type: 'invoke' as const, preloadParamCount: 2 },
  'connector:discover-local-sources': { type: 'invoke' as const, preloadParamCount: 1 },
  'connector:check-codex-apps': { type: 'invoke' as const, preloadParamCount: 0 },
  'connector:load-registry-sources': { type: 'invoke' as const, preloadParamCount: 1 },

  // ── Context Engine ───────────────────────────────────────────────────
  'context-engine:get-cooling-pool': { type: 'invoke' as const, preloadParamCount: 0 },
  'context-engine:get-hygiene-summary': { type: 'invoke' as const, preloadParamCount: 1 },
  'context-engine:apply-hygiene-plan': { type: 'invoke' as const, preloadParamCount: 1 },
  'context-engine:compact-session': { type: 'invoke' as const, preloadParamCount: 1 },
  'context-engine:record-tool-digest': { type: 'invoke' as const, preloadParamCount: 1 },

  // ── Database ─────────────────────────────────────────────────────────
  'database:get-all-sessions': { type: 'invoke' as const, preloadParamCount: 0 },
  'database:get-archived-sessions': { type: 'invoke' as const, preloadParamCount: 0 },
  'database:get-session-by-id': { type: 'invoke' as const, preloadParamCount: 1 },
  'database:create-session': { type: 'invoke' as const, preloadParamCount: 1 },
  'database:update-session': { type: 'invoke' as const, preloadParamCount: 2 },
  'database:delete-session': { type: 'invoke' as const, preloadParamCount: 1 },
  'database:archive-session': { type: 'invoke' as const, preloadParamCount: 1 },
  'database:unarchive-session': { type: 'invoke' as const, preloadParamCount: 1 },
  'database:get-messages': { type: 'invoke' as const, preloadParamCount: 1 },
  'database:get-messages-page': { type: 'invoke' as const, preloadParamCount: 1 },
  'database:create-message': { type: 'invoke' as const, preloadParamCount: 1 },
  'database:delete-message': { type: 'invoke' as const, preloadParamCount: 1 },
  'database:update-message': { type: 'invoke' as const, preloadParamCount: 2 },
  'database:update-message-plan-steps': { type: 'invoke' as const, preloadParamCount: 2 },
  'database:get-run-events': { type: 'invoke' as const, preloadParamCount: 2 },
  'database:replace-run-events': { type: 'invoke' as const, preloadParamCount: 2 },
  'database:append-run-events': { type: 'invoke' as const, preloadParamCount: 2 },
  'database:has-sessions': { type: 'invoke' as const, preloadParamCount: 0 },
  'database:get-projects': { type: 'invoke' as const, preloadParamCount: 0 },
  'database:create-project': { type: 'invoke' as const, preloadParamCount: 1 },
  'database:touch-project': { type: 'invoke' as const, preloadParamCount: 1 },
  'database:delete-project': { type: 'invoke' as const, preloadParamCount: 1 },

  // ── Device Key ───────────────────────────────────────────────────────
  'device-key:get': { type: 'invoke' as const, preloadParamCount: 0 },
  'device-key:generate': { type: 'invoke' as const, preloadParamCount: 0 },
  'device-key:rotate': { type: 'invoke' as const, preloadParamCount: 0 },
  'device-key:sign': { type: 'invoke' as const, preloadParamCount: 1 },
  'vault:lookup-secret': { type: 'invoke' as const, preloadParamCount: 1 },
  'vault:store-secret': { type: 'invoke' as const, preloadParamCount: 1 },
  'vault:authorize-bot': { type: 'invoke' as const, preloadParamCount: 1 },
  'vault:revoke-secret': { type: 'invoke' as const, preloadParamCount: 1 },
  'vault:list-secrets': { type: 'invoke' as const, preloadParamCount: 0 },

  // ── Feature Flags ────────────────────────────────────────────────────
  'feature-flags:get-all': { type: 'invoke' as const, preloadParamCount: 0 },
  'feature-flags:get': { type: 'invoke' as const, preloadParamCount: 1 },
  'feature-flags:is-enabled': { type: 'invoke' as const, preloadParamCount: 1 },
  'feature-flags:set': { type: 'invoke' as const, preloadParamCount: 2 },

  // ── Filesystem ───────────────────────────────────────────────────────
  'filesystem:activate-session-workspace': { type: 'invoke' as const, preloadParamCount: 1 },
  'filesystem:selectWorkspace': { type: 'invoke' as const, preloadParamCount: 0 },
  'filesystem:selectFiles': { type: 'invoke' as const, preloadParamCount: 0 },
  'filesystem:saveClipboardFile': { type: 'invoke' as const, preloadParamCount: 2 },
  'filesystem:readDirectory': { type: 'invoke' as const, preloadParamCount: 2 },
  'filesystem:readFile': { type: 'invoke' as const, preloadParamCount: 1 },
  'filesystem:writeFile': { type: 'invoke' as const, preloadParamCount: 4 },
  'filesystem:deleteFile': { type: 'invoke' as const, preloadParamCount: 1 },
  // F23 git root (official oriaCore:fs:gitRoot parity)
  'filesystem:gitRoot': { type: 'invoke' as const, preloadParamCount: 1 },
  // F12 trash/rename
  'filesystem:renamePath': { type: 'invoke' as const, preloadParamCount: 2 },
  'filesystem:trashPath': { type: 'invoke' as const, preloadParamCount: 1 },
  'filesystem:createDirectory': { type: 'invoke' as const, preloadParamCount: 1 },
  'filesystem:saveFile': { type: 'invoke' as const, preloadParamCount: 2 },
  'filesystem:searchWorkspaceFiles': { type: 'invoke' as const, preloadParamCount: 4 },
  'filesystem:searchContent': { type: 'invoke' as const, preloadParamCount: 4 },
  'filesystem:movePath': { type: 'invoke' as const, preloadParamCount: 3 },
  'filesystem:watchWorkspace': { type: 'invoke' as const, preloadParamCount: 2 },
  'filesystem:unwatchWorkspace': { type: 'invoke' as const, preloadParamCount: 1 },
  'filesystem:openInEditor': { type: 'invoke' as const, preloadParamCount: 3 },

  // ── Git Panel / Git ─────────────────────────────────────────────────
  'git-panel:get-summary': { type: 'invoke' as const, preloadParamCount: 1 },
  'git-panel:get-status': { type: 'invoke' as const, preloadParamCount: 1 },
  'git-panel:commit': { type: 'invoke' as const, preloadParamCount: 1 },
  'git-panel:push': { type: 'invoke' as const, preloadParamCount: 1 },
  'git-panel:pull': { type: 'invoke' as const, preloadParamCount: 1 },
  'git-panel:fetch': { type: 'invoke' as const, preloadParamCount: 1 },
  'git-panel:stash-push': { type: 'invoke' as const, preloadParamCount: 1 },
  'git-panel:stash-pop': { type: 'invoke' as const, preloadParamCount: 1 },
  'git-panel:stash-list': { type: 'invoke' as const, preloadParamCount: 1 },
  'git-panel:stash-drop': { type: 'invoke' as const, preloadParamCount: 1 },
  'git-panel:stage': { type: 'invoke' as const, preloadParamCount: 1 },
  'git-panel:unstage': { type: 'invoke' as const, preloadParamCount: 1 },
  'git-panel:apply-hunk-patch': { type: 'invoke' as const, preloadParamCount: 1 },
  'git-panel:get-diff': { type: 'invoke' as const, preloadParamCount: 1 },
  'git-panel:list-branches': { type: 'invoke' as const, preloadParamCount: 1 },
  'git-panel:create-branch': { type: 'invoke' as const, preloadParamCount: 1 },
  'git-panel:switch-branch': { type: 'invoke' as const, preloadParamCount: 1 },
  'git-panel:get-default-branch': { type: 'invoke' as const, preloadParamCount: 1 },
  'git-panel:list-worktrees': { type: 'invoke' as const, preloadParamCount: 1 },
  'git-panel:list-base-branches': { type: 'invoke' as const, preloadParamCount: 1 },
  'git-panel:scan-repos': { type: 'invoke' as const, preloadParamCount: 1 },
  'git-panel:revert': { type: 'invoke' as const, preloadParamCount: 1 },
  'git-panel:rev-parse': { type: 'invoke' as const, preloadParamCount: 1 },
  'git-panel:ship-info': { type: 'invoke' as const, preloadParamCount: 1 },
  'git-panel:pr-list': { type: 'invoke' as const, preloadParamCount: 1 },
  'git-panel:pr-inbox': { type: 'invoke' as const, preloadParamCount: 1 },
  'git-panel:create-pr': { type: 'invoke' as const, preloadParamCount: 1 },

  // ── Managed Worktrees ──────────────────────────────────────
  'worktree-task:begin-create': { type: 'invoke' as const, preloadParamCount: 1 },
  'worktree-task:finalize-create': { type: 'invoke' as const, preloadParamCount: 1 },
  'worktree-task:abort-create': { type: 'invoke' as const, preloadParamCount: 1 },
  'worktree-task:delete': { type: 'invoke' as const, preloadParamCount: 1 },
  'worktree-task:retry-cleanup': { type: 'invoke' as const, preloadParamCount: 1 },
  'worktree-task:reconcile': { type: 'invoke' as const, preloadParamCount: 0 },
  'oria-core-worktree:create': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-core-worktree:delete': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-core-worktree:retry-cleanup': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-core-worktree:reconcile': { type: 'invoke' as const, preloadParamCount: 0 },
  'oria-core-worktree:list-all': { type: 'invoke' as const, preloadParamCount: 0 },
  'oria-core-worktree:merge': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-core-worktree:prune': { type: 'invoke' as const, preloadParamCount: 1 },

  // ── Inbox ────────────────────────────────────────────────────────────
  'inbox:list': { type: 'invoke' as const, preloadParamCount: 0 },
  'inbox:add': { type: 'invoke' as const, preloadParamCount: 1 },
  'inbox:dismiss': { type: 'invoke' as const, preloadParamCount: 1 },
  'inbox:clear': { type: 'invoke' as const, preloadParamCount: 0 },
  'inbox:mark-read': { type: 'invoke' as const, preloadParamCount: 1 },
  'inbox:set-status': { type: 'invoke' as const, preloadParamCount: 2 },
  'inbox:advance-status': { type: 'invoke' as const, preloadParamCount: 1 },
  'inbox:unread-count': { type: 'invoke' as const, preloadParamCount: 0 },

  // ── Latex ───────────────────────────────────────────────────────────
  'latex:compile': { type: 'invoke' as const, preloadParamCount: 2 },
  'latex:check-available': { type: 'invoke' as const, preloadParamCount: 0 },
  'latex:get-template': { type: 'invoke' as const, preloadParamCount: 1 },

  // ── Logger ───────────────────────────────────────────────────────────
  'logger:get-recent-logs': { type: 'invoke' as const, preloadParamCount: 2 },
  'logger:get-entries-after': { type: 'invoke' as const, preloadParamCount: 2 },
  'logger:get-log-file-path': { type: 'invoke' as const, preloadParamCount: 0 },
  'logger:get-log-dir': { type: 'invoke' as const, preloadParamCount: 0 },
  'logger:open-log-file': { type: 'invoke' as const, preloadParamCount: 0 },
  'logger:write-renderer-log': { type: 'invoke' as const, preloadParamCount: 4 },
  'logger:read-log-file': { type: 'invoke' as const, preloadParamCount: 0 },
  'logger:clear-entries': { type: 'invoke' as const, preloadParamCount: 0 },

  // ── Self-Check ──────────────────────────────────────────────────────
  'self-check:run-server-side': { type: 'invoke' as const, preloadParamCount: 0 },

  // ── MCP ─────────────────────────────────────────────────────────────
  'mcp:add-server': { type: 'invoke' as const, preloadParamCount: 2 },
  'mcp:update-server': { type: 'invoke' as const, preloadParamCount: 3 },
  'mcp:remove-server': { type: 'invoke' as const, preloadParamCount: 1 },
  'mcp:restart-server': { type: 'invoke' as const, preloadParamCount: 1 },
  'mcp:toggle-server-disabled': { type: 'invoke' as const, preloadParamCount: 2 },
  'mcp:toggle-tool-auto-approve': { type: 'invoke' as const, preloadParamCount: 3 },
  'mcp:call-tool': { type: 'invoke' as const, preloadParamCount: 3 },
  'mcp:get-connections': { type: 'invoke' as const, preloadParamCount: 0 },
  'mcp:get-tools': { type: 'invoke' as const, preloadParamCount: 0 },
  'mcp:discover-tools': { type: 'invoke' as const, preloadParamCount: 1 },
  'mcp:initiate-oauth': { type: 'invoke' as const, preloadParamCount: 1 },
  'mcp:cancel-oauth': { type: 'invoke' as const, preloadParamCount: 1 },
  'mcp:clear-oauth': { type: 'invoke' as const, preloadParamCount: 1 },
  'mcp:import-from-claude-code': { type: 'invoke' as const, preloadParamCount: 0 },
  'mcp:discover-agent-capabilities': { type: 'invoke' as const, preloadParamCount: 0 },
  'mcp:import-from-agent': { type: 'invoke' as const, preloadParamCount: 1 },

  // ── Model Settings ──────────────────────────────────────────────────
  'settings:get': { type: 'invoke' as const, preloadParamCount: 0 },
  'settings:set': { type: 'invoke' as const, preloadParamCount: 1 },
  'settings:provider:get': { type: 'invoke' as const, preloadParamCount: 1 },
  'settings:model:context': { type: 'invoke' as const, preloadParamCount: 2 },
  'settings:provider:set': { type: 'invoke' as const, preloadParamCount: 1 },
  'settings:provider:delete': { type: 'invoke' as const, preloadParamCount: 1 },
  'settings:provider:models': { type: 'invoke' as const, preloadParamCount: 1 },
  'settings:provider:ping': { type: 'invoke' as const, preloadParamCount: 1 },
  'settings:provider:diagnose': { type: 'invoke' as const, preloadParamCount: 1 },
  'settings:provider:diagnose-draft': { type: 'invoke' as const, preloadParamCount: 1 },
  'settings:pick-local-path': { type: 'invoke' as const, preloadParamCount: 1 },
  'settings:provider:refresh-models': { type: 'invoke' as const, preloadParamCount: 1 },

  // ── Notifications ──────────────────────────────────────────────────
  'notifications:show': { type: 'invoke' as const, preloadParamCount: 1 },
  'notifications:is-supported': { type: 'invoke' as const, preloadParamCount: 0 },

  // ── Plugins (marketplace) ──────────────────────────────────────────
  'plugins:list': { type: 'invoke' as const, preloadParamCount: 0 },
  'plugins:set-enabled': { type: 'invoke' as const, preloadParamCount: 1 },
  'plugins:add-local': { type: 'invoke' as const, preloadParamCount: 1 },
  'plugins:select-local-package': { type: 'invoke' as const, preloadParamCount: 0 },
  'plugins:install-local-package': { type: 'invoke' as const, preloadParamCount: 1 },
  'plugins:remove': { type: 'invoke' as const, preloadParamCount: 1 },
  'plugins:get-details': { type: 'invoke' as const, preloadParamCount: 1 },
  'plugins:list-marketplace': { type: 'invoke' as const, preloadParamCount: 0 },
  'plugins:list-marketplace-sources': { type: 'invoke' as const, preloadParamCount: 0 },
  'plugins:add-marketplace-source': { type: 'invoke' as const, preloadParamCount: 1 },
  'plugins:remove-marketplace-source': { type: 'invoke' as const, preloadParamCount: 1 },
  'plugins:refresh-marketplace-source': { type: 'invoke' as const, preloadParamCount: 1 },
  'plugins:install-marketplace': { type: 'invoke' as const, preloadParamCount: 1 },
  'plugins:update-marketplace': { type: 'invoke' as const, preloadParamCount: 1 },
  'plugins:list-builtin': { type: 'invoke' as const, preloadParamCount: 0 },
  'plugins:set-builtin-enabled': { type: 'invoke' as const, preloadParamCount: 1 },
  'plugins:install-or-update-builtin': { type: 'invoke' as const, preloadParamCount: 1 },
  'plugins:repair-builtin': { type: 'invoke' as const, preloadParamCount: 1 },
  'plugins:repair-builtin-integration': { type: 'invoke' as const, preloadParamCount: 1 },
  'plugins:uninstall-builtin': { type: 'invoke' as const, preloadParamCount: 1 },
  'plugins:request-builtin-permissions': { type: 'invoke' as const, preloadParamCount: 1 },

  // ── Platform Detect ────────────────────────────────────────────────
  'platform-detect:info': { type: 'invoke' as const, preloadParamCount: 0 },
  'platform-detect:check-dependency': { type: 'invoke' as const, preloadParamCount: 1 },
  'platform-detect:suggest-installations': { type: 'invoke' as const, preloadParamCount: 1 },

  // ── Proposal Ledger ────────────────────────────────────────────────
  'proposal-ledger:list': { type: 'invoke' as const, preloadParamCount: 1 },
  'proposal-ledger:record': { type: 'invoke' as const, preloadParamCount: 1 },
  'proposal-ledger:decide': { type: 'invoke' as const, preloadParamCount: 1 },
  'proposal-ledger:apply': { type: 'invoke' as const, preloadParamCount: 1 },

  // ── Provider Registry ─────────────────────────────────────────────
  'provider-registry:list': { type: 'invoke' as const, preloadParamCount: 0 },
  'provider-registry:validate': { type: 'invoke' as const, preloadParamCount: 1 },
  'provider-registry:list-models': { type: 'invoke' as const, preloadParamCount: 1 },
  'provider-registry:chat-completion': { type: 'invoke' as const, preloadParamCount: 3 },
  'provider-registry:resolve': { type: 'invoke' as const, preloadParamCount: 2 },

  // ── Sandbox ──────────────────────────────────────────────────────
  'sandbox:validate-command': { type: 'invoke' as const, preloadParamCount: 1 },
  'sandbox:validate-file-path': { type: 'invoke' as const, preloadParamCount: 2 },
  'sandbox:get-config': { type: 'invoke' as const, preloadParamCount: 0 },
  'sandbox:set-config': { type: 'invoke' as const, preloadParamCount: 1 },
  'sandbox:docker-available': { type: 'invoke' as const, preloadParamCount: 0 },
  'sandbox:computer-window-open': { type: 'invoke' as const, preloadParamCount: 1 },
  'sandbox:computer-window-close': { type: 'invoke' as const, preloadParamCount: 0 },
  'sandbox:computer-window-status': { type: 'invoke' as const, preloadParamCount: 0 },
  'sandbox:computer-window-set-mode': { type: 'invoke' as const, preloadParamCount: 1 },
  'sandbox:computer-window-set-connection': { type: 'invoke' as const, preloadParamCount: 1 },
  'sandbox:companion-hosts': { type: 'invoke' as const, preloadParamCount: 0 },
  'sandbox:companion-probe-host': { type: 'invoke' as const, preloadParamCount: 1 },
  'sandbox:companion-probe-hosts': { type: 'invoke' as const, preloadParamCount: 0 },
  'sandbox:companion-screen-status': { type: 'invoke' as const, preloadParamCount: 0 },
  'sandbox:companion-screen-connect': { type: 'invoke' as const, preloadParamCount: 1 },
  'sandbox:companion-screen-bootstrap': { type: 'invoke' as const, preloadParamCount: 1 },
  'sandbox:companion-screen-disconnect': { type: 'invoke' as const, preloadParamCount: 1 },
  'sandbox:companion-screen-save-credential': { type: 'invoke' as const, preloadParamCount: 1 },
  'sandbox:companion-screen-clear-credential': { type: 'invoke' as const, preloadParamCount: 1 },
  'sandbox:desktop-status': { type: 'invoke' as const, preloadParamCount: 0 },
  'sandbox:desktop-start': { type: 'invoke' as const, preloadParamCount: 1 },
  'sandbox:desktop-stop': { type: 'invoke' as const, preloadParamCount: 0 },
  'sandbox:docker-run': { type: 'invoke' as const, preloadParamCount: 1 },
  'sandbox:get-mode': { type: 'invoke' as const, preloadParamCount: 0 },
  'sandbox:set-mode': { type: 'invoke' as const, preloadParamCount: 1 },
  'sandbox:get-web-preferences': { type: 'invoke' as const, preloadParamCount: 0 },

  // ── Settings Maintenance ───────────────────────────────────────────
  'settings-maintenance:export-data': { type: 'invoke' as const, preloadParamCount: 0 },
  'settings-maintenance:clear-cache': { type: 'invoke' as const, preloadParamCount: 0 },
  'settings-maintenance:clear-browsing-history': {
    type: 'invoke' as const,
    preloadParamCount: 0,
  },
  'settings-maintenance:clear-cookies': { type: 'invoke' as const, preloadParamCount: 0 },
  'settings-maintenance:clear-site-data': { type: 'invoke' as const, preloadParamCount: 0 },
  'settings-maintenance:clear-downloads': { type: 'invoke' as const, preloadParamCount: 0 },

  // ── Session Store ─────────────────────────────────────────────────
  'store:sessions:get': { type: 'invoke' as const, preloadParamCount: 0 },
  'store:sessions:save': { type: 'invoke' as const, preloadParamCount: 1 },
  'store:sessions:delete': { type: 'invoke' as const, preloadParamCount: 1 },
  'store:settings:sync': { type: 'invoke' as const, preloadParamCount: 2 },
  'store:settings:get': { type: 'invoke' as const, preloadParamCount: 0 },
  'store:settings:save': { type: 'invoke' as const, preloadParamCount: 1 },
  'session-store:update-message': { type: 'invoke' as const, preloadParamCount: 3 },
  'session-store:resume': { type: 'invoke' as const, preloadParamCount: 1 },
  'session-store:fork': { type: 'invoke' as const, preloadParamCount: 2 },
  'session-store:export': { type: 'invoke' as const, preloadParamCount: 2 },

  // ── Skill ─────────────────────────────────────────────────────────
  'skill:list': { type: 'invoke' as const, preloadParamCount: 0 },
  'skill:get-content': { type: 'invoke' as const, preloadParamCount: 1 },
  'skill:match': { type: 'invoke' as const, preloadParamCount: 1 },
  'skill:build-injection': { type: 'invoke' as const, preloadParamCount: 1 },
  'skill:rescan': { type: 'invoke' as const, preloadParamCount: 0 },
  'skill:list-marketplace': { type: 'invoke' as const, preloadParamCount: 1 },
  'skill:get-marketplace-detail': { type: 'invoke' as const, preloadParamCount: 1 },
  'skill:list-marketplace-sources': { type: 'invoke' as const, preloadParamCount: 0 },
  'skill:list-installed-records': { type: 'invoke' as const, preloadParamCount: 0 },
  'skill:install-from-marketplace': { type: 'invoke' as const, preloadParamCount: 1 },
  'skill:select-local-package': { type: 'invoke' as const, preloadParamCount: 0 },
  'skill:install-from-local-path': { type: 'invoke' as const, preloadParamCount: 1 },
  'skill:uninstall': { type: 'invoke' as const, preloadParamCount: 1 },
  'skill:set-enabled': { type: 'invoke' as const, preloadParamCount: 2 },
  'skill:update': { type: 'invoke' as const, preloadParamCount: 1 },

  // ── SSH ──────────────────────────────────────────────────────────
  'ssh:list': { type: 'invoke' as const, preloadParamCount: 0 },
  'ssh:discover-local-hosts': { type: 'invoke' as const, preloadParamCount: 0 },
  'ssh:open-terminal': { type: 'invoke' as const, preloadParamCount: 1 },
  'ssh:add': { type: 'invoke' as const, preloadParamCount: 1 },
  'ssh:update': { type: 'invoke' as const, preloadParamCount: 1 },
  'ssh:remove': { type: 'invoke' as const, preloadParamCount: 1 },
  'ssh:trust-host-key': { type: 'invoke' as const, preloadParamCount: 1 },
  'ssh:run-workspace-command': { type: 'invoke' as const, preloadParamCount: 2 },
  'ssh:update-workspace-text': { type: 'invoke' as const, preloadParamCount: 4 },
  'ssh:create-workspace-text': { type: 'invoke' as const, preloadParamCount: 3 },
  'ssh:read-workspace-text': { type: 'invoke' as const, preloadParamCount: 2 },
  'ssh:list-workspace': { type: 'invoke' as const, preloadParamCount: 1 },
  'ssh:connect': { type: 'invoke' as const, preloadParamCount: 1 },
  'ssh:test': { type: 'invoke' as const, preloadParamCount: 1 },
  'ssh:disconnect': { type: 'invoke' as const, preloadParamCount: 1 },
  'ssh:list-remote-dir': { type: 'invoke' as const, preloadParamCount: 2 },
  'ssh:read-remote-snippet': { type: 'invoke' as const, preloadParamCount: 3 },
  'ssh:get-remote-git-diff': { type: 'invoke' as const, preloadParamCount: 1 },
  'ssh:get-health-status': { type: 'invoke' as const, preloadParamCount: 1 },

  // ── Terminal ─────────────────────────────────────────────────────
  'terminal:create': { type: 'invoke' as const, preloadParamCount: 1 },
  'terminal:reconnect': { type: 'invoke' as const, preloadParamCount: 1 },
  'terminal:write': { type: 'invoke' as const, preloadParamCount: 1 },
  'terminal:resize': { type: 'invoke' as const, preloadParamCount: 1 },
  'terminal:kill': { type: 'invoke' as const, preloadParamCount: 1 },
  'terminal:rename': { type: 'invoke' as const, preloadParamCount: 1 },
  'terminal:cwd': { type: 'invoke' as const, preloadParamCount: 1 },
  'terminal:readBuffer': { type: 'invoke' as const, preloadParamCount: 1 },

  // ── Tool ────────────────────────────────────────────────────────
  'tool:approve': { type: 'invoke' as const, preloadParamCount: 1 },
  'tool:get-pending': { type: 'invoke' as const, preloadParamCount: 0 },
  'tool:set-run-mode': { type: 'invoke' as const, preloadParamCount: 1 },
  'tool:get-run-mode': { type: 'invoke' as const, preloadParamCount: 0 },
  'tool:list-permission-grants': { type: 'invoke' as const, preloadParamCount: 0 },
  'tool:revoke-permission-grant': { type: 'invoke' as const, preloadParamCount: 1 },
  'tool:get-capabilities': { type: 'invoke' as const, preloadParamCount: 0 },
  'tool:get-plugin-execution-audit': { type: 'invoke' as const, preloadParamCount: 1 },
  'tool:classify-risk': { type: 'invoke' as const, preloadParamCount: 1 },

  // ── Usage Tracker ───────────────────────────────────────────────
  'usage-tracker:get-records': { type: 'invoke' as const, preloadParamCount: 2 },
  'usage-tracker:get-summary': { type: 'invoke' as const, preloadParamCount: 1 },
  'usage-tracker:get-total-cost': { type: 'invoke' as const, preloadParamCount: 1 },

  // ── Voice Input ────────────────────────────────────────────────
  'voice-input:start': { type: 'invoke' as const, preloadParamCount: 0 },
  'voice-input:start-preview': { type: 'invoke' as const, preloadParamCount: 1 },
  'voice-input:cancel': { type: 'invoke' as const, preloadParamCount: 0 },
  'voice-input:stop': { type: 'invoke' as const, preloadParamCount: 0 },
  'voice-input:is-available': { type: 'invoke' as const, preloadParamCount: 0 },
  'voice-input:transcribe': { type: 'invoke' as const, preloadParamCount: 1 },
  'voice-input:test-endpoint': { type: 'invoke' as const, preloadParamCount: 1 },

  // ── Oria Core runtime ─────────────────────────────────────────────
  'oria-engine:get-authority': { type: 'invoke' as const, preloadParamCount: 0 },
  'oria-engine:get-ipc-protocol': { type: 'invoke' as const, preloadParamCount: 0 },
  'oria-engine:get-status': { type: 'invoke' as const, preloadParamCount: 0 },
  'oria-engine:revalidate-connection': { type: 'invoke' as const, preloadParamCount: 0 },
  'oria-engine:get-crash-forensics': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:groups-capabilities': { type: 'invoke' as const, preloadParamCount: 0 },
  'oria-engine:groups-list': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:groups-create': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:groups-state': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:groups-log': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:groups-rename': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-core:groups:update-members': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:groups-context': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:groups-disband': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:groups-send': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:groups-stop': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:groups-retry': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:groups-discard': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:groups-approve': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:groups-attachment-upload': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:groups-attachment-download': { type: 'invoke' as const, preloadParamCount: 1 },
  'composer:rewrite-prompt': { type: 'invoke' as const, preloadParamCount: 1 },
  'composer:cancel-rewrite': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:list-model-options': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:list-advanced-model-settings': {
    type: 'invoke' as const,
    preloadParamCount: 1,
  },
  'oria-engine:set-model': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:set-auxiliary-model': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:get-fallback-models': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:set-fallback-models': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:set-session-model-capability': {
    type: 'invoke' as const,
    preloadParamCount: 1,
  },
  'oria-engine:save-model-provider-key': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:disconnect-model-provider': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:start-model-provider-auth': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:get-model-provider-auth-status': {
    type: 'invoke' as const,
    preloadParamCount: 1,
  },
  'oria-engine:complete-model-provider-auth': {
    type: 'invoke' as const,
    preloadParamCount: 1,
  },
  'oria-engine:cancel-model-provider-auth': {
    type: 'invoke' as const,
    preloadParamCount: 1,
  },
  'oria-engine:test-model-provider': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:test-custom-model-provider': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:upsert-custom-model-provider': {
    type: 'invoke' as const,
    preloadParamCount: 1,
  },
  'oria-engine:preflight-delete-custom-model-provider': {
    type: 'invoke' as const,
    preloadParamCount: 1,
  },
  'oria-engine:delete-custom-model-provider': {
    type: 'invoke' as const,
    preloadParamCount: 1,
  },
  'oria-engine:preflight-copy-profile-models': {
    type: 'invoke' as const,
    preloadParamCount: 1,
  },
  'oria-engine:copy-profile-models': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:repair-session-model-identity': {
    type: 'invoke' as const,
    preloadParamCount: 1,
  },
  'oria-engine:list-sessions': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:list-projects': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:list-profiles': { type: 'invoke' as const, preloadParamCount: 0 },
  'oria-engine:get-profile-context': { type: 'invoke' as const, preloadParamCount: 0 },
  'oria-engine:set-active-profile': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:get-profile-catalog': { type: 'invoke' as const, preloadParamCount: 0 },
  'oria-engine:messaging-onboarding': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:list-messaging-platforms': {
    type: 'invoke' as const,
    preloadParamCount: 1,
  },
  'oria-engine:update-messaging-platform': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:restart-messaging-platform': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:test-messaging-platform': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:list-messaging-pairings': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:approve-messaging-pairing': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:revoke-messaging-pairing': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:create-profile': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:describe-profile': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:configure-profile': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:rename-profile': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:delete-profile': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:get-profile-soul': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:set-profile-soul': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:import-profile': { type: 'invoke' as const, preloadParamCount: 0 },
  'oria-engine:export-profile': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:upsert-project-path': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:rename-project': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:remove-project': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:resolve-project': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:reassign-session-workspace': {
    type: 'invoke' as const,
    preloadParamCount: 1,
  },
  'oria-engine:open-project-folder': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:create-project-terminal': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:reconnect-project-terminal': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:create-session': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:branch-session': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:activate-session': { type: 'invoke' as const, preloadParamCount: 2 },
  'oria-engine:activate-workspace': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:resolve-preview-target': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:read-workspace-changes': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:read-workspace-file-diff': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:get-history': { type: 'invoke' as const, preloadParamCount: 2 },
  'oria-engine:get-history-window': { type: 'invoke' as const, preloadParamCount: 2 },
  'oria-engine:prefetch-history-window': { type: 'invoke' as const, preloadParamCount: 2 },
  'oria-engine:get-history-timeline': { type: 'invoke' as const, preloadParamCount: 2 },
  'oria-engine:get-anchored-history': { type: 'invoke' as const, preloadParamCount: 2 },
  'oria-engine:resolve-unknown-prompt': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:get-prompt-receipt': { type: 'invoke' as const, preloadParamCount: 2 },
  'oria-engine:submit-prompt': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:review-json-draft': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:get-scoped-json-recovery': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:continue-scoped-json-recovery': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:discard-scoped-json-recovery': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:get-goal-status': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:set-goal': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:draft-goal': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:pause-goal': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:resume-goal': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:clear-goal': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:get-permission-mode': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:set-permission-mode': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:list-turn-queue': { type: 'invoke' as const, preloadParamCount: 2 },
  'oria-engine:enqueue-turn': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:edit-queued-turn': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:move-queued-turn': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:remove-queued-turn': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:send-queued-turn-now': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:pause-turn-queue': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:resume-turn-queue': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:interrupt': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:steer': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:respond': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:list-approvals': { type: 'invoke' as const, preloadParamCount: 2 },
  'oria-engine:respond-approval': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:respond-desktop-read': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:read-window-below': { type: 'invoke' as const, preloadParamCount: 0 },
  'oria-engine:close-session': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:set-session-archived': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:update-session-metadata': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:export-session': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:search-semantic-archives': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:export-archived-conversations': {
    type: 'invoke' as const,
    preloadParamCount: 1,
  },
  'oria-engine:delete-session': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:create-semantic-archive': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:get-semantic-archive': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:commit-semantic-archive': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:cancel-semantic-archive': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:retain-semantic-archive-source': {
    type: 'invoke' as const,
    preloadParamCount: 1,
  },
  'oria-engine:purge-semantic-archive-source': {
    type: 'invoke' as const,
    preloadParamCount: 1,
  },
  'oria-engine:purge-due-semantic-archives': {
    type: 'invoke' as const,
    preloadParamCount: 1,
  },
  'oria-engine:export-semantic-archive-source': {
    type: 'invoke' as const,
    preloadParamCount: 1,
  },
  'oria-engine:continue-from-semantic-archive': {
    type: 'invoke' as const,
    preloadParamCount: 1,
  },
  'oria-engine:prepare-profile-handoff': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:cancel-profile-handoff': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:commit-profile-handoff': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:list-profile-handoff-workflows': {
    type: 'invoke' as const,
    preloadParamCount: 1,
  },
  'oria-engine:reconcile-profile-handoffs': { type: 'invoke' as const, preloadParamCount: 0 },
  'oria-engine:rename-profile-handoff-workflow': {
    type: 'invoke' as const,
    preloadParamCount: 1,
  },
  'oria-engine:archive-profile-handoff-workflow': {
    type: 'invoke' as const,
    preloadParamCount: 1,
  },
  'oria-engine:record-profile-handoff-tombstone': {
    type: 'invoke' as const,
    preloadParamCount: 1,
  },
  'oria-engine:list-hub-skills': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:get-hub-skill-detail': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:list-hub-cron-jobs': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:get-hub-cron-job': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:get-hub-mcp-catalog': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:get-hub-memory-status': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:get-hub-memory-provider-config': {
    type: 'invoke' as const,
    preloadParamCount: 1,
  },
  'oria-engine:list-webhooks': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:get-webhook-detail': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:get-kanban-board': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:list-kanban-boards': { type: 'invoke' as const, preloadParamCount: 0 },
  'oria-engine:get-kanban-stats': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:get-achievements': { type: 'invoke' as const, preloadParamCount: 0 },
  'oria-engine:get-achievement-scan-status': {
    type: 'invoke' as const,
    preloadParamCount: 0,
  },
  'oria-engine:get-achievement-recent-unlocks': {
    type: 'invoke' as const,
    preloadParamCount: 0,
  },
  'oria-engine:rescan-achievements': { type: 'invoke' as const, preloadParamCount: 0 },
  'oria-engine:list-env-vars': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:set-env-var': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:delete-env-var': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:reveal-env-var': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:start-hub-op': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:get-hub-op-status': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:get-hub-usage-analytics': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:list-slash-commands': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:list-workspace-files': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:toggle-hub-skill': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:delete-local-skill': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:localize-skill-descriptions': {
    type: 'invoke' as const,
    preloadParamCount: 1,
  },
  'oria-engine:list-hub-skill-sources': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:search-hub-skills': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:preview-hub-skill': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:scan-hub-skill': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:install-hub-skill': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:uninstall-hub-skill': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:update-hub-skills': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:get-hub-cron-delivery-targets': {
    type: 'invoke' as const,
    preloadParamCount: 1,
  },
  'oria-engine:create-hub-cron-job': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:update-hub-cron-job': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:pause-hub-cron-job': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:resume-hub-cron-job': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:run-once-paused-hub-cron-job': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:trigger-hub-cron-job': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:redeliver-hub-cron-job': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:delete-hub-cron-job': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:get-hub-automation-blueprints': {
    type: 'invoke' as const,
    preloadParamCount: 1,
  },
  'oria-engine:instantiate-hub-automation-blueprint': {
    type: 'invoke' as const,
    preloadParamCount: 1,
  },
  'oria-engine:add-hub-mcp-server': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:remove-hub-mcp-server': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:test-hub-mcp-server': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:set-hub-mcp-server-enabled': {
    type: 'invoke' as const,
    preloadParamCount: 1,
  },
  'oria-engine:install-hub-mcp-catalog-entry': {
    type: 'invoke' as const,
    preloadParamCount: 1,
  },
  'oria-engine:auth-hub-mcp-server': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:get-hub-mcp-oauth-flow': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:reset-hub-memory': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:start-hub-memory-provider-oauth': {
    type: 'invoke' as const,
    preloadParamCount: 1,
  },
  'oria-engine:get-hub-memory-provider-oauth-status': {
    type: 'invoke' as const,
    preloadParamCount: 1,
  },
  'oria-engine:enable-hub-webhooks': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:create-hub-webhook': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:delete-hub-webhook': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:set-hub-webhook-enabled': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:get-hub-curator-status': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:set-hub-curator-paused': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:run-hub-curator': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:get-hub-action-status': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:restart-gateway': { type: 'invoke' as const, preloadParamCount: 0 },
  'oria-engine:get-terminal-backends': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:select-terminal-backend': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:list-toolsets': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:set-toolset-enabled': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:get-toolset-config': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:select-toolset-provider': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:get-toolset-models': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:select-toolset-model': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:get-workspace-config': { type: 'invoke' as const, preloadParamCount: 2 },
  'oria-engine:save-workspace-config': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:get-chat-config': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:save-chat-config': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:get-safety-config': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:save-safety-config': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:get-memory-config': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:save-memory-config': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:get-advanced-config': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:save-advanced-config': { type: 'invoke' as const, preloadParamCount: 1 },
  'oria-engine:get-starmap-graph': { type: 'invoke' as const, preloadParamCount: 1 },

  // ── WSL Path ──────────────────────────────────────────────────
  'wsl-path:convert': { type: 'invoke' as const, preloadParamCount: 2 },
  'wsl-path:detect-distro': { type: 'invoke' as const, preloadParamCount: 0 },
  'wsl-path:is-wsl-path': { type: 'invoke' as const, preloadParamCount: 1 },

  // ── Find in Page (F1 — native Cmd/Ctrl+F) ───────────────────────────
  // Separate labeled block; NOT part of the hermes-runtime region.
  'find-in-page:start': { type: 'invoke' as const, preloadParamCount: 2 },
  'find-in-page:stop': { type: 'invoke' as const, preloadParamCount: 0 },

  // ── Preview Watch (F4 — right-rail live-reload) ─────────────────────
  // Separate labeled block; NOT part of the hermes-runtime region.
  'preview-watch:file': { type: 'invoke' as const, preloadParamCount: 1 },
  'preview-watch:directory': { type: 'invoke' as const, preloadParamCount: 1 },
  'preview-watch:stop': { type: 'invoke' as const, preloadParamCount: 1 },

  // ── Binary Read (F6 — data-URL file reads) ──────────────────────────
  // Separate labeled block; NOT part of the hermes-runtime region.
  'filesystem:readFileDataUrl': { type: 'invoke' as const, preloadParamCount: 2 },
  'filesystem:readFileDataUrlForAttach': { type: 'invoke' as const, preloadParamCount: 2 },
  'filesystem:dataUrlReadMax:get': { type: 'invoke' as const, preloadParamCount: 0 },
  'filesystem:dataUrlReadMax:set': { type: 'invoke' as const, preloadParamCount: 1 },

  // ── Clipboard (F8 — clipboard trio) ─────────────────────────────────
  // Separate labeled block; NOT part of the hermes-runtime region.
  'clipboard:write': { type: 'invoke' as const, preloadParamCount: 1 },
  'clipboard:read': { type: 'invoke' as const, preloadParamCount: 0 },
  'clipboard:saveImageFromUrl': { type: 'invoke' as const, preloadParamCount: 1 },
  // Oria-native PNG save (independent of the http-only saveImageFromUrl).
  'clipboard:savePngDataUrl': { type: 'invoke' as const, preloadParamCount: 2 },

  // ── Zoom (F10 — zoom trio) ────────────────────────────────────────────
  // Separate labeled block; NOT part of the hermes-runtime region.
  'zoom:get': { type: 'invoke' as const, preloadParamCount: 0 },

  // ── Default Project Dir (F16 — settings default-project-dir trio) ────
  // Separate labeled block; NOT part of the hermes-runtime region.
  'settings:defaultProjectDir:get': { type: 'invoke' as const, preloadParamCount: 0 },
  'settings:defaultProjectDir:set': { type: 'invoke' as const, preloadParamCount: 1 },
  'settings:defaultProjectDir:pick': { type: 'invoke' as const, preloadParamCount: 0 },

  // ── Link Title (F20 — URL page-title resolver) ──────────────────────
  // Separate labeled block; NOT part of the hermes-runtime region.
  'link-title:fetch': { type: 'invoke' as const, preloadParamCount: 1 },

  // ── Window Chrome (P1 — open/focus primary window) ──────────────────
  'chrome:open-window': { type: 'invoke' as const, preloadParamCount: 0 },
  // ── Window Chrome (Line N — authoritative theme snapshot) ───────────
  'chrome:get-theme': { type: 'invoke' as const, preloadParamCount: 0 },
} as const;

export const SEND_CHANNELS = {
  'toggle:quick-window': { type: 'send' as const, preloadParamCount: 0 },

  // ── Preview Chrome (F9 — ⌘W close routing) ──────────────────────────
  // Separate labeled block; NOT part of any region above.
  'bot-task-notifications:set-viewing': { type: 'send' as const, preloadParamCount: 1 },
  'preview:set-shortcut-active': { type: 'send' as const, preloadParamCount: 1 },

  // ── Zoom (F10 — zoom trio) ────────────────────────────────────────────
  // Separate labeled block; NOT part of any region above.
  'zoom:set-percent': { type: 'send' as const, preloadParamCount: 1 },

  // ── Window Chrome (F14 — chrome trio) ────────────────────────────────
  // Separate labeled block; NOT part of any region above.
  'chrome:set-native-theme': { type: 'send' as const, preloadParamCount: 1 },
  'chrome:set-translucency': { type: 'send' as const, preloadParamCount: 1 },
  'chrome:set-keep-awake': { type: 'send' as const, preloadParamCount: 1 },
  'chrome:set-active-work': { type: 'send' as const, preloadParamCount: 1 },
  'chrome:set-titlebar-theme': { type: 'send' as const, preloadParamCount: 1 },
} as const;

export const ON_CHANNELS = {
  'rpe-workflow:component-changed': { type: 'on' as const },
  'memory:vault-dream-changed': { type: 'on' as const },
  'knowledge:changed': { type: 'on' as const },
  'store:settings:changed': { type: 'on' as const },
  'companion:genie-collapse': { type: 'on' as const },
  'companion:home-dive': { type: 'on' as const },
  'companion:trigger-screen-lookup': { type: 'on' as const },
  'companion:layout-state': { type: 'on' as const },
  'companion:mission-state': { type: 'on' as const },
  'companion:cursor-gaze': { type: 'on' as const },
  'companion:cancel-chief-prompt': { type: 'on' as const },
  'companion:target-selected': { type: 'on' as const },
  'companion:chief-prompt': { type: 'on' as const },
  'companion:restore-mode': { type: 'on' as const },
  'companion:turn-status': { type: 'on' as const },
  'companion:approval-action': { type: 'on' as const },
  'sandbox:computer-window-state': { type: 'on' as const },
  'sandbox:computer-window-mode': { type: 'on' as const },
  'bot-task:changed': { type: 'on' as const },
  'bot-task:agent-proposal': { type: 'on' as const },
  // ── CLI agent bot events (main → renderer) ─────────────────────────────
  'cli-agent-bot:event': { type: 'on' as const },
  'rpe-workflow:reviews-changed': { type: 'on' as const },
  // ── Agent events (main → renderer) ────────────────────────────────
  'agent:start': { type: 'on' as const },
  'agent:delta': { type: 'on' as const },
  'agent:finish': { type: 'on' as const },
  'agent:error': { type: 'on' as const },
  'agent:run-event': { type: 'on' as const },
  'agent:thread-todos-changed': { type: 'on' as const },
  'voice-input:preview': { type: 'on' as const },

  // ── Auto-updater events ────────────────────────────────────────────
  'auto-updater:update-available': { type: 'on' as const },
  'auto-updater:update-not-available': { type: 'on' as const },
  'auto-updater:download-progress': { type: 'on' as const },
  'auto-updater:update-downloaded': { type: 'on' as const },
  'auto-updater:error': { type: 'on' as const },

  // ── Automations events ─────────────────────────────────────────────
  'automations:updated': { type: 'on' as const },

  // ── Browser View events ─────────────────────────────────────────────
  'browser-view:url-changed': { type: 'on' as const },
  'browser-view:navigation-state-changed': { type: 'on' as const },
  'browser-view:console-message': { type: 'on' as const },
  'browser-view:page-meta': { type: 'on' as const },
  'browser-view:download-updated': { type: 'on' as const },
  'browser-view:find-requested': { type: 'on' as const },
  'browser-view:element-picked': { type: 'event' as const },
  'browser:agent-activity': { type: 'on' as const },

  // ── Oria harness progress events ─────────────────────────────────────
  'oria:progress-focus': { type: 'on' as const },
  'oria:progress-steps': { type: 'on' as const },
  'oria:progress-question': { type: 'on' as const },

  // ── Command Executor events ─────────────────────────────────────────
  'command-executor:on-output': { type: 'on' as const },
  'command-executor:on-complete': { type: 'on' as const },

  // ── Computer Use events ──────────────────────────────────────────────
  'computer-use:state-changed': { type: 'on' as const },

  // ── Inbox events ────────────────────────────────────────────────────
  'inbox:unread-updated': { type: 'on' as const },

  // ── Notification navigation events ──────────────────────────────────
  'notifications:navigate': { type: 'on' as const },

  // ── MCP connection events ───────────────────────────────────────────
  'mcp:connections-changed': { type: 'on' as const },

  // ── Connector snapshot events ──────────────────────────────────────────
  'connector:snapshot-changed': { type: 'on' as const },
  'app-protocol:snapshot-changed': { type: 'on' as const },

  // ── SSH events ──────────────────────────────────────────────────────
  'ssh:status-changed': { type: 'on' as const },

  // ── Terminal events ─────────────────────────────────────────────────
  'terminal:data': { type: 'on' as const },
  'terminal:exit': { type: 'on' as const },
  'terminal:dev-server-detected': { type: 'on' as const },

  // ── Tool events ─────────────────────────────────────────────────────
  'tool:request-approval': { type: 'on' as const },
  'tool:approval-resolved': { type: 'on' as const },

  // ── Oria Core runtime events ──────────────────────────────────────
  'oria-engine:event': { type: 'on' as const },
  'oria-engine:status': { type: 'on' as const },
  'oria-engine:profiles-changed': { type: 'on' as const },

  // ── Oria Core initialization events ────────────────────────────────────
  // Progress pushes go to all registered windows (like agent:run-event);
  // the initialize/cancel invokes stay main-window only.
  'oria-core-initialization:progress': { type: 'on' as const },

  // ── Find in Page events (F1) ────────────────────────────────────────
  // Separate labeled block; NOT part of the hermes-runtime region.
  'find-in-page:result': { type: 'on' as const },

  // ── Preview Watch events (F4) ───────────────────────────────────────
  // Separate labeled block; NOT part of the hermes-runtime region.
  'preview-watch:changed': { type: 'on' as const },
  'filesystem:workspace-changed': { type: 'on' as const },

  // ── Preview Chrome events (F9) ──────────────────────────────────────
  // Separate labeled block; NOT part of the hermes-runtime region.
  'preview:close-requested': { type: 'on' as const },
  'preview:frame-escape': { type: 'on' as const },

  // ── Zoom events (F10 — zoom trio) ────────────────────────────────────
  // Separate labeled block; NOT part of the hermes-runtime region.
  'zoom:changed': { type: 'on' as const },

  // ── Native Menu Events (menu→renderer) ───────────────────────────────
  'menu:open-folder-requested': { type: 'on' as const },
  'menu:open-updates-requested': { type: 'on' as const },
  'menu:open-settings': { type: 'event' as const },
  'menu:new-chat': { type: 'event' as const },
  'menu:toggle-sidebar': { type: 'event' as const },
  'menu:command-palette': { type: 'event' as const },

  // ── Window Chrome events (P1 — maximize/fullscreen posture) ──────────
  'chrome:window-state-changed': { type: 'on' as const },
  // ── Window Chrome events (Line N — theme snapshot broadcast) ─────────
  'chrome:theme-changed': { type: 'on' as const },
} as const;

/**
 * Look up a channel name from the registry.
 * Use in preload files: `ipcRenderer.invoke(ch('database:get-all-sessions'), ...args)`
 * This ensures the channel name is validated at type-check time.
 */
/* eslint-disable no-redeclare */ // TypeScript function overloads require same-name declarations
export function ch<K extends keyof typeof INVOKE_CHANNELS>(name: K): K;
export function ch<K extends keyof typeof SEND_CHANNELS>(name: K): K;
export function ch(name: string): string;
export function ch(name: string): string {
  return name;
}
/* eslint-enable no-redeclare */

/**
 * All known IPC channel names. Useful for validating that no channel
 * exists in code that isn't registered here.
 */
export function getAllChannelNames(): string[] {
  return [
    PING,
    ...Object.keys(INVOKE_CHANNELS),
    ...Object.keys(SEND_CHANNELS),
    ...Object.keys(ON_CHANNELS),
  ];
}

/**
 * All invoke (request-response) channel names.
 */
export function getInvokeChannelNames(): string[] {
  return [PING, ...Object.keys(INVOKE_CHANNELS)];
}

/**
 * All send (fire-and-forget, renderer→main) channel names.
 */
export function getSendChannelNames(): string[] {
  return Object.keys(SEND_CHANNELS);
}

/**
 * All event (main→renderer) channel names.
 */
export function getOnChannelNames(): string[] {
  return Object.keys(ON_CHANNELS);
}

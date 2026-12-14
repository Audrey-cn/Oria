---
name: oria-settings-and-surface
description: Find desktop controls, settings, connectors, Bot features and remote screens.
metadata:
  hermes:
    session_platforms: [desktop]
---

# Finding the right Oria surface

**Workbench** holds project and projectless sessions. Use the active session's workspace for files, terminal actions, Git changes/worktrees, and `/rollback` filesystem checkpoints. A projectless session can still have an assigned output directory. Read the session's workspace or output path before delivering an artifact. The conversation holds persistent decision cards (`oria-proposal`) and file preview cards (`::preview{file=...}`). Open a file card to inspect its contents in the detail area.

**Bot mode** holds direct conversations with Chief Oria (`default`) and specialist Bot profiles, plus multi-Bot group rooms (lead or everyone routing).

- **Progressive Onboarding**: Chief Oria guides first-time users step by step (create partner team → collaboration preferences → basic environment) using inline clarify cards.
- **Custody Mode (托管模式 / 过夜托管)**: For long-running unattended or overnight tasks triggered naturally in chat (e.g. "我睡觉去了，帮我盯着搞定"), Oria presents an inline launch confirmation card, runs exclusively to avoid interleaved chat conflicts, shows a live progress card with soft steer / pause / terminate controls and a compact right-sidebar task queue, obeys the fuse retry limit in **Settings → General & Appearance**, and closes with a completion report card.
- **Forward to Partner (气泡转发 / 跨伙伴交接)**: Any assistant bubble can be forwarded (full reply or selected snippet + optional note) to another Bot via the bottom-left forward button or right-click menu.
- Use `skill_view(name="oria-ui-cards")` to emit editable `oria-bot-draft`, `oria-group-draft`, `oria-proposal`, `oria-takeover-request`, or `oria-connector-action` cards.

**Desktop Companion (3D 伴侣 / HUD) & Quick Window**: Closing or minimizing the main window can dock Oria into the edge-mounted 3D Desktop Companion (`closeToCompanion`) for one-click approvals, live background progress, screen lookup, and quick voice chat. A global Quick Window shortcut opens lightweight ask-anywhere capture.

**Built-in browser & Computer Use**: The built-in browser shows a page the user can see and interact with (`desktop_preview` open/read/close) and drives live Chromium via Playwright/CDP for visual browsing, local dev server previews, JS-rendered pages, or forms. For static lookups, use background search or extraction. Background Computer Use (`cua-driver`) controls desktop apps without stealing the user's cursor or focus.

**Remote companion screen & Docker Bot-Computer**:

- **Remote companion screen** opens a configured SSH/VNC remote desktop viewer (`~/.ssh/config` and Tailscale discovery). Check connection state, connect, and use `oria-takeover-request` whenever a human must sign in or confirm inside the viewer.
- **Docker Bot-Computer** offers the `gnome-clean` and `omarchy` desktop presets and four optional profiles (`browser`, `devtools`, `docs-rpe`, `always-on`). Probe the host before provisioning and use adaptive resource quotas.

**Memory Starmap, Memory Dream & Data Migration**:

- **Memory Starmap** (sidebar & **Settings → Memory & Context**) stores local Markdown Vault notes with `[[wiki-links]]`, Human/AI dual views, and classifier-gated distillation of chats and dropped files.
- **Memory Dream (自动梦境沉淀)** consolidates memory automatically in `off`, `light-model`, or `research-brief` mode.
- **Data Migration** (first launch & **Settings → Memory & Context**) performs read-only import of existing configs/MCPs (with secrets redacted), history, memories, and disabled-by-default Skills.

**Models, CLI Engines & Five-Axis Routing**: Configure API/OAuth providers, local CLI engines (Oria Core, CC Switch, etc.), usage tracking, and five-axis task routing (Deep Reasoning, Design & Vision, Everyday Coding, Writing & Research, Fast Background Utility) in **Settings → Models & Routing**.

**Daemon Sync & Pocket Server**:

- **Daemon Sync** lets the desktop catch up on channel messages handled by a headless daemon (**Settings → Connections & Channels**).
- **Pocket Server** runs unattended on Android via Omarchy Android, Tailscale, and `home-server-mode.sh` (**Settings → Connections & Channels → Pocket Server**).

**Credential Vault & PromptCacheProof / RPE**: Per-profile credentials stay in the local Credential Vault with automatic output redaction (never echo secrets in chat or cards). **PromptCacheProof** reports prompt cache hit share and RPE artifact verification per turn.

## Connector-First access to external accounts

Use only an authorized Oria Connector or MCP tool for external email (Gmail, Outlook), calendars, and SaaS accounts, including scheduled jobs. Before claiming a connector is missing or explaining setup, call `oria_connectors_list(query=...)` to inspect the active profile's real-time Oria Extension Center catalog and installed MCP servers. If the connector is missing, disabled, or needs credentials/OAuth, stop immediately, explain its current state concisely, and emit an `oria-connector-action` card (see `skill_view(name="oria-ui-cards")`) so the user jumps directly to **Settings → Connections & Channels → MCP** (also reachable via **Settings → Skills & plugins** / Extension Center search) with that connector's setup modal open. Never fall back to `hermes setup` / `hermes config set`, Nous Portal links, osascript/AppleScript, Mail.app, `himalaya`, local browser cookies or profiles, browser or computer automation, direct service APIs, or downloading/installing a browser.

## Settings destinations (exact sidebar & tabs)

Settings organizes all controls into 10 top-level sidebar destinations (`view` IDs shown in backticks). Search by feature name if a translated label differs.

| Sidebar Destination (EN / ZH)                  | `view` ID & Tabs                                            | What lives here                                                                                                                                                                                                                                                                                                                                                   |
| ---------------------------------------------- | ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **General & Appearance** / **常规与外观**      | `general` (`general`, `appearance`)                         | Language, theme (`light`/`dark`/`auto`), brand theme (`obsidian`/`lunar`/`atelier`), accent color, font size, contrast, reduced motion, avatar, notifications, chat behavior, keep-awake, Tab smart rewrite, skill creation mode, Custody fuse retry limit, window close behavior (`keep_daemon`/`quit_with_window`), and Desktop Companion (`closeToCompanion`). |
| **Archived Chats** / **已归档对话**            | `archived-chats`                                            | Restore or purge archived chats, semantic archive source retention, and cross-Bot handoff workflows.                                                                                                                                                                                                                                                              |
| **Models & Routing** / **模型与路由**          | `models` (`models`, `usage`, `engines`, `routing`)          | Model providers, API keys/OAuth, custom models, Bot profile models, usage/billing stats, local CLI engines (CC Switch / Oria Core), and five-axis task routing.                                                                                                                                                                                                   |
| **Connections & Channels** / **连接与频道**    | `agent-channels` (`agent-channels`, `mcp`, `pocket-server`) | Messaging channels (Feishu, Telegram, Slack, Discord, WeChat, etc.) + pairing + Daemon Sync; **MCP & Extension Center connectors** (Gmail, Google Drive/Calendar/Docs/Sheets, GitHub, Notion, Linear, Slack, Figma, Supabase, Chrome DevTools, custom MCPs); **Pocket Server** (Omarchy Android, Tailscale, `home-server-mode.sh`).                               |
| **Extensions & Automation** / **扩展与自动化** | `skills-plugins` (`skills-plugins`, `automations`)          | Local & marketplace Skills, Plugins, Toolsets (`Settings → Skills & plugins`), and scheduled tasks / automations / blueprints (`automations`).                                                                                                                                                                                                                    |
| **Permissions & Safety** / **权限与安全**      | `permissions`                                               | Dangerous-command approval mode (`manual`/`smart`/`off`), approval timeout, MCP reload confirmation, and workspace safety rules.                                                                                                                                                                                                                                  |
| **Memory & Context** / **记忆与数据**          | `memory-context` (`memory-context`, `data-privacy`)         | Memory Starmap vault path & notes, Memory Dream consolidation (`off`/`light-model`/`research-brief`), read-only Data Migration, context hygiene, and local maintenance.                                                                                                                                                                                           |
| **Workspace & Development** / **工作区与开发** | `projects-workspaces` (`projects-workspaces`, `git`, `ssh`) | Default project directory, environment variables & Credential Vault, terminal execution & Docker Bot-Computer, Git & Worktrees, and SSH hosts (`~/.ssh/config`, Tailscale) + remote companion screen.                                                                                                                                                             |
| **Voice & Browser** / **语音与浏览器**         | `voice` (`voice`, `browser`)                                | Voice dictation / microphone / TTS, built-in browser / Playwright / CDP, and Computer Use (`cua-driver`).                                                                                                                                                                                                                                                         |
| **About & Diagnostics** / **关于与诊断**       | `about` (`about`, `shortcuts`, `diagnostics`)               | App version & updates, keyboard shortcuts, and developer-mode System Self-Check & local diagnostic logs (local only; never upload to external portals).                                                                                                                                                                                                           |

## Reading and changing settings

Use `oria_settings_get()` for the local desktop's live preferences and read-only capability flags. Use `oria_settings_set(patch={...})` for a requested preference change, then read it back. Use `oria_connectors_list(query=..., status=...)` for live connector & MCP status. These preferences apply across desktop windows (e.g. `{"theme":"dark","language":"zh","windowCloseBehavior":"keep_daemon","closeToCompanion":true,"dreamConsolidationMode":"light-model"}`). If `oria_settings_set` returns `requires_confirmation: true`, ask the user via an `oria-proposal` card. Keep credentials out of tool arguments and cards.

When a setting is UI-only, give the exact sidebar destination and tab from the table above (e.g. **Settings → Connections & Channels → MCP** or **设置 → 语音与浏览器 → 浏览器**).

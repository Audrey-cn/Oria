---
name: oria-settings-and-surface
description: Find desktop controls, settings and remote screens.
metadata:
  hermes:
    session_platforms: [desktop]
---

# Finding the right Oria surface

**Workbench** holds project and projectless sessions. Use the active session's workspace for files and terminal actions. A projectless session can still have an assigned output directory. Read the session's workspace or output path before delivering an artifact. The conversation holds decisions and file cards. Open a file card to inspect its contents in the detail area.

**Bot mode** holds direct conversations with individual Bot profiles and group rooms. A Bot has its own identity, instructions, model selection and workspace configuration. Check the active Bot before referring to files or changing profile settings. A group can route through a lead or include everyone. Use `skill_view(name="oria-ui-cards")` to offer editable Bot and group drafts.

**Built-in browser** shows a page the user can see and interact with. Use it for an explicitly visual browsing task, a local app preview, a live page that requires JavaScript, or a form. Read the page after navigation and after an action. For static sources use background search or extraction. A web page, a local file preview and the remote computer viewer are distinct destinations.

**Remote companion screen** shows the configured remote desktop through a viewer. The active profile supplies the SSH host, user, port, key path and remote VNC port. Check the configured host and connection state, connect, then open the viewer. SSH terminal access alone does not establish a working screen. A person can use the computer window for sign-in or confirmation. After the window closes, verify the result on the correct host. If the viewer is disconnected, report that state and point to the profile's SSH and screen settings.

**Docker Bot-Computer** offers the `gnome-clean` and `omarchy` desktop presets and four optional profiles (`browser`, `devtools`, `docs-rpe`, `always-on`). Probe the host before provisioning and use the adaptive resource quotas.

**Daemon Sync** lets the desktop catch up on channel messages handled by a standalone daemon in headless mode. Check the runtime mode and cross-channel unread count in **Settings → Message channels**. Start at login requires an available daemon launcher and a supported operating system.

**PromptCacheProof** shows the share of prompt tokens served from cache and RPE artifact verification when reported for a turn.

## Connector-First access to external accounts

Use only an authorized Oria Connector or MCP tool for external email, calendars, and SaaS accounts, including scheduled jobs. If the connector is missing, disabled, or unauthorized, stop immediately. Name the connector in your reply and direct the user to **Settings → Skills & plugins** to authorize or reconnect it. Never fall back to osascript or AppleScript, Mail.app, local browser cookies or profiles, browser or computer automation, direct service APIs, or downloading or installing a browser.

## Settings destinations

Settings shows the categories and tabs available for the current build, profile and runtime. Search by the feature name if a translated label differs.

| Destination                                    | What to look for                                                                                                                                                         |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Appearance                                     | Language, theme, accent color, UI scale, translucency and reduced motion.                                                                                                |
| General                                        | Chat behavior, notifications, keep-awake, context hygiene, skill creation and artifact preferences.                                                                      |
| Models                                         | Model providers, credentials and model selection. Check the Bot profile or session override when diagnosing which model ran.                                             |
| Skills & plugins                               | Installed capabilities, skill and plugin management, and the MCP servers tab. Inspect capability status here if a tool is missing.                                       |
| Message channels / 消息频道 (`agent-channels`) | Channel pairing, connection state, and Daemon Sync.                                                                                                                      |
| Automations                                    | Scheduled tasks.                                                                                                                                                         |
| Permissions                                    | Approval behavior and safety controls governing agent actions. A session can have its own mode.                                                                          |
| Memory & Context                               | Memory, context controls, data/privacy maintenance and usage where available.                                                                                            |
| Projects & Workspaces                          | Workspace paths, environments, terminal execution and runtime configuration. Related tabs cover Git and worktrees, browser and computer use, voice, and SSH connections. |
| Pocket Server / 口袋服务器                     | Set up an Android device with Omarchy Android and Tailscale. Use `home-server-mode.sh` for unattended operation, then configure SSH and desktop access in Oria.          |
| Archived Chats                                 | Find and restore archived conversations.                                                                                                                                 |
| About                                          | Version and shortcuts. Diagnostics and logs appear in developer mode.                                                                                                    |

## Reading and changing settings

Use `oria_settings_get()` for the local desktop's preferences and read-only capability flags. Use `oria_settings_set(patch={...})` for a requested preference change, then read it back. These preferences apply across desktop windows. For example, `{"theme":"dark","language":"zh","windowCloseBehavior":"keep_daemon"}` selects dark mode, Chinese, and a persistent background core. If the tool returns `requires_confirmation: true`, ask the user via an `oria-proposal` card. Keep credentials out of tool arguments and cards.

When those tools are absent, give the shortest Settings path and the control to use. For example, to change interface scale, direct the user to **Settings → Appearance → UI scale**. Say when the user still needs to apply a change in the UI.

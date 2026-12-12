<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/oria-header-dark.png" />
  <img src="docs/assets/oria-header-light.png" width="100%" alt="Oria · 光屿 — Paper Boat and eight other desktop companions" />
</picture>

**English** · [简体中文](README.zh-CN.md)

**Oria is a local-first desktop for working with AI agents.**

Ask a Bot to check a problem in the background. Review the proposed change in Workbench. Open the delivered file and see what was verified.

[Download](#download) · [Bots](#bots) · [Workbench](#workbench) · [Remote computers](#remote-computers) · [File verification](#file-verification) · [Run from source](#run-from-source)

</div>

## Download

**[Oria Beta 1.0](https://github.com/Audrey-cn/Oria/releases/tag/v1.0.0-beta.4) · First public beta · Build 1.0.0-beta.4**

Choose one file for your computer. If you already use Oria, back up your projects and settings and quit the app before installing. This build can replace an earlier installation and reuse its data.

| Platform              | Download                                                                                                   |
| --------------------- | ---------------------------------------------------------------------------------------------------------- |
| macOS · Apple silicon | [DMG](https://github.com/Audrey-cn/Oria/releases/download/v1.0.0-beta.4/Oria-1.0.0-beta.4-arm64.dmg) or [ZIP](https://github.com/Audrey-cn/Oria/releases/download/v1.0.0-beta.4/Oria-1.0.0-beta.4-arm64.zip) |
| Windows · x64         | [Installer](https://github.com/Audrey-cn/Oria/releases/download/v1.0.0-beta.4/Oria-Setup-1.0.0-beta.4.exe) |
| Linux · x64           | [AppImage](https://github.com/Audrey-cn/Oria/releases/download/v1.0.0-beta.4/Oria-1.0.0-beta.4.AppImage)   |

On Linux, use a non-root account where `unshare -Ur true` succeeds. If the check fails, do not launch this AppImage. Its upstream launcher can turn off the Chromium sandbox on that system.

Check the [SHA-256 checksums](https://github.com/Audrey-cn/Oria/releases/download/v1.0.0-beta.4/SHA256SUMS.txt) before installing. The Mac build is ad hoc signed and has not been notarized. The Windows installer is unsigned. Keep your system protections enabled. Intel Mac installers are unavailable for this release.

**Getting updates** · Open Settings → About to check manually. Oria also notifies you after startup when a newer version is available. Supported Windows and Linux installations show download progress. Save your work and confirm before restarting. On macOS and other unsupported installations, use the [official downloads](https://github.com/Audrey-cn/Oria/releases). [Changelog](CHANGELOG.md)

## Bots

**The premiere is at 7 pm in London. Why does the calendar say 8?** Ask a Bot to compare the times on the poster, launch page and calendar invite. In this example, Paper Boat compares the three times and spots the invitation that would bring everyone in an hour late.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/oria-bots-dark-en.png" />
  <img src="docs/assets/oria-bots-light-en.png" width="100%" alt="Paper Boat compares three times and identifies an invitation that says 19:00 UTC instead of 18:00 UTC." />
</picture>

_These screenshots use a scripted conversation. For a reproducible check, try the [ParcelKit exercise](docs/demo/parcelkit/README.md) with its deliberately failing test._

- **Delegate work.** Give each Bot a workspace, an engine and an approval policy. In a group, one Bot can prepare a change and another can review it after you accept the first stage.
- **Switch conversations.** Each conversation keeps its draft. Late tool results stay with the turn that started them. Hide routine execution details and keep the reply and attachments visible.
- **Pick up a delivery.** Follow background tasks from the inbox. Approving a step, receiving a file and acknowledging delivery are separate actions. After a restart, eligible overnight tasks start a new attempt from a checkpoint. Ordinary interrupted tasks wait for you to resume them.

### Desktop Companion

Use **⌥ Space** on macOS or **Alt+Space** on Windows and Linux when the shortcut is available. Select a conversation, drop in a file, dictate a note or preview a window capture before sending. The compact panel puts approval requests ahead of deliveries and can take you back to the relevant task.

Paper Boat is the default Chief. Choose a paper plane, book, cloud, crescent moon, star, cup, bell or envelope, or upload a photo. The nine illustrations share the same appearance across the sidebar, chat and companion window. They look toward the pointer and have distinct working motions.

## Workbench

**Find the line that moved the event.** Open the calendar project and ask for a proposed change before editing. The export uses UTC, so a July premiere at 19:00 in London belongs at `18:00Z`. Review the one-line change before regenerating the invite.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/oria-workbench-dark-en.png" />
  <img src="docs/assets/oria-workbench-light-en.png" width="100%" alt="Workbench shows the proposed calendar export change and the corresponding London and New York times. No files have been edited." />
</picture>

- **Start with the project.** Choose a folder or create a Git worktree. The welcome screen surfaces unfinished work and suggests next steps from recent conversations, commits and changes. Select a suggestion to put it in the composer for review.
- **Steer a run.** Comment on a plan, add instructions while work is running, expand a tool step or jump from terminal output to a file. Review changes and open the files delivered in that turn.
- **Choose what the agent can do.** Engineering strict mode for a standalone Oria Core Bot requires a read in the same turn before a built-in file tool edits an existing file. New files can be created directly. Long command results get a preview with the full log stored separately. Independent CLI agents and arbitrary shell commands fall outside this rule.

## Remote computers

Choose where the Bot works. Check the command target separately from the screen connection. Seeing a desktop does not grant permission to control it.

| Target                                                                 | How to use it                                                                                                                                                                                           |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| This computer                                                          | Work in a local folder or an isolated Git worktree.                                                                                                                                                     |
| [Docker desktop](docker/bot-desktop/README.md)                         | Prepare a dedicated Linux desktop and connect to its screen when needed.                                                                                                                                |
| [SSH workspace](electron/modules/ssh/README.md)                        | Inspect the target host, operating system and working directory. For the Bash command backend, use Linux, macOS or an explicitly named WSL distribution. Native PowerShell is unsupported on this path. |
| [Android pocket computer](docs/guides/android-omarchy-bot-computer.md) | Set up Omarchy, SSH and a loopback VNC server on a compatible Android device first.                                                                                                                     |

The device panel distinguishes reachability, screen connection and control. If the remote command target cannot be verified, execution stops. Check the device and directory before retrying.

## File verification

For supported file and spreadsheet operations, **RPE Harness 2.3.2** records the proposed operation, the revision you approved and the file that was delivered. The desktop build includes the local RPE Host in its Python runtime.

1. **Review** the input, proposed operation and output destination in Workbench.
2. **Confirm** the reviewed revision. This step leaves the output untouched.
3. **Run** the confirmed operation separately. Background Bots cannot approve or execute the proposal for you.
4. **Inspect** the file and receipt. Task completion and verification have independent states. A matching SHA-256 digest identifies the file at delivery. You still need to check the business rules and any later edits.


[How proposal review works](electron/modules/rpe-workflow/README.md) · [Background tasks](electron/modules/bot-task-runner/README.md) · [Delivery ledger](electron/modules/bot-task-ledger/README.md)

## Models, memory and privacy

- Connect a provider during setup or explore first. Select a model later in Settings. When creating a standalone Bot, choose Oria Core, `OpenAI CLI` (`Codex CLI`) or `Claude Code`. The separate **Engines & Routing** panel also checks for `Antigravity CLI` and `Grok Build`. Local CLIs require their own installation and sign-in.
- **Memory Starmap** keeps the sources behind saved knowledge and lets you review proposed workflow or routing changes. **Nightly inspirations** are off by default. Enabling them lets the selected model process relevant memory excerpts. Generate ideas on demand or on a schedule, then check an idea against the two memory excerpts behind it. Use the default model or another available chat model from the same provider.
- Oria keeps session state on disk. Providers, remote machines, CLI tools, plugins, MCP servers and speech services may receive task content. Review the destination, tool permissions and attachment preview before sharing sensitive material. [Security model](SECURITY.md#security-model)

## Run from source

These commands start the checked-out branch. A fresh clone includes only changes already pushed to that branch.

Use Git, Node.js 22.x (22.22.2+), npm 11.11.0 and uv 0.13.6+. On macOS, install Xcode Command Line Tools. These commands target Apple silicon. For Intel Mac, Windows or Linux, use the [platform-specific preparation command](docs/QUICKSTART.md#install-and-start).

```sh
git clone https://github.com/Audrey-cn/Oria.git
cd Oria
node tools/install-locked.mjs
npm run oria-core:python:prepare:arm64
npm run oria-core:python:verify
npm run dev
```

[First launch](docs/QUICKSTART.md#first-launch) · [Architecture](docs/ARCHITECTURE.md) · [Contributing and tests](CONTRIBUTING.md) · [macOS packaging](docs/packaging/macos.md) · [Report a vulnerability](SECURITY.md#reporting-a-vulnerability)

## License and attribution

Oria is licensed under [AGPL-3.0-only](LICENSE).

Oria Core bundles a customized version of upstream **Hermes Agent** by Nous Research under the [MIT license](runtime/oria-engine/LICENSE). See the [upstream notice](runtime/licenses/THIRD_PARTY_HERMES_MIT.txt), [pinned source](runtime/engine-manifest.json), [local modifications](runtime/engine-localizations.json) and [third-party notices](THIRD_PARTY_NOTICES.md) for attribution, including RPE Harness and its dependencies.

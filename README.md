<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/oria-header-dark.png" />
  <img src="docs/assets/oria-header-light.png" width="100%" alt="Oria · 光屿 — Paper Boat and eight other desktop companions" />
</picture>

**English** · [简体中文](README.zh-CN.md)

**Oria brings AI assistants and a coding workbench together on your desktop.**

[Download Beta 1.0](#download) · [See the app](#bots) · [Watch two Bots hand off a task](#how-two-bots-work-together) · [Run from source](#run-from-source)

</div>

**The poster says 7 pm. Why does the calendar tell everyone to arrive at 8?**

<picture>
  <source media="(prefers-reduced-motion: reduce) and (max-width: 600px)" srcset="docs/assets/oria-premiere-en-mobile-still.svg" />
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/oria-premiere-en-still.svg" />
  <source media="(max-width: 600px)" srcset="docs/assets/oria-premiere-en-mobile.svg" />
  <img src="docs/assets/oria-premiere-en.svg" width="100%" alt="Paper Boat spots an invitation that is an hour late. Changing the export from 19:00 to 18:00 UTC would show 7 pm in London and 2 pm in New York." />
</picture>

_Illustrated walkthrough · Paper Boat checks three times. [Workbench](#workbench) shows a one-line fix and the time in each city before you decide whether to edit the file._

## Start with what you already do

- **Delegate in chat.** If you use an assistant like [Grok Bot](https://x.ai/news/introducing-grok-bot), try asking a [Bot](#bots) for a background brief. Handle approvals in the inbox. For scheduled reports, check separately whether the report was generated and whether it was sent.
- **Show a friend your website.** Open a local preview in [Workbench](#workbench). Copy a screenshot or save a PNG to share before you publish.
- **Run coding agents in parallel.** Coming from [Orca](https://orca.dev/docs)? Give each change a Git worktree and choose **Staged only** to review what you plan to commit. For a [two-Bot review](#how-two-bots-work-together), you decide when to hand over the work.
- **Check a spreadsheet delivery.** For supported operations, inspect inputs and destinations before approving and running the job. Use the [receipt](#file-verification) to check your file against the delivered version.

## Download

**[Oria Beta 1.0](https://github.com/Audrey-cn/Oria/releases/tag/v1.0.0-beta.4) · First public beta · Build 1.0.0-beta.4**

Choose one file for your computer. If you already use Oria, back up your projects and settings and quit the app before installing. This build can replace an earlier installation and reuse its data.

| Platform              | Download                                                                                                                                                                                                     |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| macOS · Apple silicon | [DMG](https://github.com/Audrey-cn/Oria/releases/download/v1.0.0-beta.4/Oria-1.0.0-beta.4-arm64.dmg) or [ZIP](https://github.com/Audrey-cn/Oria/releases/download/v1.0.0-beta.4/Oria-1.0.0-beta.4-arm64.zip) |
| Windows · x64         | [Installer](https://github.com/Audrey-cn/Oria/releases/download/v1.0.0-beta.4/Oria-Setup-1.0.0-beta.4.exe)                                                                                                   |
| Linux · x64           | [AppImage](https://github.com/Audrey-cn/Oria/releases/download/v1.0.0-beta.4/Oria-1.0.0-beta.4.AppImage)                                                                                                     |

On Linux, use a non-root account where `unshare -Ur true` succeeds. If the check fails, do not launch this AppImage. Its upstream launcher can turn off the Chromium sandbox on that system.

Check the [SHA-256 checksums](https://github.com/Audrey-cn/Oria/releases/download/v1.0.0-beta.4/SHA256SUMS.txt) before installing. The Mac build is ad hoc signed and has not been notarized. The Windows installer is unsigned. Keep your system protections enabled. Intel Mac installers are unavailable for this release.

**Getting updates** · Open Settings → About & Diagnostics to check manually. Oria also notifies you after startup when a newer version is available. Supported Windows and Linux installations show download progress. Save your work and confirm before restarting. On macOS and other unsupported installations, use the [official downloads](https://github.com/Audrey-cn/Oria/releases). [Changelog](CHANGELOG.md)

**Try it without a key.** On first launch, select **See a local example**. A note about 36 signups becomes two to-dos. Or paste a note of your own, one task per line, and choose **Turn into a list**. This exercise runs locally, saves no notes and sends no messages.

## Bots

Paste the times from the poster, event page and calendar invite into a chat with Paper Boat. Try a short request.

> Convert all three to London time. Which one is off, and why? Leave the files alone for now.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/oria-bots-dark-en.png" />
  <img src="docs/assets/oria-bots-light-en.png" width="100%" alt="Paper Boat compares three times and identifies an invitation that says 19:00 UTC instead of 18:00 UTC." />
</picture>

_Both screenshots use the same scripted example. London is one hour ahead of UTC in July, so the invite’s 19:00 UTC becomes 20:00 in London._

- **Delegate work.** Give each Bot a workspace, an engine and an approval policy.
- **Switch conversations.** Each conversation keeps its draft. Late tool results stay with the turn that started them. Hide routine execution details and keep the reply and attachments visible.
- **Pick up a delivery.** Open a brief or file in the inbox. Marking it as received updates your inbox. You decide separately whether to approve a step or accept a stage.
- **Resume interrupted work.** After a restart, eligible overnight tasks start a new attempt from a checkpoint. Ordinary interrupted tasks wait for you to resume them.

### Desktop Companion

Use **⌥ Space** on macOS or **Alt+Space** on Windows and Linux when the shortcut is available. Select a conversation, drop in a file, dictate a note or preview a window capture before sending. The compact panel puts approval requests ahead of deliveries and can take you back to the relevant task.

Paper Boat is the default Chief. Choose a paper plane, book, cloud, crescent moon, star, cup, bell or envelope, or upload a photo. The nine illustrations share the same appearance across the sidebar, chat and companion window. They look toward the pointer and have distinct working motions.

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/oria-companions-still.svg" />
  <img src="docs/assets/oria-companions.svg" width="100%" alt="Miniature Desktop Companion components. Paper Boat rocks, Paper Plane glides and Little Book turns its pages alongside six more companions." />
</picture>

## Workbench

**Check the new times before you regenerate the invite.** Open the calendar project and ask which line needs to change. In `calendar.ts`, moving the export from `19:00Z` to `18:00Z` would put the same premiere at 19:00 in London and 14:00 in New York.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/oria-workbench-dark-en.png" />
  <img src="docs/assets/oria-workbench-light-en.png" width="100%" alt="Workbench shows the proposed calendar export change and the corresponding London and New York times. No files have been edited." />
</picture>

- **Start with the project.** Choose a folder or create a Git worktree. The welcome screen surfaces unfinished work and suggests next steps from recent conversations, commits and changes. Select a suggestion to put it in the composer for review.
- **Steer a run.** Comment on a plan, add instructions while work is running, expand a tool step or jump from terminal output to a file. Review changes and open the files delivered in that turn.
- **Choose what the agent can do.** Engineering strict mode for a standalone Oria Core Bot requires a read in the same turn before a built-in file tool edits an existing file. New files can be created directly. Long command results get a preview with the full log stored separately. Independent CLI agents and arbitrary shell commands fall outside this rule.

## How two Bots work together

**Shipping is free from $50. Why does a $50 order still cost $5 to ship?** Ask one Bot to fix the rule. Once you accept its work, start the next stage with a second Bot. The reviewer gets the previous notes and any reported file paths, and needs access to the files.

<picture>
  <source media="(max-width: 600px)" srcset="docs/assets/oria-handoff-mobile.webp" />
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/oria-handoff-still.webp" />
  <img src="docs/assets/oria-handoff.gif" width="100%" alt="One Bot fixes the shipping threshold. After acceptance, a reviewer reruns the tests and checks that shipping costs $5 at $49.99 and is free at $50 and $50.01." />
</picture>

_Illustrated handoff with preset data. All eight tests pass on the corrected copy. [Open the original exercise and recording](docs/demo/parcelkit/README.md) to reproduce the one failure before the fix._

## Remote computers

**Need another machine?** View results on your desktop while commands run on a selected target. Check the device and directory before granting control.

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

<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/oria-header-dark.png" />
  <img src="docs/assets/oria-header-light.png" width="100%" alt="Oria · 光屿 — Paper Boat and eight other desktop companions" />
</picture>

**English** · [简体中文](README.zh-CN.md)

**Oria is a desktop workbench for building software with multiple AI agents.**

Work in parallel Git worktrees, review staged changes, run tests and verify the files you receive.

[Download Beta 1.0](#download) · [Workbench](#workbench) · [Oria Core](#oria-core) · [File verification](#file-verification) · [Replay the fix](docs/demo/ci-retries/README.md) · [Run from source](#run-from-source)

</div>

## Attempt 11 failed. Why is the report still green?

An old success notification for attempt 3 arrived after attempt 11 failed on `build-0069`. Oria Core read the reporting code and changed it to keep the highest attempt number per job. We replayed the same 10,000 synthetic CI events against both versions and checked each of the 2,000 jobs.

<picture>
  <source media="(max-width: 600px)" srcset="docs/assets/oria-ci-en-mobile.svg" />
  <img src="docs/assets/oria-ci-en.svg" width="100%" alt="Mixed-order replay. Missed failures fell from 41 to zero and false alarms from 185 to zero. All 87 rows exported by RPE matched an independent check." />
</picture>

**The fix recovered 41 missed failures and removed 185 false alarms.** RPE exported all 87 failing jobs from the corrected report. A separate check compared every row and confirmed that a one-byte change to a copy broke the SHA-256 match.

[Patch and four replays](docs/demo/ci-retries/README.md) · [Result data](docs/demo/ci-retries/result.json) · [RPE verification code](docs/demo/ci-retries/verify_delivery.py)

_Oria Core used MiMo to patch the example. A separate harness simulated confirmation and ran the bundled RPE Host. The numbers compare the two versions of this program._

## Workbench

**Open a repository.** Oria suggests next steps based on recent conversations, commits and file changes. A suggestion fills the composer. Add scope, acceptance commands and files to leave untouched before you send it.

- **Work in parallel.** Give a fix and a refactor separate [Git worktrees](electron/modules/worktree/README.md). Cleanup checks the repository and path and refuses to remove a dirty tree or one in use by a terminal. Normal task removal keeps the branch.
- **Steer a run.** Comment on individual plan steps, add instructions during execution and jump from terminal output to a file. Preview a local site and copy a screenshot or save a PNG for design review.
- **Review before committing.** Choose **Staged only** to inspect what you plan to ship. A changed staging area invalidates the old preview. Large diffs may be truncated. [Review scope tests](tests/unit/code-review-staged-preview.test.ts)

### Where your existing tools fit

| If you already use…                                                                                                        | Try this in Oria                                                                                                                                                                    |
| -------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`Codex`](https://openai.com/index/introducing-the-codex-app/) or [`Orca`](https://orca.dev/docs) for parallel development | Choose `OpenAI CLI` (`Codex CLI`) for a standalone Bot. Workbench binds managed worktrees to tasks and checks for live sessions before cleanup.                                     |
| [`Claude Code`](https://code.claude.com/docs/en/overview) to edit files and run commands                                   | Assign your local `Claude Code` to a Bot with a working directory. Follow approvals and deliveries in the inbox, or [split implementation and review](#how-two-bots-work-together). |
| [`Hermes Agent`](https://hermes-agent.nousresearch.com/ai-agent-platform) for skills and persistent memory                 | Choose Oria Core for engineering strict mode, a durable queue and RPE proposal review. The next section covers changes to our pinned upstream version.                              |
| A chat assistant like [`Grok Bot`](https://x.ai/news/introducing-grok-bot)                                                 | Delegate a report to a [Bot](#bots). Check execution and delivery separately to see whether to investigate the job or the delivery channel.                                         |

Install and sign in to local CLIs separately. Each engine has its own tools and permission rules.

## Oria Core

We maintain Oria Core 0.22.7 on a [pinned upstream release](#license-and-attribution) with changes for desktop development. Workbench and Desktop Companion share a local runtime. The engine manages sessions, tool calls and approvals. The desktop main process verifies window and workspace identity. A separate RPE Host handles supported file operations. [Architecture](docs/ARCHITECTURE.md) · [Upstream revision](runtime/engine-manifest.json) · [File-level changes](runtime/engine-localizations.json)

**Guard edits.** With [engineering strict mode](runtime/oria-engine/tests/gateway/test_engineering_strict_mode.py) enabled for a standalone Oria Core Bot, built-in file tools must read an existing file in the same task and turn before editing it. A multi-file patch checks every target first. This rule exempts new files and does not govern arbitrary shell commands or independent CLIs.

**Keep debugging evidence.** In strict mode, oversized command output gets a preview in model context. A successful archive write adds a path to the complete log in the current profile. You can revisit a failing stack trace without filling the conversation with build output.

**Recover interrupted work.** Stopping a turn pauses the [durable queue](docs/decisions/0012-oria-core-native-turn-queue.md) and preserves follow-ups. [Tool receipts](runtime/oria-engine/tests/gateway/test_tool_effect_receipts.py) help identify a repeated step or late result. Eligible [scheduled deliveries](runtime/oria-engine/tests/cron/test_oria_redelivery.py) require a definite pre-send failure and a verifiable message and destination before redelivery.

**Protect workspaces and credentials.** The desktop checks window ownership, session and approval revision. The [secret vault](tests/unit/secret-vault-service.test.ts) refuses storage without suitable system encryption. Renderer reads return metadata, and log redaction checks for secrets split across chunks. Review scopes and network destinations for external tools. [Security model](SECURITY.md#security-model)

[Targeted regression run](docs/demo/ci-retries/README.md#targeted-regression-run) · 144 tests passed across five Core files and 222 across twelve desktop files.

## File verification

**Tests check the calculation. Receipts identify the file you received.** For supported CSV, JSON and spreadsheet operations, the model drafts a proposal. Oria reads it back from the local RPE Harness 2.3.2 Host. Your approval is tied to that digest and revision.

1. **Review** the input, proposed operation and output destination in Workbench.
2. **Confirm** the reviewed revision. This step leaves the output untouched.
3. **Run** the confirmed operation separately. Background Bots cannot approve or execute the proposal for you.
4. **Inspect** the file and receipt. Task completion and verification have independent states. A matching SHA-256 digest identifies the file at delivery. You still need to check the business rules and any later edits.

[Verified choices](electron/modules/rpe-workflow/README.md#reusing-a-verified-choice) can carry over within a profile and workspace when the input structure matches. If you filtered `status = failed` last time and now request `passed`, Oria can reuse the column and equality operator. The value comes from your new request.

[How proposal review works](electron/modules/rpe-workflow/README.md) · [Background tasks](electron/modules/bot-task-runner/README.md) · [Delivery ledger](electron/modules/bot-task-ledger/README.md)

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

## Bots

**Keep engineering work running in the background.** Have one Bot investigate a failing test and another prepare release notes. Return to the inbox to see which steps need approval. [Background execution](electron/modules/bot-task-runner/README.md)

### From a chat message to a line of code

**The poster says 7 pm. Why does the calendar tell everyone to arrive at 8?**

<picture>
  <source media="(prefers-reduced-motion: reduce) and (max-width: 600px)" srcset="docs/assets/oria-premiere-en-mobile-still.svg" />
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/oria-premiere-en-still.svg" />
  <source media="(max-width: 600px)" srcset="docs/assets/oria-premiere-en-mobile.svg" />
  <img src="docs/assets/oria-premiere-en.svg" width="100%" alt="Paper Boat spots an invitation that is an hour late. Changing the export from 19:00 to 18:00 UTC would show 7 pm in London and 2 pm in New York." />
</picture>

Paste the times from the poster, event page and calendar invite into a chat with Paper Boat. Try a short request.

> Convert all three to London time. Which one is off, and why? Leave the files alone for now.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/oria-bots-dark-en.png" />
  <img src="docs/assets/oria-bots-light-en.png" width="100%" alt="Paper Boat compares three times and identifies an invitation that says 19:00 UTC instead of 18:00 UTC." />
</picture>

_Both screenshots use the same scripted example. London is one hour ahead of UTC in July, so the invite’s 19:00 UTC becomes 20:00 in London._

<details>
<summary>See the proposed edit in Workbench for the same premiere.</summary>

**Check the new times before you regenerate the invite.** Open the calendar project and ask which line needs to change. In `calendar.ts`, moving the export from `19:00Z` to `18:00Z` would put the same premiere at 19:00 in London and 14:00 in New York.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/oria-workbench-dark-en.png" />
  <img src="docs/assets/oria-workbench-light-en.png" width="100%" alt="Workbench shows the proposed calendar export change and the corresponding London and New York times. No files have been edited." />
</picture>

</details>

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

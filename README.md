<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/oria-header-dark.png" />
  <img src="docs/assets/oria-header-light.png" width="100%" alt="Oria · 光屿 — Paper Boat and eight other desktop companions" />
</picture>

**English** · [简体中文](README.zh-CN.md)

**Oria is a desktop workbench for building software with multiple AI agents.**

Run agents in parallel worktrees, review the diff and verify the delivery. Keep the approach that worked for the next task.

[Download Beta 1.0](#download) · [Workbench](#workbench) · [Oria Core](#oria-core) · [RPE](#file-verification) · [Plugins & Skills](#plugins-and-skills) · [Companion mode](#companion-mode) · [Run from source](#run-from-source)

</div>

## How Oria Core and RPE work together

**Oria Core is the execution engine we maintain for desktop development.** In [engineering strict mode](#oria-core), a standalone Bot’s built-in file tools must read an existing file in the current task and turn before editing it. The engine archives oversized build logs locally and gives the model a preview.

**RPE executes and verifies file operations locally.** To export failed jobs, the model can specify the input, filter and destination. Once you review, confirm and run the proposal, RPE processes the rows, checks the output and issues a receipt. The model skips rewriting the entire table.

In a [seven-step RPE 2.3.2 comparison](docs/demo/ci-retries/README.md#kernel-comparison), MiMo v2.6 Pro used **33,819 tokens** processing data directly and **727 tokens** with RPE. The two approaches passed **4/7** and **7/7** checks under that script’s criteria. In this historical run, several direct outputs were graded against RPE files.

### What you can verify in Oria

<picture>
  <source media="(max-width: 600px)" srcset="docs/assets/oria-evidence-en-mobile.svg" />
  <img src="docs/assets/oria-evidence-en.svg" width="100%" alt="Three offline checks. A 2,000-line tool result fell from 22,000 to 601 tokens. All 87 exported rows matched. All 8 eligible requests got the expected settings, with no false hints in 32 other cases." />
</picture>

- **Where do the savings come from?** For a [2,000-line synthetic log](docs/demo/ci-retries/README.md#log-tokens), engineering strict mode returned a preview and an archive path. That one tool result used **21,399 fewer tokens**. The full trace remained available. We saw no extra savings on short logs or very long logs that both modes archived.
- **How do you check the output?** An [independent script](docs/demo/ci-retries/README.md#from-report-to-file) selected failures from 2,000 jobs and checked every row in the 87-row RPE export. Changing one byte in a copy broke the match with the receipt’s SHA-256. One check tests the selection, the other detects a changed file.
- **What carries over?** In [40 paired offline cases](docs/demo/ci-retries/README.md#parameter-recall), adding synthetic receipts raised correct hints from 0 to 8 across 8 eligible requests for deduplication and formatting. Oria withheld hints in the other 32 cases, including workspace changes and new instructions.

_These checks use synthetic inputs. They measure one tool result, one file and parameter recall. Session costs and project success rates depend on your workload._

## Plugins and Skills

**Plugins provide tools and skills. A Skill describes the steps for a task.**

- **Find a workflow.** Enable packages in **Skills & plugins**. The four [bundled packages](resources/plugins/builtin) contain 61 `SKILL.md` files. Trace a failure with [Superpowers](resources/plugins/builtin/superpowers/6.2.0/skills/systematic-debugging/SKILL.md), review changes with GitHub Code Review, diagram calls with Excalidraw or write a skill with Skills Collection.
- **Load just the instructions you need.** In a [test with all four packages enabled](tests/unit/plugin-skill-runtime.test.ts), `skill.search` found `systematic-debugging` for `test failure`. Search returns names and descriptions. `skill.load` reads one skill by name in chunks and flags repeated reads of the same chunk in a turn. [Plugin manifests grant no permissions](electron/modules/plugins/README.md). Disabling a plugin removes its skills from matching.
- **Keep a project checklist.** Use `/learn` in Oria Core to turn a conversation or reference into a Skill. For example, replay out-of-order events, test duplicate delivery and compare the export. Review [skill proposals](tests/unit/skill-progressive-disclosure.test.ts) before installing them. With memory enabled, Oria Core can suggest up to three [inactive or archived skills](runtime/oria-engine/tests/agent/test_oria_skill_recall.py) previously used in the same profile and workspace. You choose whether to reactivate them.
- **Reuse app connections.** [Connectors](electron/modules/connectors/README.md) support [independent plugin bindings to the same account](tests/unit/connector-account-bindings.test.ts). Removing one binding leaves the other intact. Account authorization and tool readiness are checked separately.
- **Schedule recurring checks.** Enable the [Morning Workspace Brief](src/modules/oria-shell/model/automationRecipes.ts) for a 9 a.m. weekday summary of commits, uncommitted changes and TODOs. There’s a separate Monday dependency and security check.

### Which settings carry over?

> Filter next.csv using the previous filter column. Keep only rows equal to “windows-latest” and save them to out.csv.

[This request](tests/unit/rpe-filter-reuse.test.tsx) leaves out the column name. In the same profile and workspace with matching headers, Oria can suggest `runner` and the equality operator from the last verified run. The new value, `windows-latest`, comes from this request. Omit it and the old value stays out of the suggestion.

Three consecutive verified deliveries with matching settings and version can trigger a proposed default. You decide whether to accept it. New instructions take priority, and you can withdraw a choice. To [share a rule](electron/modules/rpe-workflow/README.md#sharing-a-verified-recipe) with another local profile in the workspace, grant access explicitly. The recipient must ask to use it. Each new proposal still needs confirmation.

## Companion mode

**Keep Paper Boat at the edge of your desktop while you code.** Under **Settings → General & Appearance**, turn on **Switch to Desktop Companion on close**. As Bots work in the background, the panel puts pending approvals first. Inspect a request, deny it or allow it once. When a result arrives, choose **Open in workbench** to pick it up.

<picture>
  <source media="(max-width: 600px)" srcset="docs/assets/oria-companion-en-mobile.png" />
  <img src="docs/assets/oria-companion-en.png" width="100%" alt="Desktop Companion shows a request to write a regression test and a delivered CSV with 87 failed jobs." />
</picture>

_The [actual panel](src/companion/CompanionMicroPanel.tsx) shows two states with sample data. The approval is for a regular tool call. Confirm and run RPE proposals in Workbench._

Use **⌥ Space** on macOS or **Alt+Space** on Windows and Linux when available. Switch conversations, drop in a file, dictate a note or preview a window capture before sending. Enable **Nightly Dream** and **Companion Dream reminders** to see ideas while idle. Quiet mode silences them. Insert an idea into your draft before sending.

### Desktop Companion

Paper Boat is the default Chief. Choose a paper plane, book, cloud, crescent moon, star, cup, bell or envelope, or upload a photo. The nine illustrations share the same appearance across the sidebar, chat and companion window. They look toward the pointer and have distinct working motions.

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/oria-companions-still.svg" />
  <img src="docs/assets/oria-companions.svg" width="100%" alt="Miniature Desktop Companion components. Paper Boat rocks, Paper Plane glides and Little Book turns its pages alongside six more companions." />
</picture>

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

**Tests check the calculation. Receipts identify the file you received.** For supported CSV and JSON operations, the model drafts a proposal. Oria reads it back from the local RPE Harness 2.3.2 Host. Your approval is tied to that digest and revision.

1. **Review** the input, proposed operation and output destination in Workbench.
2. **Confirm** the reviewed revision. This step leaves the output untouched.
3. **Run** the confirmed operation separately. Background Bots cannot approve or execute the proposal for you.
4. **Inspect** the file and receipt. Task completion and verification have independent states. A matching SHA-256 digest identifies the file at delivery. You still need to check the business rules and any later edits.

[How verified choices match](electron/modules/rpe-workflow/README.md#reusing-a-verified-choice) · [How proposal review works](electron/modules/rpe-workflow/README.md) · [Background tasks](electron/modules/bot-task-runner/README.md) · [Delivery ledger](electron/modules/bot-task-ledger/README.md)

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

## Models, memory and privacy

- Connect a provider during setup or explore first. Select a model later in Settings. When creating a standalone Bot, choose Oria Core, `OpenAI CLI` (`Codex CLI`) or `Claude Code`. The separate **Engines & Routing** panel also checks for `Antigravity CLI` and `Grok Build`. Local CLIs require their own installation and sign-in.
- **Memory Starmap** keeps the sources behind saved knowledge and lets you review proposed workflow or routing changes. **Nightly Dream** are off by default. Enabling them lets the selected model process relevant memory excerpts. Generate ideas on demand or on a schedule, then check an idea against the two memory excerpts behind it. Use the default model or another available chat model from the same provider.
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

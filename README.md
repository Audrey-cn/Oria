<div align="center">

<picture>
  <source media="(prefers-reduced-motion: reduce) and (max-width: 600px)" srcset="docs/assets/oria-island-mobile-still.svg" />
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/oria-island-still.svg" />
  <source media="(max-width: 600px)" srcset="docs/assets/oria-island-mobile.svg" />
  <img src="docs/assets/oria-island.svg" width="100%" alt="Oria · 光屿" />
</picture>

**English** · [简体中文](README.zh-CN.md)

[![CI](https://github.com/Audrey-cn/Oria/actions/workflows/ci.yml/badge.svg)](https://github.com/Audrey-cn/Oria/actions/workflows/ci.yml) [![Release](https://img.shields.io/github/v/release/Audrey-cn/Oria?include_prereleases&label=release)](https://github.com/Audrey-cn/Oria/releases) [![License](https://img.shields.io/github/license/Audrey-cn/Oria)](LICENSE)

# One workbench for your AI development team

Oria is an open-source desktop workbench. Run [Oria Core](#oria-core), `Codex CLI` or `Claude Code` in parallel.<br>
Review diffs, rerun tests and let [RPE](#file-verification) verify your files locally.

**[Replay a CI failure without a key](docs/demo/ci-retries/README.md#build-0069)** · [Download Beta 1.0](#download) · [Source](#run-from-source)

macOS · Windows · Linux

[Help with setup, keyboard access or device testing](CONTRIBUTING.md#join-in)

</div>

<picture>
  <source media="(max-width: 600px)" srcset="docs/assets/oria-release-review-en-mobile.png" />
  <img src="docs/assets/oria-release-review-en.png" width="100%" alt="An Oria agent traces a green CI report to a late event. Replaying 10,000 events brings 41 missed failures and 185 false alarms down to zero." />
</picture>

_Oria Workbench with a sample conversation showing the [actual patch](docs/demo/ci-retries/README.md#the-actual-patch) and replay results._

## Catch 41 hidden failures before release

**Try it from the repository root with Python 3.** Which result belongs in the report, a failure on attempt 11 or a success on attempt 3?

```sh
python3 -B docs/demo/ci-retries/explain.py
```

Check the last two lines. The old function picks the last arrival, `3  passed`. The patch picks the highest attempt, `11  failed`. [Replay all four orders](docs/demo/ci-retries/README.md#independent-replay) with the saved code and synthetic data. No desktop install or model call is needed.

In the [original run](docs/demo/ci-retries/README.md#the-actual-patch), Oria Core used MiMo to edit the function. The model never saw the test data.

**We replayed 10,000 synthetic events. All 41 missed failures and 185 false alarms disappeared.** The patched script picked the correct build for all 2,000 jobs in four runs covering shuffled, reversed, ordered and duplicate events.

**One last check before delivery.** The test harness submitted a fixed `status = failed` filter, simulated confirmation and launched **RPE** separately. All 87 rows of `failed.csv` matched an independent check. Changing one byte in a copy broke the SHA-256 match.

[Four replay results](docs/demo/ci-retries/result.json) · [RPE verification script](docs/demo/ci-retries/verify_delivery.py) · [Review and permissions](#file-verification)

## Save tokens for reasoning

**The model supplies the rule. RPE handles the rows.** To deduplicate a 200-row CSV, the model can supply just the key column. RPE keeps the first occurrence of each ID, the original row order and the leading zeros.

In a [seven-step RPE 2.3.2 comparison](docs/demo/ci-retries/README.md#kernel-comparison), MiMo v2.6 Pro used **33,819 tokens** processing data directly and passed four checks. With RPE, it used **727 tokens** and passed seven. This historical script graded several direct outputs against RPE files. RPE handled two steps without calling the model.

<picture>
  <source media="(max-width: 600px)" srcset="docs/assets/oria-evidence-en-mobile.svg" />
  <img src="docs/assets/oria-evidence-en.svg" width="100%" alt="Three offline checks. A 2,000-line result fell from 22,000 to 601 tokens. All 87 exported rows matched. Eight eligible requests got the right hints, with no false hints in 32 other cases." />
</picture>

The three checks above use synthetic data from this repository. They measure [one tool result](docs/demo/ci-retries/README.md#log-tokens), [one CSV export](docs/demo/ci-retries/README.md#from-report-to-file) and [parameter recall](docs/demo/ci-retries/README.md#parameter-recall) separately. They cannot predict project costs or overall success rates.

## Workbench

**One repository, several lines of work.** Have one agent fix the report while another writes regression tests in a separate [Git worktree](electron/modules/worktree/README.md). Comment on the plan, jump from a stack trace to the source file and preview the release dashboard locally.

<picture>
  <source media="(prefers-reduced-motion: reduce) and (max-width: 600px)" srcset="docs/assets/oria-branches-en-mobile-still.svg" />
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/oria-branches-en-still.svg" />
  <source media="(max-width: 600px)" srcset="docs/assets/oria-branches-en-mobile.svg" />
  <img src="docs/assets/oria-branches-en.svg" width="100%" alt="Example parallel workflow. Two agents work on a CI fix and a regression test in separate worktrees. You review the changes." />
</picture>

### How two Bots work together

Give implementation and review to different Bots. The first hands off notes and file paths. Accept the work, then start the review stage. Give the reviewer access to the patched workspace and ask it to replay late events against the fix.

**Review what will go into the commit.** Choose **Staged only**. If the staging area changes, Oria invalidates the preview. Large diffs may be truncated. [Review scope tests](tests/unit/code-review-staged-preview.test.ts)

<details>
<summary>Bring your existing tools to Oria</summary>

| If you already use…                                                                                                        | Try this in Oria                                                                                                                                                                    |
| -------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`Codex`](https://openai.com/index/introducing-the-codex-app/) or [`Orca`](https://orca.dev/docs) for parallel development | Choose `OpenAI CLI` (`Codex CLI`) for a standalone Bot. Workbench binds managed worktrees to tasks and checks for live sessions before cleanup.                                     |
| [`Claude Code`](https://code.claude.com/docs/en/overview) to edit files and run commands                                   | Assign your local `Claude Code` to a Bot with a working directory. Follow approvals and deliveries in the inbox, or [split implementation and review](#how-two-bots-work-together). |
| [`Hermes Agent`](https://hermes-agent.nousresearch.com/ai-agent-platform) for skills and persistent memory                 | Choose Oria Core for engineering strict mode, a durable queue and RPE proposal review. See [engine changes](#oria-core).                                                            |
| A chat assistant like [`Grok Bot`](https://x.ai/news/introducing-grok-bot)                                                 | Delegate a report to a [Bot](#bots). Check execution and delivery separately to see whether to investigate the job or the delivery channel.                                         |

Install and sign in to local CLIs separately. Each engine has its own tools and permission rules.

</details>

### Oria Core

We maintain Oria Core 0.22.7 on a [pinned upstream revision](runtime/engine-manifest.json). Workbench and Desktop Companion share a local service. The engine manages sessions, tools and approvals. The desktop checks the window, session and workspace.

- **Read before writing.** In [engineering strict mode](runtime/oria-engine/tests/gateway/test_engineering_strict_mode.py), a standalone Bot’s built-in file tools must read existing targets in the same task and turn before editing. A patch checks all targets first. New files, arbitrary shell commands and external CLIs are outside this rule.
- **Keep the trace.** Strict mode archives oversized logs locally and returns a preview and path on success. For 2,000 synthetic lines, the tool result used 21,399 fewer tokens. The 20-line and 10,000-line controls showed no extra savings.
- **Recover interrupted work.** Stopping a turn pauses the [durable queue](docs/decisions/0012-oria-core-native-turn-queue.md) and preserves follow-ups. [Tool receipts](runtime/oria-engine/tests/gateway/test_tool_effect_receipts.py) help identify duplicate requests and late results.
- **Protect credentials.** The [secret vault](tests/unit/secret-vault-service.test.ts) refuses storage without suitable system encryption. The UI reads metadata, and log redaction checks across chunks.

[Architecture](docs/ARCHITECTURE.md) · [File-level changes](runtime/engine-localizations.json) · [Regression coverage](docs/demo/ci-retries/README.md#targeted-regression-run)

### File verification

For supported CSV and JSON operations, the model drafts a proposal. Oria reads the proposal back from a separate RPE Host. You confirm the revision and digest you reviewed, then start execution separately. Background Bots cannot confirm or run the proposal for you. Receipts identify the delivered bytes. Check business rules independently.

[Proposal review](electron/modules/rpe-workflow/README.md) · [Background execution](electron/modules/bot-task-runner/README.md) · [Delivery ledger](electron/modules/bot-task-ledger/README.md)

## Plugins and Skills

**Start the next investigation with a method that worked.**

> Filter next.csv using the previous filter column. Keep only rows equal to “windows-latest” and save them to out.csv.

You left out the column name. With the same profile, workspace and headers, Oria can recover `runner` and the equality operator from a [verified run](tests/unit/rpe-filter-reuse.test.tsx). The new value comes from this request. Three consecutive verified deliveries with the same settings and version can trigger a suggested default for you to approve.

- **Reuse parameters.** In 40 separate CSV deduplication and JSON formatting cases, synthetic receipts yielded correct hints in all eight eligible cases. The other 32 had no false hints. [Withdraw a rule](electron/modules/rpe-workflow/README.md#reusing-a-verified-choice) or [share it](electron/modules/rpe-workflow/README.md#sharing-a-verified-recipe) with another profile in the workspace. The recipient must ask to use it. Each new proposal needs confirmation.
- **Keep a playbook.** Use `/learn` to turn an investigation into a Skill. Review [proposals](tests/unit/skill-progressive-disclosure.test.ts) before installation. With memory enabled, Oria Core can suggest up to three [inactive or archived skills](runtime/oria-engine/tests/agent/test_oria_skill_recall.py) used in the same profile and workspace. You choose whether to reactivate them.
- **Load on demand.** [Four bundled packages](resources/plugins/builtin) contain 61 `SKILL.md` files. Debug with [Superpowers](resources/plugins/builtin/superpowers/6.2.0/skills/systematic-debugging/SKILL.md), review with GitHub Code Review, diagram with Excalidraw and author skills with Skills Collection. With all four enabled, search for `test failure` to [find a debugging workflow](tests/unit/plugin-skill-runtime.test.ts). Read the description first. Load instructions in chunks, skipping repeat reads within a turn.
- **Reuse app connections.** [Plugins can bind to one account independently](tests/unit/connector-account-bindings.test.ts). Removing one binding leaves the other intact. [Connectors](electron/modules/connectors/README.md) check tool readiness separately. [Plugin manifests](electron/modules/plugins/README.md) grant no permissions.

## Companion mode

**Keep the editor in front and Paper Boat at the edge of your screen.** While agents work in the background, the panel puts approvals first. Inspect a request, deny it or allow it once. When the result arrives, jump back to its task in Workbench.

<picture>
  <source media="(max-width: 600px)" srcset="docs/assets/oria-companion-en-mobile.png" />
  <img src="docs/assets/oria-companion-en.png" width="100%" alt="Desktop Companion shows a request to write a regression test and a delivered CSV with 87 failed jobs." />
</picture>

_The [actual panel](src/companion/CompanionMicroPanel.tsx) shows two states with sample data. The approval is for a regular tool call. Confirm and run RPE proposals in Workbench._

### Desktop Companion

In **Settings → General & Appearance**, turn on **Switch to Desktop Companion on close**. Use **⌥ Space** on macOS or **Alt+Space** on Windows and Linux when available. Drop in a file, dictate a note or preview a window capture before sending. Enable **Companion Dream reminders** to see ideas while idle and insert one into your draft. Quiet mode silences them.

Paper Boat is the default Chief. Choose a paper plane, book, cloud, crescent moon, star, cup, bell or envelope, or upload a photo. The nine illustrations share the same appearance across the sidebar, chat and companion window. They look toward the pointer and have distinct working motions.

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/oria-companions-still.svg" />
  <img src="docs/assets/oria-companions.svg" width="100%" alt="Miniature Desktop Companion components. Paper Boat rocks, Paper Plane glides and Little Book turns its pages alongside six more companions." />
</picture>

### Bots

Enable the [Morning Workspace Brief](src/modules/oria-shell/model/automationRecipes.ts) for a 9 a.m. weekday summary of commits, working tree changes and TODOs. The inbox separates execution from delivery. [Eligible scheduled tasks](runtime/oria-engine/tests/cron/test_oria_redelivery.py) require a definite pre-send failure and a verifiable message and destination before redelivery.

- **Custody Mode (`/goal` and away-delegation).** Tell a Bot you are stepping away or prefix a goal with `/goal` to open an explicit launch confirmation card. Custody Mode attaches to the Bot's active conversation session with native attachments, accepts live mid-run steering without restarting, pauses or stops on demand, enforces a configurable per-Bot retry ceiling under **Settings → Interaction & Execution**, and closes with a structured delivery report.
- **Progressive Chief Oria setup & cross-Bot forwarding.** First-time Chief Oria sessions walk through a four-step setup card (team presets, collaboration style, local/remote runtime, and recurring checks). Right-click any message bubble or use its footer action to forward results or selected excerpts directly to another teammate or group.

<details>
<summary>Remote development, models, memory and privacy</summary>

## Remote computers

**Need another machine?** View results on your desktop while commands run on a selected target. Check the device and directory before granting control.

| Target                                                                 | How to use it                                                                                                                                                                                           |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| This computer                                                          | Work in a local folder or an isolated Git worktree.                                                                                                                                                     |
| [Docker desktop](docker/bot-desktop/README.md)                         | Prepare a dedicated Linux desktop and connect to its screen when needed.                                                                                                                                |
| [SSH workspace](electron/modules/ssh/README.md)                        | Inspect the target host, operating system and working directory. For the Bash command backend, use Linux, macOS or an explicitly named WSL distribution. Native PowerShell is unsupported on this path. |
| [Android pocket computer](docs/guides/android-omarchy-bot-computer.md) | Set up Omarchy, SSH and a loopback VNC server on a compatible Android device first.                                                                                                                     |

The device panel distinguishes reachability, screen connection and control. If the remote command target cannot be verified, execution stops. Check the device and directory before retrying.

## Models, memory and privacy

- Connect a provider during setup or explore first. Select a model later in Settings. When creating a standalone Bot, choose Oria Core, `OpenAI CLI` (`Codex CLI`) or `Claude Code`. The separate **Engines & Routing** panel also checks for `Antigravity CLI` and `Grok Build`. Local CLIs require their own installation and sign-in.
- **Memory Starmap** keeps the sources behind saved knowledge and lets you review proposed workflow or routing changes. **Nightly Dream** is off by default. Enabling them lets the selected model process relevant memory excerpts. Generate ideas on demand or on a schedule, then check an idea against the two memory excerpts behind it. Use the default model or another available chat model from the same provider.
- Oria keeps session state on disk. Providers, remote machines, CLI tools, plugins, MCP servers and speech services may receive task content. Review the destination, tool permissions and attachment preview before sharing sensitive material. [Security model](SECURITY.md#security-model)

</details>

## Download

**[Oria Beta 1.0](https://github.com/Audrey-cn/Oria/releases/tag/v1.0.0-beta.15) · Public beta · Build 1.0.0-beta.15**

Choose one file for your computer. If you already use Oria, back up your projects and settings and quit the app before installing. This build can replace an earlier installation and reuse its data.

| Platform              | Download                                                                                                                                                                                                         |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| macOS · Apple silicon | [DMG](https://github.com/Audrey-cn/Oria/releases/download/v1.0.0-beta.15/Oria-1.0.0-beta.15-arm64.dmg) or [ZIP](https://github.com/Audrey-cn/Oria/releases/download/v1.0.0-beta.15/Oria-1.0.0-beta.15-arm64.zip) |
| macOS · Intel (x64)   | [DMG](https://github.com/Audrey-cn/Oria/releases/download/v1.0.0-beta.15/Oria-1.0.0-beta.15-x64.dmg) or [ZIP](https://github.com/Audrey-cn/Oria/releases/download/v1.0.0-beta.15/Oria-1.0.0-beta.15-x64.zip)     |
| Windows · x64         | [Installer](https://github.com/Audrey-cn/Oria/releases/download/v1.0.0-beta.15/Oria-Setup-1.0.0-beta.15.exe)                                                                                                     |
| Linux · x64           | [AppImage](https://github.com/Audrey-cn/Oria/releases/download/v1.0.0-beta.15/Oria-1.0.0-beta.15.AppImage)                                                                                                       |

**RPE 2.5.0** · On upgrade, Oria copies the selected ledger into a separate database. Later records stay separate. Finish pending tasks and unpin the old component before upgrading.

**Windows** · Quit Oria and stop the gateway before backing up your entire profile and workspace. To return to Beta.14 or earlier, set aside the upgraded data and restore the original backup. Without a backup, stay on Beta.15. [Rollback guide](runtime/rpe-wheels/UPDATES.md)

On Linux, use a non-root account where `unshare -Ur true` succeeds. If the check fails, do not launch this AppImage. Its upstream launcher can turn off the Chromium sandbox on that system.

Check the [SHA-256 checksums](https://github.com/Audrey-cn/Oria/releases/download/v1.0.0-beta.15/SHA256SUMS.txt) before installing. The Mac build is ad hoc signed and has not been notarized. The Windows installer is unsigned. Keep your system protections enabled.

**Getting updates** · Open Settings → About & Diagnostics to check manually. Oria also notifies you after startup when a newer version is available. Supported Windows and Linux installations show download progress. Save your work and confirm before restarting. On macOS and other unsupported installations, use the [official downloads](https://github.com/Audrey-cn/Oria/releases). [Changelog](CHANGELOG.md)

**Explore before connecting a model.** On first launch, select **See a local example**. To try the engineering demo directly, [replay the CI failure offline](docs/demo/ci-retries/README.md#independent-replay).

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

## Maintainer’s note on open research

I oppose [Anthropic’s different rules for public and internal models in LLM pretraining research](https://www.anthropic.com/news/expanding-safeguards-ai-research). I ask Anthropic and those acting on its behalf to refrain from using this project for training, evaluation, or improving Claude and Claude Code.

This is a voluntary request from the maintainer. It changes no license, grants no additional rights, and does not restrict independent developers’ choice of tools.

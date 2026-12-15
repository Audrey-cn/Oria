# Oria 1.0 architecture

Oria Core is the local agent daemon shared by Workbench and Companion. It runs a
version-pinned, customized distribution of
[Hermes Agent](https://github.com/NousResearch/hermes-agent) by Nous Research
under the MIT License. Oria records the upstream pin and its patches in the
[runtime manifest](../runtime/engine-manifest.json) and
[localization manifest](../runtime/engine-localizations.json). The bundle retains
the [upstream license](../runtime/oria-engine/LICENSE).

## Desktop to daemon

    Workbench and Companion (Electron renderer)
      → preload and validated IPC
      → Electron main
      → local Oria Core daemon (WebSocket RPC and HTTP)

- **Renderer.** Workbench and Companion display profiles, sessions, tool
  activity and approvals. They submit actions through the preload API and
  update their views from runtime responses and events.
- **Electron main.** The desktop host owns window and application lifecycle,
  trusted IPC, workspace grants, Git worktrees, desktop integrations and the
  persistent Companion task ledger. It validates requests and routes them to
  the correct window, profile and session.
- **Oria Core.** The daemon owns agent execution, profiles, conversation history,
  memory, turn queues, runtime approvals and routines. In the default local
  path, a short-lived bootstrap helper starts or discovers the daemon. Electron
  then connects directly over authenticated loopback WebSocket and reuses the
  daemon's HTTP endpoint for dashboard APIs. Compatibility transports and
  maintenance commands can start helper processes when needed.

The default instance lives under Electron's app data directory. Core stores
its state in the instance's `ORIA_CORE_HOME`. Workspace files stay in their
project folders or managed Git worktrees.

## Task and workflow ownership

The Companion ledger records desktop task delivery, acknowledgement and
restart checkpoints. After reopening, an overnight task that never reached Oria
Core restarts from its recorded checkpoint. Once a prompt was admitted, startup
asks Oria Core (prompt receipt journal) how it ended: a prompt proven finished is
settled into a result without re-running, and every other outcome (still running,
failed, or not provable) pauses the task with a Continue action, because
continuing sends the prompt again. A prompt with an unknown outcome is never
replayed automatically. Runtime session and approval state still comes from Oria
Core.

For supported file and workbook operations, Electron talks to a local
[RPE Host](../electron/modules/rpe-workflow/README.md). The desktop build
prepares the Host and MCP server in the bundled Python runtime from pinned
wheels. Development builds can also use a local RPE checkout or an explicit
interpreter. Oria records task links and receipts. The Host owns proposals,
confirmation, execution and artifacts. Confirming a revision and running it
are separate user actions. A receipt describes the published file at delivery.

## Further reading

- [Security policy and trust boundaries](../SECURITY.md)
- [Contribution guide](../CONTRIBUTING.md)
- [Oria Core update policy](oria-core/2026-08-20-update-and-local-modification-policy.md)

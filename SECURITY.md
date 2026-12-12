# Security policy

## Reporting a vulnerability

Please report exploitable issues privately through
[GitHub private vulnerability reporting](https://github.com/Audrey-cn/Oria/security/advisories/new)
when that option is enabled. If it is unavailable, open a minimal issue asking
maintainers for a private reporting channel; omit the exploit, credentials, and
sensitive data until a private channel is established. No dedicated security
email, response-time commitment, or bug-bounty program is currently published here.

Include the affected commit or build, OS/architecture, prerequisites, expected
boundary, observed behavior, and a minimal reproduction using disposable data.
Redact keys, private prompts, workspace contents, and personal paths from logs.
Coordinate disclosure and validation with maintainers before publishing details.
Reports against the current source are most useful; no long-term support window
for older builds is promised.

## Security model

- **Local data.** Oria stores runtime state on disk. Workspace files live on
  the machine or volume you select. Model providers, CLI tools, MCP servers,
  plugins, remote hosts and transcription endpoints you use may receive task
  data. OS speech recognition can also use network services. Enabling nightly
  inspirations allows selected memory excerpts to go to the configured model.
- **Oria Core.** Workbench and Companion share one local execution authority.
  Core owns agent state and runtime approval decisions. Electron main connects
  to the daemon over authenticated loopback in the default configuration.
  [Architecture](docs/ARCHITECTURE.md)
- **Trusted boundaries:** Electron main validates IPC inputs and derives window
  identity. Session ownership, workspace-scoped file/command access, and approval
  identity/generation checks constrain actions. Review requested scope and diffs;
  approvals depend on the configured permission mode.
- **Optional RPE workflows.** The integration defaults on for new window
  profiles and respects saved settings. The current runtime includes the local
  Host. Development builds can use an external interpreter or source checkout.
  Confirmation approves the reviewed content and revision. Execution requires
  a separate action. Reconcile unknown outcomes with the Host before retrying.
  A matching file digest cannot establish business correctness.
- **Extensions and host trust:** installed plugins, skills, local executables, and
  configured services are part of the trust decision. These controls do not turn
  arbitrary tools into an OS sandbox or protect a compromised operating system.

## Application updates

The desktop app checks for releases on GitHub. Only use installers from
[Oria releases](https://github.com/Audrey-cn/Oria/releases), check the platform
and compare the file with the published checksums. The macOS beta uses ad hoc
signing and has not been notarized. The Windows beta installer is unsigned.
Keep operating system protections enabled.

## In scope

- Unauthorized workspace access, path traversal, or unsafe archive extraction.
- Approval bypass, replay, stale confirmation, or cross-window/session/profile
  access that crosses an enforced boundary.
- Renderer-to-main privilege escalation, untrusted IPC, or exploitable handling
  of attachments, plugins, runtime assets, or update artifacts.
- Unintended credential disclosure or data transfer caused by Oria.
- RPE bridge ownership, confirmation, or reconciliation failures caused by the
  Oria integration. For upstream defects, coordinate with the affected project.

## Outside the current scope

Ordinary model mistakes or prompt quality issues without a demonstrated boundary
violation; actions within knowingly granted permissions; compromised OS accounts
or deliberately installed malicious privileged tools; and the internal security
of independently operated providers or services are outside Oria's direct
security guarantees. A demonstrated approval or workspace bypass remains in scope
regardless of whether a model prompt triggers it.

SSH remote chat routing is deferred. General feature requests and unsupported
configurations belong in ordinary issues unless they expose an enforced boundary.
Do not test against another person's data or infrastructure without authorization.

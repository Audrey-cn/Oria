# SSH

## Responsibility

- Own SSH connection registry storage in Electron user data.
- Provide CRUD IPC for named SSH connection entries.
- Track connection status fields used by Settings/UI.

The test action performs a one-shot OpenSSH handshake. Connect keeps a key- or agent-authenticated
session open to a POSIX SSH server and observes its liveness. The remote command holds a standard
input channel open after authentication. Settings displays the active session state.

## Public Entry

- `service.ts`: `sshService`
- `ipc.ts`: `registerSshIpc`
- `types.ts`: SSH connection registry and request types.
- `index.ts`: public exports.

## IPC / Events

Preload API: `window.electronAPI.ssh`.

- `ssh:list`
- `ssh:add`
- `ssh:update`
- `ssh:remove`
- `ssh:connect`
- `ssh:disconnect`
- Event: `ssh:status-changed`

## Authentication and lifecycle

- OpenSSH verifies known host keys and remembers first-use keys using its configured known-hosts file.
- Key entries store a path. Authentication uses the system client in batch mode with an SSH key or agent.
- The latest connection action owns the result. Disconnecting, deleting, changing the target, or connecting again closes
  the previous OpenSSH process. Server keepalives detect an unresponsive peer, and a lost process updates Settings. Transient failures can retry up to three times with backoff. Authentication and host-key errors stop retries. Editing the display name preserves a probe against the same target.

## Verification

- `npm run verify:mainline-capabilities`
- `npm run verify:electron`
- `npm run typecheck`
- `npm run check:boundaries`
- `npm run lint`

Focused E2E coverage:

- V-7 in `tools/verify-electron.mjs` covers add, update, connect status, disconnect status, list, and remove.

## Remote working directory

A connection can specify an absolute POSIX path. OpenSSH enters it and reports its physical path
before Settings shows a connected state. Automatic reconnect checks the physical path again and
stops if the configured path now resolves elsewhere. The form’s test action checks this directory
with a temporary session. Settings can list the immediate children of the verified directory using the
same open session. The listing returns up to 256 names. A connection change invalidates any pending
result.

A listed file can be opened as a read-only UTF-8 preview up to 64 KiB. The remote host
needs Python 3 for previews. The request takes a single file name from the verified directory and
rejects symbolic links, directories and special files.

Settings can also create a new UTF-8 file up to 64 KiB. The server stages the complete file in the
verified directory and publishes it with an exclusive hard link. Existing entries keep their
contents. A connection loss before acknowledgement leaves the result unconfirmed and the app does
not repeat the write automatically.

A preview can be edited and saved. The server checks the original content digest, uses an advisory
lock to serialize Oria saves to the file, checks the file identity again, and then atomically
replaces it. Other programs that ignore the lock can still race a final replacement. Save currently
supports regular files owned by the SSH user and preserves their POSIX owner, group, and mode.

## Run a remote command

The user can submit a POSIX shell command from Settings on a connected workspace. It starts in the
verified remote directory with the SSH user's permissions. This working directory is the starting
location; commands can use the normal permissions of that user. Python 3 runs the command with an
eight-second deadline, collects up to 64 KiB of combined output, and reports the exit code or limit
reached. The app does not retry commands automatically. A disconnect before acknowledgement leaves
the result unconfirmed.

## Where SSH is used (one host model)

- **This registry** (`ssh-connections.json`, plus `~/.ssh/config` and Tailscale discovery) is the
  single host list. Settings offers "Use for a Bot" on each host; the Bot's companion-device modal
  picks from the same list.
- **A Bot's terminal and file tools** run through the engine's `SSHEnvironment`
  (`tools/environments/ssh.py`), configured by `terminal.ssh_host/user/port/key` in that Bot's
  config. "Use for a Bot" writes those keys with the host alias, so `~/.ssh/config` stays the
  source of truth. Browser, MCP connectors and desktop tools always stay on this Mac.
- **Ledger tasks** record `executionTarget` (backend plus host alias only) when they start.

## Remote engine attach (not wired yet)

`ssh-engine-attach.ts` and `ssh-shared-profile-backend.ts` (`attachSshEngine`, `probeSshEngine`,
`createSharedSshProfileBackend`) are intentionally kept and have no production caller yet. They do
not duplicate `SSHEnvironment`: that class runs shell commands from a local engine on a remote host,
while these attach to an engine gateway that already runs on the remote host (loopback port
forward, same-user one-use tickets, shared remote profiles). That is the groundwork for running the
agent itself remotely and must not be deleted as unused.

## Future work

Wiring remote engine attach, additional file operations, and Windows client acceptance remain on
the roadmap.

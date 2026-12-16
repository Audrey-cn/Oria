"""SSH remote execution environment with ControlMaster connection persistence."""

import contextlib
import hashlib
import logging
import os
import shlex
import shutil
import re
import subprocess
import tempfile
import threading
import time
import uuid
from pathlib import Path
from typing import Iterable

from tools.environments.base import BaseEnvironment, EnvironmentConnectionError
from tools.environments.ssh_reliability import (
    SSH_INTERRUPTED_MESSAGE, SSH_OUTCOME_UNKNOWN_MESSAGE, classify_ssh_failure, kill_script, pidfile_glob,
    registration_snippet, remote_pidfile)
from tools.environments.ssh_target import SSHRoute
from tools.environments.base_output import _popen_bash
from tools.environments.file_sync import (
    FileSyncManager, iter_sync_files, quoted_mkdir_command, quoted_rm_command, unique_parent_dirs)
from tools.environments.remote_common import (
    bash_argv, client_env_with, load_oria_core_env_vars, prepend_unset, resolve_passthrough_env, run_capture)

logger = logging.getLogger(__name__)

# Windows OpenSSH has no Unix-socket ControlMaster: ControlPath/ControlMaster options
# fail the connection outright ('getsockname failed: Not a socket'). Skip multiplexing there.
# Skip multiplexing there; each command pays a fresh connection but the backend works. See #73927.
_SSH_MULTIPLEX = os.name != "nt"
_SERVER_ALIVE_INTERVAL = 15
_SERVER_ALIVE_COUNT_MAX = 3
_RETRY_BACKOFF_S = 1.5
# A socket younger than this may belong to a master that is still starting; never judge it stale.
_STALE_SOCKET_MIN_AGE_S = 3.0
_CANCEL_GRACE_S = 2

# Module-level binding: tests patch ``ssh._load_oria_core_env_vars`` to fake the .env file.
_load_oria_core_env_vars = load_oria_core_env_vars


_KNOWN_HOSTS_ENV = "ORIA_SSH_KNOWN_HOSTS_FILE"
_HOST_KEY_UNTRUSTED_MESSAGE = (
    "主机指纹未确认，请在 设置 → 工作区与开发 → SSH 远程主机管理 中信任该主机 "
    "(SSH host key is not trusted yet: confirm its fingerprint in Settings → Workspace & Development → SSH)."
)
_HOST_KEY_CHANGED_MESSAGE = (
    "主机指纹与已记录的不一致，已拒绝连接，可能存在中间人攻击。请先通过可信渠道核对该主机的指纹 "
    "(SSH host key changed: connection refused)."
)


_FALLBACK_USER_KNOWN_HOSTS = ["~/.ssh/known_hosts", "~/.ssh/known_hosts2"]


def _split_ssh_paths(value: str) -> list[str]:
    """Split an ``ssh -G`` path list: whitespace separated, double quotes group, no escapes."""
    return [m.group(1) if m.group(1) is not None else m.group(2)
            for m in re.finditer(r'"([^"]*)"|(\S+)', value or "")]


def _known_hosts_option(user_files: list[str] | None = None) -> str:
    """Oria-managed known_hosts (written only after the user confirms a fingerprint in Settings)
    first, then every known_hosts file the user's own ssh config would consult (read-only here:
    StrictHostKeyChecking=yes never writes), so hosts the user or an earlier accept-new run
    already trusted keep working."""
    files = []
    managed = os.environ.get(_KNOWN_HOSTS_ENV, "").strip()
    if managed:
        files.append(managed)
    files.extend(user_files or _FALLBACK_USER_KNOWN_HOSTS)
    unique = list(dict.fromkeys(f.replace("\\", "/") for f in files if f and '"' not in f))
    return "UserKnownHostsFile=" + " ".join(f'"{f}"' for f in unique)


def _host_key_args(config_dump: str | None = None) -> list[str]:
    """``-o`` pairs for the host key policy, derived from ``ssh -G`` output (alias-aware).

    A user-configured ``StrictHostKeyChecking no/off`` is the user's own choice and is left
    untouched (empty list); ``ssh -G`` failing falls back to OpenSSH's default user files."""
    fields: dict[str, str] = {}
    for line in (config_dump or "").splitlines():
        key, _, value = line.partition(" ")
        fields.setdefault(key.lower(), value.strip())
    if fields.get("stricthostkeychecking", "").lower() in ("false", "no", "off"):
        logger.warning("SSH host key checking is disabled by the user's ssh config; leaving it unchanged")
        return []
    return ["-o", "StrictHostKeyChecking=yes",
            "-o", _known_hosts_option(_split_ssh_paths(fields.get("userknownhostsfile", "")))]


def _host_key_failure(stderr: str) -> str | None:
    text = (stderr or "").lower()
    if "host identification has changed" in text or "offending" in text:
        return _HOST_KEY_CHANGED_MESSAGE
    if "host key verification failed" in text:
        return _HOST_KEY_UNTRUSTED_MESSAGE
    return None


def _ensure_ssh_available() -> None:
    """Fail fast with a clear error when the SSH client is unavailable."""
    for tool in ("ssh", "scp"):
        if not shutil.which(tool):
            raise RuntimeError(f"{tool.upper()} is not installed or not in PATH. "
                               "Install OpenSSH client: apt install openssh-client")


def _sync_error(reason: str, subject: str, what: str = "the SSH connection") -> EnvironmentConnectionError:
    return EnvironmentConnectionError(
        reason, retry_hint=f"{subject} failed — verify {what} is healthy, then retry.")


class SSHEnvironment(BaseEnvironment):
    """Run commands on a remote machine over SSH.

    Spawn-per-call: every execute() spawns a fresh ``ssh ... bash -c`` process.
    Session snapshot preserves exported env vars across calls (unless
    ``persistent=False``); CWD persists via in-band
    stdout markers. Uses SSH ControlMaster for connection reuse.
    """

    # Passthrough values are re-forwarded on every command (see _run_bash), so like docker/local
    # they stay out of the remote snapshot under multiplex.
    _profile_scoped_passthrough = True
    _passwordless_sudo_probe_supported = True
    # Class-level default so instances built without __init__ (tests, subclasses) stay strict.
    _host_key_args: list = _host_key_args(None)

    def __init__(self, host: str, user: str, cwd: str = "~",
                 timeout: int = 60, port: int = 22, key_path: str = "",
                 probe_only: bool = False, sync_files: bool = True, persistent: bool = True):
        super().__init__(cwd=cwd, timeout=timeout, persist_env=persistent)
        if not host or host.startswith("-") or user.startswith("-"):
            raise ValueError("Invalid SSH destination")
        self.host, self.user, self.port, self.key_path = host, user, port, key_path
        self._destination = f"{user}@{host}" if user else host
        self._host_key_args = _host_key_args(None)
        self.control_dir = Path(tempfile.gettempdir()) / "oria-core-ssh"
        self.control_dir.mkdir(parents=True, exist_ok=True)
        # Multiplex commands within one environment only. Two simultaneous sessions
        # may use the same target; each must be able to close its own master without
        # interrupting the other. Keep the basename short for macOS sun_path.
        socket_key = f"{user}@{host}:{port}:{key_path}:{self._session_id}"
        _socket_id = hashlib.sha256(socket_key.encode()).hexdigest()[:16]
        self.control_socket = self.control_dir / f"{_socket_id}.sock"
        _ensure_ssh_available()
        self._sync_manager = None
        self._cleanup_once = threading.Lock()
        self._identity_guard = ""
        self.wsl_distro = ""
        try:
            self._establish_connection()
        except Exception:
            self.cleanup()
            raise
        if probe_only:
            self._sync_manager = None
            return
        self._remote_home_detected = False
        self._remote_home = self._detect_remote_home()
        self._sync_manager = None
        # Automatic sync includes local credential files. A WSL jump host must
        # never receive them (even if the SSH server accepts SendEnv).
        if sync_files and not self.wsl_distro:
            self._ensure_remote_dirs()
            self._sync_manager = FileSyncManager(
                get_files_fn=lambda: iter_sync_files(f"{self._remote_home}/.oria-core"),
                upload_fn=self._scp_upload, delete_fn=self._ssh_delete,
                bulk_upload_fn=self._ssh_bulk_upload, bulk_download_fn=self._ssh_bulk_download)
            self._sync_manager.sync(force=True)
        self.init_session()

    def _control_socket_for(self, send_env: tuple[str, ...]) -> Path:
        """One ControlMaster per SendEnv name-set, beside the plain target socket: a mux master only
        relays the env names it was itself started with and silently drops the rest, so a passthrough
        command must ride a master that knows its names. scp/sync/probes keep the plain socket."""
        plain = Path(self.control_socket)
        if not send_env:
            return plain
        # <target-id[:8]><names-hash[:8]>.sock: same length as the plain socket (macOS's 104-byte
        # sun_path cap) and prefix-globbable so cleanup() finds every sibling without extra state.
        digest = hashlib.sha256(" ".join(send_env).encode()).hexdigest()[:8]
        return plain.with_name(f"{plain.stem[:8]}{digest}.sock")

    def _control_sockets(self) -> list[Path]:
        """The plain socket plus every SendEnv-set sibling (shared 8-char target prefix)."""
        plain = Path(self.control_socket)
        siblings = sorted(plain.parent.glob(f"{plain.stem[:8]}*.sock")) if plain.parent.is_dir() else []
        return [plain, *(s for s in siblings if s != plain)]

    def _target_flags(self, port_flag: str) -> list:
        """Port/key flags shared by ssh (``-p``) and scp (``-P``)."""
        flags = [port_flag, str(self.port)] if self.port != 22 else []
        return flags + (["-i", self.key_path] if self.key_path else [])

    def _build_ssh_command(self, extra_args: list | None = None, send_env: Iterable[str] = ()) -> list:
        send_env = tuple(sorted(send_env))
        cmd = ["ssh", "-T", "-o", "RemoteCommand=none", "-o", "PermitLocalCommand=no",
               "-o", "ForwardAgent=no", "-o", "ForwardX11=no", "-o", "ClearAllForwardings=yes"]
        if _SSH_MULTIPLEX:
            cmd.extend(["-o", f"ControlPath={self._control_socket_for(send_env)}",
                        "-o", "ControlMaster=auto", "-o", "ControlPersist=300"])
        # Detect a dead link (laptop sleep, Wi-Fi change) within ~45-60s instead of hanging for the TCP
        # timeout; the master then exits and the next command rebuilds it.
        cmd.extend(["-o", f"ServerAliveInterval={_SERVER_ALIVE_INTERVAL}",
                    "-o", f"ServerAliveCountMax={_SERVER_ALIVE_COUNT_MAX}"])
        cmd.extend(["-o", "BatchMode=yes", *self._host_key_args, "-o", "ConnectTimeout=10"])
        # Names only; values ride the ssh client's own environment (never the remote command text).
        cmd.extend(arg for name in send_env for arg in ("-o", f"SendEnv={name}"))
        cmd.extend(self._target_flags("-p"))
        cmd.extend(extra_args or [])
        cmd.extend(["--", self._destination])
        return cmd

    def _command(self, remote_cmd: str, send_env: Iterable[str] = ()) -> list[str]:
        return self._build_ssh_command(send_env=send_env) + [
            self._route.launch(self._identity_guard + remote_cmd)]

    def _run_ssh(self, remote_cmd: str, timeout: float) -> subprocess.CompletedProcess:
        """Run one remote shell command over the multiplexed connection, capturing output."""
        return run_capture(self._command(remote_cmd), timeout=timeout)

    def _run_ssh_checked(self, remote_cmd: str, timeout: float, reason: str, subject: str) -> None:
        result = self._run_ssh(remote_cmd, timeout=timeout)
        if result.returncode != 0:
            raise _sync_error(f"{reason}: {result.stderr.strip()}", subject)

    def _establish_connection(self):
        try:
            config = run_capture(["ssh", "-G", *self._target_flags("-p"), "--", self._destination], timeout=5)
            if config.returncode:
                raise EnvironmentConnectionError("Could not resolve the OpenSSH target configuration")
            self._route = SSHRoute.parse(config.stdout)
            self._host_key_args = _host_key_args(config.stdout)
            # Alias or identity changes must not pick up a master for an old destination.
            key = f"{self.control_socket.stem}:{self._route!r}"
            self.control_socket = self.control_dir / (hashlib.sha256(key.encode()).hexdigest()[:16] + ".sock")
            cwd = self.cwd or "~"
            if cwd in ("~", "."):
                cwd = self._route.start
            if not cwd.startswith(("/", "~/")) and cwd != "~" or re.search(r"[\x00-\x1f]", cwd):
                raise EnvironmentConnectionError("SSH working directory must be an absolute remote path or ~/…")
            self._identity_guard = self._route.check() + ' || exit 125\n'
            probe = (
                '[[ $HOME == /* && -d "$HOME" ]] || exit 125\n'
                f'builtin cd -P -- {self._quote_cwd_for_cd(cwd)} || exit 126\n'
                r"""printf 'ORIA_TARGET\t%s\t%s\t%s\t%s\t%s\n' "$(uname -s)" "$(uname -n)" "$(id -un)" "$HOME" "$PWD" """)
            result = self._run_ssh(probe, timeout=15)
        except subprocess.TimeoutExpired:
            raise EnvironmentConnectionError(
                f"SSH connection to {self._destination} timed out",
                retry_hint=(f"Check that {self.host} is up and reachable on port {self.port} "
                            "and that sshd is running, then retry."))
        if result.returncode == 255:
            host_key_error = _host_key_failure(result.stderr)
            if host_key_error:
                raise EnvironmentConnectionError(
                    host_key_error,
                    retry_hint="Do not retry automatically: the user must verify and trust the host key in Oria settings.")
            raise EnvironmentConnectionError(
                "SSH connection failed", retry_hint="Check the network, SSH server and credentials.")
        if result.returncode != 0:
            reason = ("SSH working directory is unavailable" if result.returncode == 126
                      else "Could not verify SSH target OS, user or WSL distribution. A Linux or macOS Bash shell is required.")
            raise EnvironmentConnectionError(reason, retry_hint="Check the SSH host, credentials, WSL distribution and directory.")
        fields = result.stdout.rstrip("\r\n").split("\t")
        if (len(fields) != 6 or fields[0] != "ORIA_TARGET" or fields[1] not in ("Linux", "Darwin")
                or not all(fields[2:]) or not all(x.startswith("/") for x in fields[4:])
                or any(re.search(r"[\x00-\x1f]", field) for field in fields)):
            raise EnvironmentConnectionError("Invalid SSH target identity or directory response")
        _, self.remote_os, self.remote_hostname, self.remote_user, self._verified_home, self.cwd = fields
        if self._route.distro and self.remote_os != "Linux":
            raise EnvironmentConnectionError("Expected a Linux WSL target")
        self.wsl_distro = self._route.distro
        self._identity_guard += (
            f'[[ $(uname -s) == {shlex.quote(self.remote_os)} && '
            f'$(uname -n) == {shlex.quote(self.remote_hostname)} && '
            f'$(id -un) == {shlex.quote(self.remote_user)} && '
            f'$HOME == {shlex.quote(self._verified_home)} ]] || exit 125\n'
            f'builtin cd -P -- {shlex.quote(self.cwd)} || exit 126\n'
            f'[[ $PWD == {shlex.quote(self.cwd)} ]] || exit 126\n')

    def _detect_remote_home(self) -> str:
        """Only use the home verified by the same shell as the command route."""
        self._remote_home_detected = True
        return self._verified_home

    def _ensure_remote_dirs(self) -> None:
        """Create base ~/.oria-core directory tree on remote in one SSH call."""
        base = f"{self._remote_home}/.oria-core"
        self._run_ssh(quoted_mkdir_command([base, f"{base}/skills", f"{base}/credentials", f"{base}/cache"]),
                      timeout=10)

    def _scp_upload(self, host_path: str, remote_path: str) -> None:
        """Upload a single file via scp over ControlMaster."""
        self._run_ssh(f"mkdir -p {shlex.quote(str(Path(remote_path).parent))}", timeout=10)
        if self._route.distro:
            # SCP/SFTP on a WSL alias writes to the Windows SSH server.
            with open(host_path, "rb") as stream:
                result = subprocess.run(self._command(f"cat > {shlex.quote(remote_path)}"),
                                        stdin=stream, capture_output=True, timeout=30, check=False)
            if result.returncode:
                raise _sync_error("WSL upload failed", f"File sync to {self._destination}")
            return
        scp_cmd = ["scp", *self._host_key_args] + (
            ["-o", f"ControlPath={self.control_socket}"] if _SSH_MULTIPLEX else [])
        scp_cmd += self._target_flags("-P") + ["--", host_path, f"{self._destination}:{remote_path}"]
        result = run_capture(scp_cmd, timeout=30)
        if result.returncode != 0:
            raise _sync_error(f"scp failed: {result.stderr.strip()}", f"File sync to {self._destination}")

    def _ssh_bulk_upload(self, files: list[tuple[str, str]]) -> None:
        """Upload many files in one tar-over-SSH stream: local ``tar c`` piped through one SSH
        connection to remote ``tar x``, after a single batched ``mkdir -p``."""
        if not files:
            return
        base = f"{self._remote_home}/.oria-core"
        parents = unique_parent_dirs(files)
        if parents:
            self._run_ssh_checked(quoted_mkdir_command(parents), 30, "remote mkdir failed",
                                  f"Remote directory setup on {self.host}")

        # Symlink staging avoids fragile GNU tar --transform rules. On Windows
        # without Developer Mode symlink creation raises OSError winerror 1314;
        # only that case falls back to a plain copy, other OSErrors re-raise.
        with tempfile.TemporaryDirectory(prefix="oria-core-ssh-bulk-") as staging:
            for host_path, remote_path in files:
                try:
                    rel_remote = os.path.relpath(remote_path, base)
                except ValueError as exc:
                    raise RuntimeError(f"remote path {remote_path!r} is not under sync base {base!r}") from exc
                if rel_remote == "." or rel_remote.startswith("../"):
                    raise RuntimeError(f"remote path {remote_path!r} escapes sync base {base!r}")
                staged = os.path.join(staging, rel_remote)
                os.makedirs(os.path.dirname(staged), exist_ok=True)
                try:
                    os.symlink(os.path.abspath(host_path), staged)
                except OSError as e:
                    if getattr(e, "winerror", None) != 1314:
                        raise
                    shutil.copy2(host_path, staged)

            # --no-overwrite-dir keeps tar from stamping the staging dir's mode onto
            # existing dirs (e.g. /home/<user>); a umask-002 0775 home breaks sshd StrictModes.
            ssh_cmd = self._command(f"tar xf - --no-overwrite-dir -C {shlex.quote(base)}")
            tar_proc = subprocess.Popen(["tar", "-chf", "-", "-C", staging, "."], stdin=subprocess.DEVNULL,
                                        stdout=subprocess.PIPE, stderr=subprocess.PIPE)
            try:
                ssh_proc = subprocess.Popen(ssh_cmd, stdin=tar_proc.stdout,
                                            stdout=subprocess.PIPE, stderr=subprocess.PIPE)
            except Exception:
                tar_proc.kill()
                tar_proc.wait()
                raise
            tar_proc.stdout.close()  # let tar_proc receive SIGPIPE if ssh_proc exits early
            try:
                _, ssh_stderr = ssh_proc.communicate(timeout=120)
                # communicate() (not wait()) drains stderr so tar can't deadlock on >PIPE_BUF errors.
                if tar_proc.poll() is None:
                    _, tar_stderr_raw = tar_proc.communicate(timeout=10)
                else:
                    tar_stderr_raw = tar_proc.stderr.read() if tar_proc.stderr else b""
            except subprocess.TimeoutExpired:
                for proc in (tar_proc, ssh_proc):
                    proc.kill()
                for proc in (tar_proc, ssh_proc):
                    proc.wait()  # kill both first, then reap: never wait on one while the other blocks
                raise EnvironmentConnectionError(
                    "SSH bulk upload timed out",
                    retry_hint=f"Bulk file sync to {self.host} timed out — check the connection and retry.")
            if tar_proc.returncode != 0:
                raise RuntimeError(f"tar create failed (rc={tar_proc.returncode}): "
                                   f"{tar_stderr_raw.decode(errors='replace').strip()}")
            if ssh_proc.returncode != 0:
                raise _sync_error(f"tar extract over SSH failed (rc={ssh_proc.returncode}): "
                                  f"{ssh_stderr.decode(errors='replace').strip()}",
                                  f"File sync over SSH to {self.host}", what="the connection")
        logger.debug("SSH: bulk-uploaded %d file(s) via tar pipe", len(files))

    def _ssh_bulk_download(self, dest: Path) -> None:
        """Download remote .oria-core/ as a tar archive."""
        # Tar from / with the full path so archive entries keep absolute paths
        # (home/user/.oria-core/skills/f.py), matching _pushed_hashes keys.
        rel_base = f"{self._remote_home}/.oria-core".lstrip("/")
        # Live sockets inside .oria-core (gateway.sock and friends) cannot be archived: tar prints
        # "socket ignored" and some builds exit 2, which failed every sync-back and left a
        # multi-GB temp tar behind on each retry. Exclude them up front.
        ssh_cmd = self._command(
            f"tar cf - --exclude='*.sock' -C / {shlex.quote(rel_base)}")
        with open(dest, "wb") as f:
            result = subprocess.run(ssh_cmd, stdin=subprocess.DEVNULL, stdout=f, stderr=subprocess.PIPE, timeout=120, check=False)
        if result.returncode != 0:
            stderr = result.stderr.decode(errors="replace").strip()
            # A socket not named *.sock is the only rc=2 we knowingly accept, and only when
            # nothing else was reported — anchored to the diagnostic suffix so a filename merely
            # containing "socket ignored" cannot sneak through. Every other status still fails.
            diagnostic_lines = [line for line in stderr.splitlines() if line.strip()]
            tolerated = result.returncode == 2 and bool(diagnostic_lines) and all(
                line.endswith(": socket ignored") for line in diagnostic_lines)
            if not tolerated:
                raise _sync_error(f"SSH bulk download failed: {stderr}",
                                  f"File sync from {self.host}")

    def _ssh_delete(self, remote_paths: list[str]) -> None:
        self._run_ssh_checked(quoted_rm_command(remote_paths), 10, "remote rm failed",
                              f"Remote file cleanup on {self.host}")

    def _clear_stale_control_sockets(self) -> int:
        """``ssh -O check`` every existing control socket and unlink the ones whose master is gone
        (typical after sleep or a network change). Purely local: no command has run yet."""
        if not _SSH_MULTIPLEX:
            return 0
        removed = 0
        for sock in self._control_sockets():
            try:
                if not sock.exists() or time.time() - sock.stat().st_mtime < _STALE_SOCKET_MIN_AGE_S:
                    continue
                check = subprocess.run(
                    ["ssh", "-o", f"ControlPath={sock}", "-O", "check", "--", self._destination],
                    capture_output=True, timeout=5, stdin=subprocess.DEVNULL, check=False)
                if check.returncode == 0:
                    continue
                sock.unlink()
                removed += 1
                logger.info("SSH: removed stale control socket %s", sock.name)
            except (OSError, subprocess.SubprocessError):
                continue
        return removed

    def execute(self, command: str, cwd: str = "", **kwargs) -> dict:
        """Run a command; on an ssh-level exit 255 retry ONCE only if the failure was provably in
        connection setup. A drop after the command may have started is reported as outcome unknown
        and never re-run (it may not be idempotent)."""
        result = super().execute(command, cwd, **kwargs)
        if result.get("returncode") != 255 or result.get("hermes_interrupted") or result.get("oria_core_timed_out"):
            return result
        kind = classify_ssh_failure(result.get("output", ""))
        if kind is None:
            return result
        if kind == "unknown":
            return self._annotate_unknown_outcome(result)
        self._clear_stale_control_sockets()
        time.sleep(_RETRY_BACKOFF_S)
        result = super().execute(command, cwd, **kwargs)
        if result.get("returncode") != 255:
            return result
        kind = classify_ssh_failure(result.get("output", ""))
        if kind == "unknown":
            return self._annotate_unknown_outcome(result)
        if kind is None:
            return result
        detail = (result.get("output") or "").strip().splitlines()
        raise EnvironmentConnectionError(
            f"{SSH_INTERRUPTED_MESSAGE}" + (f"（{detail[-1][:200]}）" if detail else ""),
            retry_hint=f"检查 {self.host} 是否在线、网络是否恢复后重试同一命令；该命令此前未在远端执行。")

    @staticmethod
    def _annotate_unknown_outcome(result: dict) -> dict:
        result["output"] = f"{result.get('output', '').rstrip()}\n[{SSH_OUTCOME_UNKNOWN_MESSAGE}]"
        result["ssh_outcome_unknown"] = True
        return result

    # --- Cancellation: stop the REMOTE foreground tree, not just the local ssh client ---
    def _remote_kill(self, proc, grace: int) -> None:
        call = getattr(proc, "_oria_ssh_call", None)
        if not call or getattr(proc, "_oria_ssh_remote_killed", False):
            return
        try:
            proc._oria_ssh_remote_killed = True
        except AttributeError:
            return
        try:
            subprocess.run(self._command(kill_script(call, grace)), capture_output=True,
                           stdin=subprocess.DEVNULL, timeout=grace + 8, check=False)
        except (OSError, subprocess.SubprocessError):
            logger.warning("SSH: remote kill of a cancelled command failed", exc_info=True)

    def _kill_process(self, proc):
        self._remote_kill(proc, _CANCEL_GRACE_S)
        super()._kill_process(proc)

    def _force_kill_process(self, proc):
        self._remote_kill(proc, 0)
        super()._kill_process(proc)

    def _before_execute(self) -> None:
        self._clear_stale_control_sockets()
        if self._sync_manager is not None:
            self._sync_manager.sync()  # rate-limited internally

    def _run_bash(self, cmd_string: str, *, login: bool = False, timeout: int = 120,
                  stdin_data: str | None = None) -> subprocess.Popen:
        """Forward the passthrough allowlist (skill ``required_environment_variables`` +
        ``terminal.env_passthrough``) the way docker does: ``SendEnv`` carries the names, the ssh
        client's env carries the values, so secrets never enter the remote ``bash -c`` argv. The
        remote sshd must ``AcceptEnv`` them (#14091). Profile-scoped names missing from the active
        scope are unset remotely so a shared host cannot serve another profile's value."""
        values, unset_names = resolve_passthrough_env(oria_core_env_loader=_load_oria_core_env_vars)
        if self._route.distro:
            # SendEnv would terminate on the Windows jump host, not inside WSL.
            values = {}
        call_id = uuid.uuid4().hex
        pidfile = remote_pidfile(self._session_id, call_id)
        script = prepend_unset(registration_snippet(pidfile, call_id) + cmd_string, unset_names)
        cmd = self._command(" ".join(bash_argv(shlex.quote(script), login)), values)
        client_env = client_env_with(values)
        proc = _popen_bash(cmd, stdin_data, env=client_env) if client_env is not None else _popen_bash(cmd, stdin_data)
        with contextlib.suppress(AttributeError):
            proc._oria_ssh_call = pidfile
        return proc

    def cleanup(self):
        # Explicit close, startup failure and __del__ can all reach this path.
        # A one-shot latch also prevents stale sync_back after a newer session.
        once = getattr(self, "_cleanup_once", None)
        if once is None or not once.acquire(blocking=False):
            return
        try:
            if self._sync_manager:
                logger.info("SSH: syncing files from sandbox...")
                self._sync_manager.sync_back()
        finally:
            self._close_connection()

    def _close_connection(self):
        if self._snapshot_ready:
            with contextlib.suppress(OSError, subprocess.SubprocessError):
                self._run_ssh(quoted_rm_command([self._snapshot_path, self._cwd_file]), timeout=5)
                self._run_ssh(f"rm -f {pidfile_glob(self._session_id)}", timeout=5)
            self._snapshot_ready = False
        for socket in self._control_sockets():
            if not socket.exists():
                continue
            with contextlib.suppress(OSError, subprocess.SubprocessError):
                cmd = ["ssh", "-o", f"ControlPath={socket}", "-O", "exit", "--", self._destination]
                subprocess.run(cmd, capture_output=True, timeout=5, stdin=subprocess.DEVNULL, check=False)
            with contextlib.suppress(OSError):
                socket.unlink()

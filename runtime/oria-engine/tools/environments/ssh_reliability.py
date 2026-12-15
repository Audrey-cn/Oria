"""Cancellation and connection-failure helpers for the SSH backend.

Cancellation
------------
Killing the *local* ``ssh`` client does not stop the remote command: with ``-T`` (no pty) sshd
sends no SIGHUP, so a cancelled ``sleep 600`` or build keeps running on the host. Every foreground
call therefore records its remote shell in a small pid file as the first thing it does, and a
cancel runs a follow-up ``ssh ... <kill script>`` that reads that file.

* ``pg`` kind: the remote shell is its own process-group leader (sshd ``setsid()``s a no-pty exec
  channel and ``bash -c`` is exec'd in place), so ``kill -- -<pgid>`` takes the whole foreground
  tree, including plain ``cmd &`` children, exactly like the local backend's ``killpg``.
* ``tree`` kind (shell is not a group leader, e.g. a login shell forked it): walk descendants with
  ``pgrep -P`` instead, never signalling a group we do not own.

Processes that detached on purpose (``setsid``/``nohup setsid``, the background terminal /
process_manage spawn path, ``disown`` into another session) leave the group/tree and are untouched.
Only POSIX tools are used (``ps -ww -o``, ``pgrep -P``, ``kill``, ``sleep`` with integer seconds),
which exist on Linux and macOS alike; ``setsid`` is NOT required. A pid is only signalled after
``ps -o lstart=`` matches the start time recorded at registration (guards pid reuse).

Connection failures
-------------------
``classify_ssh_failure`` decides from the ssh client's own diagnostics whether exit 255 happened
before the remote command could start (safe to retry once) or possibly after (outcome unknown,
never re-run automatically).
"""

import re
import shlex

SSH_INTERRUPTED_MESSAGE = "SSH 连接中断（可能是休眠或网络变化），已重试一次仍失败"
SSH_OUTCOME_UNKNOWN_MESSAGE = (
    "SSH 连接中断（可能是休眠或网络变化），该命令是否已在远端执行结果未知（outcome unknown），"
    "未自动重试以免重复执行；请先检查远端状态，再决定是否重新运行。")

# Lines that only the ssh client (never a user command) prints while the connection is being set up,
# i.e. before any session channel could run our command.
_SETUP_FAILURE = re.compile(
    r"^(ssh: connect to host .+ port \d+: .*(refused|timed out|No route to host|unreachable)"
    r"|ssh: Could not resolve hostname"
    r"|ssh_exchange_identification:"
    r"|kex_exchange_identification:"
    r"|Connection timed out during banner exchange"
    r"|Connection (closed|reset) by .+ port \d+"
    r"|Control socket connect\(.*\): (Connection refused|No such file or directory))",
    re.IGNORECASE | re.MULTILINE)

# Diagnostics that can appear after the command is already running remotely.
_POSSIBLY_STARTED = re.compile(
    r"^(client_loop:|packet_write_wait|Timeout, server .* not responding|mux_client_|Write failed:|"
    r"Connection to .+ closed|Read from remote host|Killed by signal)",
    re.IGNORECASE | re.MULTILINE)


def classify_ssh_failure(output: str) -> str | None:
    """``'setup'`` (no remote command ran), ``'unknown'`` (ssh dropped; may have run) or ``None``
    (the 255 looks like the command's own exit status, not an ssh failure)."""
    text = output or ""
    if _POSSIBLY_STARTED.search(text):
        return "unknown"
    if _SETUP_FAILURE.search(text):
        return "setup"
    return None


def remote_pidfile(session_id: str, call_id: str) -> str:
    safe = re.sub(r"[^A-Za-z0-9_-]", "", str(session_id))[:24] or "s"
    return f"/tmp/oria-core-ssh-{safe}-{call_id}.pid"


def pidfile_glob(session_id: str) -> str:
    safe = re.sub(r"[^A-Za-z0-9_-]", "", str(session_id))[:24] or "s"
    return f"/tmp/oria-core-ssh-{safe}-*.pid"


def registration_snippet(pidfile: str, call_id: str) -> str:
    """Run first in the remote shell: record ``<kind> <pid> <call_id>`` plus the shell's start time (no shell variables, so the
    persisted session snapshot is not polluted). ``$$`` inside ``$( )`` is still the outer shell."""
    return (
        "( umask 077; if [ \"$(ps -o pgid= -p $$ 2>/dev/null | tr -d ' ')\" = \"$$\" ]; "
        f"then k=pg; else k=tree; fi; printf '%s %s %s\\n%s\\n' \"$k\" \"$$\" {shlex.quote(call_id)} "
        f"\"$(ps -ww -o lstart= -p $$ 2>/dev/null | tr -s ' ' | sed 's/^ //;s/ $//')\" > {shlex.quote(pidfile)} ) 2>/dev/null\n")


def kill_script(pidfile: str, grace_seconds: int = 2) -> str:
    """Remote script: TERM the recorded foreground tree, wait up to *grace_seconds*, then KILL."""
    grace = max(0, int(grace_seconds))
    return f"""f={shlex.quote(pidfile)}
[ -r "$f" ] || exit 0
{{ read kind pid id; read -r started; }} < "$f" || exit 0
rm -f "$f"
case "$pid" in ''|*[!0-9]*) exit 0;; esac
[ -n "$id" ] && [ -n "$started" ] || exit 0
[ "$(ps -ww -o lstart= -p "$pid" 2>/dev/null | tr -s ' ' | sed 's/^ //;s/ $//')" = "$started" ] || exit 0
kids() {{ for c in $(pgrep -P "$1" 2>/dev/null); do kids "$c"; echo "$c"; done; }}
if [ "$kind" = pg ]; then
  sig() {{ kill -s "$1" -- "-$pid" 2>/dev/null; }}
else
  list="$(kids "$pid") $pid"
  sig() {{ for p in $list; do kill -s "$1" "$p" 2>/dev/null; done; }}
fi
sig TERM
n=0
while [ "$n" -lt {grace} ]; do
  kill -0 "$pid" 2>/dev/null || break
  sleep 1
  n=$((n+1))
done
sig KILL
exit 0
"""

"""SSH backend: remote cancellation cleanup and reconnect after sleep / network drop."""

import os
import signal
import subprocess
import sys
import time
from pathlib import Path
from unittest.mock import MagicMock

import pytest

from tools.environments import ssh as ssh_env
from tools.environments.base import BaseEnvironment, EnvironmentConnectionError
from tools.environments.ssh import SSHEnvironment
from tools.environments.ssh_reliability import (
    SSH_OUTCOME_UNKNOWN_MESSAGE, classify_ssh_failure, kill_script, registration_snippet, remote_pidfile)


def _bare_env(tmp_path) -> SSHEnvironment:
    env = object.__new__(SSHEnvironment)
    env._session_id = "sess1"
    env.host, env.user, env.port, env.key_path = "box", "alice", 22, ""
    env._destination = "alice@box"
    env.control_dir = tmp_path
    env.control_socket = tmp_path / "abcdef0123456789.sock"
    env._route = MagicMock()
    env._route.launch = lambda script: "/bin/bash -c " + script
    env._identity_guard = ""
    env._sync_manager = None
    return env


# --- classification -------------------------------------------------------------------------

@pytest.mark.parametrize("text,kind", [
    ("ssh: connect to host box port 22: Connection refused\n", "setup"),
    ("ssh: connect to host box port 22: Operation timed out", "setup"),
    ("ssh: Could not resolve hostname box: nodename nor servname provided", "setup"),
    ("kex_exchange_identification: read: Connection reset by peer", "setup"),
    ("Control socket connect(/tmp/x.sock): Connection refused", "setup"),
    ("partial output\nclient_loop: send disconnect: Broken pipe\n", "unknown"),
    ("mux_client_request_session: read from master failed: Broken pipe", "unknown"),
    ("Timeout, server box not responding.", "unknown"),
    ("the command itself exited 255 and printed hello", None),
    ("echo 'ssh: connect to host x port 22: Connection refused' in the middle of a line", None),
])
def test_classify_ssh_failure(text, kind):
    assert classify_ssh_failure(text) == kind


# --- remote kill script against real local processes -------------------------------------------

def _wait_gone(pid, timeout=8):
    end = time.time() + timeout
    while time.time() < end:
        try:
            os.kill(pid, 0)
        except ProcessLookupError:
            return True
        # a zombie still answers kill(0); treat state Z as gone
        state = subprocess.run(["ps", "-o", "stat=", "-p", str(pid)], capture_output=True, text=True).stdout.strip()
        if not state or state.startswith("Z"):
            return True
        time.sleep(0.1)
    return False


def _alive(pid):
    state = subprocess.run(["ps", "-o", "stat=", "-p", str(pid)], capture_output=True, text=True).stdout.strip()
    return bool(state) and not state.startswith("Z")


@pytest.mark.skipif(sys.platform == "win32", reason="POSIX remote semantics")
def test_kill_script_stops_foreground_tree_but_not_detached_background(tmp_path):
    call_id = "deadbeef" * 4
    pidfile = str(tmp_path / "call.pid")
    detached_pidfile = tmp_path / "detached.pid"
    child_pidfile = tmp_path / "child.pid"
    # the remote shell becomes its own session/group leader like a no-pty sshd exec channel
    body = (registration_snippet(pidfile, call_id)
            + f"python3 -c \"import os,subprocess,sys;"
              f"p=subprocess.Popen(['sleep','300'],start_new_session=True);open(r'{detached_pidfile}','w').write(str(p.pid))\"\n"
              f"sleep 300 &\necho $! > {child_pidfile}\nsleep 300\n")
    proc = subprocess.Popen(["bash", "-c", body], start_new_session=True)
    try:
        for _ in range(50):
            if Path(pidfile).exists() and detached_pidfile.exists() and child_pidfile.exists():
                break
            time.sleep(0.1)
        kind, pid, cid = Path(pidfile).read_text().splitlines()[0].split()
        assert (kind, int(pid), cid) == ("pg", proc.pid, call_id)
        child = int(child_pidfile.read_text())
        detached = int(detached_pidfile.read_text())

        result = subprocess.run(["bash", "-c", kill_script(pidfile, grace_seconds=1)], timeout=20)
        assert result.returncode == 0
        proc.wait(timeout=5)
        assert proc.returncode in (-signal.SIGTERM, -signal.SIGKILL)
        assert _wait_gone(child)           # foreground tree (incl. plain `&` child) is gone
        assert _alive(detached)            # intentionally detached background process untouched
        assert not Path(pidfile).exists()  # one-shot: a second cancel is a no-op
    finally:
        try:
            os.kill(int(detached_pidfile.read_text()), signal.SIGKILL)
        except Exception:
            pass
        if proc.poll() is None:
            proc.kill()


@pytest.mark.skipif(sys.platform == "win32", reason="POSIX remote semantics")
def test_kill_script_ignores_reused_pid(tmp_path):
    victim = subprocess.Popen(["sleep", "60"], start_new_session=True)
    try:
        pidfile = tmp_path / "stale.pid"
        pidfile.write_text(f"pg {victim.pid} {'ab' * 16}\nMon Jan  1 00:00:00 2001\n")  # start time differs: pid was reused
        subprocess.run(["bash", "-c", kill_script(str(pidfile), grace_seconds=0)], timeout=10, check=True)
        assert victim.poll() is None
    finally:
        victim.kill()


# --- cancel wiring -----------------------------------------------------------------------------

def test_cancel_issues_one_remote_kill_for_registered_call(tmp_path, monkeypatch):
    env = _bare_env(tmp_path)
    calls = []
    monkeypatch.setattr(ssh_env.subprocess, "run", lambda cmd, **k: calls.append(cmd) or subprocess.CompletedProcess(cmd, 0))
    local_kill = MagicMock()
    proc = MagicMock(kill=local_kill)
    proc._oria_ssh_call = remote_pidfile("sess1", "c" * 32)
    proc._oria_ssh_remote_killed = False

    env._kill_process(proc)
    env._kill_process(proc)   # the wait-bound backstop calls again
    env._force_kill_process(proc)

    assert len(calls) == 1
    assert calls[0][0] == "ssh" and proc._oria_ssh_call in calls[0][-1]
    assert "kill -s" in calls[0][-1] and "-- \"-$pid\"" in calls[0][-1]
    assert local_kill.call_count == 3


def test_cancel_without_registered_call_only_kills_local_client(tmp_path, monkeypatch):
    env = _bare_env(tmp_path)
    run = MagicMock()
    monkeypatch.setattr(ssh_env.subprocess, "run", run)
    proc = MagicMock(spec=["kill"])  # e.g. background/process_manage handle: no registered call
    env._kill_process(proc)
    run.assert_not_called()
    proc.kill.assert_called_once()


def test_run_bash_registers_call_and_tags_proc(tmp_path, monkeypatch):
    env = _bare_env(tmp_path)
    env._route.distro = ""
    monkeypatch.setattr(ssh_env, "resolve_passthrough_env", lambda **k: ({}, []))
    seen = {}
    fake = MagicMock()
    monkeypatch.setattr(ssh_env, "_popen_bash", lambda cmd, stdin=None, **k: seen.setdefault("cmd", cmd) and fake)
    proc = env._run_bash("echo hi", login=False)
    assert proc._oria_ssh_call.startswith("/tmp/oria-core-ssh-sess1-")
    assert proc._oria_ssh_call in " ".join(seen["cmd"])
    assert "echo hi" in " ".join(seen["cmd"])


def test_ssh_flags_detect_dead_links(tmp_path):
    env = _bare_env(tmp_path)
    cmd = env._build_ssh_command()
    if ssh_env._SSH_MULTIPLEX:
        assert "ServerAliveInterval=15" in cmd and "ServerAliveCountMax=3" in cmd


# --- stale socket + retry policy ---------------------------------------------------------------

def test_stale_socket_removed_live_socket_kept(tmp_path, monkeypatch):
    if not ssh_env._SSH_MULTIPLEX:
        pytest.skip("no multiplexing on this platform")
    env = _bare_env(tmp_path)
    stale = env.control_socket
    stale.write_text("")
    os.utime(stale, (time.time() - 60, time.time() - 60))
    fresh = tmp_path / "abcdef01ffffffff.sock"
    fresh.write_text("")
    monkeypatch.setattr(ssh_env.subprocess, "run", lambda cmd, **k: subprocess.CompletedProcess(cmd, 255))
    assert env._clear_stale_control_sockets() == 1
    assert not stale.exists()
    assert fresh.exists()  # younger than the min age: may be a master still starting

    live = tmp_path / "abcdef01eeeeeeee.sock"
    live.write_text("")
    os.utime(live, (time.time() - 60, time.time() - 60))
    monkeypatch.setattr(ssh_env.subprocess, "run", lambda cmd, **k: subprocess.CompletedProcess(cmd, 0))
    assert env._clear_stale_control_sockets() == 0
    assert live.exists()


def _patch_base_execute(monkeypatch, results):
    seq = list(results)
    calls = []

    def fake(self, command, cwd="", **kw):
        calls.append(command)
        return dict(seq.pop(0))
    monkeypatch.setattr(BaseEnvironment, "execute", fake)
    monkeypatch.setattr(ssh_env.time, "sleep", lambda _: None)
    return calls


def test_setup_failure_retries_once_then_succeeds(tmp_path, monkeypatch):
    env = _bare_env(tmp_path)
    cleared = []
    env._clear_stale_control_sockets = lambda: cleared.append(1) or 0
    calls = _patch_base_execute(monkeypatch, [
        {"output": "ssh: connect to host box port 22: Connection refused\n", "returncode": 255},
        {"output": "ok", "returncode": 0}])
    assert env.execute("echo ok") == {"output": "ok", "returncode": 0}
    assert len(calls) == 2 and cleared == [1]


def test_setup_failure_twice_raises_clear_error(tmp_path, monkeypatch):
    env = _bare_env(tmp_path)
    env._clear_stale_control_sockets = lambda: 0
    msg = {"output": "ssh: connect to host box port 22: Connection timed out\n", "returncode": 255}
    calls = _patch_base_execute(monkeypatch, [msg, msg])
    with pytest.raises(EnvironmentConnectionError) as exc:
        env.execute("echo ok")
    assert "SSH 连接中断（可能是休眠或网络变化），已重试一次仍失败" in str(exc.value)
    assert len(calls) == 2


def test_no_retry_when_command_may_have_started(tmp_path, monkeypatch):
    env = _bare_env(tmp_path)
    env._clear_stale_control_sockets = lambda: pytest.fail("must not touch sockets")
    calls = _patch_base_execute(monkeypatch, [
        {"output": "step 1 done\nclient_loop: send disconnect: Broken pipe\n", "returncode": 255}])
    result = env.execute("make deploy")
    assert len(calls) == 1
    assert result["ssh_outcome_unknown"] is True
    assert SSH_OUTCOME_UNKNOWN_MESSAGE in result["output"] and "step 1 done" in result["output"]


def test_command_exit_255_without_ssh_diagnostics_is_untouched(tmp_path, monkeypatch):
    env = _bare_env(tmp_path)
    calls = _patch_base_execute(monkeypatch, [{"output": "my tool failed", "returncode": 255}])
    assert env.execute("mytool") == {"output": "my tool failed", "returncode": 255}
    assert len(calls) == 1


def test_retry_that_drops_after_start_reports_unknown_not_raise(tmp_path, monkeypatch):
    env = _bare_env(tmp_path)
    env._clear_stale_control_sockets = lambda: 0
    calls = _patch_base_execute(monkeypatch, [
        {"output": "Control socket connect(/tmp/x.sock): Connection refused\n", "returncode": 255},
        {"output": "client_loop: send disconnect: Broken pipe\n", "returncode": 255}])
    result = env.execute("make")
    assert len(calls) == 2 and result["ssh_outcome_unknown"] is True

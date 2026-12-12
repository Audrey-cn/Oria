"""Stop the identified gateway owned by an Electron test's disposable profile."""
import os
import re
import sys
import tempfile
import time
from pathlib import Path

import psutil

sys.path.insert(0, sys.argv[1])
from gateway.control_socket import identify_gateway, pause_gateway_for_update
from gateway.status import get_process_start_time, is_gateway_runtime_lock_active
from oria_core_cli.data_cleanup_holders import pause_acked


def is_disposable_home(home: Path) -> bool:
    if home.name != "oria-core" or home.is_symlink():
        return False
    temporary = Path(tempfile.gettempdir()).resolve()
    if home.parent != temporary and temporary in home.parents:
        return True
    # The two canonical macOS fixtures use a short root for Unix sockets.
    # Restrict this exception to their exact mkdtemp names and current owner.
    return (
        sys.platform == "darwin"
        and home.parent.parent == Path("/private/tmp")
        and re.fullmatch(r"nc-(archive|handoff)-[a-zA-Z0-9]{6}", home.parent.name) is not None
        and home.parent.is_dir()
        and not home.parent.is_symlink()
        and home.parent.stat().st_uid == os.getuid()
        and home.is_dir()
        and home.stat().st_uid == os.getuid()
    )


def wait_for_identity(home: Path, *, timeout: float = 15.0):
    """A detached child may still be importing Python when Electron exits."""
    deadline = time.monotonic() + timeout
    lock = home / "gateway.lock"
    # The spawner opens the stdio log before launching the child. The PID,
    # lock and control endpoint are published later, in separate steps.
    launch_log = home / "logs" / "gateway-stdio.log"
    # gateway-starts.log is a respawn counter, written *before* the runtime lock.
    # It cannot tell us that the child is ready or that an old owner has exited.
    saw_owner = False
    while True:
        identity = identify_gateway(home, timeout=1.0)
        if identity is not None:
            return identity
        locked = is_gateway_runtime_lock_active(lock)
        saw_owner = saw_owner or locked
        if not locked and (saw_owner or not launch_log.is_file() or lock.exists()):
            return None
        if time.monotonic() >= deadline:
            # A PID file or a held lock is not authority to signal a process.
            raise RuntimeError("Test gateway did not confirm its identity before cleanup")
        time.sleep(0.15)


def stop(home: Path) -> None:
    if not is_disposable_home(home):
        raise RuntimeError("Expected an Oria Core home inside a disposable test profile")
    identity = wait_for_identity(home)
    if identity is None:
        return
    pid = identity.get("pid")
    reported_home = identity.get("oria_core_home")
    if not reported_home or Path(reported_home).resolve() != home:
        raise RuntimeError("Gateway home does not match this test profile")
    start_time = identity.get("start_time")
    if type(pid) is not int or pid <= 0 or start_time is None or get_process_start_time(pid) != start_time:
        raise RuntimeError("Gateway PID does not match the identified process")
    try:
        process = psutil.Process(pid)
        if not os.path.samefile(process.exe(), sys.executable):
            raise RuntimeError("Test gateway runs a different interpreter")
        if not pause_acked(pause_gateway_for_update(home, timeout=5), identity):
            raise RuntimeError("Test gateway refused its shutdown request")
        try:
            process.wait(timeout=4)
        except psutil.TimeoutExpired:
            # The test profile is being removed. psutil also checks for PID reuse before signaling.
            process.kill()
            process.wait(timeout=4)
    except psutil.NoSuchProcess:
        pass


if __name__ == "__main__":
    stop(Path(sys.argv[2]).resolve())
